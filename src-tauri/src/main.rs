#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod ai;
mod anchors;
mod child_job;
mod codex;
mod credentials;
mod deepseek_tools;
mod discovery;
mod documents;
mod import_metadata;
mod library_location;
mod local_models;
mod model_plugins;
mod mtran_runtime;
mod pdf_artifact;
mod questions;
mod store;
mod trash;
mod updates;
mod window_layout;
mod zotero;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use store::{err, Result};
use tauri::{Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;
struct AppState {
    root: PathBuf,
    library_config: Option<PathBuf>,
    portable: bool,
    update: tokio::sync::Mutex<Option<updates::StagedUpdate>>,
    jobs: Mutex<HashMap<String, Arc<AtomicBool>>>,
    ai: ai::ModelRouter,
    _lock: fs::File,
}
#[derive(Clone, Serialize)]
struct Job {
    id: String,
    stage: String,
    done: u64,
    total: Option<u64>,
    state: String,
    error: Option<String>,
}
fn progress(
    app: &tauri::AppHandle,
    id: &str,
    stage: &str,
    done: u64,
    total: Option<u64>,
    state: &str,
    error: Option<String>,
) {
    let _ = app.emit(
        "scholar:job",
        Job {
            id: id.into(),
            stage: stage.into(),
            done,
            total,
            state: state.into(),
            error,
        },
    );
}
#[tauri::command]
async fn bootstrap(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    progress: Option<tauri::ipc::JavaScriptChannelId>,
) -> Result<Value> {
    let progress = progress.map(|id| id.channel_on::<_, u8>(webview));
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let _jobs = state.jobs.lock().map_err(err)?;
        let report = |completed| {
            if let Some(channel) = &progress {
                let _ = channel.send(completed);
            }
        };
        store::initialize(&state.root)?;
        report(1);
        let cleanup_warning = trash::recover(&state.root).err();
        report(2);
        use rusqlite::OptionalExtension;
        let db = store::db(&state.root)?;
        let theme: Option<String> = db
            .query_row("SELECT value FROM settings WHERE key='theme'", [], |row| {
                row.get(0)
            })
            .optional()
            .map_err(err)?;
        let parser_available = parser_command().is_ok();
        report(3);
        let papers = store::papers(&state.root)?;
        let onboarding: Option<String> = db
            .query_row(
                "SELECT value FROM settings WHERE key='onboarding.v1'",
                [],
                |row| row.get(0),
            )
            .optional()
            .map_err(err)?;
        let needs_setup = match onboarding.as_deref() {
            Some("pending" | "library_selected") => true,
            Some(_) => false,
            None => {
                let configured: bool = db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM settings WHERE key IN ('theme', 'ai.providers'))",
                    [], |row| row.get(0),
                ).map_err(err)?;
                let initial = if papers.is_empty() && !configured {
                    "pending"
                } else {
                    "complete"
                };
                db.execute(
                    "INSERT OR IGNORE INTO settings VALUES('onboarding.v1', ?1)",
                    [initial],
                )
                .map_err(err)?;
                initial == "pending"
            }
        };
        report(4);
        Ok(json!({
            "papers": papers, "theme": theme.unwrap_or_else(|| "light".into()),
            "library": state.root.to_string_lossy(), "parser_available": parser_available,
            "cleanup_warning": cleanup_warning,
            "needs_setup": needs_setup,
            "setup_step": if onboarding.as_deref() == Some("library_selected") { 3 } else { 0 },
            "can_choose_library": state.library_config.is_some(),
        }))
    })
    .await
    .map_err(err)?
}
#[tauri::command]
fn finish_first_run(state: State<AppState>, theme: String) -> Result<()> {
    if !["light", "dark", "system"].contains(&theme.as_str()) {
        return Err("不支持的主题".into());
    }
    let mut db = store::db(&state.root)?;
    let transaction = db.transaction().map_err(err)?;
    transaction.execute(
        "INSERT INTO settings VALUES('theme', ?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        [theme],
    ).map_err(err)?;
    transaction.execute(
        "INSERT INTO settings VALUES('onboarding.v1', 'complete') ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        [],
    ).map_err(err)?;
    transaction.commit().map_err(err)
}

#[tauri::command]
async fn choose_first_run_library(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    theme: String,
) -> Result<bool> {
    if !["light", "dark", "system"].contains(&theme.as_str()) {
        return Err("不支持的主题".into());
    }
    let config = state
        .library_config
        .clone()
        .ok_or("当前启动方式使用固定文献库")?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("选择文献库文件夹")
        .set_directory(&state.root)
        .pick_folder(move |folder| {
            let _ = tx.send(folder);
        });
    let Some(folder) = rx.await.map_err(err)? else {
        return Ok(false);
    };
    let selected = folder
        .into_path()
        .map_err(err)?
        .canonicalize()
        .map_err(err)?;
    if selected == state.root.canonicalize().map_err(err)? {
        return Ok(false);
    }
    let executable = std::env::current_exe().map_err(err)?;
    let program = executable
        .parent()
        .ok_or("无法定位安装目录")?
        .canonicalize()
        .map_err(err)?;
    if (selected.starts_with(&program) && !selected.starts_with(program.join("Library")))
        || !selected.is_dir()
    {
        return Err("请选择程序目录的 Library 文件夹，或选择程序目录之外的位置".into());
    }
    let check = tauri::async_runtime::spawn_blocking(move || {
        let lock = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(selected.join(".scholar.lock"))
            .map_err(err)?;
        fs2::FileExt::try_lock_exclusive(&lock)
            .map_err(|_| "此文献库已被另一个 Scholar 进程打开")?;
        let existing = selected.join("scholar.sqlite").is_file();
        store::initialize(&selected)?;
        if !existing {
            let mut connection = store::db(&selected)?;
            let tx = connection.transaction().map_err(err)?;
            tx.execute("INSERT INTO settings VALUES('theme', ?1)", [theme])
                .map_err(err)?;
            tx.execute(
                "INSERT INTO settings VALUES('onboarding.v1', 'library_selected')",
                [],
            )
            .map_err(err)?;
            tx.commit().map_err(err)?;
        }
        library_location::save(&config, &selected)
    })
    .await
    .map_err(err)?;
    check?;
    app.request_restart();
    Ok(true)
}
#[tauri::command]
fn open_library_folder(state: State<AppState>) -> Result<()> {
    if !state.root.is_dir() {
        return Err("文献库文件夹当前无法访问".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let explorer = std::env::var_os("WINDIR")
            .map(PathBuf::from)
            .ok_or("无法定位文件资源管理器")?
            .join("explorer.exe");
        let mut folder = state.root.clone();
        if let Some(path) = folder.to_str() {
            if let Some(share) = path.strip_prefix(r"\\?\UNC\") {
                folder = PathBuf::from(format!(r"\\{share}"));
            } else if let Some(path) = path
                .strip_prefix(r"\\?\")
                .filter(|path| path.as_bytes().get(1) == Some(&b':'))
            {
                folder = PathBuf::from(path);
            }
        }
        std::process::Command::new(explorer)
            .arg(folder)
            .creation_flags(0x08000000)
            .spawn()
            .map_err(|_| "无法打开文献库文件夹")?;
        Ok(())
    }
    #[cfg(not(windows))]
    Err("此预览目前支持在 Windows 打开文献库文件夹".into())
}
#[tauri::command]
fn list_papers(state: State<AppState>) -> Result<Vec<store::Paper>> {
    store::papers(&state.root)
}
#[tauri::command]
fn purge_papers(state: State<AppState>, ids: Vec<String>) -> Result<trash::Purged> {
    let jobs = state.jobs.lock().map_err(err)?;
    if ids.iter().any(|id| jobs.contains_key(id)) {
        return Err("选中的文献仍在解析，请在任务中停止解析后再删除".into());
    }
    if state.ai.busy(&ids)? {
        return Err("选中的文献有模型任务，请先取消后再删除".into());
    }
    trash::purge(&state.root, &ids)
}
fn import_paths(root: PathBuf, app: tauri::AppHandle, paths: Vec<PathBuf>) -> Result<Value> {
    let mut imported = vec![];
    let mut pending = vec![];
    let mut failures = vec![];
    for path in paths {
        let id = uuid::Uuid::new_v4().to_string();
        let name = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        match store::import_with_metadata(&root, &path, |done, total| {
            progress(
                &app,
                &id,
                &format!("复制 {name}"),
                done,
                Some(total),
                "running",
                None,
            )
        }) {
            Ok((paper, work)) => {
                pending.extend(work);
                imported.push(paper);
                progress(&app, &id, &name, 1, Some(1), "succeeded", None);
            }
            Err(e) => {
                failures.push(format!("{name}: {e}"));
                progress(&app, &id, &name, 0, None, "failed", Some(e));
            }
        }
    }
    let _ = app.emit("scholar:library-changed", ());
    if !pending.is_empty() {
        // Run serially after returning the import result. A slow optional
        // parser must never block the library or a second file in the batch.
        tauri::async_runtime::spawn_blocking(move || {
            for item in pending {
                if matches!(item.run(&root), Ok(true)) {
                    let _ = app.emit("scholar:metadata", item.id);
                }
            }
        });
    }
    Ok(json!({"imported":imported,"failures":failures}))
}
#[tauri::command]
async fn choose_runtime(app: tauri::AppHandle, folder: bool) -> Result<Option<String>> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let permission_dialog = app.dialog().file();
    let selected = move |file| {
        let _ = tx.send(file);
    };
    if folder {
        permission_dialog.pick_folder(selected);
    } else {
        permission_dialog
            .add_filter("Windows 程序", &["exe"])
            .pick_file(selected);
    }
    rx.await
        .map_err(err)?
        .map(|file| {
            file.into_path()
                .map(|path| path.to_string_lossy().into_owned())
                .map_err(err)
        })
        .transpose()
}
#[tauri::command]
async fn import_pdfs(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<Value> {
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog()
        .file()
        .add_filter("PDF", &["pdf"])
        .pick_files(move |files| {
            let _ = tx.send(files);
        });
    let files = tauri::async_runtime::spawn_blocking(move || rx.recv().map_err(err))
        .await
        .map_err(err)??;
    let paths = files
        .unwrap_or_default()
        .into_iter()
        .map(|file| file.into_path().map_err(err))
        .collect::<Result<Vec<_>>>()?;
    let root = state.root.clone();
    tauri::async_runtime::spawn_blocking(move || import_paths(root, app, paths))
        .await
        .map_err(err)?
}
#[tauri::command]
async fn open_paper(state: State<'_, AppState>, id: String) -> Result<Value> {
    let root = state.root.clone();
    tauri::async_runtime::spawn_blocking(move || open_paper_data(&root, &id))
        .await
        .map_err(err)?
}
fn open_paper_data(root: &Path, id: &str) -> Result<Value> {
    let path = store::paper_path(root, id)?;
    let c = store::db(root)?;
    let reading: Option<String> = c
        .query_row("SELECT data FROM reading WHERE paper_id=?1", [&id], |r| {
            r.get(0)
        })
        .ok();
    c.execute("UPDATE papers SET updated=?1,status=CASE WHEN status='未读' THEN '阅读中' ELSE status END WHERE id=?2",rusqlite::params![store::now(),id]).map_err(err)?;
    let annotations = store::annotations(root, id)?;
    let token = documents::open(&path)?;
    Ok(
        json!({"document_token":token,"annotations":annotations,"reading":reading.and_then(|s|serde_json::from_str::<Value>(&s).ok())}),
    )
}
#[tauri::command]
fn get_annotations(state: State<AppState>, id: String) -> Result<Vec<store::Annotation>> {
    store::annotations(&state.root, &id)
}
#[tauri::command]
fn save_annotation(
    state: State<AppState>,
    annotation: store::Annotation,
) -> Result<store::Annotation> {
    store::save_annotation(&state.root, annotation)
}
#[derive(Deserialize)]
struct PaperUpdate {
    id: String,
    title: String,
    authors: String,
    year: String,
    collection: String,
    tags: String,
    status: String,
    deleted: bool,
}
#[tauri::command]
fn update_paper(state: State<AppState>, paper: PaperUpdate) -> Result<()> {
    if paper.title.trim().is_empty()
        || paper.title.len() > 2000
        || paper.authors.len() > 10000
        || paper.collection.len() > 500
        || paper.tags.len() > 2000
        || paper.year.len() > 20
        || !["未读", "阅读中", "已读"].contains(&paper.status.as_str())
    {
        return Err("文献信息不合法或过长".into());
    }
    let mut c = store::db(&state.root)?;
    let tx = c.transaction().map_err(err)?;
    let count=tx.execute("UPDATE papers SET title=?1,authors=?2,year=?3,collection=?4,tags=?5,status=?6,deleted=?7,updated=?8 WHERE id=?9",rusqlite::params![paper.title.trim(),paper.authors,paper.year,paper.collection,paper.tags,paper.status,paper.deleted,store::now(),paper.id]).map_err(err)?;
    if count != 1 {
        return Err("文献不存在".into());
    }
    tx.execute(
        "DELETE FROM search WHERE paper_id=?1 AND source='metadata'",
        [&paper.id],
    )
    .map_err(err)?;
    tx.execute(
        "INSERT INTO search(paper_id,page,source,text) VALUES(?1,-1,'metadata',?2)",
        rusqlite::params![
            paper.id,
            store::search_form(&format!(
                "{} {} {} {} {}",
                paper.title, paper.authors, paper.year, paper.collection, paper.tags
            ))
        ],
    )
    .map_err(err)?;
    tx.commit().map_err(err)
}
#[tauri::command]
fn set_theme(state: State<AppState>, theme: String) -> Result<()> {
    if !["light", "dark", "system"].contains(&theme.as_str()) {
        return Err("未知主题".into());
    }
    store::db(&state.root)?.execute("INSERT INTO settings VALUES('theme',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",[theme]).map_err(err)?;
    Ok(())
}
#[tauri::command]
fn save_reading(state: State<AppState>, id: String, data: ReadingState) -> Result<()> {
    if !data.valid() {
        return Err("阅读位置参数无效".into());
    }
    let text = serde_json::to_string(&data).map_err(err)?;
    if text.len() > 4096 {
        return Err("阅读状态过大".into());
    }
    store::db(&state.root)?.execute("INSERT INTO reading VALUES(?1,?2) ON CONFLICT(paper_id) DO UPDATE SET data=excluded.data",rusqlite::params![id,text]).map_err(err)?;
    Ok(())
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReadingState {
    page_number: u32,
    left: f64,
    top: f64,
    scale: String,
    rotation: i32,
}
impl ReadingState {
    fn valid(&self) -> bool {
        (1..=100000).contains(&self.page_number)
            && self.left.is_finite()
            && self.top.is_finite()
            && self.left.abs() < 1e8
            && self.top.abs() < 1e8
            && [0, 90, 180, 270].contains(&self.rotation)
            && (["auto", "page-width", "page-fit", "page-actual"].contains(&self.scale.as_str())
                || self
                    .scale
                    .parse::<f64>()
                    .is_ok_and(|v| v.is_finite() && (0.1..=10.).contains(&v)))
    }
}
#[tauri::command]
fn set_page_count(state: State<AppState>, id: String, pages: i64) -> Result<()> {
    if !(1..=100000).contains(&pages) {
        return Err("页数不合法".into());
    }
    store::db(&state.root)?
        .execute(
            "UPDATE papers SET pages=?1 WHERE id=?2",
            rusqlite::params![pages, id],
        )
        .map_err(err)?;
    Ok(())
}
#[tauri::command]
fn search_library(state: State<AppState>, query: String) -> Result<Vec<store::SearchHit>> {
    store::search(&state.root, &query)
}
#[tauri::command]
async fn export_paper(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    id: String,
    format: String,
) -> Result<bool> {
    if !["json", "md"].contains(&format.as_str()) {
        return Err("不支持的导出格式".into());
    }
    let paper = store::papers(&state.root)?
        .into_iter()
        .find(|p| p.id == id)
        .ok_or("文献不存在")?;
    let notes: Vec<_> = store::annotations(&state.root, &id)?
        .into_iter()
        .filter(|a| !a.deleted)
        .collect();
    let ai_results = ai::saved_results(&state.root, &id)?;
    let questions = questions::history(&state.root, &id)?;
    let translation_links = anchors::links(&state.root, &id, None).unwrap_or_default();
    let data = if format == "json" {
        serde_json::to_string_pretty(&json!({"schema_version":3,"exported_at":store::now(),"paper":paper,"annotations":notes,"ai_results":ai_results,"translation_links":translation_links,"questions":questions})).map_err(err)?
    } else {
        let escape = |s: &str| {
            s.replace('\\', "\\\\")
                .replace('[', "\\[")
                .replace(']', "\\]")
                .replace('#', "\\#")
                .replace('<', "&lt;")
                .replace('>', "&gt;")
        };
        let mut text = format!(
            "# {}\n\n{} · {}\n\n原件 SHA-256：`{}`\n",
            escape(&paper.title),
            escape(&paper.authors),
            escape(&paper.year),
            paper.sha
        );
        for a in notes {
            text.push_str(&format!(
                "\n## 第 {} 页 · {}\n\n> {}\n\n{}\n",
                a.page + 1,
                a.color,
                escape(&a.quote).replace('\n', "\n> "),
                a.body
            ));
        }
        text.push_str(&ai::markdown(&ai_results));
        text.push_str(&questions::markdown(&questions));
        text
    };
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog()
        .file()
        .set_file_name(format!("Scholar-notes.{format}"))
        .add_filter("Scholar export", &[&format])
        .save_file(move |file| {
            let _ = tx.send(file);
        });
    let file = tauri::async_runtime::spawn_blocking(move || rx.recv().map_err(err))
        .await
        .map_err(err)??;
    if let Some(file) = file {
        let path = file.into_path().map_err(err)?;
        let parent = path.parent().ok_or("目标目录不存在")?;
        let temp = parent.join(format!(".scholar-export-{}.tmp", uuid::Uuid::new_v4()));
        let mut out = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)
            .map_err(err)?;
        out.write_all(data.as_bytes()).map_err(err)?;
        out.sync_all().map_err(err)?;
        drop(out);
        if let Err(e) = fs::rename(&temp, &path) {
            let _ = fs::remove_file(&temp);
            return Err(err(e));
        }
        return Ok(true);
    }
    Ok(false)
}
#[tauri::command]
fn backup_database(state: State<AppState>) -> Result<String> {
    let file = store::backup_snapshot(&state.root, "scholar")?;
    Ok(file.to_string_lossy().into_owned())
}
fn parser_command() -> Result<Command> {
    if cfg!(debug_assertions) {
        let python = std::env::var_os("SCHOLAR_PYTHON").ok_or("开发环境未配置 Python")?;
        let script = std::env::var_os("SCHOLAR_PARSER").ok_or("开发环境未配置解析器")?;
        if !Path::new(&python).is_file() || !Path::new(&script).is_file() {
            return Err("本地解析器不可用".into());
        }
        let mut c = Command::new(python);
        c.arg("-u").arg(script);
        Ok(c)
    } else {
        let path = std::env::current_exe()
            .map_err(err)?
            .parent()
            .ok_or("程序路径错误")?
            .join("parser")
            .join("scholar-parser.exe");
        if !path.is_file() {
            return Err("此构建未携带解析器，仍可阅读和标注 PDF".into());
        }
        Ok(Command::new(path))
    }
}
fn kill_parser(child: &mut Child) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = Command::new("taskkill.exe")
            .args(["/PID", &child.id().to_string(), "/T", "/F"])
            .creation_flags(0x08000000)
            .status();
    }
    let _ = child.kill();
    let _ = child.wait();
}
#[tauri::command]
fn cancel_job(state: State<AppState>, id: String) -> Result<()> {
    let parser = state.jobs.lock().map_err(err)?.get(&id).cloned();
    if let Some(flag) = parser {
        flag.store(true, Ordering::SeqCst);
    } else {
        state.ai.cancel(&id)?;
    }
    Ok(())
}
#[tauri::command]
async fn parse_paper(app: tauri::AppHandle, state: State<'_, AppState>, id: String) -> Result<()> {
    let path = store::paper_path(&state.root, &id)?;
    let root = state.root.clone();
    let mut command = parser_command()?;
    let flag = Arc::new(AtomicBool::new(false));
    {
        let mut jobs = state.jobs.lock().map_err(err)?;
        let available: bool = store::db(&state.root)?
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM papers WHERE id=?1 AND deleted=0)",
                [&id],
                |r| r.get(0),
            )
            .map_err(err)?;
        if !available {
            return Err("文献已移入回收站或被删除".into());
        }
        if jobs.contains_key(&id) {
            return Err("此文献已在解析".into());
        }
        jobs.insert(id.clone(), flag.clone());
    }
    let job = id.clone();
    let handle = app.clone();
    let cancel_status = flag.clone();
    let result = tauri::async_runtime::spawn_blocking(move || -> Result<()> {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(err)?;
        #[cfg(windows)]
        let _child_job = match child_job::attach(&child) {
            Ok(job) => job,
            Err(e) => {
                kill_parser(&mut child);
                return Err(format!("无法建立解析器进程生命周期保护：{e}"));
            }
        };
        if let Some(mut input) = child.stdin.take() {
            if let Err(e) = writeln!(
                input,
                "{}",
                json!({"protocol_version":1,"request_id":job,"method":"parse","path":path})
            ) {
                kill_parser(&mut child);
                return Err(err(e));
            }
        }
        let output = child.stdout.take().ok_or("解析器输出不可用")?;
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(output);
            loop {
                let mut line = String::new();
                match reader
                    .by_ref()
                    .take(8 * 1024 * 1024 + 1)
                    .read_line(&mut line)
                {
                    Ok(0) => break,
                    Ok(_) if line.len() <= 8 * 1024 * 1024 => {
                        if tx.send(Ok(line)).is_err() {
                            break;
                        }
                    }
                    _ => {
                        let _ = tx.send(Err("解析器输出超过限制".to_string()));
                        break;
                    }
                }
            }
        });
        let started = std::time::Instant::now();
        let mut complete = false;
        let mut total = 0;
        let mut anchor_pages = std::collections::HashSet::new();
        anchors::begin(&root, &job)?;
        progress(&handle, &job, "解析本地 PDF", 0, None, "running", None);
        loop {
            if flag.load(Ordering::SeqCst) {
                kill_parser(&mut child);
                return Err("任务已取消".into());
            }
            if started.elapsed() > std::time::Duration::from_secs(300) {
                kill_parser(&mut child);
                return Err("解析超过 5 分钟，已停止".into());
            }
            match rx.recv_timeout(std::time::Duration::from_millis(100)) {
                Ok(Ok(line)) => {
                    let message: Value = match serde_json::from_str(&line) {
                        Ok(m) => m,
                        Err(e) => {
                            kill_parser(&mut child);
                            return Err(err(e));
                        }
                    };
                    match message["type"].as_str() {
                        Some("page") => {
                            let page = message["page"].as_i64().unwrap_or(-1);
                            let count = message["total"].as_u64().unwrap_or(0);
                            let text = message["text"].as_str().unwrap_or("");
                            if page < 0 || page > 100000 || text.len() > 4 * 1024 * 1024 {
                                kill_parser(&mut child);
                                return Err("解析页面数据不合法".into());
                            }
                            if let Err(e) = store::index_page(&root, &job, page, text) {
                                kill_parser(&mut child);
                                return Err(e);
                            }
                            if message["blocks_version"].as_str() == Some(anchors::VERSION) {
                                if page as u64 >= count
                                    || count == 0
                                    || !anchor_pages.insert(page as u32)
                                {
                                    kill_parser(&mut child);
                                    return Err("段落页码不合法或重复，定位未启用".into());
                                }
                                let blocks = serde_json::from_value::<Vec<anchors::Input>>(
                                    message["blocks"].clone(),
                                )
                                .map_err(err)?;
                                if let Err(error) =
                                    anchors::index_page(&root, &job, page as u32, blocks)
                                {
                                    kill_parser(&mut child);
                                    return Err(error);
                                }
                            }
                            total = count;
                            progress(
                                &handle,
                                &job,
                                "建立全文索引",
                                page as u64 + 1,
                                Some(count),
                                "running",
                                None,
                            );
                        }
                        Some("result") => complete = true,
                        Some("error") => {
                            kill_parser(&mut child);
                            return Err(message["message"]
                                .as_str()
                                .unwrap_or("解析失败")
                                .to_string());
                        }
                        _ => {}
                    }
                }
                Ok(Err(e)) => {
                    kill_parser(&mut child);
                    return Err(e);
                }
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }
        let status = child.wait().map_err(err)?;
        if !status.success() || !complete {
            return Err("解析器未完整完成，已提交的页面索引已保留，可重试".into());
        }
        if flag.load(Ordering::SeqCst) {
            return Err("任务已取消".into());
        }
        if anchor_pages.len() as u64 == total && total > 0 {
            anchors::finish(&root, &job)?;
        }
        store::db(&root)?
            .execute(
                "UPDATE papers SET indexed=1,pages=?1 WHERE id=?2",
                rusqlite::params![total as i64, job],
            )
            .map_err(err)?;
        Ok(())
    })
    .await
    .map_err(err)
    .and_then(|r| r);
    let canceled = cancel_status.load(Ordering::SeqCst);
    state.jobs.lock().map_err(err)?.remove(&id);
    progress(
        &app,
        &id,
        "全文索引",
        if result.is_ok() { 1 } else { 0 },
        Some(1),
        if result.is_ok() {
            "succeeded"
        } else if canceled {
            "canceled"
        } else {
            "failed"
        },
        result.as_ref().err().cloned(),
    );
    result
}
fn main() {
    let portable_root = if std::env::args_os().any(|a| a == "--portable") {
        std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|p| p.join("Library")))
    } else {
        None
    };
    if let Some(root) = &portable_root {
        std::env::set_var(
            "WEBVIEW2_USER_DATA_FOLDER",
            root.parent().unwrap().join("WebView2"),
        );
    }
    tauri::Builder::default()
        .register_asynchronous_uri_scheme_protocol("scholar-pdf", |_context, request, responder| {
            tauri::async_runtime::spawn_blocking(move || {
                responder.respond(documents::response(request))
            });
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(move |app| {
            let app_data = app.path().app_local_data_dir()?;
            local_models::init(
                portable_root
                    .as_ref()
                    .map(|root| root.with_file_name("Models"))
                    .unwrap_or_else(|| app_data.join("Models")),
            );
            let dev_root = if cfg!(debug_assertions) && portable_root.is_none() {
                std::env::var_os("SCHOLAR_LIBRARY_DIR").map(PathBuf::from)
            } else {
                None
            };
            let (config, default) = if let Some(root) = dev_root {
                (None, root)
            } else if let Some(root) = portable_root.clone() {
                (Some(root.with_file_name("library-location.json")), root)
            } else {
                let legacy = app_data.join("Library");
                let executable = std::env::current_exe()?;
                let default = if legacy.join("scholar.sqlite").is_file() {
                    legacy
                } else {
                    executable
                        .parent()
                        .ok_or_else(|| std::io::Error::other("无法定位程序目录"))?
                        .join("Library")
                };
                (Some(app_data.join("library-location.json")), default)
            };
            let root = match &config {
                Some(config) => {
                    library_location::resolve(config, default).map_err(std::io::Error::other)?
                }
                None => default,
            };
            fs::create_dir_all(&root)?;
            let lock = fs::OpenOptions::new()
                .read(true)
                .write(true)
                .create(true)
                .truncate(false)
                .open(root.join(".scholar.lock"))?;
            fs2::FileExt::try_lock_exclusive(&lock)
                .map_err(|_| std::io::Error::other("此文献库已被另一个 Scholar 进程打开"))?;
            if let Some(window) = app.get_webview_window("main") {
                window_layout::track(&window, root.clone());
                let drop_root = root.clone();
                let drop_app = app.handle().clone();
                window.on_window_event(move |event| {
                    if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop {
                        paths, ..
                    }) = event
                    {
                        let paths = paths.clone();
                        let root = drop_root.clone();
                        let handle = drop_app.clone();
                        tauri::async_runtime::spawn_blocking(move || {
                            let _ = import_paths(root, handle, paths);
                        });
                    }
                });
            }
            app.manage(AppState {
                root,
                library_config: config,
                portable: portable_root.is_some(),
                update: tokio::sync::Mutex::new(None),
                jobs: Mutex::new(HashMap::new()),
                ai: ai::ModelRouter::default(),
                _lock: lock,
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            questions::qa_prepare,
            questions::qa_send,
            questions::qa_history,
            anchors::document_blocks,
            anchors::translation_links,
            anchors::ai_get_record,
            documents::close_document,
            pdf_artifact::translated_pdf,
            pdf_artifact::advanced_translated_pdf,
            pdf_artifact::pdf_alignment_page,
            pdf_artifact::revisions::inspect_pdf_paragraph,
            pdf_artifact::revisions::review_pdf_paragraph,
            pdf_artifact::revisions::preview_pdf_revision,
            pdf_artifact::revisions::save_pdf_revision,
            pdf_artifact::revisions::discard_pdf_revision,
            pdf_artifact::revisions::undo_pdf_revision,
            mtran_runtime::translation_languages,
            pdf_artifact::export_translated_pdf,
            zotero::zotero_status,
            zotero::zotero_cached,
            zotero::zotero_sync,
            zotero::zotero_open_attachment,
            zotero::zotero_unlink,
            zotero::zotero_create_copy,
            zotero::zotero_open_original,
            local_models::local_models,
            local_models::install::install_local_model,
            local_models::install::remove_local_model,
            ai::ai_list_models,
            ai::ai_providers,
            ai::ai_codex_status,
            codex::ai_codex_models,
            model_plugins::ai_browser_login,
            model_plugins::ai_plugin_status,
            ai::ai_test_provider,
            ai::ai_save_provider,
            ai::ai_remove_provider,
            ai::ai_history,
            ai::ai_run,
            ai::translate_document,
            ai::ai_edit_record,
            ai::ai_cancel,
            bootstrap,
            finish_first_run,
            choose_first_run_library,
            list_papers,
            purge_papers,
            import_pdfs,
            choose_runtime,
            open_library_folder,
            open_paper,
            get_annotations,
            save_annotation,
            update_paper,
            set_theme,
            save_reading,
            set_page_count,
            search_library,
            discovery::plan_paper_search,
            discovery::discover_papers,
            discovery::open_discovery_doi,
            discovery::download_discovery_paper,
            discovery::open_google_scholar,
            deepseek_tools::deepseek_web_search,
            deepseek_tools::open_search_page,
            deepseek_tools::deepseek_ocr_page,
            updates::update_status,
            updates::set_automatic_updates,
            updates::check_update,
            updates::download_update,
            updates::install_update,
            updates::open_updates_page,
            export_paper,
            backup_database,
            cancel_job,
            parse_paper
        ])
        .build(tauri::generate_context!())
        .expect("Scholar 初始化失败")
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested { .. } = event {
                let state = app.state::<AppState>();
                state.ai.cancel_all();
                if let Ok(jobs) = state.jobs.lock() {
                    for flag in jobs.values() {
                        flag.store(true, Ordering::SeqCst);
                    }
                };
            }
        });
}
