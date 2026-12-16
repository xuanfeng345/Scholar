mod catalog;
pub(crate) mod install;
pub(crate) mod runtime;
pub(crate) use catalog::{Pack, DEFAULT};
pub(crate) use runtime::acquire;

use crate::{store::Result, AppState};

use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::OnceLock,
};
use tauri::State;

static DIRECTORY: OnceLock<PathBuf> = OnceLock::new();
pub fn init(directory: PathBuf) {
    let _ = DIRECTORY.set(directory);
}

fn directory() -> Result<&'static Path> {
    DIRECTORY
        .get()
        .map(PathBuf::as_path)
        .ok_or_else(|| "离线语言包目录尚未就绪".into())
}

const MARKER: &str = ".scholar-model-v1";
impl Pack {
    fn path(self) -> Result<PathBuf> {
        Ok(directory()?.join(self.id()))
    }
    fn staging(self) -> Result<PathBuf> {
        Ok(directory()?.join(format!(".{}.partial", self.id())))
    }
    fn ready(self) -> bool {
        let Ok(path) = self.path() else { return false };
        install::plain(&path, true)
            && install::plain(&path.join(MARKER), false)
            && fs::read_to_string(path.join(MARKER)).is_ok_and(|name| name == self.id())
            && crate::mtran_runtime::has_pair(&path, self.0)
    }
    fn runtime(self) -> bool {
        crate::mtran_runtime::runtime_available() && !self.files().is_empty()
    }
    fn legacy(self, root: &Path) -> Option<PathBuf> {
        let path = if self == DEFAULT {
            crate::mtran_runtime::directory().ok()?.join("models")
        } else {
            root.join("runtime/mtran-models")
        };
        crate::mtran_runtime::has_pair(&path, self.0).then_some(path)
    }
    pub fn available(self, root: &Path) -> bool {
        self.runtime() && (self.ready() || self.legacy(root).is_some())
    }
    fn model_dir(self, root: &Path) -> Result<PathBuf> {
        if self.ready() {
            self.path()
        } else {
            self.legacy(root)
                .ok_or_else(|| "请先下载离线翻译语言包".to_string())
        }
    }
}

#[derive(Serialize)]
pub struct PackInfo {
    id: &'static str,
    code: &'static str,
    name: &'static str,
    bytes: u64,
    installed_bytes: Option<u64>,
    files: Vec<&'static str>,
    installed: bool,
    bundled: bool,
    runtime: bool,
    partial: u64,
}
#[derive(Serialize)]
pub struct Catalog {
    models: Vec<PackInfo>,
    progress: Option<install::Progress>,
    last_error: Option<String>,
}

#[tauri::command]
pub fn local_models(state: State<'_, AppState>) -> Catalog {
    let models = crate::mtran_runtime::TARGETS
        .iter()
        .map(|&(code, name)| {
            let m = Pack(code);
            let ready = m.ready();
            let files = if ready {
                m.path().ok()
            } else {
                m.legacy(&state.root)
            };
            let bundled = !ready && files.is_some();
            PackInfo {
                id: m.id(),
                code,
                name,
                bytes: m.bytes(),
                installed_bytes: files.and_then(|root| install::installed_bytes(m, &root)),
                files: m.files().iter().map(|f| f.name).collect(),
                installed: ready || bundled,
                bundled,
                runtime: m.runtime(),
                partial: install::partial(m),
            }
        })
        .collect();
    Catalog {
        models,
        progress: install::progress(),
        last_error: install::last_error(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_bounded_pinned_translation_packs() {
        assert_eq!(DEFAULT.bytes(), 36126137);
        for &(code, _) in crate::mtran_runtime::TARGETS {
            let pack = Pack(code);
            assert_eq!(Pack::from_id(pack.id()).unwrap(), pack);
            assert!((2..=5).contains(&pack.files().len()));
            assert!(pack.bytes() < 100 * 1024 * 1024);
            for f in pack.files() {
                assert!(f.name.ends_with(".zst") && !f.name.contains(['\\', '/', ':']));
                assert!(
                    f.remote
                        .starts_with("main-workspace/translations-models-v2/")
                        && f.remote.ends_with(".zst")
                        && !f.remote.contains("..")
                );
                assert_eq!(f.sha256.len(), 64);
                assert!(f.sha256.bytes().all(|b| b.is_ascii_hexdigit()));
            }
        }
        for id in ["../unknown", "https://example.org", "external", "auto"] {
            assert!(Pack::from_id(id).is_err());
        }
    }
}
