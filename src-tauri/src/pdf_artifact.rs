use crate::local_models::{self, Pack};
use crate::{
    anchors::{self, compact, valid_quads},
    documents, parser_command,
    store::{self, err, Result},
    AppState,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_dialog::DialogExt;

pub(crate) mod revisions;

#[derive(Clone, Serialize, Deserialize)]
pub struct Anchor {
    id: String,
    page: u32,
    source: Vec<[f64; 4]>,
    target: Vec<[f64; 4]>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    sentences: Vec<SentenceAnchor>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    target_format: Vec<Vec<TypesetRun>>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    source_text: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    target_text: String,
}

#[derive(Clone, Serialize, Deserialize)]
struct TypesetRun {
    font: String,
    size: f64,
    paint: String,
    origin: [f64; 2],
}

#[derive(Clone, Serialize, Deserialize)]
struct SentenceAnchor {
    source: Vec<[f64; 4]>,
    target: Vec<[f64; 4]>,
    source_text: String,
    target_text: String,
}

#[derive(Clone, Serialize, Deserialize)]
struct Manifest {
    pages: u32,
    total: usize,
    anchors: Vec<Anchor>,
    #[serde(default)]
    advanced: bool,
    #[serde(default)]
    paged_alignment: bool,
    #[serde(default)]
    updated_academic_terms: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    layout_model: Option<String>,
    #[serde(default)]
    preserved_numbers: usize,
    #[serde(default)]
    incomplete: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    target_lang: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    manual_revision: Option<revisions::ManualRevision>,
}

#[derive(Serialize)]
pub struct Opened {
    token: String,
    revision: String,
    submitted: usize,
    #[serde(flatten)]
    manifest: Manifest,
}

struct Temporary(PathBuf);
impl Temporary {
    fn keep(mut self) {
        self.0.clear();
    }
}
impl Drop for Temporary {
    fn drop(&mut self) {
        if !self.0.as_os_str().is_empty() {
            let _ = fs::remove_file(&self.0);
        }
    }
}

fn run(parent: &Path, request: Value) -> Result<Value> {
    let manifest = Temporary(parent.join(format!(".pdf-input-{}.json", uuid::Uuid::new_v4())));
    fs::write(&manifest.0, serde_json::to_vec(&request).map_err(err)?).map_err(err)?;
    let mut command = parser_command()?;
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
    let message = json!({"protocol_version":1,"method":"pdf_artifact","manifest":manifest.0});
    let written = writeln!(child.stdin.take().ok_or("排版进程无输入")?, "{message}");
    if let Err(error) = written {
        let _ = child.kill();
        let _ = child.wait();
        return Err(err(error));
    }
    let output = child.wait_with_output().map_err(err)?;
    let response: Value =
        serde_json::from_slice(&output.stdout).map_err(|_| "本地排版进程未返回 PDF 结果")?;
    if output.status.success() && response["type"] == "artifact" {
        return Ok(response["data"].clone());
    }
    Err(response["message"]
        .as_str()
        .unwrap_or("本地 PDF 排版失败")
        .into())
}

fn paper(root: &Path, id: &str) -> Result<store::Paper> {
    let paper = store::papers(root)?
        .into_iter()
        .find(|paper| paper.id == id && !paper.deleted)
        .ok_or("文献不存在或已移入回收站")?;
    if !is_digest(&paper.sha) {
        return Err("原文摘要无效".into());
    }
    Ok(paper)
}

fn is_digest(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn folder(root: &Path, sha: &str) -> PathBuf {
    root.join("papers").join(sha).join("translated")
}

fn advanced_revision(sha: &str, version: u8, target: &str) -> String {
    let revision_language = if target == crate::mtran_runtime::DEFAULT_TARGET {
        "zh-CN"
    } else {
        target
    };
    format!(
        "{:x}",
        Sha256::digest(format!(
            "babeldoc-0.7.1-v{version}:en:{revision_language}:mtran:{sha}"
        ))
    )
}

fn newest_advanced_version(target: &str) -> u8 {
    if target == crate::mtran_runtime::DEFAULT_TARGET {
        6
    } else {
        3
    }
}

struct LayoutJob {
    model: Pack,
    app: AppHandle,
    id: String,
}
impl LayoutJob {
    fn stage(&self, stage: &str) {
        let _ = self.app.emit(
            "scholar:layout-progress",
            json!({"job":self.id,"stage":stage,"model":self.model.name()}),
        );
    }
}

fn open(path: &Path, revision: String, submitted: usize) -> Result<Option<Opened>> {
    let marker = path.join(format!("{revision}.json"));
    let file = path.join(format!("{revision}.pdf"));
    if !marker.is_file() || !file.is_file() {
        return Ok(None);
    }
    let mut manifest: Manifest =
        serde_json::from_slice(&fs::read(marker).map_err(err)?).map_err(err)?;
    if manifest.advanced && !manifest.anchors.is_empty() {
        manifest.paged_alignment = true;
        manifest.anchors.clear();
    }
    Ok(Some(Opened {
        token: documents::open(&file)?,
        revision,
        submitted,
        manifest,
    }))
}

// Incomplete layouts are immutable, with their own capture and edit history.
// A later, successful retry gets its normal cache key. It cannot replace a
// reader's open PDF, previously aligned pages or handwritten corrections.
fn partial_version(version: u8) -> u8 {
    version + 100
}

fn check_partial(directory: &Path, id: &str, revision: &str) -> Result<()> {
    if revisions::has_edits(directory, id, revision)? {
        return Err("这份译文已有手动修订。请保留修订，或先撤销后再重试未译段落".into());
    }
    Ok(())
}

fn existing_advanced(
    root: &Path,
    paper: &store::Paper,
    versions: &[u8],
    target: &str,
) -> Result<Option<Opened>> {
    let directory = folder(root, &paper.sha);
    for &version in versions {
        if let Some(opened) = revisions::open_saved(
            &directory,
            &paper.id,
            advanced_revision(&paper.sha, version, target),
            0,
        )? {
            return Ok(Some(opened));
        }
    }
    Ok(None)
}

fn readable_advanced(
    root: &Path,
    paper: &store::Paper,
    versions: &[u8],
    target: &str,
) -> Result<Option<Opened>> {
    for &version in versions {
        if let Some(opened) =
            existing_advanced(root, paper, &[version, partial_version(version)], target)?
        {
            return Ok(Some(opened));
        }
    }
    Ok(None)
}

fn current(
    root: &Path,
    id: &str,
    generate: bool,
    cancel: Option<&tokio_util::sync::CancellationToken>,
) -> Result<Option<Opened>> {
    let paper = paper(root, id)?;
    if !generate {
        if let Some(opened) = readable_advanced(
            root,
            &paper,
            &[6, 5, 4, 3, 2, 1],
            crate::mtran_runtime::DEFAULT_TARGET,
        )? {
            return Ok(Some(opened));
        }
    }
    let index = anchors::read(root, id)?;
    if !index.complete {
        return if generate {
            Err("请先建立全文段落索引".into())
        } else {
            Ok(None)
        };
    }
    let links = anchors::links_for_blocks(root, id, &paper.sha, &index.blocks, None)?;
    let mut exact = HashMap::new();
    let indexed: HashMap<_, _> = index
        .blocks
        .iter()
        .map(|block| (block.block_id.as_str(), block))
        .collect();
    for link in &links {
        if link.confidence == "high" && link.block_ids.len() == 1 {
            if let Some(block) = indexed.get(link.block_id.as_str()) {
                if compact(&block.text) == compact(&link.original) {
                    exact.entry(block.block_id.as_str()).or_insert(link);
                }
            }
        }
    }
    let blocks: Vec<_> = index
        .blocks
        .iter()
        .filter(|block| block.translation_eligible)
        .filter_map(|block| {
            let link = exact.get(block.block_id.as_str())?;
            let mut entry = json!({"id":block.block_id,"page":block.page_index,"quads":block.quads,
                "original":block.text,"translation":link.translation});
            if !link.sentences.is_empty() {
                entry["sentences"] = json!(link.sentences);
            }
            Some(entry)
        })
        .collect();
    let total = index
        .blocks
        .iter()
        .filter(|block| block.translation_eligible)
        .count();
    if blocks.is_empty() {
        return if generate {
            if links.iter().any(|link| link.block_id.starts_with("ocr_")) {
                Err("OCR 译文可在「双语对照」阅读。当前版无法把译文覆盖到扫描图上。".into())
            } else {
                Err("请先完成全文翻译或翻译至少一个完整段落".into())
            }
        } else {
            Ok(None)
        };
    }
    let revision = format!(
        "{:x}",
        Sha256::digest(
            serde_json::to_vec(&("scholar-pdf-v3", &paper.sha, paper.pages, total, &blocks))
                .map_err(err)?
        )
    );
    let directory = folder(root, &paper.sha);
    let existing = revisions::open_saved(&directory, &paper.id, revision.clone(), blocks.len())?;
    if !generate || existing.is_some() {
        return Ok(existing);
    }
    let source = store::paper_path(root, id)?;
    fs::create_dir_all(&directory).map_err(err)?;
    let stage = Temporary(directory.join(format!(".pdf-output-{}.tmp", uuid::Uuid::new_v4())));
    let data = run(
        &directory,
        json!({"method":"translate_pdf","path":source,"sha":paper.sha,
        "pages":paper.pages,"total":total,"blocks":blocks,"output":stage.0}),
    )?;
    let manifest: Manifest = serde_json::from_value(data).map_err(err)?;
    if manifest.pages as i64 != paper.pages
        || manifest.total != total
        || manifest.anchors.is_empty()
        || manifest.anchors.iter().any(|a| {
            a.page >= manifest.pages
                || !indexed.contains_key(a.id.as_str())
                || !valid_quads(&a.source)
                || !valid_quads(&a.target)
                || a.sentences.len() > 64
                || a.sentences.iter().any(|sentence| {
                    !valid_quads(&sentence.source) || !valid_quads(&sentence.target)
                })
        })
    {
        return Err("译文 PDF 坐标校验失败".into());
    }
    if cancel.is_some_and(|cancel| cancel.is_cancelled()) {
        return Err("排版已取消".into());
    }
    if crate::pdf_artifact::paper(root, id)?.sha != paper.sha {
        return Err("文献已变化，请重新打开".into());
    }
    let marker = Temporary(directory.join(format!(".pdf-index-{}.tmp", uuid::Uuid::new_v4())));
    fs::write(&marker.0, serde_json::to_vec(&manifest).map_err(err)?).map_err(err)?;
    fs::rename(&stage.0, directory.join(format!("{revision}.pdf"))).map_err(err)?;
    fs::rename(&marker.0, directory.join(format!("{revision}.json"))).map_err(err)?;
    open(&directory, revision, blocks.len())
}

#[tauri::command]
pub async fn translated_pdf(
    state: State<'_, AppState>,
    id: String,
    generate: bool,
    target_lang: Option<String>,
) -> Result<Option<Opened>> {
    let root = state.root.clone();
    let target = crate::mtran_runtime::target(target_lang.as_deref())?;
    if target != crate::mtran_runtime::DEFAULT_TARGET {
        if generate {
            return Err("此语言请通过高级排版生成译文".into());
        }
        return tauri::async_runtime::spawn_blocking(move || {
            readable_advanced(&root, &paper(&root, &id)?, &[4, 3, 1], target)
        })
        .await
        .map_err(err)?;
    }
    if !generate {
        return tauri::async_runtime::spawn_blocking(move || current(&root, &id, false, None))
            .await
            .map_err(err)?;
    }
    let job = uuid::Uuid::new_v4().to_string();
    let cancel = state
        .ai
        .start(&job, &id, Some(&format!("pdf-artifact:{id}")))?;
    let result =
        tauri::async_runtime::spawn_blocking(move || current(&root, &id, true, Some(&cancel)))
            .await;
    state.ai.finish(&job)?;
    result.map_err(err)?
}

fn run_advanced_engine(
    executable: &Path,
    profile: &Path,
    work: &Path,
    source: &Path,
    engine: &(reqwest::Url, String),
    run_info: &LayoutJob,
    target: &str,
    cancel: &tokio_util::sync::CancellationToken,
) -> Result<()> {
    let mut command = Command::new(executable);
    let script = work.join("babeldoc_local.py");
    fs::write(
        &script,
        include_str!("../../sidecars/parser/babeldoc_local.py"),
    )
    .map_err(err)?;
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command
            .env("USERPROFILE", profile)
            .creation_flags(0x08000000);
    }
    let mut child = command
        .current_dir(work)
        .arg("-I")
        .arg("-B")
        .arg(script)
        .arg(source)
        .arg(work)
        .env("SCHOLAR_MTRAN_ENDPOINT", engine.0.as_str())
        .env("SCHOLAR_MTRAN_TOKEN", &engine.1)
        .env("SCHOLAR_MTRAN_TARGET", target)
        // Keep layout analysis and translation from saturating the same CPU.
        .env("OPENBLAS_NUM_THREADS", "1")
        .env("MKL_NUM_THREADS", "1")
        .env("OMP_NUM_THREADS", "1")
        .env("RAYON_NUM_THREADS", "2")
        .env("HF_HUB_OFFLINE", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| format!("无法启动本机 BabelDOC：{error}"))?;
    if let Some(stdout) = child.stdout.take() {
        use std::io::{BufRead, BufReader};
        let app = run_info.app.clone();
        let job = run_info.id.clone();
        let name = run_info.model.name();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout)
                .lines()
                .map_while(std::result::Result::ok)
            {
                if let Some(s) = line.strip_prefix("SCHOLAR_PROGRESS ") {
                    if let Ok((stage, percent, done, total)) =
                        serde_json::from_str::<(String, f64, usize, usize)>(s)
                    {
                        let _=app.emit("scholar:layout-progress",json!({"job":job,"model":name,"stage":stage,"percent":percent,"done":done,"total":total}));
                    }
                }
            }
        });
    }
    wait_layout_worker(child, cancel, Duration::from_secs(1800))
}

fn wait_layout_worker(
    mut child: std::process::Child,
    cancel: &tokio_util::sync::CancellationToken,
    timeout: Duration,
) -> Result<()> {
    #[cfg(windows)]
    let _job = match crate::child_job::attach(&child) {
        Ok(job) => job,
        Err(error) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("无法管理高级排版进程：{error}"));
        }
    };
    let start = Instant::now();
    loop {
        if cancel.is_cancelled() || start.elapsed() >= timeout {
            let _ = child.kill();
            let _ = child.wait();
            return Err(if cancel.is_cancelled() {
                "高级排版已取消"
            } else {
                "高级排版超时"
            }
            .into());
        }
        if let Some(status) = child.try_wait().map_err(err)? {
            return if status.success() {
                Ok(())
            } else if status.code() == Some(3) {
                Err("高级排版资源缺失或版本不符，请重新运行 Scholar 安装程序".into())
            } else {
                Err(format!(
                    "本机高级排版失败（{status}），请检查 BabelDOC 0.7.1 排版资源和英译中模型"
                ))
            };
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn build_advanced(
    root: &Path,
    id: &str,
    executable: &Path,
    profile: &Path,
    engine: &(reqwest::Url, String),
    run_info: &LayoutJob,
    target: &str,
    cancel: &tokio_util::sync::CancellationToken,
) -> Result<Option<Opened>> {
    let original = paper(root, id)?;
    let directory = folder(root, &original.sha);
    let version = newest_advanced_version(target);
    let revision = advanced_revision(&original.sha, version, target);
    if let Some(existing) = existing_advanced(root, &original, &[version], target)? {
        return Ok(Some(existing));
    }
    let partial = advanced_revision(&original.sha, partial_version(version), target);
    check_partial(&directory, id, &partial)?;
    fs::create_dir_all(&directory).map_err(err)?;
    let work = tempfile::Builder::new()
        .prefix(".pdf2zh-")
        .tempdir_in(&directory)
        .map_err(err)?;
    let source = work
        .path()
        .join(format!("paper-{}.pdf", uuid::Uuid::new_v4()));
    fs::copy(store::paper_path(root, id)?, &source).map_err(err)?;
    run_info.stage("loading_layout");
    run_advanced_engine(
        executable,
        profile,
        work.path(),
        &source,
        engine,
        run_info,
        target,
        cancel,
    )?;
    run_info.stage("validating");
    let translated = work.path().join("translated.pdf");
    if !translated.is_file() {
        return Err("高级排版未生成独立译文 PDF".into());
    }
    let data = run(
        &directory,
        json!({"method":"validate_advanced_pdf","path":source,"translated":translated,"pages":original.pages,"target_lang":target}),
    )?;
    let mut manifest: Manifest = serde_json::from_value(data).map_err(err)?;
    manifest.target_lang = Some(target.into());
    manifest.updated_academic_terms = version >= 5;
    manifest.layout_model = Some("Firefox".into());
    let quality: serde_json::Value =
        serde_json::from_slice(&fs::read(work.path().join("quality.json")).map_err(err)?)
            .map_err(err)?;
    manifest.preserved_numbers = quality["preserved"].as_u64().unwrap_or(0) as usize;
    manifest.incomplete = quality["incomplete"].as_u64().unwrap_or(0) as usize;
    let capture = work.path().join("capture");
    manifest.paged_alignment = capture.is_dir();
    if cancel.is_cancelled() || paper(root, id)?.sha != original.sha {
        return Err("高级排版已取消或文献已变化".into());
    }
    check_partial(&directory, id, &partial)?;
    let revision = if manifest.incomplete > 0 {
        if directory.join(format!("{partial}.json")).is_file()
            && directory.join(format!("{partial}.pdf")).is_file()
        {
            return Err(format!(
                "重试后仍有 {} 段未译，已保留此前的译本。已译段落可继续复用。",
                manifest.incomplete
            ));
        }
        partial
    } else if !manifest.paged_alignment && version < 4 {
        let legacy = advanced_revision(&original.sha, 1, target);
        if let Some(existing) = revisions::open_saved(&directory, id, legacy.clone(), 0)? {
            return Ok(Some(existing));
        }
        legacy
    } else {
        revision
    };
    let marker = Temporary(directory.join(format!(".pdf-index-{}.tmp", uuid::Uuid::new_v4())));
    fs::write(&marker.0, serde_json::to_vec(&manifest).map_err(err)?).map_err(err)?;
    if manifest.paged_alignment {
        let pending = directory.join(format!("{revision}.capture"));
        if pending.is_dir() {
            fs::rename(&pending, work.path().join("old-capture")).map_err(err)?;
        }
        fs::rename(capture, pending).map_err(err)?;
    }
    fs::rename(translated, directory.join(format!("{revision}.pdf"))).map_err(err)?;
    fs::rename(&marker.0, directory.join(format!("{revision}.json"))).map_err(err)?;
    open(&directory, revision, 0)
}

fn layout_runtime(root: &Path) -> Result<(PathBuf, PathBuf)> {
    let program = std::env::current_exe().map_err(err)?;
    let installed = program
        .parent()
        .ok_or("无法定位 Scholar 程序目录")?
        .join("layout-engine");
    let legacy = root.join("runtime/babeldoc");
    let (executable, profile) = if installed.join("python.exe").is_file() {
        (installed.join("python.exe"), installed.join("profile"))
    } else {
        (
            legacy.join("venv/Scripts/python.exe"),
            legacy.join("profile"),
        )
    };
    if !executable.is_file() || !profile.is_dir() {
        return Err("请安装包含高级排版组件的 Scholar 安装包".into());
    }
    Ok((executable, profile))
}

#[tauri::command]
pub async fn advanced_translated_pdf(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    job: String,
    target_lang: Option<String>,
    allow_download: Option<bool>,
) -> Result<Option<Opened>> {
    let root = state.root.clone();
    let target = crate::mtran_runtime::target(target_lang.as_deref())?;
    let model = Pack(target);
    let search_root = root.clone();
    let search_id = id.clone();
    if let Some(existing) = tauri::async_runtime::spawn_blocking(move || {
        existing_advanced(
            &search_root,
            &paper(&search_root, &search_id)?,
            &[newest_advanced_version(target)],
            target,
        )
    })
    .await
    .map_err(err)??
    {
        return Ok(Some(existing));
    }
    let (executable, profile) = layout_runtime(&root)?;
    let cancel = state.ai.start(&job, &id, Some("advanced-pdf"))?;
    let info = LayoutJob {
        model,
        app: app.clone(),
        id: job.clone(),
    };
    let result = async {
        if !model.available(&root) {
            if !allow_download.unwrap_or(false) {
                return Err("请在设置中下载对应的翻译语言包".into());
            }
            local_models::install::transfer(&app, model, None, &job, cancel.clone()).await?;
        }
        info.stage("loading_model");
        let lease = tokio::select! {
            _=cancel.cancelled()=>return Err("高级排版已取消".into()),
            output=local_models::acquire(model,&root)=>output?,
        };
        let _ = app.emit("scholar:layout-ready", &job);
        tauri::async_runtime::spawn_blocking(move || {
            build_advanced(
                &root,
                &id,
                &executable,
                &profile,
                &lease.endpoint,
                &info,
                target,
                &cancel,
            )
        })
        .await
        .map_err(err)?
    }
    .await;
    state.ai.finish(&job)?;
    result
}

fn read_alignment_page(root: &Path, id: &str, revision: &str, page: u32) -> Result<Vec<Anchor>> {
    if !is_digest(revision) {
        return Err("无效的高级排版版本".into());
    }
    let sha: String = store::db(root)?
        .query_row(
            "SELECT sha FROM papers WHERE id=?1 AND deleted=0",
            [id],
            |row| row.get(0),
        )
        .map_err(err)?;
    if !is_digest(&sha) {
        return Err("原文摘要无效".into());
    }
    let directory = folder(root, &sha);
    let manifest: Manifest =
        serde_json::from_slice(&fs::read(directory.join(format!("{revision}.json"))).map_err(err)?)
            .map_err(err)?;
    let base = revisions::base_for(&manifest, id, revision)?;
    let target = crate::mtran_runtime::target(manifest.target_lang.as_deref())?;
    let version = [106, 103, 6, 5, 4, 3, 2]
        .into_iter()
        .find(|version| base == advanced_revision(&sha, *version, target))
        .ok_or("无效的高级排版版本")?;
    if !manifest.advanced || page >= manifest.pages {
        return Err("无效的高级排版页码".into());
    }
    let mut anchors: Vec<Anchor> = if version == 2 {
        manifest.anchors
    } else if manifest.paged_alignment {
        let cache = directory.join(format!("{base}.anchors"));
        if !cache.is_dir() {
            static ALIGNMENT: std::sync::Mutex<()> = std::sync::Mutex::new(());
            let _guard = ALIGNMENT.lock().map_err(err)?;
            if !cache.is_dir() {
                let capture = directory.join(format!("{base}.capture"));
                let (python, _) = layout_runtime(root)?;
                let work = tempfile::tempdir_in(&directory).map_err(err)?;
                let output = work.path().join("anchors");
                fs::create_dir(&output).map_err(err)?;
                let script = work.path().join("babeldoc_alignment.py");
                fs::write(
                    &script,
                    include_str!("../../sidecars/parser/babeldoc_alignment.py"),
                )
                .map_err(err)?;
                let mut command = Command::new(python);
                #[cfg(windows)]
                {
                    use std::os::windows::process::CommandExt;
                    command.creation_flags(0x08000000);
                }
                let child = command
                    .args(["-I", "-B"])
                    .arg(script)
                    .arg(&capture)
                    .arg(&output)
                    .arg(target)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()
                    .map_err(err)?;
                wait_layout_worker(
                    child,
                    &tokio_util::sync::CancellationToken::new(),
                    Duration::from_secs(120),
                )?;
                fs::rename(output, &cache).map_err(err)?;
                let _ = fs::remove_dir_all(capture);
            }
        }
        match fs::read(cache.join(format!("{page}.json"))) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(err)?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Vec::new(),
            Err(error) => return Err(err(error)),
        }
    } else {
        Vec::new()
    };
    anchors.retain(|anchor| {
        anchor.page == page && valid_quads(&anchor.source) && valid_quads(&anchor.target)
    });
    if let Some(revision) = &manifest.manual_revision {
        revisions::merge_anchors(&mut anchors, &revision.anchors, Some(page));
    }
    Ok(anchors)
}

#[tauri::command]
pub async fn pdf_alignment_page(
    state: State<'_, AppState>,
    id: String,
    revision: String,
    page: u32,
) -> Result<Vec<Anchor>> {
    let root = state.root.clone();
    tauri::async_runtime::spawn_blocking(move || read_alignment_page(&root, &id, &revision, page))
        .await
        .map_err(err)?
}

#[tauri::command]
pub async fn export_translated_pdf(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    revision: String,
    mode: String,
    gap: u32,
    translated_first: bool,
) -> Result<bool> {
    if !is_digest(&revision)
        || !["translated", "horizontal", "vertical"].contains(&mode.as_str())
        || gap > 120
    {
        return Err("无效的 PDF 导出选项".into());
    }
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog()
        .file()
        .set_file_name(if mode == "translated" {
            "Scholar-译文.pdf"
        } else {
            "Scholar-原译对照.pdf"
        })
        .add_filter("PDF", &["pdf"])
        .save_file(move |file| {
            let _ = tx.send(file);
        });
    let root = state.root.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let Some(file) = rx.recv().map_err(err)? else {
            return Ok(false);
        };
        let dest = file.into_path().map_err(err)?;
        let parent = dest
            .parent()
            .ok_or("导出目录不存在")?
            .canonicalize()
            .map_err(err)?;
        if parent.starts_with(root.canonicalize().map_err(err)?) {
            return Err("请选择文献库以外的导出目录".into());
        }
        if dest.exists() {
            return Err("目标文件已存在，请另选文件名".into());
        }
        let paper = paper(&root, &id)?;
        let original = store::paper_path(&root, &id)?;
        let folder = folder(&root, &paper.sha);
        let translated = folder.join(format!("{revision}.pdf"));
        if !folder.join(format!("{revision}.json")).is_file() {
            return Err("译文版本不可用".into());
        }
        let temporary =
            Temporary(parent.join(format!(".scholar-pdf-{}.tmp", uuid::Uuid::new_v4())));
        if mode == "translated" {
            fs::copy(&translated, &temporary.0).map_err(err)?;
        } else {
            run(
                &parent,
                json!({"method":"pair","path":original,"translated":translated,
                "mode": mode,"gap":gap,"translated_first":translated_first,"output":temporary.0}),
            )?;
        }
        // A hard link publishes the finished file atomically without replacing an existing file.
        fs::hard_link(&temporary.0, &dest).map_err(err)?;
        Ok(true)
    })
    .await
    .map_err(err)?
}
