use super::*;
use std::{
    fs,
    io::{Read, Write},
    net::TcpListener,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::Duration,
};
#[derive(Default)]
struct Mode {
    delay: u64,
    status: u16,
    bad_id: bool,
    bad_quote: bool,
    insufficient: bool,
}
struct Model {
    port: u16,
    calls: Arc<Mutex<Vec<Value>>>,
    mode: Arc<Mutex<Mode>>,
    stop: Arc<AtomicBool>,
    worker: Option<thread::JoinHandle<()>>,
}
impl Model {
    fn new() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        listener.set_nonblocking(true).unwrap();
        let calls = Arc::new(Mutex::new(vec![]));
        let mode = Arc::new(Mutex::new(Mode {
            status: 200,
            ..Default::default()
        }));
        let stop = Arc::new(AtomicBool::new(false));
        let (capture, control, stopped) = (calls.clone(), mode.clone(), stop.clone());
        let worker = thread::spawn(move || {
            while !stopped.load(Ordering::Relaxed) {
                let Ok((mut stream, _)) = listener.accept() else {
                    thread::sleep(Duration::from_millis(2));
                    continue;
                };
                stream.set_nonblocking(false).unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(2)))
                    .unwrap();
                let mut bytes = vec![];
                let mut buffer = [0u8; 4096];
                while !bytes.windows(4).any(|part| part == b"\r\n\r\n") {
                    let n = stream.read(&mut buffer).unwrap_or(0);
                    if n == 0 {
                        break;
                    }
                    bytes.extend_from_slice(&buffer[..n]);
                }
                let Some(split) = bytes
                    .windows(4)
                    .position(|part| part == b"\r\n\r\n")
                    .map(|n| n + 4)
                else {
                    continue;
                };
                let headers = String::from_utf8_lossy(&bytes[..split]);
                let length = headers
                    .lines()
                    .find_map(|line| {
                        line.split_once(':')
                            .filter(|(key, _)| key.eq_ignore_ascii_case("content-length"))
                            .map(|(_, value)| value.trim().parse::<usize>().unwrap())
                    })
                    .unwrap();
                while bytes.len() < split + length {
                    let n = stream.read(&mut buffer).unwrap_or(0);
                    if n == 0 {
                        break;
                    }
                    bytes.extend_from_slice(&buffer[..n]);
                }
                let payload: Value = serde_json::from_slice(&bytes[split..split + length]).unwrap();
                capture.lock().unwrap().push(payload.clone());
                let data: Value =
                    serde_json::from_str(payload["messages"][1]["content"].as_str().unwrap())
                        .unwrap();
                let first = &data["evidence"][0];
                let control = control.lock().unwrap();
                let status = control.status;
                let delay = control.delay;
                let mut answer = if control.insufficient {
                    json!({"status":"insufficient","sections":[{"title":"证据不足","text":"当前论文证据没有给出此信息，无法判断。","basis":"uncertain","evidence":[]}]})
                } else if first.is_null() {
                    json!({"status":"contextual","sections":[{"title":"背景","text":"这是模型背景协议样本。","basis":"knowledge","evidence":[]}]})
                } else {
                    json!({"status":"supported","sections":[{"title":"原文依据","text":"此回答仅用于验证引用和保存协议，不代表模型质量。","basis":"source","evidence":[{"block_id":if control.bad_id{"unknown"}else{first["id"].as_str().unwrap()},"quote":if control.bad_quote{"Invented evidence absent from the PDF.".to_string()}else{first["text"].as_str().unwrap().chars().take(100).collect::<String>()}}]}]})
                };
                let keys: &[(&str, &str)] = match data["task"].as_str() {
                    Some("formula") => &FORMULA_KEYS,
                    Some("report") => &REPORT_KEYS,
                    _ => &[],
                };
                if !keys.is_empty() {
                    let template = answer["sections"][0].clone();
                    answer["sections"] = Value::Array(
                        keys.iter()
                            .map(|(key, title)| {
                                let mut section = template.clone();
                                section["key"] = json!(key);
                                section["title"] = json!(title);
                                if *key == "improvements" {
                                    section["basis"] = json!("inference");
                                }
                                section
                            })
                            .collect(),
                    );
                }
                drop(control);
                thread::sleep(Duration::from_millis(delay));
                let body=json!({"choices":[{"finish_reason":"stop","message":{"content":answer.to_string()}}]}).to_string();
                let response=format!("HTTP/1.1 {status} Fixture\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len());
                let _ = stream.write_all(response.as_bytes());
            }
        });
        Self {
            port,
            calls,
            mode,
            stop,
            worker: Some(worker),
        }
    }
    fn url(&self) -> String {
        format!("http://127.0.0.1:{}/v1/chat/completions", self.port)
    }
}
impl Drop for Model {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(worker) = self.worker.take() {
            worker.join().unwrap();
        }
    }
}
fn fixture(url: String) -> (tempfile::TempDir, String, String) {
    let root = tempfile::tempdir().unwrap();
    store::initialize(root.path()).unwrap();
    let source = root.path().join("sample.pdf");
    fs::write(&source, b"%PDF-1.7\nQuestion fixture").unwrap();
    let id = store::import_file(root.path(), &source, |_, _| {}).unwrap();
    db(root.path())
        .unwrap()
        .execute(
            "UPDATE papers SET pages=2,title='Methods fixture' WHERE id=?1",
            [&id],
        )
        .unwrap();
    anchors::begin(root.path(), &id).unwrap();
    for (page,text) in [(0,"We propose a compact model. Accuracy reaches 95% on Dataset Alpha."),(1,"Training uses Adam with a learning rate of 0.001. The code is available for reproduction.")] {
        anchors::index_page(root.path(),&id,page,vec![anchors::Input{text:text.into(),quads:vec![[10.,20.,300.,60.]],confidence:"high".into()}]).unwrap();store::index_page(root.path(),&id,page as i64,text).unwrap();
    }
    anchors::finish(root.path(), &id).unwrap();
    let provider = ai::Provider {
        max_output_tokens: None,
        id: uuid::Uuid::new_v4().to_string(),
        name: "Protocol fixture".into(),
        endpoint: url,
        model: "fixture".into(),
        json_mode: false,
        temperature: None,
        transport: "chat_completions".into(),
        codex_path: String::new(),
        runtime_path: String::new(),
    };
    db(root.path())
        .unwrap()
        .execute(
            "INSERT INTO settings VALUES('ai.providers',?1)",
            [serde_json::to_string(&vec![provider.clone()]).unwrap()],
        )
        .unwrap();
    (root, id, provider.id)
}
fn input(id: &str, provider: &str, question: &str) -> Prepare {
    Prepare {
        kind: "ask".into(),
        paper_id: id.into(),
        thread_id: None,
        provider_id: provider.into(),
        question: question.into(),
        scope: "paper".into(),
        selection: vec![],
        context_limit: 2,
    }
}
fn request(preview: &Preview) -> Send {
    Send {
        formula_checked: false,
        id: uuid::Uuid::new_v4().to_string(),
        preview_id: preview.id.clone(),
        source_ids: preview
            .sources
            .iter()
            .map(|source| source.id.clone())
            .collect(),
        allow_remote: false,
        force: false,
    }
}
#[tokio::test]
async fn retrieval_is_local_scoped_and_selected_text_does_not_require_full_index() {
    let model = Model::new();
    let (root, id, provider) = fixture(model.url());
    let preview = prepare(
        root.path(),
        input(&id, &provider, "主要贡献与实验结果是什么？"),
    )
    .unwrap();
    assert!(!preview.sources.is_empty());
    assert!(model.calls.lock().unwrap().is_empty());
    assert!(preview
        .sources
        .iter()
        .all(|source| source.quote.contains("compact") || source.quote.contains("Training")));
    let unrelated = prepare(root.path(), input(&id, &provider, "zzoutsideevidencezz")).unwrap();
    assert!(unrelated.sources.is_empty());
    let background = run(
        root.path(),
        &request(&unrelated),
        unrelated,
        CancellationToken::new(),
    )
    .await
    .unwrap();
    assert_eq!(background.answer.unwrap().sections[0].basis, "knowledge");
    assert_eq!(model.calls.lock().unwrap().len(), 1);
    let mut wrong = request(&preview);
    wrong.source_ids = vec!["other-paper-source".into()];
    assert!(run(
        root.path(),
        &wrong,
        preview.clone(),
        CancellationToken::new()
    )
    .await
    .unwrap_err()
    .contains("未知"));
    anchors::begin(root.path(), &id).unwrap();
    let mut selected = input(&id, &provider, "Explain the selected statement");
    selected.scope = "selection".into();
    selected.selection = vec![ai::Source {
        id: "".into(),
        page: 0,
        quote: "We propose a compact model.".into(),
        quads: vec![[10., 20., 150., 40.]],
    }];
    let selected = prepare(root.path(), selected).unwrap();
    assert_eq!(selected.sources.len(), 1);
    assert_eq!(selected.sources[0].quote, "We propose a compact model.");
}
#[tokio::test]
async fn answers_validate_quotes_cache_offline_and_manage_followup_context() {
    let model = Model::new();
    let (root, id, provider) = fixture(model.url());
    let first = prepare(root.path(), input(&id, &provider, "主要贡献是什么？")).unwrap();
    let first_turn = run(
        root.path(),
        &request(&first),
        first.clone(),
        CancellationToken::new(),
    )
    .await
    .unwrap();
    assert_eq!(first_turn.status, "succeeded");
    assert_eq!(model.calls.lock().unwrap().len(), 1);
    let same = prepare(root.path(), input(&id, &provider, "主要贡献是什么？")).unwrap();
    let cached = run(root.path(), &request(&same), same, CancellationToken::new())
        .await
        .unwrap();
    assert!(cached.cached);
    assert_eq!(model.calls.lock().unwrap().len(), 1);
    let mut followup = input(&id, &provider, "训练使用什么优化器？");
    followup.thread_id = Some(first.thread_id.clone());
    let followup = prepare(root.path(), followup).unwrap();
    assert_eq!(followup.context.len(), 1);
    assert_eq!(followup.context[0].turn_id, first_turn.id);
    let answer = run(
        root.path(),
        &request(&followup),
        followup.clone(),
        CancellationToken::new(),
    )
    .await
    .unwrap();
    assert_eq!(answer.status, "succeeded");
    let mut pronoun = input(&id, &provider, "它为什么有效？");
    pronoun.thread_id = Some(first.thread_id.clone());
    let pronoun = prepare(root.path(), pronoun).unwrap();
    assert!(!pronoun.sources.is_empty());
    assert!(!pronoun.context[0].evidence_ids.is_empty());
    let payload = model.calls.lock().unwrap()[1].clone();
    let body: Value =
        serde_json::from_str(payload["messages"][1]["content"].as_str().unwrap()).unwrap();
    assert_eq!(body["context"].as_array().unwrap().len(), 1);
    assert!(body.to_string().find("quads").is_none());
    assert!(body.to_string().find("sample.pdf").is_none());
    assert!(run(
        root.path(),
        &request(&followup),
        followup,
        CancellationToken::new()
    )
    .await
    .unwrap_err()
    .contains("已有新回答"));
    let history = history(root.path(), &id).unwrap();
    let exported = markdown(&history);
    assert!(exported.contains("第 1 页"));
    assert!(exported.contains("论文证据"));
    drop(model);
    let offline = prepare(root.path(), input(&id, &provider, "主要贡献是什么？")).unwrap();
    assert!(
        run(
            root.path(),
            &request(&offline),
            offline,
            CancellationToken::new()
        )
        .await
        .unwrap()
        .cached
    );
}
#[tokio::test]
async fn invented_citations_and_http_failure_are_not_successes_and_cancellation_is_retryable() {
    let model = Model::new();
    let (root, id, provider) = fixture(model.url());
    model.mode.lock().unwrap().bad_id = true;
    let preview = prepare(root.path(), input(&id, &provider, "论文方法是什么？")).unwrap();
    assert!(run(
        root.path(),
        &request(&preview),
        preview,
        CancellationToken::new()
    )
    .await
    .unwrap_err()
    .contains("未提供"));
    {
        let mut mode = model.mode.lock().unwrap();
        mode.bad_id = false;
        mode.bad_quote = true;
    }
    let preview = prepare(root.path(), input(&id, &provider, "主要贡献是什么？")).unwrap();
    assert!(run(
        root.path(),
        &request(&preview),
        preview,
        CancellationToken::new()
    )
    .await
    .unwrap_err()
    .contains("逐字核对"));
    let rejected = history(root.path(), &id)
        .unwrap()
        .into_iter()
        .flat_map(|thread| thread.turns)
        .collect::<Vec<_>>();
    assert!(rejected.iter().all(|turn| turn.answer.is_none()));
    assert!(rejected.iter().any(|turn| turn
        .unvalidated_output
        .as_deref()
        .is_some_and(|raw| raw.contains("Invented evidence"))));
    {
        let mut mode = model.mode.lock().unwrap();
        mode.bad_quote = false;
        mode.status = 503;
    }
    let preview = prepare(root.path(), input(&id, &provider, "训练如何完成？")).unwrap();
    assert!(run(
        root.path(),
        &request(&preview),
        preview,
        CancellationToken::new()
    )
    .await
    .unwrap_err()
    .contains("503"));
    {
        let mut mode = model.mode.lock().unwrap();
        mode.status = 200;
        mode.delay = 700;
    }
    let preview = prepare(root.path(), input(&id, &provider, "训练使用什么优化器？")).unwrap();
    let cancel = CancellationToken::new();
    let cancellation = cancel.clone();
    let requests = model.calls.clone();
    let previous = requests.lock().unwrap().len();
    let cancel_task = tokio::spawn(async move {
        for _ in 0..100 {
            if requests.lock().unwrap().len() > previous {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        cancellation.cancel();
    });
    assert!(run(root.path(), &request(&preview), preview, cancel)
        .await
        .unwrap_err()
        .contains("取消"));
    cancel_task.await.unwrap();
    assert!(history(root.path(), &id)
        .unwrap()
        .iter()
        .flat_map(|thread| &thread.turns)
        .filter(|turn| turn.status == "canceled")
        .all(|turn| turn.unvalidated_output.is_none()));
    assert!(history(root.path(), &id)
        .unwrap()
        .iter()
        .flat_map(|thread| &thread.turns)
        .all(|turn| turn.answer.is_none()));
    model.mode.lock().unwrap().delay = 0;
    let retry = prepare(root.path(), input(&id, &provider, "训练使用什么优化器？")).unwrap();
    assert_eq!(
        run(
            root.path(),
            &request(&retry),
            retry,
            CancellationToken::new()
        )
        .await
        .unwrap()
        .status,
        "succeeded"
    );
}
#[tokio::test]
async fn remote_authorization_route_changes_and_pdf_changes_are_checked_before_inference() {
    let (root, id, provider) = fixture("https://school.example/v1/chat/completions".into());
    let preview = prepare(root.path(), input(&id, &provider, "主要贡献是什么？")).unwrap();
    assert!(run(
        root.path(),
        &request(&preview),
        preview,
        CancellationToken::new()
    )
    .await
    .unwrap_err()
    .contains("确认"));
    let preview = prepare(root.path(), input(&id, &provider, "主要贡献是什么？")).unwrap();
    let mut changed = ai::provider_for(root.path(), &provider).unwrap();
    changed.model = "changed".into();
    db(root.path())
        .unwrap()
        .execute(
            "UPDATE settings SET value=?1 WHERE key='ai.providers'",
            [serde_json::to_string(&vec![changed]).unwrap()],
        )
        .unwrap();
    assert!(run(
        root.path(),
        &request(&preview),
        preview,
        CancellationToken::new()
    )
    .await
    .unwrap_err()
    .contains("配置已变化"));
    let preview = prepare(root.path(), input(&id, &provider, "主要贡献是什么？")).unwrap();
    let path = store::paper_path(root.path(), &id).unwrap();
    fs::write(path, b"%PDF-1.7\nChanged outside Scholar").unwrap();
    assert!(run(
        root.path(),
        &request(&preview),
        preview,
        CancellationToken::new()
    )
    .await
    .unwrap_err()
    .contains("文档内容"));
}
#[test]
fn saved_ocr_regions_are_retrievable_and_native_text_takes_priority() {
    let (root, id, provider) = fixture("http://127.0.0.1:1/v1/chat/completions".into());
    let original = anchors::read(root.path(), &id).unwrap();
    let first = &original.blocks[0];
    let payload = json!([
        {"text": first.text, "quads": first.quads},
        {"text": "Spectral calibration results for a scanned detector plate.", "quads": [[40.,850.,220.,890.]]}
    ]).to_string();
    db(root.path())
        .unwrap()
        .execute(
            "INSERT INTO ocr_pages(paper_id,page,document_sha,data) VALUES(?1,?2,?3,?4)",
            params![id, first.page_index, first.document_sha, payload],
        )
        .unwrap();
    let supplemented = anchors::read(root.path(), &id).unwrap();
    assert_eq!(supplemented.blocks.len(), original.blocks.len() + 1);
    let preview = prepare(
        root.path(),
        input(&id, &provider, "spectral calibration detector results"),
    )
    .unwrap();
    let recognized = preview
        .sources
        .iter()
        .find(|source| source.origin == "ocr")
        .unwrap();
    assert_eq!(recognized.page, first.page_index);
    assert_eq!(recognized.quads, vec![[40., 850., 220., 890.]]);
}

#[test]
fn insufficient_answers_are_explicit_and_unknown_or_uncited_claims_are_rejected() {
    let (root, id, provider) = fixture("http://127.0.0.1:1/v1/chat/completions".into());
    let preview = prepare(root.path(), input(&id, &provider, "主要贡献是什么？")).unwrap();
    let insufficient = json!({"status":"insufficient","sections":[{"title":"证据不足","text":"原文未提供，无法判断。","basis":"uncertain","evidence":[]}]});
    assert!(validate(&preview, &insufficient.to_string()).is_ok());
    let uncited = json!({"status":"supported","sections":[{"title":"编造","text":"确定结果。","basis":"source","evidence":[]}]});
    assert!(validate(&preview, &uncited.to_string())
        .unwrap_err()
        .contains("缺少"));
    let source = &preview.sources[0];
    let invented = json!({"status":"supported","sections":[{"title":"实验结果","text":"论文报告准确率为 99%。","basis":"source","evidence":[{"block_id":source.id,"quote":source.quote}]}]});
    assert!(validate(&preview, &invented.to_string())
        .unwrap_err()
        .contains("数字"));
    db(root.path())
        .unwrap()
        .execute("UPDATE papers SET deleted=1 WHERE id=?1", [&id])
        .unwrap();
    crate::trash::purge(root.path(), &[id]).unwrap();
    assert_eq!(
        db(root.path())
            .unwrap()
            .query_row("SELECT COUNT(*) FROM qa_previews", [], |row| row
                .get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[tokio::test]
async fn formula_requires_selection_and_review_and_keeps_four_cited_sections() {
    let model = Model::new();
    let (root, id, provider) = fixture(model.url());
    let mut form = input(&id, &provider, "解释原式并提示识别不确定性");
    form.kind = "formula".into();
    assert!(prepare(root.path(), form).unwrap_err().contains("先选中"));
    let mut form = input(&id, &provider, "解释原式并提示识别不确定性");
    form.kind = "formula".into();
    form.scope = "selection".into();
    form.selection = vec![ai::Source {
        id: "".into(),
        page: 0,
        quote: "Attention(Q,K,V) = softmax(QK / �(d)) V".into(),
        quads: vec![[10., 20., 300., 40.]],
    }];
    let preview = prepare(root.path(), form).unwrap();
    assert!(preview.notices.iter().any(|n| n.contains("上下标")));
    let mut send = request(&preview);
    assert!(run(
        root.path(),
        &send,
        preview.clone(),
        CancellationToken::new()
    )
    .await
    .unwrap_err()
    .contains("先核对"));
    assert!(model.calls.lock().unwrap().is_empty());
    send.formula_checked = true;
    let turn = run(
        root.path(),
        &send,
        preview.clone(),
        CancellationToken::new(),
    )
    .await
    .unwrap();
    assert_eq!(turn.answer.unwrap().sections.len(), 4);
    let bad = json!({"status":"insufficient","sections":[{"key":"symbols","title":"无法辨认","text":"原式无法可靠识别，请核对 PDF。","basis":"uncertain","evidence":[]}]});
    assert!(validate(&preview, &bad.to_string()).is_err());
    let uncertain = json!({"status":"insufficient","sections":FORMULA_KEYS.iter().map(|(key,title)|json!({"key":key,"title":title,"text":"无法可靠辨认，请核对原式。","basis":"uncertain","evidence":[]})).collect::<Vec<_>>()});
    assert!(validate(&preview, &uncertain.to_string()).is_ok());
}

#[tokio::test]
async fn report_keeps_eleven_sections_and_separates_author_limits_from_ai_improvements() {
    let model = Model::new();
    let (root, id, provider) = fixture(model.url());
    let mut form = input(&id, &provider, "生成完整档案");
    form.kind = "report".into();
    let preview = prepare(root.path(), form).unwrap();
    assert!(!preview.sources.is_empty());
    assert_eq!(preview.report_sources.len(), 11);
    assert!(preview.context.is_empty());
    assert!(preview.sources.len() <= 24);
    assert!(
        preview
            .sources
            .iter()
            .map(|s| s.quote.chars().count())
            .sum::<usize>()
            <= 20000
    );
    assert!(model.calls.lock().unwrap().is_empty());
    let turn = run(
        root.path(),
        &request(&preview),
        preview.clone(),
        CancellationToken::new(),
    )
    .await
    .unwrap();
    let answer = turn.answer.unwrap();
    assert_eq!(answer.sections.len(), 11);
    assert_eq!(model.calls.lock().unwrap()[0]["max_tokens"], json!(16384));
    let payload: Value = serde_json::from_str(
        model.calls.lock().unwrap()[0]["messages"][1]["content"]
            .as_str()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(payload["report_sections"].as_array().unwrap().len(), 11);
    assert_eq!(answer.sections[9].basis, "inference");
    let mut value = serde_json::to_value(&answer).unwrap();
    value["sections"][9]["basis"] = json!("source");
    assert!(validate(&preview, &value.to_string())
        .unwrap_err()
        .contains("潜在改进"));
    value = serde_json::to_value(&answer).unwrap();
    value["sections"][8]["basis"] = json!("inference");
    assert!(validate(&preview, &value.to_string())
        .unwrap_err()
        .contains("作者局限"));
    value = serde_json::to_value(&answer).unwrap();
    value["sections"].as_array_mut().unwrap().pop();
    assert!(validate(&preview, &value.to_string()).is_err());
    assert!(markdown(&history(root.path(), &id).unwrap()).contains("复现条件"));
}

#[test]
fn report_section_plan_sends_only_selected_evidence_and_changes_only_report_cache() {
    let (root, id, provider) = fixture("http://127.0.0.1:1/v1/chat/completions".into());
    let mut form = input(&id, &provider, "生成研究档案");
    form.kind = "report".into();
    let mut preview = prepare(root.path(), form).unwrap();
    let selected = preview.sources[0].id.clone();
    preview.report_sources.insert(
        "reproduction".into(),
        vec![selected.clone(), "unchecked-source".into()],
    );
    let before = key(&preview).unwrap();
    let payload: Value =
        serde_json::from_str(messages(&preview)[1]["content"].as_str().unwrap()).unwrap();
    let reproduction = payload["report_sections"]
        .as_array()
        .unwrap()
        .iter()
        .find(|section| section["key"] == "reproduction")
        .unwrap();
    assert_eq!(reproduction["evidence_ids"], json!([selected]));
    assert!(!payload.to_string().contains("unchecked-source"));
    preview.report_sources.insert("reproduction".into(), vec![]);
    assert_ne!(before, key(&preview).unwrap());
    preview.kind = "ask".into();
    let original = key(&preview).unwrap();
    preview.report_sources.clear();
    assert_eq!(original, key(&preview).unwrap());
    assert_eq!(prompt_version("ask"), "paper-qa-open-v2");
    assert_eq!(prompt_version("formula"), "formula-context-v1");
    assert_eq!(prompt_version("report"), "report-evidence-v2");
}

#[test]
fn reproduction_must_cite_dataset_and_training_in_its_own_section() {
    let (root, id, provider) = fixture("http://127.0.0.1:1/v1/chat/completions".into());
    let mut form = input(&id, &provider, "生成研究档案");
    form.kind = "report".into();
    let mut preview = prepare(root.path(), form).unwrap();
    let make = |id: &str, text: &str| EvidenceSource {
        origin: String::new(),
        id: id.into(),
        block_id: id.into(),
        page: 0,
        quads: vec![[10., 20., 300., 50.]],
        quote: text.into(),
        confidence: "high".into(),
        excerpted: false,
    };
    preview.sources = vec![
        make("code", "Implementation code is available."),
        make("data", "We trained on the WMT 2014 dataset."),
        make(
            "hardware",
            "The model trains for twelve hours on eight P100 GPUs.",
        ),
    ];
    let mut answer = json!({"status":"supported","sections":REPORT_KEYS.iter().map(|(key,title)|json!({"key":key,"title":title,"text":"原文给出方法。","basis":if *key=="improvements"{"inference"}else{"source"},"evidence":[{"block_id":"code","quote":"Implementation code is available."}]})).collect::<Vec<_>>()});
    answer["sections"][10]["text"] =
        json!("代码可用，数据为 WMT 2014；训练使用 8 块 P100，耗时 12 小时。");
    answer["sections"][10]["evidence"].as_array_mut().unwrap().push(json!({"block_id":"hardware","quote":"The model trains for twelve hours on eight P100 GPUs."}));
    let error = validate(&preview, &answer.to_string()).unwrap_err();
    assert!(error.contains("代码、数据和复现条件"));
    assert!(error.contains("本节"));
    answer["sections"][10]["evidence"]
        .as_array_mut()
        .unwrap()
        .push(json!({"block_id":"data","quote":"We trained on the WMT 2014 dataset."}));
    assert!(validate(&preview, &answer.to_string()).is_ok());
    answer["sections"][10]["text"] = json!("数据为 WMT 2099；训练耗时 12 小时。");
    assert!(validate(&preview, &answer.to_string())
        .unwrap_err()
        .contains("本节"));
}

#[test]
fn small_formula_selection_expands_by_position_and_finds_definitions_without_cross_column_guessing()
{
    let (root, id, provider) = fixture("http://127.0.0.1:1/v1/chat/completions".into());
    anchors::begin(root.path(), &id).unwrap();
    anchors::index_page(
        root.path(),
        &id,
        0,
        vec![
            anchors::Input {
                text: "Attention(Q, K, V) = softmax(QK / sqrt(d)) V".into(),
                quads: vec![[40., 400., 260., 420.]],
                confidence: "high".into(),
            },
            anchors::Input {
                text: "Here Q and K represent queries and keys for the attention function.".into(),
                quads: vec![[40., 435., 260., 475.]],
                confidence: "high".into(),
            },
            anchors::Input {
                text: "Unrelated adjacent column should not be added automatically.".into(),
                quads: vec![[350., 400., 550., 440.]],
                confidence: "high".into(),
            },
        ],
    )
    .unwrap();
    anchors::index_page(
        root.path(),
        &id,
        1,
        vec![anchors::Input {
            text: "The attention function is defined using Q and K matrices.".into(),
            quads: vec![[40., 400., 260., 440.]],
            confidence: "high".into(),
        }],
    )
    .unwrap();
    anchors::finish(root.path(), &id).unwrap();
    let mut form = input(&id, &provider, "解释这个公式");
    form.kind = "formula".into();
    form.scope = "selection".into();
    form.selection = vec![ai::Source {
        id: "".into(),
        page: 0,
        quote: "Q".into(),
        quads: vec![[95., 402., 108., 418.]],
    }];
    let preview = prepare(root.path(), form).unwrap();
    assert!(!preview.formula_review_required);
    assert_eq!(preview.sources[0].quote, "Q");
    assert!(preview
        .sources
        .iter()
        .any(|s| s.origin == "formula" && s.quote.contains("softmax")));
    assert!(preview.sources.iter().any(|s| s.origin == "nearby"));
    assert!(preview
        .sources
        .iter()
        .any(|s| s.origin == "definition" && s.page == 1));
    assert!(preview
        .sources
        .iter()
        .all(|s| !s.quote.contains("Unrelated")));
    assert!(preview.sources.len() <= 8);
    // Overlapping blocks are ambiguous; never complete using the first text match.
    anchors::index_page(
        root.path(),
        &id,
        0,
        vec![
            anchors::Input {
                text: "Q = first".into(),
                quads: vec![[40., 400., 260., 420.]],
                confidence: "high".into(),
            },
            anchors::Input {
                text: "Q = conflicting".into(),
                quads: vec![[40., 400., 260., 420.]],
                confidence: "high".into(),
            },
        ],
    )
    .unwrap();
    let (only_selection, _) =
        formula_context::expand(root.path(), &id, vec![preview.sources[0].clone()]).unwrap();
    assert_eq!(only_selection.len(), 1);
}

#[tokio::test]
async fn literal_line_breaks_and_hardware_identifiers_are_checked_without_treating_them_as_measurements(
) {
    let (root, id, provider) = fixture("http://127.0.0.1:1/v1/chat/completions".into());
    let mut preview = prepare(root.path(), input(&id, &provider, "解释训练硬件")).unwrap();
    preview.sources[0].quote = "Training used P100 GPUs.\nTraining took 3.5 days.".into();
    let mut other = preview.sources[0].clone();
    other.id = "other-source".into();
    other.quote = "The French experiment did not report a hardware model.".into();
    preview.sources.push(other.clone());
    let raw = json!({"status":"supported","sections":[{"title":"训练时间","text":"训练耗时 3.5 天。","basis":"source","evidence":[{"block_id":preview.sources[0].id,"quote":"Training used P100 GPUs.\\nTraining took 3.5 days."}]},{"title":"硬件型号","text":"这段没有说明是 P100。","basis":"source","evidence":[{"block_id":other.id,"quote":other.quote}]}]});
    let answer = validate(&preview, &raw.to_string()).unwrap();
    assert!(answer.sections[0].evidence[0].quote.contains('\n'));
    assert!(!answer.sections[0].evidence[0].quote.contains("\\n"));
    let mut bad = raw.clone();
    bad["sections"][0]["text"] = json!("训练耗时 4.5 天。");
    assert!(validate(&preview, &bad.to_string())
        .unwrap_err()
        .contains("数字"));
    bad = raw.clone();
    bad["sections"][1]["text"] = json!("使用 P200。");
    assert!(validate(&preview, &bad.to_string())
        .unwrap_err()
        .contains("型号"));
    let mut latex = r"\nabla f(x)".to_owned();
    assert!(repair_quote(r"This uses \nabla f(x)", &mut latex));
    assert_eq!(latex, r"\nabla f(x)");
    let mut fabricated = "Training used P100 GPUs.\\nTraining took 99 days.".to_owned();
    assert!(!repair_quote(&preview.sources[0].quote, &mut fabricated));
    let old_request = request(&preview);
    let key = key(&preview).unwrap();
    let record = Turn {
        unvalidated_output: Some(raw.to_string()),
        id: old_request.id,
        preview_id: preview.id.clone(),
        paper_id: id.clone(),
        document_sha: preview.document_sha.clone(),
        thread_id: preview.thread_id.clone(),
        question: preview.question.clone(),
        scope: preview.scope.clone(),
        kind: preview.kind.clone(),
        sources: preview.sources.clone(),
        context_turn_ids: vec![],
        target: preview.target.clone(),
        prompt_version: prompt_version("ask").into(),
        status: "failed".into(),
        answer: None,
        error: Some("old validation".into()),
        cached: false,
        created: store::now(),
    };
    save(root.path(), &record, &key).unwrap();
    let mut retry = request(&preview);
    retry.allow_remote = false;
    let recovered = run(root.path(), &retry, preview, CancellationToken::new())
        .await
        .unwrap();
    assert!(recovered.cached);
    assert!(recovered.unvalidated_output.is_none());
    assert_eq!(recovered.answer.unwrap().sections.len(), 2);
}

#[test]
fn readable_algorithm_text_with_uncertain_layout_is_retrieved_with_page_only_positioning() {
    let (root, id, provider) = fixture("http://127.0.0.1:1/v1/chat/completions".into());
    anchors::index_page(root.path(),&id,0,vec![anchors::Input{text:"Good default settings are β1 = 0.9 and β2 = 0.999. Initial moment estimates are biased towards zero.".into(),quads:vec![[10.,20.,300.,60.]],confidence:"low".into()},anchors::Input{text:"Unreadable � default settings must not be used as evidence.".into(),quads:vec![[10.,80.,300.,100.]],confidence:"low".into()}]).unwrap();
    anchors::index_page(root.path(),&id,1,(0..8).map(|index|anchors::Input{text:format!("Bias moment initialization correction repeated analysis {index}. The moment bias and initialization correction explain biased moments."),quads:vec![[10.,30.+index as f64*12.,300.,40.+index as f64*12.]],confidence:"high".into()}).collect()).unwrap();
    let preview = prepare(
        root.path(),
        input(&id, &provider, "默认超参数与偏差修正是什么？"),
    )
    .unwrap();
    assert!(preview
        .sources
        .iter()
        .any(|source| source.confidence == "low" && source.quote.contains("0.999")));
    assert!(preview
        .sources
        .iter()
        .all(|source| !source.quote.contains('�')));
}

#[test]
fn citation_line_end_hyphens_and_equivalent_count_units_preserve_values() {
    let mut quote = "The WMT English-to-German task reaches 28.4 BLEU.".to_string();
    assert!(repair_quote(
        "The WMT English-\nto-German task reaches 28.4 BLEU.",
        &mut quote
    ));
    let mut invented = "The WMT English-to-German task reaches 38.4 BLEU.".to_string();
    assert!(!repair_quote(
        "The WMT English-\nto-German task reaches 28.4 BLEU.",
        &mut invented
    ));
    assert_eq!(
        numeric_tokens("4.5 million pairs and 37k tokens"),
        numeric_tokens("450 万句对，37000 tokens")
    );
    assert_eq!(
        numeric_tokens("36 million pairs and 32000 tokens"),
        numeric_tokens("3600万句对，32k tokens")
    );
    assert_ne!(
        numeric_tokens("4.5 million pairs"),
        numeric_tokens("450百万句对")
    );
    assert_eq!(numeric_tokens("5 km and 25%"), numeric_tokens("5 and 25%"));
    assert_ne!(numeric_tokens("25%"), numeric_tokens("35%"));
    assert_eq!(
        numeric_tokens("twelve hours on eight GPUs"),
        numeric_tokens("12 hours on 8 GPUs")
    );
    assert!(!numeric_tokens("WMT 2014, 12 hours").is_subset(&numeric_tokens("twelve hours")));
}
