//! Bounded CLI adapter. Uses CLI-managed authentication, never opens auth files.
use crate::{
    child_job,
    store::{err, Result},
};
use serde::Serialize;
use serde_json::Value;
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    time::{Duration, Instant},
};
use tokio_util::sync::CancellationToken;

fn resolve(custom: &str) -> Result<PathBuf> {
    if !custom.trim().is_empty() {
        let path = PathBuf::from(custom.trim());
        if path.is_file()
            && path
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("exe"))
        {
            return path.canonicalize().map_err(err);
        }
        return Err("请选择 Codex 的原生 codex.exe 文件，不能填写命令或参数".into());
    }
    for dir in std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()) {
        let path = dir.join("codex.exe");
        if path.is_file() {
            return Ok(path);
        }
    }
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        let root = PathBuf::from(local).join("OpenAI/Codex/bin");
        let mut entries = fs::read_dir(root)
            .into_iter()
            .flatten()
            .flatten()
            .map(|e| e.path().join("codex.exe"))
            .filter(|p| p.is_file())
            .collect::<Vec<_>>();
        entries.sort_by_key(|p| p.metadata().and_then(|m| m.modified()).ok());
        if let Some(path) = entries.pop() {
            return Ok(path);
        }
    }
    Err("没有找到 Codex。请先安装并使用 ChatGPT 登录，或在高级选项选择 codex.exe。".into())
}
fn command(exe: &Path, work: &Path) -> Command {
    let mut c = Command::new(exe);
    c.current_dir(work)
        .env_remove("OPENAI_API_KEY")
        .env_remove("CODEX_API_KEY")
        .env_remove("OPENAI_BASE_URL")
        .env_remove("CODEX_THREAD_ID")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x08000000);
    }
    c
}

pub(crate) fn browser_login_command(work: &Path, custom: &str) -> Result<Command> {
    let executable = resolve(custom)?;
    if !executable
        .file_name()
        .is_some_and(|name| name.eq_ignore_ascii_case("codex.exe"))
    {
        return Err("请选择官方 codex.exe 程序".into());
    }
    let mut child = command(&executable, work);
    child.args([
        "--no-daemon",
        "login",
        "-c",
        "cli_auth_credentials_store=\"auto\"",
    ]);
    Ok(child)
}
struct Guard {
    child: Child,
    #[cfg(windows)]
    _job: std::os::windows::io::OwnedHandle,
}
impl Drop for Guard {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
pub(crate) fn collect(
    c: Command,
    input: &str,
    cancel: &CancellationToken,
    limit: Duration,
    label: &'static str,
) -> Result<Vec<String>> {
    collect_limited(c, input, cancel, limit, label, 1024 * 1024)
}
fn collect_limited(
    mut c: Command,
    input: &str,
    cancel: &CancellationToken,
    limit: Duration,
    label: &'static str,
    line_limit: u64,
) -> Result<Vec<String>> {
    if cancel.is_cancelled() {
        return Err("任务已取消".into());
    }
    let child = c
        .spawn()
        .map_err(|_| format!("无法启动 {label}，请检查程序路径"))?;
    #[cfg(windows)]
    let job = match child_job::attach(&child) {
        Ok(job) => job,
        Err(_) => {
            let mut child = child;
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("无法建立 {label} 子进程保护"));
        }
    };
    let mut guard = Guard {
        child,
        #[cfg(windows)]
        _job: job,
    };
    if let Some(mut pipe) = guard.child.stdin.take() {
        let input = input.to_owned();
        std::thread::spawn(move || {
            let _ = pipe.write_all(input.as_bytes());
        });
    }
    let pipe = guard
        .child
        .stdout
        .take()
        .ok_or(format!("无法读取 {label} 结果"))?;
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut reader = BufReader::new(pipe);
        let mut total = 0;
        loop {
            let mut line = vec![];
            let read = reader
                .by_ref()
                .take(line_limit + 1)
                .read_until(b'\n', &mut line);
            match read {
                Ok(0) => break,
                Ok(n) => {
                    total += n;
                    if n as u64 > line_limit || total > 4 * 1024 * 1024 {
                        let _ = tx.send(Err(format!("{label} 输出过大")));
                        break;
                    }
                    if tx
                        .send(String::from_utf8(line).map_err(|_| format!("{label} 返回无效编码")))
                        .is_err()
                    {
                        break;
                    }
                }
                Err(_) => {
                    let _ = tx.send(Err(format!("读取 {label} 输出失败")));
                    break;
                }
            }
        }
    });
    let started = Instant::now();
    let mut lines = vec![];
    loop {
        if cancel.is_cancelled() {
            return Err("任务已取消".into());
        }
        if started.elapsed() > limit {
            return Err(format!("{label} 请求超时，请检查网络或稍后重试"));
        }
        match rx.recv_timeout(Duration::from_millis(50)) {
            Ok(line) => lines.push(line?),
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
        }
    }
    while guard
        .child
        .try_wait()
        .map_err(|_| format!("无法检查 {label} 状态"))?
        .is_none()
    {
        if cancel.is_cancelled() {
            return Err("任务已取消".into());
        }
        if started.elapsed() > limit {
            return Err(format!("{label} 请求超时"));
        }
        std::thread::sleep(Duration::from_millis(30));
    }
    if !guard
        .child
        .wait()
        .map_err(|_| format!("{label} 退出异常"))?
        .success()
    {
        return Err(format!(
            "{label} 调用失败，请检查登录、模型权限、网络或额度"
        ));
    }
    Ok(lines)
}
#[derive(Serialize)]
pub struct Status {
    pub installed: bool,
    pub logged_in: bool,
    pub message: String,
}

fn visible_models(text: &str) -> Result<Vec<String>> {
    #[derive(serde::Deserialize)]
    struct Catalog {
        models: Vec<Entry>,
    }
    #[derive(serde::Deserialize)]
    struct Entry {
        slug: String,
        visibility: String,
        #[serde(default)]
        priority: Option<i64>,
    }
    let mut catalog: Catalog =
        serde_json::from_str(text).map_err(|_| "无法读取 Codex 型号目录，可手动填写型号")?;
    catalog
        .models
        .sort_by_key(|m| m.priority.unwrap_or(i64::MAX));
    let mut choices = Vec::new();
    for item in catalog.models {
        if item.visibility == "list"
            && !item.slug.is_empty()
            && item.slug.len() <= 180
            && !item.slug.starts_with('-')
            && item
                .slug
                .bytes()
                .all(|ch| ch.is_ascii_alphanumeric() || b".-_/:".contains(&ch))
            && !choices.contains(&item.slug)
        {
            choices.push(item.slug);
            if choices.len() == 256 {
                break;
            }
        }
    }
    if choices.is_empty() {
        return Err("Codex 没有返回可选型号，请检查登录或手动填写".into());
    }
    Ok(choices)
}

/// Use the official CLI catalog. Only model identifiers leave this adapter.
/// Do not return the raw catalog or read account files.
#[tauri::command]
pub async fn ai_codex_models(
    state: tauri::State<'_, crate::AppState>,
    path: String,
) -> Result<Vec<String>> {
    let work = state.root.join("codex-work");
    tauri::async_runtime::spawn_blocking(move || {
        fs::create_dir_all(&work).map_err(err)?;
        let executable = resolve(&path)?;
        let mut cli = command(&executable, &work);
        cli.args(["--no-daemon", "debug", "models"]);
        let lines = collect_limited(
            cli,
            "",
            &CancellationToken::new(),
            Duration::from_secs(26),
            "Codex 型号目录",
            4 * 1024 * 1024,
        )?;
        visible_models(&lines.concat())
    })
    .await
    .map_err(err)?
}

#[cfg(test)]
#[test]
fn catalog_uses_visible_ids_only() {
    let input = r#"{"models":[{"slug":"model-b","visibility":"list","priority":3},{"slug":"model-a","visibility":"list","priority":1},{"slug":"model-b","visibility":"list"},{"slug":"internal","visibility":"hide"},{"slug":"--invalid","visibility":"list"}]}"#;
    assert_eq!(visible_models(input).unwrap(), vec!["model-a", "model-b"]);
    assert!(visible_models("{}").is_err());
}

pub fn status(root: &Path, custom: &str) -> Result<Status> {
    let exe = match resolve(custom) {
        Ok(exe) => exe,
        Err(message) => {
            return Ok(Status {
                installed: false,
                logged_in: false,
                message,
            })
        }
    };
    let work = root.join("codex-work");
    fs::create_dir_all(&work).map_err(err)?;
    let mut c = command(&exe, &work);
    c.args([
        "--no-daemon",
        "login",
        "status",
        "-c",
        "cli_auth_credentials_store=\"auto\"",
    ]);
    // CLI versions write this status to stderr, so capture it using a bounded reader too.
    // A temporary stderr pipe is drained concurrently and never returned verbatim.
    c.stderr(Stdio::piped());
    let mut child = c.spawn().map_err(|_| "无法启动 Codex 登录检查")?;
    let stderr = child.stderr.take().ok_or("无法读取登录状态")?;
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut text = String::new();
        let _ = stderr.take(16384).read_to_string(&mut text);
        let logged = text.lines().any(|l| l.trim() == "Logged in using ChatGPT");
        let _ = tx.send(logged);
    });
    let start = Instant::now();
    loop {
        if let Some(code) = child.try_wait().map_err(err)? {
            let logged = rx.recv_timeout(Duration::from_secs(1)).unwrap_or(false) && code.success();
            return Ok(Status {
                installed: true,
                logged_in: logged,
                message: if logged {
                    "已检测到 ChatGPT 登录；还需测试模型请求才能确认可用"
                } else {
                    "未确认 ChatGPT 登录。请先在 Codex 中登录，或在终端运行 codex login。"
                }
                .into(),
            });
        }
        if start.elapsed() > Duration::from_secs(10) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("检查 Codex 登录超时".into());
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}
pub async fn run(
    root: PathBuf,
    custom: String,
    model: String,
    prompt: String,
    cancel: CancellationToken,
) -> Result<String> {
    tokio::task::spawn_blocking(move || {
        if cancel.is_cancelled() {
            return Err("任务已取消".into());
        }
        if !status(&root, &custom)?.logged_in {
            return Err("请先使用 ChatGPT 登录 Codex，再测试连接".into());
        }
        let exe = resolve(&custom)?;
        let work = root.join("codex-work");
        let mut c = command(&exe, &work);
        c.args([
            "--no-daemon",
            "exec",
            "--json",
            "--ephemeral",
            "--skip-git-repo-check",
            "--ignore-user-config",
            "--color",
            "never",
            "--sandbox",
            "read-only",
            "--model",
            &model,
        ]);
        for config in [
            "cli_auth_credentials_store=\"auto\"",
            "model_provider=\"openai\"",
            "forced_login_method=\"chatgpt\"",
            "project_doc_max_bytes=0",
            "web_search=\"disabled\"",
            "features.shell_tool=false",
            "features.unified_exec=false",
            "features.hooks=false",
            "features.multi_agent=false",
            "features.apps=false",
            "features.plugins=false",
            "mcp_servers={}",
            "model_reasoning_effort=\"low\"",
            "service_tier=\"default\"",
        ] {
            c.args(["-c", config]);
        }
        c.arg("-");
        let lines = collect(c, &prompt, &cancel, Duration::from_secs(120), "Codex")?;
        let mut answer = None;
        let mut completed = false;
        for line in lines {
            let event: Value = serde_json::from_str(&line).map_err(|_| "Codex 事件格式不兼容")?;
            match event["type"].as_str() {
                Some("item.completed")
                    if event["item"]["type"] == "agent_message"
                        && event["item"]["phase"] != "commentary" =>
                {
                    answer = event["item"]["text"].as_str().map(str::to_string);
                }
                Some("turn.completed") => completed = true,
                Some("turn.failed" | "error") => {
                    return Err(
                        "Codex 请求失败，请检查订阅额度、模型权限或网络；没有保存结果".into(),
                    )
                }
                Some("item.completed") if event["item"]["type"] == "agent_message" => {}
                Some("item.completed") if event["item"]["type"] != "reasoning" => {
                    return Err("Codex 返回了文本处理以外的操作，本次结果已拒绝".into())
                }
                _ => {}
            }
        }
        if !completed {
            return Err("Codex 未完整完成本次请求".into());
        }
        answer
            .filter(|s| !s.trim().is_empty())
            .ok_or("Codex 没有返回文本".into())
    })
    .await
    .map_err(|_| "Codex 任务意外中止".to_string())?
}

#[cfg(test)]
mod tests {
    #[test]
    fn cancelled_request_does_not_start_a_process() {
        let token = tokio_util::sync::CancellationToken::new();
        token.cancel();
        let error = super::collect(
            std::process::Command::new("missing-executable"),
            "test",
            &token,
            std::time::Duration::from_secs(1),
            "Codex",
        )
        .unwrap_err();
        assert!(error.contains("取消"));
    }
    #[tokio::test]
    #[ignore = "explicit live subscription probe; sends only synthetic text"]
    async fn live_chatgpt_probe() {
        let root = tempfile::tempdir().unwrap();
        assert!(super::status(root.path(), "").unwrap().logged_in);
        let prompt = r#"仅将 Hello. 翻译成中文，不要调用工具，只返回这个 JSON 格式：{"blocks":[{"id":"probe","translation":"中文译文","uncertain_terms":[]}]}。"#;
        let answer = super::run(
            root.path().to_path_buf(),
            String::new(),
            "gpt-6-luna".into(),
            prompt.into(),
            tokio_util::sync::CancellationToken::new(),
        )
        .await
        .unwrap();
        let value: serde_json::Value = serde_json::from_str(answer.trim()).unwrap();
        assert_eq!(value["blocks"][0]["id"], "probe");
        assert!(!value["blocks"][0]["translation"]
            .as_str()
            .unwrap()
            .is_empty());
    }
}
