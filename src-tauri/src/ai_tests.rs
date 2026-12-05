use super::*;
use std::{
    fs,
    io::{Read, Write},
    net::TcpListener,
    sync::mpsc,
    thread,
};

fn block() -> Source {
    Source {
        id: "block-a".into(),
        page: 0,
        quads: vec![[10., 20., 100., 40.]],
        quote: "Accuracy was 95% [12] (n = 10).".into(),
    }
}
fn translation(id: &str, text: &str) -> String {
    json!({"blocks":[{"id":id,"translation":text,"uncertain_terms":[]}]}).to_string()
}
fn summary(id: &str, quote: &str) -> String {
    json!({"points":[{"text":"准确率为 95%。","evidence":[{"block_id":id,"quote":quote}]}]})
        .to_string()
}

#[test]
fn unknown_missing_duplicate_and_empty_blocks_are_rejected() {
    let a = block();
    let mut b = a.clone();
    b.id = "block-b".into();
    assert!(validate("translate", &[a.clone()], &translation("wrong", "译文")).is_err());
    assert!(validate("translate", &[a.clone(), b], &translation(&a.id, "译文")).is_err());
    assert!(validate("translate", &[a.clone()], &translation(&a.id, "")).is_err());
    let duplicate =
        json!({"blocks":[{"id":a.id,"translation":"a"},{"id":a.id,"translation":"b"}]}).to_string();
    assert!(validate("translate", &[a.clone(), a], &duplicate).is_err());
}
#[test]
fn changed_numbers_and_citations_produce_visible_warnings() {
    let a = block();
    let (_, warnings) = validate(
        "translate",
        &[a.clone()],
        &translation(&a.id, "准确率为 95% [12]（n = 10）。"),
    )
    .unwrap();
    assert!(warnings.is_empty());
    let (_, warnings) = validate(
        "translate",
        &[a.clone()],
        &translation(&a.id, "准确率为 99%（n = 10）。"),
    )
    .unwrap();
    assert_eq!(warnings.len(), 2);
}

#[test]
fn only_sentence_pairs_covering_exact_original_and_translation_are_saved() {
    let mut source = block();
    source.quote = "The sample is stable.\nThe plot is readable.".into();
    let mut response = json!({"blocks":[{"id":source.id,"translation":"样本稳定。图表可读。","sentences":[
        {"source":"The sample is stable.","translation":"样本稳定。"},
        {"source":"The plot is readable.","translation":"图表可读。"}
    ]}]});
    let (aligned, warnings) =
        validate("translate", &[source.clone()], &response.to_string()).unwrap();
    assert_eq!(aligned.blocks[0].sentences.len(), 2);
    assert!(warnings.is_empty());
    response["blocks"][0]["sentences"][1]["source"] = json!("The graph is readable.");
    let (fallback, warnings) = validate("translate", &[source], &response.to_string()).unwrap();
    assert!(fallback.blocks[0].sentences.is_empty());
    assert_eq!(fallback.blocks[0].translation, "样本稳定。图表可读。");
    assert_eq!(warnings.len(), 1);
}
#[test]
fn common_unit_changes_are_flagged_but_chinese_unit_names_are_allowed() {
    let mut a = block();
    a.quote = "The mass was 5 mg.".into();
    let (_, warnings) = validate(
        "translate",
        &[a.clone()],
        &translation(&a.id, "质量为 5 kg。"),
    )
    .unwrap();
    assert!(warnings.iter().any(|w| w.contains("单位")));
    let (_, warnings) = validate(
        "translate",
        &[a.clone()],
        &translation(&a.id, "质量为 5 毫克。"),
    )
    .unwrap();
    assert!(warnings.is_empty());
}
#[test]
fn summary_requires_real_quote_in_the_referenced_selected_block() {
    let a = block();
    assert!(validate(
        "summarize",
        &[a.clone()],
        &summary(&a.id, "Accuracy was 95%")
    )
    .is_ok());
    assert!(validate(
        "summarize",
        &[a.clone()],
        &summary(&a.id, "The treatment cured every patient.")
    )
    .is_err());
    assert!(validate(
        "summarize",
        &[a.clone()],
        &summary("other-page", "Accuracy was 95%")
    )
    .is_err());
    assert!(validate(
        "summarize",
        &[a],
        "{\"points\":[{\"text\":\"无依据结论\",\"evidence\":[]}]}"
    )
    .is_err());
}
#[test]
fn transport_requires_https_and_forbids_embedded_credentials() {
    for url in [
        "http://example.com/v1/chat/completions",
        "http://localhost.evil/v1/chat/completions",
        "https://user:secret@example.com/api",
        "https://example.com/api?key=secret",
        "file:///tmp/api",
    ] {
        assert!(endpoint(url).is_err(), "{url}");
    }
    assert!(endpoint("https://school.example/api/chat/completions").is_ok());
    assert!(
        endpoint("http://127.0.0.1:1234/v1/chat/completions")
            .unwrap()
            .1
    );
    assert!(endpoint("http://[::1]:1234/v1/chat/completions").unwrap().1);
}

// A tiny loopback protocol fixture, not a real language model.
fn server(
    count: usize,
    status: u16,
    delay: u64,
) -> (String, mpsc::Receiver<Value>, thread::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!(
        "http://{}/v1/chat/completions",
        listener.local_addr().unwrap()
    );
    let (tx, rx) = mpsc::channel();
    let handle = thread::spawn(move || {
        for _ in 0..count {
            let (mut socket, _) = listener.accept().unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(10)))
                .unwrap();
            let mut data = vec![];
            let mut buf = [0u8; 4096];
            let (header_len, len) = loop {
                let n = socket.read(&mut buf).unwrap();
                assert!(n > 0);
                data.extend_from_slice(&buf[..n]);
                if let Some(at) = data.windows(4).position(|b| b == b"\r\n\r\n") {
                    let headers = String::from_utf8_lossy(&data[..at]).to_lowercase();
                    let len: usize = headers
                        .lines()
                        .find_map(|l| l.strip_prefix("content-length:").map(str::trim))
                        .unwrap()
                        .parse()
                        .unwrap();
                    break (at + 4, len);
                }
            };
            while data.len() < header_len + len {
                let n = socket.read(&mut buf).unwrap();
                assert!(n > 0);
                data.extend_from_slice(&buf[..n]);
            }
            let payload: Value =
                serde_json::from_slice(&data[header_len..header_len + len]).unwrap();
            tx.send(payload.clone()).unwrap();
            let selected: Value =
                serde_json::from_str(payload["messages"][1]["content"].as_str().unwrap()).unwrap();
            let blocks = selected["blocks"].as_array().unwrap();
            let result = json!({"blocks":blocks.iter().map(|b|json!({"id":b["id"],"translation":"准确率为 95% [12]（n = 10）。","uncertain_terms":[]})).collect::<Vec<_>>()});
            let body=json!({"choices":[{"finish_reason":"stop","message":{"content":result.to_string()}}]}).to_string();
            thread::sleep(Duration::from_millis(delay));
            let response=format!("HTTP/1.1 {status} Test\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len());
            let _ = socket.write_all(response.as_bytes());
        }
    });
    (url, rx, handle)
}
fn fixture(url: String) -> (tempfile::TempDir, Request) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    store::initialize(root).unwrap();
    let source = root.join("source.pdf");
    fs::write(&source, b"%PDF-1.7\nAI protocol fixture").unwrap();
    let paper_id = store::import_file(root, &source, |_, _| {}).unwrap();
    let provider = Provider {
        max_output_tokens: None,
        id: uuid::Uuid::new_v4().to_string(),
        name: "Protocol fixture (not a model)".into(),
        endpoint: url.clone(),
        model: "fixture-model".into(),
        json_mode: true,
        temperature: Some(0.1),
        transport: "chat_completions".into(),
        codex_path: String::new(),
        runtime_path: String::new(),
    };
    let c = db(root).unwrap();
    c.execute("UPDATE papers SET pages=1 WHERE id=?1", [&paper_id])
        .unwrap();
    c.execute(
        "INSERT INTO settings VALUES('ai.providers',?1)",
        [serde_json::to_string(&vec![provider.clone()]).unwrap()],
    )
    .unwrap();
    let request = Request {
        id: uuid::Uuid::new_v4().to_string(),
        paper_id,
        provider_id: provider.id,
        kind: "translate".into(),
        sources: vec![block()],
        allow_remote: false,
        force: false,
        expected_endpoint: url,
        expected_model: provider.model,
    };
    (dir, request)
}
#[tokio::test]
async fn cache_is_offline_and_regeneration_preserves_local_revisions() {
    let (url, rx, server) = server(2, 200, 0);
    let (dir, mut request) = fixture(url);
    let first = run(dir.path(), &request, CancellationToken::new())
        .await
        .unwrap();
    let captured = rx.recv().unwrap();
    let content = captured["messages"][1]["content"].as_str().unwrap();
    assert!(
        !content.contains("quads") && !content.contains("paper_id") && !content.contains("page")
    );
    let edited = edit_record(
        dir.path(),
        first.id.clone(),
        vec!["本地修订：准确率为 95% [12]，n = 10。".into()],
        None,
    )
    .unwrap();
    assert!(edited.edited_output.is_some());
    assert_eq!(
        edited.output.blocks[0].translation,
        first.output.blocks[0].translation
    );
    assert!(edit_record(dir.path(), first.id.clone(), vec!["覆盖".into()], None).is_err());
    request.sources[0].quads[0][0] += 0.03;
    request.sources[0].quads[0][2] += 0.07;
    let cached = run(dir.path(), &request, CancellationToken::new())
        .await
        .unwrap();
    assert!(cached.cached);
    assert_eq!(cached.id, first.id);
    assert!(cached.edited_output.is_some());
    assert!(rx.try_recv().is_err());
    // A parser's line bounds may shift enough to change the legacy selection ID.
    request.sources[0].quads[0][0] += 4.0;
    request.sources[0].quads[0][2] += 4.0;
    let paper = store::papers(dir.path()).unwrap().remove(0);
    let canonical = sources(&paper, request.sources.clone()).unwrap();
    assert_ne!(canonical[0].id, first.sources[0].id);
    let mapped = run(dir.path(), &request, CancellationToken::new())
        .await
        .unwrap();
    assert!(mapped.cached);
    assert_eq!(mapped.id, first.id);
    assert!(rx.try_recv().is_err());
    let mut changed_provider = providers(dir.path()).unwrap().remove(0);
    changed_provider.temperature = Some(1.9);
    assert!(equivalent_cache(
        dir.path(),
        &paper,
        &request.kind,
        &changed_provider,
        &canonical
    )
    .unwrap()
    .is_none());
    let mut far = canonical.clone();
    far[0].quads[0][0] += 1000.;
    far[0].quads[0][2] += 1000.;
    let provider = providers(dir.path()).unwrap().remove(0);
    assert!(
        equivalent_cache(dir.path(), &paper, &request.kind, &provider, &far)
            .unwrap()
            .is_none()
    );
    request.force = true;
    let next = run(dir.path(), &request, CancellationToken::new())
        .await
        .unwrap();
    assert_ne!(next.id, first.id);
    rx.recv().unwrap();
    server.join().unwrap();
    let all = saved_results(dir.path(), &request.paper_id).unwrap();
    assert_eq!(all.len(), 2);
    assert!(all.iter().any(|r| r.edited_output.is_some()));
    let md = markdown(&all);
    assert!(md.contains("本地修订") && md.contains("Accuracy was") && md.contains("95%"));
    let c = db(dir.path()).unwrap();
    c.execute(
        "UPDATE papers SET deleted=1 WHERE id=?1",
        [&request.paper_id],
    )
    .unwrap();
    crate::trash::purge(dir.path(), &[request.paper_id]).unwrap();
    assert_eq!(
        c.query_row("SELECT count(*) FROM ai_results", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
}
#[tokio::test]
async fn cancellation_and_http_failure_never_create_a_saved_result() {
    let (url, rx, handle) = server(1, 200, 300);
    let (dir, request) = fixture(url);
    let token = CancellationToken::new();
    let trigger = token.clone();
    let cancel = thread::spawn(move || {
        rx.recv_timeout(Duration::from_secs(5)).unwrap();
        trigger.cancel();
    });
    assert!(run(dir.path(), &request, token)
        .await
        .unwrap_err()
        .contains("取消"));
    cancel.join().unwrap();
    handle.join().unwrap();
    assert!(saved_results(dir.path(), &request.paper_id)
        .unwrap()
        .is_empty());
    let (url, _rx, handle) = server(1, 401, 0);
    let (dir, request) = fixture(url);
    assert!(run(dir.path(), &request, CancellationToken::new())
        .await
        .unwrap_err()
        .contains("认证"));
    handle.join().unwrap();
    assert!(saved_results(dir.path(), &request.paper_id)
        .unwrap()
        .is_empty());
}
#[tokio::test]
async fn remote_consent_and_route_changes_are_enforced_before_network() {
    let (dir, mut request) = fixture("https://school.example/v1/chat/completions".into());
    assert!(run(dir.path(), &request, CancellationToken::new())
        .await
        .unwrap_err()
        .contains("确认"));
    request.expected_model = "changed".into();
    request.allow_remote = true;
    assert!(run(dir.path(), &request, CancellationToken::new())
        .await
        .unwrap_err()
        .contains("配置已变化"));
}
#[test]
fn v1_migration_preserves_library_and_creates_a_snapshot() {
    let (dir, request) = fixture("https://school.example/v1/chat/completions".into());
    let c = db(dir.path()).unwrap();
    c.execute_batch("DROP TABLE ai_results; PRAGMA user_version=1;")
        .unwrap();
    store::initialize(dir.path()).unwrap();
    assert_eq!(store::papers(dir.path()).unwrap()[0].id, request.paper_id);
    assert_eq!(
        c.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
            .unwrap(),
        6
    );
    assert_eq!(fs::read_dir(dir.path().join("backups")).unwrap().count(), 1);
}
