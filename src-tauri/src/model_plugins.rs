//! First-party text adapters for the optional model runtimes.
use crate::{
    ai::Provider,
    codex::collect,
    store::{err, Result},
    AppState,
};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::Duration,
};
use tauri::State;
use tokio_util::sync::CancellationToken;

const DSH_SCRIPT: &str = include_str!("../../sidecars/model-plugins/dsh.mjs");
const ANTIGRAVITY_SCRIPT: &str = include_str!("../../sidecars/model-plugins/antigravity.py");
const DSH_RELEASE: &str = "0.1.5-rc.2";

pub(crate) fn endpoint(transport: &str) -> Option<&'static str> {
    match transport {
        "dsh" => Some("https://api.deepseek.com/chat/completions"),
        "claude_code" => Some("claude-code://local"),
        "antigravity" => Some("https://generativelanguage.googleapis.com"),
        "pi_anthropic" => Some("https://api.anthropic.com/v1/messages"),
        "pi_openrouter" => Some("https://openrouter.ai/api/v1/chat/completions"),
        _ => None,
    }
}

fn executable(path: PathBuf, names: &[&str]) -> Option<PathBuf> {
    (path.is_absolute()
        && path.is_file()
        && path
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| {
                names
                    .iter()
                    .any(|allowed| name.eq_ignore_ascii_case(allowed))
            }))
    .then(|| path.canonicalize().ok())
    .flatten()
}

fn pick_executable(custom: &str, names: &[&str], fallback: Option<PathBuf>) -> Option<PathBuf> {
    if !custom.trim().is_empty() {
        return executable(PathBuf::from(custom.trim()), names);
    }
    std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
        .flat_map(|dir| names.iter().map(move |name| dir.join(name)))
        .chain(fallback)
        .find_map(|path| executable(path, names))
}

fn dsh_runtime(selected: &str) -> Result<(PathBuf, PathBuf)> {
    let candidates = if selected.trim().is_empty() {
        ["LOCALAPPDATA", "ProgramFiles", "ProgramFiles(x86)"]
            .iter()
            .filter_map(|key| std::env::var_os(key))
            .flat_map(|home| {
                let home = PathBuf::from(home);
                [home.join("Programs/DSH Desktop"), home.join("DSH Desktop")]
            })
            .collect()
    } else {
        vec![PathBuf::from(selected.trim())]
    };
    for directory in candidates.into_iter().filter(|path| path.is_absolute()) {
        let dependencies = directory.join("resources/app/node_modules");
        let package = dependencies.join("@deepseek-ai/dsh-llm-deepseek");
        let manifest = package.join("package.json");
        if !manifest.is_file() {
            continue;
        }
        let metadata = fs::metadata(&manifest).map_err(err)?;
        if metadata.len() > 64 * 1024 {
            return Err("DSH 组件清单不兼容。".into());
        }
        let info: Value = serde_json::from_slice(&fs::read(manifest).map_err(err)?).map_err(err)?;
        if info["name"] != "@deepseek-ai/dsh-llm-deepseek" || info["version"] != DSH_RELEASE {
            return Err(format!(
                "此预览仅验证过含 DSH 模型组件 {DSH_RELEASE} 的 Windows 桌面版本。"
            ));
        }
        let module = package.join("lib/index.js");
        if let Some(node) = executable(dependencies.join("node/bin/node.exe"), &["node.exe"]) {
            if module.is_file() {
                return Ok((node, module.canonicalize().map_err(err)?));
            }
        }
        return Err("DSH 桌面版的模型组件或内置 Node 运行时不完整。".into());
    }
    Err("未找到 DSH。请选择本机包含 resources 文件夹的 DSH Desktop 安装目录。".into())
}

fn claude_runtime(path: &str) -> Result<PathBuf> {
    let fallback = std::env::var_os("USERPROFILE")
        .map(|home| PathBuf::from(home).join(".local/bin/claude.exe"));
    pick_executable(path, &["claude.exe"], fallback)
        .ok_or_else(|| "请先安装 Claude Code，或选择官方 claude.exe。".into())
}

fn python_runtime(path: &str) -> Result<PathBuf> {
    pick_executable(path, &["python.exe", "python3.exe"], None)
        .ok_or_else(|| "请选择安装了 google-antigravity 的 Python 环境中的 python.exe。".into())
}

fn pi_command(work: &Path) -> Result<Command> {
    let executable_path = std::env::current_exe().map_err(err)?;
    let directory = executable_path.parent().ok_or("找不到 Scholar 程序目录")?;
    let worker = directory.join("pi-engine/worker.mjs");
    let node = executable(directory.join("translation-engine/node.exe"), &["node.exe"])
        .ok_or("找不到 Scholar 内置的 Node 运行时，请使用包含翻译组件的安装包。")?;
    if !worker.is_file() {
        return Err("当前安装缺少 Pi 组件，请更新 Scholar。".into());
    }
    let mut child = command(&node, work, false);
    child.arg(worker);
    Ok(child)
}

fn command(exe: &Path, work: &Path, preserve_login: bool) -> Command {
    let mut command = Command::new(exe);
    if !preserve_login {
        command.env_clear();
        for variable in [
            "SystemRoot",
            "WINDIR",
            "PATH",
            "PATHEXT",
            "COMSPEC",
            "TEMP",
            "TMP",
        ] {
            if let Some(value) = std::env::var_os(variable) {
                command.env(variable, value);
            }
        }
        command
            .env("USERPROFILE", work)
            .env("HOME", work)
            .env("APPDATA", work)
            .env("LOCALAPPDATA", work);
    } else {
        for (key, _) in std::env::vars_os() {
            let key_text = key.to_string_lossy().to_ascii_uppercase();
            if [
                "ANTHROPIC_",
                "CLAUDE_",
                "CLAUDECODE",
                "NODE_OPTIONS",
                "NODE_PATH",
            ]
            .iter()
            .any(|prefix| key_text.starts_with(prefix))
            {
                command.env_remove(key);
            }
        }
    }
    command
        .current_dir(work)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    command
}

struct WorkArea(PathBuf);
impl WorkArea {
    fn new(root: &Path) -> Result<Self> {
        let path = root
            .join("staging")
            .join(format!("model-plugin-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&path).map_err(err)?;
        Ok(Self(path))
    }
}
impl Drop for WorkArea {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn envelope(lines: Vec<String>) -> Result<Value> {
    serde_json::from_str(&lines.concat()).map_err(|_| "插件返回格式不兼容".into())
}

fn auth_exit_code(mut command: Command, limit: Duration) -> Result<Option<i32>> {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let mut child = command.spawn().map_err(|_| "无法启动官方登录程序")?;
    let deadline = std::time::Instant::now() + limit;
    loop {
        match child.try_wait() {
            Ok(Some(result)) => return Ok(result.code()),
            Ok(None) if std::time::Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(150));
            }
            result => {
                let _ = child.kill();
                let _ = child.wait();
                return match result {
                    Err(_) => Err("无法查询官方登录程序的状态".into()),
                    _ => Err("等待官方登录程序超时，可重试".into()),
                };
            }
        }
    }
}

#[tauri::command]
pub(crate) async fn ai_browser_login(
    state: State<'_, AppState>,
    transport: String,
    path: String,
) -> Result<String> {
    static LOGIN: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let root = state.root.clone();
    tokio::task::spawn_blocking(move || {
        let _session = LOGIN.try_lock().map_err(|_| "已有浏览器登录正在进行")?;
        let work = WorkArea::new(&root)?;
        let login = match transport.as_str() {
            "codex" => crate::codex::browser_login_command(&work.0, &path)?,
            "claude_code" => {
                let mut cli = command(&claude_runtime(&path)?, &work.0, true);
                cli.args(["auth", "login"]);
                cli
            }
            _ => return Err("此接入方式没有浏览器登录入口".into()),
        };
        match auth_exit_code(login, Duration::from_secs(240))? {
            Some(0) => Ok("官方登录程序已完成。保存配置后可测试模型连接。".into()),
            _ => Err("登录未完成。可重试，或在官方 CLI 中完成登录后检测。".into()),
        }
    })
    .await
    .map_err(|_| "登录任务意外结束".to_string())?
}

#[tauri::command]
pub(crate) async fn ai_plugin_status(
    state: State<'_, AppState>,
    transport: String,
    path: String,
) -> Result<String> {
    let root = state.root.clone();
    tokio::task::spawn_blocking(move || match transport.as_str() {
        "pi_anthropic" | "pi_openrouter" => {
            let work = WorkArea::new(&root)?;
            let mut child = pi_command(&work.0)?;
            child.arg("--probe");
            let result = envelope(collect(
                child,
                "",
                &CancellationToken::new(),
                Duration::from_secs(12),
                "Pi",
            )?)?;
            if result["answer"] == "ready" {
                Ok("Pi 组件可用。保存配置后可以测试模型连接。".into())
            } else {
                Err("无法加载 Pi 组件，请使用新版 Scholar 安装包。".into())
            }
        }
        "dsh" => {
            let work = WorkArea::new(&root)?;
            let (node, module) = dsh_runtime(&path)?;
            let mut child = command(&node, &work.0, false);
            child
                .args(["--input-type=module", "-e", DSH_SCRIPT])
                .arg(module)
                .arg("--probe");
            let result = envelope(collect(
                child,
                "",
                &CancellationToken::new(),
                Duration::from_secs(12),
                "DSH",
            )?)?;
            if result["answer"] != "ready" {
                return Err("该安装的 DSH 模型组件无法加载。".into());
            }
            Ok(format!(
                "已找到可用的 DSH 模型组件 {DSH_RELEASE}。模型服务需另行测试。"
            ))
        }
        "claude_code" => {
            let work = WorkArea::new(&root)?;
            let mut child = command(&claude_runtime(&path)?, &work.0, true);
            child.args(["auth", "status"]);
            match auth_exit_code(child, Duration::from_secs(10))? {
                Some(0) => Ok("已检测到 Claude Code 登录；可测试模型连接。".into()),
                Some(1) => Ok("未检测到 Claude Code 登录；可在浏览器中授权。".into()),
                _ => Err("Claude Code 登录状态无法确认，请检查 CLI 版本。".into()),
            }
        }
        "antigravity" => {
            let work = WorkArea::new(&root)?;
            let mut child = command(&python_runtime(&path)?, &work.0, false);
            child.args(["-I", "-c", ANTIGRAVITY_SCRIPT, "--probe"]);
            let result = envelope(collect(
                child,
                "",
                &CancellationToken::new(),
                Duration::from_secs(12),
                "Antigravity",
            )?)?;
            if result["answer"] == "ready" {
                Ok("已找到 Antigravity SDK。模型服务需另行测试。".into())
            } else {
                Err("该 Python 环境无法加载 Antigravity SDK。".into())
            }
        }
        _ => Err("找不到该插件".into()),
    })
    .await
    .map_err(|_| "插件检测意外中止".to_string())?
}

pub(crate) async fn complete(
    root: PathBuf,
    provider: Provider,
    key: Option<String>,
    messages: Vec<Value>,
    cancel: CancellationToken,
) -> Result<String> {
    tokio::task::spawn_blocking(move || {
        if cancel.is_cancelled() {
            return Err("任务已取消".into());
        }
        let work = WorkArea::new(&root)?;
        let (child, input, label) = match provider.transport.as_str() {
            "pi_anthropic" | "pi_openrouter" => {
                let input = json!({
                    "service": provider.transport,
                    "model": provider.model,
                    "key": key.as_deref().ok_or("请填写对应服务商的 API 密钥")?,
                    "messages": messages,
                });
                (pi_command(&work.0)?, input.to_string(), "Pi")
            }
            "dsh" => {
                let (node, module) = dsh_runtime(&provider.runtime_path)?;
                let mut child = command(&node, &work.0, false);
                child.args(["--input-type=module", "-e", DSH_SCRIPT]).arg(module);
                let input = json!({ "base":"https://api.deepseek.com", "key":key.as_deref().ok_or("请填写 DeepSeek API 密钥")?,
                    "model":provider.model, "messages":messages, "maxTokens":provider.max_output_tokens.unwrap_or(16384),
                    "temperature":provider.temperature });
                (child, input.to_string(), "DSH")
            }
            "antigravity" => {
                let mut child = command(&python_runtime(&provider.runtime_path)?, &work.0, false);
                child.args(["-I", "-c", ANTIGRAVITY_SCRIPT]);
                let input = json!({ "key":key.as_deref().ok_or("请填写 Gemini API 密钥")?,
                    "model":provider.model, "messages":messages });
                (child, input.to_string(), "Antigravity")
            }
            "claude_code" => {
                let mut child = command(&claude_runtime(&provider.runtime_path)?, &work.0, true);
                child.args(["--print", "--safe-mode", "--tools", "", "--disallowedTools", "*",
                    "--strict-mcp-config", "--mcp-config", r#"{"mcpServers":{}}"#,
                    "--no-chrome", "--permission-prompts", "none", "--max-turns", "1",
                    "--no-session-persistence", "--output-format", "json", "--model", &provider.model]);
                let input = messages.iter().filter_map(|message| message["content"].as_str())
                    .collect::<Vec<_>>().join("\n\n");
                (child, input, "Claude Code")
            }
            _ => return Err("模型插件无效".into()),
        };
        if input.len() > 1024 * 1024 {
            return Err("模型插件请求超过 1 MiB".into());
        }
        let response = envelope(collect(child, &input, &cancel, Duration::from_secs(120), label)?)?;
        if cancel.is_cancelled() {
            return Err("任务已取消".into());
        }
        let content = if provider.transport == "claude_code" {
            let valid = response["type"] == "result" && response["subtype"] == "success"
                && response["is_error"] == false;
            valid.then(|| response["result"].as_str()).flatten()
        } else {
            if let Some(error) = response["error"].as_str() {
                return Err(match error {
                    "auth" => format!("{label} 认证失败，请检查密钥或权限。"),
                    "rate" => format!("{label} 限流或余额不足，请稍后重试。"),
                    "runtime" => format!("{label} 运行时缺失，请检查插件配置。"),
                    "model" => "Pi 的当前模型目录中没有此型号，请检查型号或选择内置选项。".into(),
                    _ => format!("{label} 未返回完整文本，请检查模型、插件版本或网络。"),
                });
            }
            response["answer"].as_str()
        };
        content.filter(|value| !value.trim().is_empty() && value.len() <= 512 * 1024)
            .map(str::to_owned).ok_or_else(|| format!("{label} 未返回完整文本。"))
    }).await.map_err(|_| "模型插件任务意外中止".to_string())?
}
