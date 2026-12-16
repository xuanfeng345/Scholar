use super::{catalog::File, directory, runtime, AppState, Pack, MARKER};
use crate::store::{err, Result};
use reqwest::{
    header::{CONTENT_RANGE, RANGE},
    Client, StatusCode, Url,
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_dialog::DialogExt;
use tokio_util::sync::CancellationToken;

static ACTIVE: Mutex<Option<Progress>> = Mutex::new(None);
static LAST_ERROR: Mutex<Option<(&'static str, String)>> = Mutex::new(None);
const PAUSED: &str = "已暂停，可继续下载";
const CONNECT_ERROR: &str = "未能连接下载源，请检查网络或导入本地语言包文件";
const TRANSFER_ERROR: &str = "网络中断，已保留下载进度";
const BUSY_ERROR: &str = "下载源暂时不可用，稍后可以继续下载";

pub fn last_error() -> Option<String> {
    LAST_ERROR
        .lock()
        .ok()?
        .as_ref()
        .map(|(model, error)| format!("{model} · {error}"))
}

fn record_error(model: Pack, error: Option<&str>) {
    if let Ok(mut last) = LAST_ERROR.lock() {
        if let Some(err) = error.filter(|msg| *msg != PAUSED) {
            *last = Some((model.name(), err.to_owned()));
        } else if last.as_ref().is_some_and(|(name, _)| *name == model.name()) {
            *last = None;
        }
    }
}

#[derive(Clone, Serialize)]
pub struct Progress {
    id: &'static str,
    job: String,
    done: u64,
    total: u64,
    stage: &'static str,
}

pub fn progress() -> Option<Progress> {
    ACTIVE.lock().ok()?.clone()
}

struct Transfer<'a> {
    app: &'a AppHandle,
    cancel: CancellationToken,
    state: Progress,
    last: Instant,
}
impl Transfer<'_> {
    fn update(&mut self, stage: &'static str, done: u64) {
        let notify = stage != self.state.stage
            || self.last.elapsed() >= Duration::from_millis(170)
            || done == self.state.total;
        self.state.done = done;
        self.state.stage = stage;
        if notify {
            self.last = Instant::now();
            if let Ok(mut guard) = ACTIVE.lock() {
                *guard = Some(self.state.clone());
            }
            let _ = self.app.emit("scholar:model-progress", &self.state);
        }
    }
    fn check(&self) -> Result<()> {
        if self.cancel.is_cancelled() {
            Err(PAUSED.into())
        } else {
            Ok(())
        }
    }
}

pub fn plain(path: &Path, dir: bool) -> bool {
    let Ok(meta) = path.symlink_metadata() else {
        return false;
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    if dir {
        meta.is_dir()
    } else {
        meta.is_file()
    }
}

fn ensure_folder(path: &Path) -> Result<()> {
    if !path.try_exists().map_err(err)? {
        fs::create_dir_all(path).map_err(|_| "无法创建语言包目录，请检查可用空间和写入权限")?;
    }
    if !plain(path, true) {
        return Err("语言包目录不可为链接或重解析点".into());
    }
    Ok(())
}

fn bytes(path: &Path) -> Result<u64> {
    match path.symlink_metadata() {
        Ok(meta) if plain(path, false) => Ok(meta.len()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(0),
        _ => Err("下载暂存文件无效，请检查语言包目录".into()),
    }
}

pub fn partial(model: Pack) -> u64 {
    let Ok(path) = model.staging() else { return 0 };
    if !plain(&path, true) {
        return 0;
    }
    model
        .files()
        .iter()
        .map(|f| bytes(&path.join(f.name)).unwrap_or(0).min(f.size))
        .sum()
}

// Check both the response position and the advertised total. Never append a
// full response from a server that ignored Range to an existing prefix.
fn position(status: StatusCode, content_range: Option<&str>, have: u64, size: u64) -> Result<u64> {
    if status == StatusCode::OK {
        return Ok(0);
    }
    if status == StatusCode::PARTIAL_CONTENT
        && content_range == Some(format!("bytes {have}-{}/{size}", size - 1).as_str())
    {
        return Ok(have);
    }
    Err(format!(
        "下载源返回 HTTP {}，未追加内容。可重试或导入本地文件",
        status.as_u16()
    ))
}

fn permitted(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.host_str() == Some("firefox-settings-attachments.cdn.mozilla.net")
}

fn network() -> Result<Client> {
    Client::builder()
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() >= 6 || !permitted(attempt.url()) {
                attempt.error("unsupported model download redirect")
            } else {
                attempt.follow()
            }
        }))
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(80))
        .user_agent("Scholar-ModelManager/1")
        .build()
        .map_err(|_| "无法初始化语言包下载服务".into())
}

fn open_part(path: &Path, have: u64) -> Result<fs::File> {
    if have == 0 {
        if path.symlink_metadata().is_ok() {
            if !plain(path, false) {
                return Err("语言包暂存文件不可为链接".into());
            }
            fs::remove_file(path).map_err(err)?;
        }
        fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(path)
            .map_err(err)
    } else {
        if bytes(path)? != have {
            return Err("下载文件已变化，请重试".into());
        }
        fs::OpenOptions::new().append(true).open(path).map_err(err)
    }
}
const WRITE_ERROR: &str = "语言包文件写入失败，请检查磁盘空间和权限";

async fn download(
    client: &Client,
    model: Pack,
    f: &File,
    path: &Path,
    offset: u64,
    task: &mut Transfer<'_>,
) -> Result<()> {
    let mut have = bytes(path)?;
    if have == f.size {
        return Ok(());
    }
    if have > f.size {
        have = 0;
    }
    task.update("download", offset + have);
    let mut request = client
        .get(format!("{}{}", model.url(), f.remote))
        .header("Accept-Encoding", "identity");
    if have != 0 {
        request = request.header(RANGE, format!("bytes={have}-"));
    }
    let mut response = tokio::select! {
        _=task.cancel.cancelled()=>return Err(PAUSED.into()),
        response=request.send()=>response.map_err(|_| CONNECT_ERROR)?,
    };
    if response.status().is_server_error() || response.status() == StatusCode::REQUEST_TIMEOUT {
        return Err(BUSY_ERROR.into());
    }
    have = position(
        response.status(),
        response
            .headers()
            .get(CONTENT_RANGE)
            .and_then(|h| h.to_str().ok()),
        have,
        f.size,
    )?;
    if response
        .content_length()
        .is_some_and(|len| len != f.size - have)
    {
        return Err("下载大小与语言包版本不符".into());
    }
    let mut out = std::io::BufWriter::with_capacity(512 * 1024, open_part(path, have)?);
    loop {
        let chunk = tokio::select! {
            _=task.cancel.cancelled()=>return Err(PAUSED.into()),
            data=response.chunk()=>data.map_err(|_| TRANSFER_ERROR)?,
        };
        let Some(chunk) = chunk else { break };
        have += chunk.len() as u64;
        if have > f.size {
            return Err("语言包文件超出预期大小".into());
        }
        out.write_all(&chunk).map_err(|_| WRITE_ERROR)?;
        task.update("download", offset + have);
    }
    out.flush().map_err(|_| WRITE_ERROR)?;
    if have != f.size {
        return Err(TRANSFER_ERROR.into());
    }
    Ok(())
}

fn retry_delay(error: &str, attempt: usize) -> Option<Duration> {
    if !matches!(error, CONNECT_ERROR | TRANSFER_ERROR | BUSY_ERROR) {
        return None;
    }
    [2, 5, 12].get(attempt).copied().map(Duration::from_secs)
}

// Restart at the actual bytes on disk. Each request still checks the full
// response range and the final file still goes through the pinned digest.
async fn download_resuming(
    client: &Client,
    model: Pack,
    f: &File,
    path: &Path,
    offset: u64,
    task: &mut Transfer<'_>,
) -> Result<()> {
    let mut attempt = 0;
    loop {
        task.check()?;
        match download(client, model, f, path, offset, task).await {
            Ok(()) => return Ok(()),
            Err(message) => {
                let Some(delay) = retry_delay(&message, attempt) else {
                    return Err(message);
                };
                task.update("retry", offset + bytes(path)?.min(f.size));
                tokio::select! {
                    _ = task.cancel.cancelled() => return Err(PAUSED.into()),
                    _ = tokio::time::sleep(delay) => {}
                }
                attempt += 1;
            }
        }
    }
}

// A resumption or offline import passes through the same pinned digest check.
// Do not decompress unverified language files.
fn verify(
    f: &File,
    path: &Path,
    source: Option<PathBuf>,
    cancel: &CancellationToken,
    mut report: impl FnMut(u64),
) -> Result<()> {
    let input = source.as_deref().unwrap_or(path);
    if bytes(input)? != f.size {
        return Err(format!("{} 大小不符，请选择指定版本", f.name));
    }
    let mut reader = fs::File::open(input).map_err(err)?;
    let mut writer = if source.is_some() {
        if input.canonicalize().ok() == path.canonicalize().ok() {
            return Err("请选择下载目录外的原始文件".into());
        }
        Some(open_part(path, 0)?)
    } else {
        None
    };
    let mut buf = vec![0u8; 1024 * 1024];
    let mut hash = Sha256::new();
    let mut count = 0;
    loop {
        if cancel.is_cancelled() {
            return Err(PAUSED.into());
        }
        let n = reader.read(&mut buf).map_err(err)?;
        if n == 0 {
            break;
        }
        count += n as u64;
        if count > f.size {
            return Err("校验期间文件发生变化".into());
        }
        hash.update(&buf[..n]);
        if let Some(out) = &mut writer {
            out.write_all(&buf[..n]).map_err(|_| WRITE_ERROR)?;
        }
        report(count);
    }
    if let Some(out) = writer {
        out.sync_all().map_err(|_| WRITE_ERROR)?;
    }
    drop(reader);
    if count != f.size || format!("{:x}", hash.finalize()) != f.sha256 {
        let _ = fs::remove_file(path);
        return Err(format!(
            "{} 的 SHA-256 校验不匹配，未启用。请重试或更换文件",
            f.name
        ));
    }
    Ok(())
}

async fn picker(app: &AppHandle) -> Result<Option<PathBuf>> {
    let (send, recv) = tokio::sync::oneshot::channel();
    let cb = move |path| {
        let _ = send.send(path);
    };
    app.dialog().file().pick_folder(cb);
    recv.await
        .map_err(err)?
        .map(|p| p.into_path().map_err(err))
        .transpose()
}

async fn install(model: Pack, source: Option<PathBuf>, task: &mut Transfer<'_>) -> Result<()> {
    let path = model.path()?;
    if model.ready() {
        return Ok(());
    }
    if !model.runtime() {
        return Err("请先安装新版 Scholar 轻量翻译组件".into());
    }
    if path.try_exists().map_err(err)? {
        return Err("已有同名目录或文件不完整，请先移除语言包后重试".into());
    }
    let staging = model.staging()?;
    ensure_folder(directory()?)?;
    ensure_folder(&staging)?;
    let client = if source.is_none() {
        Some(network()?)
    } else {
        None
    };
    let mut offset = 0;
    for file in model.files() {
        task.check()?;
        let target = staging.join(file.name);
        if let Some(client) = client.as_ref() {
            download_resuming(client, model, file, &target, offset, task).await?;
        }
        let input = source.as_ref().map(|path| path.join(file.name));
        let phase = if input.is_some() { "import" } else { "verify" };
        task.update(phase, offset);
        let cancel = task.cancel.clone();
        let app = task.app.clone();
        let state = task.state.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let mut worker = Transfer {
                app: &app,
                cancel: cancel.clone(),
                state,
                last: Instant::now(),
            };
            verify(file, &target, input, &cancel, |done| {
                worker.update(phase, offset + done)
            })
        })
        .await
        .map_err(err)??;
        offset += file.size;
    }
    task.check()?;
    task.update("prepare", offset);
    let tmp = tempfile::tempdir_in(directory()?).map_err(err)?;
    let ready = tmp.path().join("model");
    {
        let staged = staging.clone();
        let destination = ready.clone();
        let cancel = task.cancel.clone();
        tauri::async_runtime::spawn_blocking(move || {
            crate::mtran_runtime::unpack(model.0, &staged, &destination, &cancel)
        })
        .await
        .map_err(err)??;
    }
    task.check()?;
    fs::write(ready.join(MARKER), model.id()).map_err(err)?;
    fs::rename(&ready, &path).map_err(|_| "语言包目录无法写入，请检查文件占用与权限")?;
    {
        for f in model.files() {
            let _ = fs::remove_file(staging.join(f.name));
        }
    }
    let _ = fs::remove_dir(staging);
    Ok(())
}

#[tauri::command]
pub async fn install_local_model(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    job: String,
    import_file: bool,
) -> Result<bool> {
    let model = Pack::from_id(&id)?;
    if model.available(&state.root) {
        return Ok(true);
    }
    let source = if import_file {
        let Some(path) = picker(&app).await? else {
            return Ok(false);
        };
        Some(path)
    } else {
        None
    };
    let cancel = state.ai.start(&job, "", Some("local-model-install"))?;
    let result = transfer(&app, model, source, &job, cancel).await;
    state.ai.finish(&job)?;
    result.map(|_| true)
}

pub(crate) async fn transfer(
    app: &AppHandle,
    model: Pack,
    source: Option<PathBuf>,
    job: &str,
    cancel: CancellationToken,
) -> Result<()> {
    let mut task = Transfer {
        app,
        cancel,
        state: Progress {
            id: model.id(),
            job: job.to_string(),
            done: 0,
            total: model.bytes(),
            stage: "",
        },
        last: Instant::now(),
    };
    {
        let mut guard = ACTIVE.lock().map_err(err)?;
        if guard.is_some() {
            return Err("已有语言包正在安装，请稍后再试".into());
        }
        *guard = Some(task.state.clone());
    }
    record_error(model, None);
    task.update("start", partial(model));
    let result = install(model, source, &mut task).await;
    record_error(model, result.as_ref().err().map(String::as_str));
    if let Ok(mut guard) = ACTIVE.lock() {
        *guard = None;
    }
    let _ = app.emit(
        "scholar:model-finished",
        serde_json::json!({"id":model.id(),"error":result.as_ref().err()}),
    );
    result
}

fn known_model_file(model: Pack, name: &str) -> bool {
    if matches!(name, "model.onnx" | "manifest.json")
        || model
            .files()
            .iter()
            .any(|file| file.name.trim_end_matches(".zst") == name)
    {
        return true;
    }
    // MTranServer creates two derived files on the first translation.
    name.strip_prefix("native-ssru-v3-")
        .and_then(|name| {
            name.strip_suffix(".onnx")
                .or_else(|| name.strip_suffix(".onnx.json"))
        })
        .is_some_and(|hash| hash.len() == 64 && hash.bytes().all(|byte| byte.is_ascii_hexdigit()))
}

// Measure just the files belonging to this language, including conversion
// caches created on first use. Do not walk an arbitrary directory tree.
pub(super) fn installed_bytes(model: Pack, root: &Path) -> Option<u64> {
    let pair = root.join(format!("en_{}", model.0));
    if !plain(root, true) || !plain(&pair, true) {
        return None;
    }
    let mut size = 0u64;
    for entry in fs::read_dir(pair).ok()? {
        let file = entry.ok()?;
        if file
            .file_name()
            .to_str()
            .is_some_and(|name| known_model_file(model, name))
        {
            size = size.checked_add(bytes(&file.path()).ok()?)?;
        }
    }
    Some(size)
}

// Remove files only from a Scholar-created package. Never follow links or
// recursively remove the library, an imported directory, or old bundled weights.
fn remove_files(model: Pack, path: &Path, partial: bool) -> Result<()> {
    if !path.try_exists().map_err(err)? {
        return Ok(());
    }
    if !plain(path, true) {
        return Err("语言包目录异常，未移除文件".into());
    }
    if !partial
        && (!plain(&path.join(MARKER), false)
            || fs::read_to_string(path.join(MARKER)).map_err(err)? != model.id())
    {
        return Err("目录不属于 Scholar 下载的语言包，未移除文件".into());
    }
    let mut files = Vec::new();
    let pair = format!("en_{}", model.0);
    for entry in fs::read_dir(path).map_err(err)? {
        let entry = entry.map_err(err)?;
        let filename = entry.file_name();
        let name = filename.to_str().ok_or("语言包目录中有额外文件")?;
        let file = entry.path();
        if !partial && name == MARKER {
            continue;
        }
        if !partial && name == pair && plain(&file, true) {
            for item in fs::read_dir(&file).map_err(err)? {
                let item = item.map_err(err)?;
                let valid = item
                    .file_name()
                    .to_str()
                    .is_some_and(|name| known_model_file(model, name));
                if !valid || !plain(&item.path(), false) {
                    return Err("语言包目录包含额外内容，未移除".into());
                }
                files.push(item.path());
            }
        } else if model.files().iter().any(|f| f.name == name) && plain(&file, false) {
            files.push(file);
        } else {
            return Err("语言包目录中存在其他文件，已停止移除".into());
        }
    }
    for file in files {
        fs::remove_file(file).map_err(|_| "文件仍被占用，请稍后重试")?;
    }
    if !partial {
        if path.join(&pair).is_dir() {
            fs::remove_dir(path.join(&pair)).map_err(err)?;
        }
        fs::remove_file(path.join(MARKER)).map_err(err)?;
    }
    fs::remove_dir(path).map_err(err)
}

#[tauri::command]
pub async fn remove_local_model(state: State<'_, AppState>, id: String) -> Result<()> {
    let model = Pack::from_id(&id)?;
    if state.ai.has_running_jobs()? {
        return Err("请先等待当前语言包任务结束".into());
    }
    let mut pool = runtime::pool().lock().await;
    if runtime::busy(&pool, model) {
        return Err("该语言包仍在使用，请稍后重试".into());
    }
    pool.remove(&model);
    remove_files(model, &model.staging()?, true)?;
    remove_files(model, &model.path()?, false)?;
    record_error(model, None);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn resume_checks_range() {
        assert_eq!(position(StatusCode::OK, None, 64, 128).unwrap(), 0);
        assert_eq!(
            position(
                StatusCode::PARTIAL_CONTENT,
                Some("bytes 64-127/128"),
                64,
                128
            )
            .unwrap(),
            64
        );
        for range in [None, Some("bytes 0-127/128"), Some("bytes 64-128/129")] {
            assert!(position(StatusCode::PARTIAL_CONTENT, range, 64, 128).is_err());
        }
    }
    #[test]
    fn only_retry_transient_failures() {
        for err in [CONNECT_ERROR, TRANSFER_ERROR, BUSY_ERROR] {
            assert!(retry_delay(err, 2).is_some());
            assert_eq!(retry_delay(err, 3), None);
        }
        for err in [PAUSED, WRITE_ERROR, "invalid range", "wrong SHA-256"] {
            assert_eq!(retry_delay(err, 0), None);
        }
    }
    #[test]
    fn redirects_stay_on_a_model_host() {
        for url in ["https://firefox-settings-attachments.cdn.mozilla.net/file.zst"] {
            assert!(permitted(&url.parse().unwrap()))
        }
        for url in [
            "https://firefox-settings-attachments.cdn.mozilla.net.example.com/file",
            "http://firefox-settings-attachments.cdn.mozilla.net/file",
            "https://user@firefox-settings-attachments.cdn.mozilla.net/",
            "https://127.0.0.1",
        ] {
            assert!(!permitted(&url.parse().unwrap()))
        }
    }
    #[test]
    fn wrong_hash_fails_closed_without_removing_the_source() {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("input");
        let path = temp.path().join("copy");
        fs::write(&source, b"abc").unwrap();
        let mut f = File {
            name: "copy",
            remote: "unused",
            size: 3,
            sha256: "invalid",
        };
        let cancel = CancellationToken::new();
        assert!(verify(&f, &path, Some(source.clone()), &cancel, |_| {}).is_err());
        assert!(source.is_file() && !path.exists());
        f.sha256 = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        let mut done = 0;
        assert!(
            verify(&f, &path, Some(source.clone()), &cancel, |count| done =
                count)
            .is_ok()
        );
        assert_eq!(done, 3);
        assert!(remove_files(super::super::DEFAULT, temp.path(), false).is_err());
        assert!(source.is_file() && path.is_file());
    }

    #[test]
    fn uninstall_preserves_unrecognized_files_even_with_model_extensions() {
        let model = super::super::DEFAULT;
        let dir = tempfile::tempdir().unwrap();
        let pair = dir.path().join(format!("en_{}", model.0));
        fs::create_dir(&pair).unwrap();
        fs::write(dir.path().join(MARKER), model.id()).unwrap();
        fs::write(pair.join("my-notes.json"), "user data").unwrap();
        fs::write(pair.join("model.onnx"), "runtime").unwrap();
        assert_eq!(installed_bytes(model, dir.path()), Some(7));
        assert!(remove_files(model, dir.path(), false).is_err());
        assert!(pair.join("my-notes.json").is_file() && pair.join("model.onnx").is_file());
        assert!(known_model_file(
            model,
            &format!("native-ssru-v3-{}.onnx.json", "a".repeat(64))
        ));
        assert!(!known_model_file(model, "native-ssru-v3-mine.onnx"));
    }
}
