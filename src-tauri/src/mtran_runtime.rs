use crate::store::{err, Result};
use reqwest::{Client, Url};
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::OnceLock,
    time::{Duration, Instant},
};
use tokio::sync::Mutex;

pub const MANAGED_ENDPOINT: &str = "http://127.0.0.1:49789/translate/batch";
pub const PROVIDER_ID: &str = "scholar-local-translation";
pub const DEFAULT_TARGET: &str = "zh-Hans";
const TARGETS: &[(&str, &str)] = &[
    (DEFAULT_TARGET, "简体中文"),
    ("zh-Hant", "繁體中文"),
    ("ja", "日本語"),
    ("ko", "한국어"),
    ("fr", "Français"),
    ("de", "Deutsch"),
    ("es", "Español"),
    ("it", "Italiano"),
    ("pl", "Polski"),
    ("ru", "Русский"),
];

pub fn target(value: Option<&str>) -> Result<&'static str> {
    let value = value.unwrap_or(DEFAULT_TARGET);
    TARGETS
        .iter()
        .find_map(|&(code, _)| (code == value).then_some(code))
        .ok_or_else(|| "不支持此译文语言".into())
}

#[derive(Serialize)]
pub struct TranslationLanguage {
    code: &'static str,
    label: &'static str,
    installed: bool,
}

#[tauri::command]
pub fn translation_languages(state: tauri::State<'_, crate::AppState>) -> Vec<TranslationLanguage> {
    TARGETS
        .iter()
        .map(|&(code, label)| TranslationLanguage {
            code,
            label,
            installed: if code == DEFAULT_TARGET {
                available()
            } else {
                installed(&state.root, code)
            },
        })
        .collect()
}

fn directory() -> Result<PathBuf> {
    let exe = std::env::current_exe().map_err(err)?;
    Ok(exe
        .parent()
        .ok_or("无法定位 Scholar 程序目录")?
        .join("translation-engine"))
}

fn complete(directory: &Path) -> bool {
    [
        "node.exe",
        "node_modules/mtranserver/dist/main.js",
        "config/records.json",
        "models/en_zh-Hans/model.onnx",
        "models/en_zh-Hans/srcvocab.enzh.spm",
        "models/en_zh-Hans/trgvocab.enzh.spm",
    ]
    .iter()
    .all(|file| {
        directory
            .join(file)
            .metadata()
            .is_ok_and(|info| info.is_file() && info.len() > 0)
    })
}

pub fn available() -> bool {
    cfg!(all(windows, target_arch = "x86_64")) && directory().is_ok_and(|path| complete(&path))
}

fn language_models(root: &Path) -> PathBuf {
    root.join("runtime/mtran-models")
}

fn installed(root: &Path, target: &str) -> bool {
    let engine = language_models(root).join(format!("en_{target}"));
    ["model.onnx", "manifest.json"].iter().all(|file| {
        engine
            .join(file)
            .metadata()
            .is_ok_and(|value| value.is_file() && value.len() > 0)
    })
}

fn node_command(directory: &Path) -> Result<Command> {
    let mut command = Command::new(directory.join("node.exe"));
    command
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .env("MT_CPU_ONLY", "true")
        .env("MT_LOG_REQUESTS", "false")
        .current_dir(directory)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let bundled_runtime = directory.parent().map(|root| root.join("parser/_internal"));
        if let Some(runtime) = bundled_runtime.filter(|path| path.is_dir()) {
            let path = std::env::join_paths(
                std::iter::once(runtime).chain(
                    std::env::var_os("PATH")
                        .as_deref()
                        .into_iter()
                        .flat_map(std::env::split_paths),
                ),
            )
            .map_err(err)?;
            command.env("PATH", path);
        }
        command.creation_flags(0x08000000);
    }
    Ok(command)
}

pub fn prepare_target(
    root: &Path,
    code: &'static str,
    allow_download: bool,
    cancel: &tokio_util::sync::CancellationToken,
) -> Result<()> {
    let directory = directory()?;
    if !complete(&directory) {
        return Err("请先安装 Scholar 本机翻译组件".into());
    }
    if code == DEFAULT_TARGET || installed(root, code) {
        return Ok(());
    }
    if !allow_download {
        return Err("请选择下载此语言包后再生成译文".into());
    }
    let models = language_models(root);
    fs::create_dir_all(&models).map_err(err)?;
    let staging = tempfile::tempdir_in(&models).map_err(|_| "无法写入 Scholar 语言包目录")?;
    let pair = format!("en_{code}");
    let staged_pair = staging.path().join(&pair);
    let worker = staging.path().join("download.mjs");
    fs::write(
        &worker,
        include_str!("../../sidecars/parser/mtran-language.mjs"),
    )
    .map_err(err)?;
    let mut command = node_command(&directory)?;
    command
        .arg(worker)
        .arg(directory.join("config/records.json"))
        .arg(&staged_pair)
        .arg(code);
    crate::codex::collect(
        command,
        "",
        cancel,
        Duration::from_secs(6 * 60),
        "语言包下载",
    )
    .map_err(|error| {
        if cancel.is_cancelled() {
            error
        } else {
            "语言包未能下载或通过校验，请检查网络后重试".into()
        }
    })?;
    let mut command = node_command(&directory)?;
    command
        .arg(directory.join("node_modules/mtranserver/dist/main.js"))
        .args(["--offline", "--no-check-update", "--config-dir"])
        .arg(directory.join("config"))
        .arg("--model-dir")
        .arg(staging.path())
        .arg("--log-dir")
        .arg(staging.path().join("logs"))
        .arg("--download")
        .arg(&pair);
    crate::codex::collect(
        command,
        "",
        cancel,
        Duration::from_secs(5 * 60),
        "语言包准备",
    )
    .map_err(|error| {
        if cancel.is_cancelled() {
            error
        } else {
            "本机无法准备此语言包，请重试".into()
        }
    })?;
    if cancel.is_cancelled() {
        return Err("语言包准备已取消".into());
    }
    if !staged_pair.join("model.onnx").is_file() || !staged_pair.join("manifest.json").is_file() {
        return Err("语言包准备结果不完整".into());
    }
    let destination = models.join(pair);
    if destination.is_dir() {
        fs::rename(&destination, staging.path().join("previous")).map_err(err)?;
    }
    fs::rename(staged_pair, destination).map_err(err)
}

pub(crate) struct Engine {
    child: Child,
    url: Url,
    token: String,
    #[cfg(windows)]
    _job: std::os::windows::io::OwnedHandle,
}

impl Engine {
    pub(crate) fn endpoint(&self) -> (Url, String) {
        (self.url.clone(), self.token.clone())
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

static ENGINE: OnceLock<Mutex<Option<Engine>>> = OnceLock::new();

pub async fn start(client: &Client) -> Result<(Url, String)> {
    let mut current = ENGINE.get_or_init(|| Mutex::new(None)).lock().await;
    if let Some(engine) = current.as_mut() {
        if engine.child.try_wait().map_err(err)?.is_none() {
            return Ok(engine.endpoint());
        }
    }
    let model_dir = directory()?.join("models");
    let engine = launch(client, &model_dir, DEFAULT_TARGET).await?;
    let endpoint = engine.endpoint();
    *current = Some(engine);
    Ok(endpoint)
}

pub(crate) async fn start_language(client: &Client, root: &Path, target: &str) -> Result<Engine> {
    launch(client, &language_models(root), target).await
}

async fn launch(client: &Client, model_dir: &Path, target: &str) -> Result<Engine> {
    let directory = directory()?;
    let cli = directory.join("node_modules/mtranserver/dist/main.js");
    if !complete(&directory) {
        return Err(
            "本机翻译组件未安装。请使用 Windows 离线翻译版，或安装随附的本机翻译组件。".into(),
        );
    }
    let port = std::net::TcpListener::bind(("127.0.0.1", 0))
        .and_then(|listener| listener.local_addr())
        .map_err(err)?
        .port();
    let token = uuid::Uuid::new_v4().simple().to_string();
    let mut command = node_command(&directory)?;
    command
        .arg(cli)
        .args([
            "--host",
            "127.0.0.1",
            "--port",
            &port.to_string(),
            "--offline",
            "--no-ui",
            "--no-check-update",
        ])
        .arg("--model-dir")
        .arg(model_dir)
        .arg("--config-dir")
        .arg(directory.join("config"))
        .arg("--log-dir")
        .arg(directory.join("logs"))
        .env("MT_API_TOKEN", &token)
        .stdout(Stdio::null());
    let mut child = command.spawn().map_err(err)?;
    #[cfg(windows)]
    let job = match crate::child_job::attach(&child) {
        Ok(job) => job,
        Err(error) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(err(error));
        }
    };
    let url = Url::parse(&format!("http://127.0.0.1:{port}/translate/batch")).map_err(err)?;
    let health = url.join("/languages").map_err(err)?;
    // A fresh Windows install can spend several seconds scanning the bundled runtime.
    let startup_deadline = Instant::now() + Duration::from_secs(60);
    while Instant::now() < startup_deadline {
        if child.try_wait().map_err(err)?.is_some() {
            break;
        }
        if client
            .get(health.clone())
            .bearer_auth(&token)
            .timeout(Duration::from_millis(250))
            .send()
            .await
            .is_ok_and(|response| response.status().is_success())
        {
            // The first inference prepares the optimized ONNX model on disk.
            // Publish the server only after a single request has finished it.
            let warmup = client
                .post(url.clone())
                .bearer_auth(&token)
                .timeout(Duration::from_secs(90))
                .json(&serde_json::json!({
                    "texts": ["The local translation engine is ready."],
                    "from": "en", "to": target, "html": false,
                }))
                .send()
                .await;
            if !warmup.is_ok_and(|response| response.status().is_success()) {
                let _ = child.kill();
                let _ = child.wait();
                return Err("本机翻译模型初始化失败，请确认程序目录可写且模型文件完整。".into());
            }
            return Ok(Engine {
                child,
                url: url.clone(),
                token: token.clone(),
                #[cfg(windows)]
                _job: job,
            });
        }
        tokio::time::sleep(Duration::from_millis(125)).await;
    }
    let _ = child.kill();
    let _ = child.wait();
    Err("本机快速翻译未能启动，请检查所选语言的模型文件。".into())
}
