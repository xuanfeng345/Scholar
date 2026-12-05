use crate::{discovery, store, AppState};
use reqwest::Url;
use rusqlite::OptionalExtension;
use serde::Serialize;
use std::{path::Path, time::Duration};
use tauri::{ipc::Channel, AppHandle, State};
use tauri_plugin_updater::{Update, UpdaterExt};

const AUTO_KEY: &str = "updates.auto.v1";

pub(crate) struct StagedUpdate {
    release: Update,
    verified: Option<Vec<u8>>,
}

struct ReleaseChannel {
    feed: Url,
    public_key: &'static str,
    releases_page: Url,
}

fn https_url(value: &str) -> Option<Url> {
    let url = Url::parse(value.trim()).ok()?;
    (url.scheme() == "https"
        && url.host().is_some()
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none())
    .then_some(url)
}

fn release_channel() -> Option<ReleaseChannel> {
    let public_key = option_env!("SCHOLAR_UPDATE_PUBLIC_KEY")?.trim();
    if public_key.is_empty() {
        return None;
    }
    Some(ReleaseChannel {
        feed: https_url(option_env!("SCHOLAR_UPDATE_FEED")?)?,
        public_key,
        releases_page: https_url(option_env!("SCHOLAR_UPDATE_RELEASES_PAGE")?)?,
    })
}

fn automatic(root: &Path) -> store::Result<bool> {
    let db = store::db(root)?;
    let saved: Option<String> = db
        .query_row(
            "SELECT value FROM settings WHERE key=?1",
            [AUTO_KEY],
            |row| row.get(0),
        )
        .optional()
        .map_err(store::err)?;
    Ok(saved.as_deref() != Some("off"))
}

#[derive(Serialize)]
pub(crate) struct UpdateStatus {
    version: &'static str,
    configured: bool,
    portable: bool,
    automatic: bool,
}

#[tauri::command]
pub(crate) fn update_status(state: State<AppState>) -> store::Result<UpdateStatus> {
    let configured = cfg!(windows) && release_channel().is_some();
    Ok(UpdateStatus {
        version: env!("CARGO_PKG_VERSION"),
        configured,
        portable: state.portable,
        automatic: configured && automatic(&state.root)?,
    })
}

#[tauri::command]
pub(crate) fn set_automatic_updates(state: State<AppState>, enabled: bool) -> store::Result<()> {
    store::db(&state.root)?.execute(
        "INSERT INTO settings VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        rusqlite::params![AUTO_KEY, if enabled { "on" } else { "off" }],
    ).map_err(store::err)?;
    Ok(())
}

#[derive(Serialize)]
pub(crate) struct AvailableRelease {
    version: String,
    notes: String,
    ready: bool,
}

impl StagedUpdate {
    fn public(&self) -> AvailableRelease {
        AvailableRelease {
            version: self.release.version.clone(),
            notes: self
                .release
                .body
                .as_deref()
                .unwrap_or_default()
                .chars()
                .take(1200)
                .collect(),
            ready: self.verified.is_some(),
        }
    }
}

#[tauri::command]
pub(crate) async fn check_update(
    app: AppHandle,
    state: State<'_, AppState>,
    background: bool,
) -> store::Result<Option<AvailableRelease>> {
    if !cfg!(windows) || (background && !automatic(&state.root)?) {
        return Ok(None);
    }
    let Some(channel) = release_channel() else {
        return Ok(None);
    };
    let mut staged = state.update.lock().await;
    let updater = app
        .updater_builder()
        .endpoints(vec![channel.feed])
        .map_err(store::err)?
        .pubkey(channel.public_key)
        .configure_client(|client| client.https_only(true))
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(store::err)?;
    let Some(release) = updater
        .check()
        .await
        .map_err(|_| "无法读取发布渠道，请稍后重试。")?
    else {
        *staged = None;
        return Ok(None);
    };
    if https_url(release.download_url.as_str()).is_none() {
        return Err("发布渠道给出的安装包地址无效。".into());
    }
    if let Some(previous) = staged.as_ref() {
        if previous.release.version == release.version
            && previous.release.signature == release.signature
        {
            return Ok(Some(previous.public()));
        }
    }
    let next = StagedUpdate {
        release,
        verified: None,
    };
    let result = next.public();
    *staged = Some(next);
    Ok(Some(result))
}

#[derive(Clone, Serialize)]
pub(crate) struct DownloadProgress {
    received: u64,
    total: Option<u64>,
}

#[tauri::command]
pub(crate) async fn download_update(
    state: State<'_, AppState>,
    version: String,
    progress: Channel<DownloadProgress>,
) -> store::Result<()> {
    if state.portable || !cfg!(windows) {
        return Err("便携版请从发布页下载完整版本。".into());
    }
    let mut staged = state.update.lock().await;
    let update = staged
        .as_mut()
        .filter(|value| value.release.version == version)
        .ok_or("请重新检查更新。")?;
    if update.verified.is_none() {
        let mut received = 0;
        let mut last_reported = 0;
        let bytes = update
            .release
            .download(
                |chunk, total| {
                    received += chunk as u64;
                    if last_reported == 0
                        || received - last_reported >= 512 * 1024
                        || total == Some(received)
                    {
                        last_reported = received;
                        let _ = progress.send(DownloadProgress { received, total });
                    }
                },
                || {},
            )
            .await
            .map_err(|_| "更新下载或签名校验失败，请重试。")?;
        update.verified = Some(bytes);
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn install_update(state: State<AppState>, version: String) -> store::Result<()> {
    if state.portable || !cfg!(windows) {
        return Err("便携版请从发布页下载完整版本。".into());
    }
    let staged = state
        .update
        .try_lock()
        .map_err(|_| "正在检查或下载更新。")?;
    let update = staged
        .as_ref()
        .filter(|value| value.release.version == version)
        .ok_or("请重新检查更新。")?;
    let bytes = update.verified.as_ref().ok_or("更新尚未下载并校验。")?;
    let jobs = state.jobs.lock().map_err(store::err)?;
    if !jobs.is_empty() || state.ai.has_running_jobs()? {
        return Err("请等文献和模型任务结束后再安装更新。".into());
    }
    store::backup_snapshot(&state.root, "before-update")?;
    update
        .release
        .install(bytes)
        .map_err(|_| "无法启动更新安装程序。应用和数据库快照可继续使用。".into())
}

#[tauri::command]
pub(crate) fn open_updates_page() -> store::Result<()> {
    let channel = release_channel().ok_or("此构建尚未配置正式发布渠道。")?;
    discovery::open_web_url(&channel.releases_page)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signed_update_rejects_modified_bytes_and_claimed_version() {
        const PUBLIC_KEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEQ3OUFDMDcxM0JEQUM2RDcKUldUWHh0bzdjY0NhMTk3d1d2N3Rmd3NEWFhkTERDeU1waWxSMjVNVjh3QVRtTkRyb20wMnhFRFEK";
        const SIGNATURE: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVUWHh0bzdjY0NhMTgvVWlHSHBsRVlhWTAzelh5UzMwRkV6Rzc2WWxMVXBvVGdpOFJsMWI2K01pcmVlZTF1dnFMazlRQldaNlVNY3ExK1dQZ0hXZHhyaUF4R0FhSEsvM1E0PQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk1MTQ2NjY4CWZpbGU6c2Nob2xhci10ZXN0LmJpbgl2ZXJzaW9uOjEuMi4zCjk2aWh0QkRwOTZsam8vcFRwK09XTEZOSWhDak9XNWF4K2NGTlJJd2MxdTFER1FyR0IvOU03cm9GTitieHJjR2dVcFp4VFNTaHFZc04xdmkwcDIxR0FRPT0K";
        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        context.config_mut().plugins.0.insert(
            "updater".into(),
            serde_json::json!({ "pubkey": PUBLIC_KEY, "requireSignedVersion": true }),
        );
        let app = tauri::test::mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context)
            .unwrap();
        let updater = app
            .updater_builder()
            .target("windows-x86_64")
            .endpoints(vec![Url::parse("https://example.org/latest.json").unwrap()])
            .unwrap()
            .pubkey(PUBLIC_KEY)
            .build()
            .unwrap();
        let manifest = |version: &str| {
            serde_json::json!({
                "version": version, "platforms": {
                    "windows-x86_64": { "url": "https://example.org/setup.exe", "signature": SIGNATURE }
                }
            })
        };
        let package = b"Scholar update test vector";
        let update = updater.restore_update(manifest("1.2.3")).unwrap().unwrap();
        update.verify(package).unwrap();
        assert!(update.verify(b"tampered").is_err());
        let mislabeled = updater.restore_update(manifest("1.2.4")).unwrap().unwrap();
        assert!(matches!(
            mislabeled.verify(package),
            Err(tauri_plugin_updater::Error::SignedVersionMismatch { .. })
        ));
    }

    #[test]
    fn rejects_unsafe_release_locations() {
        assert!(https_url("https://example.org/releases/latest.json").is_some());
        for url in [
            "http://example.org/",
            "https://user@example.org/",
            "file:///tmp/x",
            "https://example.org/#fragment",
        ] {
            assert!(https_url(url).is_none(), "{url}");
        }
    }

    #[test]
    fn settings_and_backup_work_in_existing_library() {
        let root = tempfile::tempdir().unwrap();
        store::initialize(root.path()).unwrap();
        assert!(automatic(root.path()).unwrap());
        store::db(root.path())
            .unwrap()
            .execute("INSERT INTO settings VALUES(?1, 'off')", [AUTO_KEY])
            .unwrap();
        assert!(!automatic(root.path()).unwrap());
        let file = store::backup_snapshot(root.path(), "before-update").unwrap();
        let backup = rusqlite::Connection::open(file).unwrap();
        let saved: String = backup
            .query_row(
                "SELECT value FROM settings WHERE key=?1",
                [AUTO_KEY],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(saved, "off");
    }
}
