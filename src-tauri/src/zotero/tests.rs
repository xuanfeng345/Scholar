use super::*;
use serde_json::json;
use std::{
    io::{Read, Write},
    net::TcpListener,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
};

struct Data {
    server: String,
    status: u16,
    api: String,
    objects: Vec<Value>,
    collections: Vec<Value>,
    requests: Vec<String>,
    switch_after: Option<usize>,
}
struct Fixture {
    port: u16,
    data: Arc<Mutex<Data>>,
    stop: Arc<AtomicBool>,
    worker: Option<thread::JoinHandle<()>>,
}
fn item(k: &str, title: &str, version: i64) -> Value {
    json!({"key":k,"version":version,"library":{"type":"user","id":42},"data":{"key":k,"itemType":"journalArticle","title":title,"creators":[{"creatorType":"author","firstName":"Test","lastName":"Author"}],"date":"2026-11-11","DOI":"10.0000/scholar.fixture","abstractNote":"Original locally generated evidence.","tags":[{"tag":"local"}],"collections":["COLL0002"]}})
}
fn pdf(k: &str, parent: &str) -> Value {
    json!({"key":k,"version":1,"data":{"key":k,"itemType":"attachment","parentItem":parent,"contentType":"application/pdf","linkMode":"imported_file","title":"Original PDF","path":"PRIVATE-PATH-MUST-NOT-BE-EXPOSED"}})
}
impl Fixture {
    fn new() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        listener.set_nonblocking(true).unwrap();
        let data = Arc::new(Mutex::new(Data {
            server: "database-A".into(),
            status: 200,
            api: "3".into(),
            objects: vec![
                item("PAPER001", "First paper", 1),
                pdf("ATTACH01", "PAPER001"),
            ],
            collections: vec![
                json!({"key":"COLL0001","version":1,"data":{"key":"COLL0001","name":"Methods","parentCollection":false}}),
                json!({"key":"COLL0002","version":1,"data":{"key":"COLL0002","name":"Subcollection","parentCollection":"COLL0001"}}),
            ],
            requests: vec![],
            switch_after: None,
        }));
        let stop = Arc::new(AtomicBool::new(false));
        let running = stop.clone();
        let shared = data.clone();
        let worker = thread::spawn(move || {
            while !running.load(Ordering::Relaxed) {
                let Ok((mut stream, _)) = listener.accept() else {
                    thread::sleep(Duration::from_millis(2));
                    continue;
                };
                stream.set_nonblocking(false).unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(2)))
                    .unwrap();
                let mut bytes = vec![];
                let mut buffer = [0u8; 2048];
                while !bytes.windows(4).any(|x| x == b"\r\n\r\n") {
                    let n = stream.read(&mut buffer).unwrap_or(0);
                    if n == 0 {
                        break;
                    }
                    bytes.extend_from_slice(&buffer[..n]);
                }
                let request = String::from_utf8_lossy(&bytes);
                let path = request
                    .lines()
                    .next()
                    .unwrap_or("")
                    .split_whitespace()
                    .nth(1)
                    .unwrap_or("/");
                let mut d = shared.lock().unwrap();
                d.requests
                    .push(request.lines().next().unwrap_or("").to_string());
                if d.switch_after == Some(d.requests.len()) {
                    d.server = "database-B".into();
                }
                let pin = request.lines().find_map(|s| {
                    s.split_once(':')
                        .filter(|(h, _)| h.eq_ignore_ascii_case("Zotero-Server-ID"))
                        .map(|(_, v)| v.trim())
                });
                let code = if pin.is_some_and(|p| p != d.server) {
                    412
                } else {
                    d.status
                };
                let url = reqwest::Url::parse(&format!("http://localhost{path}")).unwrap();
                let query: BTreeMap<_, _> = url
                    .query_pairs()
                    .map(|(k, v)| (k.to_string(), v.to_string()))
                    .collect();
                let collection = url.path().contains("collections");
                let objects = if collection {
                    &d.collections
                } else {
                    &d.objects
                };
                let body = if path == "/api/" {
                    "Local API is running".into()
                } else if query.get("format").is_some_and(|s| s == "versions") {
                    serde_json::to_string(
                        &objects
                            .iter()
                            .map(|v| (v["key"].as_str().unwrap(), v["version"].as_i64().unwrap()))
                            .collect::<BTreeMap<_, _>>(),
                    )
                    .unwrap()
                } else if collection && url.path().split('/').next_back().unwrap().len() == 8 {
                    let k = url.path().split('/').next_back().unwrap();
                    objects
                        .iter()
                        .find(|v| v["key"].as_str() == Some(k))
                        .unwrap()
                        .to_string()
                } else {
                    let keys = query
                        .get("itemKey")
                        .map(|s| s.split(',').collect::<Vec<_>>())
                        .unwrap_or_default();
                    serde_json::to_string(
                        &objects
                            .iter()
                            .filter(|v| keys.contains(&v["key"].as_str().unwrap()))
                            .collect::<Vec<_>>(),
                    )
                    .unwrap()
                };
                let server = if d.server.is_empty() {
                    String::new()
                } else {
                    format!("Zotero-Server-ID: {}\r\n", d.server)
                };
                let response=format!("HTTP/1.1 {code} Fixture\r\nContent-Type: application/json\r\nZotero-API-Version: {}\r\nZotero-Schema-Version: 999\r\n{server}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",d.api,body.len());
                let _ = stream.write_all(response.as_bytes());
            }
        });
        Self {
            port,
            data,
            stop,
            worker: Some(worker),
        }
    }
    fn client(&self) -> LocalApi {
        LocalApi::at(self.port).unwrap()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(worker) = self.worker.take() {
            worker.join().unwrap();
        }
    }
}
fn root() -> tempfile::TempDir {
    let root = tempfile::tempdir().unwrap();
    store::initialize(root.path()).unwrap();
    root
}

#[tokio::test]
async fn capability_probe_distinguishes_disabled_legacy_and_versions() {
    let fixture = Fixture::new();
    let api = fixture.client();
    let status = api.probe().await.unwrap();
    assert_eq!(status.state, "connected");
    assert_eq!(status.schema_version.as_deref(), Some("999"));
    fixture.data.lock().unwrap().status = 403;
    assert!(api.probe().await.unwrap_err().contains("未开启"));
    {
        let mut d = fixture.data.lock().unwrap();
        d.status = 200;
        d.server.clear();
    }
    assert_eq!(api.probe().await.unwrap().state, "legacy");
    fixture.data.lock().unwrap().api = "4".into();
    assert_eq!(api.probe().await.unwrap().state, "unsupported");
    fixture.data.lock().unwrap().status = 302;
    assert!(api.probe().await.unwrap_err().contains("重定向"));
}
// Sync tests use their own async lock because the production bridge allows one sync at a time.
static TEST_SYNC: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
#[tokio::test]
async fn incremental_sync_collections_deletions_and_identity_partition() {
    let _lock = TEST_SYNC.lock().await;
    let root = root();
    let fixture = Fixture::new();
    let api = fixture.client();
    let first = sync(root.path(), &api).await.unwrap();
    assert_eq!(first.items.len(), 1);
    assert_eq!(first.collections.len(), 2);
    assert_eq!(first.collections[1].parent.as_deref(), Some("COLL0001"));
    assert_eq!(first.items[0].authors, "Test Author");
    assert_eq!(first.items[0].year, "2026");
    assert_eq!(first.items[0].attachments.len(), 1);
    assert!(!serde_json::to_string(&first)
        .unwrap()
        .contains("PRIVATE-PATH"));
    fixture.data.lock().unwrap().requests.clear();
    sync(root.path(), &api).await.unwrap();
    assert!(fixture
        .data
        .lock()
        .unwrap()
        .requests
        .iter()
        .all(|p| !p.contains("format=json")));
    {
        let mut d = fixture.data.lock().unwrap();
        d.objects[0]["version"] = json!(2);
        d.objects[0]["data"]["title"] = json!("Updated title");
        d.requests.clear();
    }
    assert_eq!(
        sync(root.path(), &api).await.unwrap().items[0].title,
        "Updated title"
    );
    assert!(fixture
        .data
        .lock()
        .unwrap()
        .requests
        .iter()
        .filter(|p| p.contains("itemKey="))
        .all(|p| !p.contains("ATTACH01")));
    fixture.data.lock().unwrap().objects.remove(0);
    assert!(sync(root.path(), &api).await.unwrap().items[0].missing);
    {
        let mut d = fixture.data.lock().unwrap();
        d.server = "database-B".into();
        d.objects = vec![item("PAPER001", "Different library", 1)];
    }
    let second = sync(root.path(), &api).await.unwrap();
    assert_eq!(second.server_id.as_deref(), Some("database-B"));
    assert_eq!(second.items[0].title, "Different library");
    assert!(second.items[0].attachments.is_empty());
    let count: i64 = db(root.path())
        .unwrap()
        .query_row(
            "SELECT COUNT(*) FROM zotero_objects WHERE server_id='database-A'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 4);
    assert!(fixture
        .data
        .lock()
        .unwrap()
        .requests
        .iter()
        .all(|p| p.starts_with("GET ")));
}
#[tokio::test]
async fn restart_disconnect_and_mid_sync_database_change_preserve_cache() {
    let _lock = TEST_SYNC.lock().await;
    let root = root();
    let fixture = Fixture::new();
    let api = fixture.client();
    sync(root.path(), &api).await.unwrap();
    {
        let mut d = fixture.data.lock().unwrap();
        d.requests.clear();
        d.switch_after = Some(3);
    }
    assert!(sync(root.path(), &api).await.is_err());
    assert_eq!(
        snapshot(root.path()).unwrap().server_id.as_deref(),
        Some("database-A")
    );
    {
        let mut d = fixture.data.lock().unwrap();
        d.server.clear();
        d.switch_after = None;
    }
    assert!(sync(root.path(), &api)
        .await
        .unwrap_err()
        .contains("数据库身份"));
    drop(fixture);
    assert!(api.probe().await.is_err());
    assert_eq!(snapshot(root.path()).unwrap().items[0].title, "First paper");
}
#[tokio::test]
async fn in_place_attachment_dedup_copy_and_delete_preserve_source_and_cache() {
    let _lock = TEST_SYNC.lock().await;
    let root = root();
    let fixture = Fixture::new();
    sync(root.path(), &fixture.client()).await.unwrap();
    let source = root.path().join("original-zotero.pdf");
    fs::write(&source, b"%PDF-1.7\nOriginal fixture").unwrap();
    let id = attach(root.path(), "database-A", "PAPER001", "ATTACH01", &source).unwrap();
    assert!(store::papers(root.path()).unwrap()[0].external);
    assert_eq!(fs::read_dir(root.path().join("papers")).unwrap().count(), 0);
    let c = db(root.path()).unwrap();
    c.execute("INSERT INTO ai_results(id,cache_key,paper_id,created,data) VALUES('cache','same',?1,1,'retained')",[&id]).unwrap();
    assert_eq!(
        attach(root.path(), "database-A", "PAPER001", "ATTACH01", &source).unwrap(),
        id
    );
    sync(root.path(), &fixture.client()).await.unwrap();
    let cache: String = c
        .query_row("SELECT data FROM ai_results WHERE id='cache'", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(cache, "retained");
    assert_eq!(
        store::paper_path(root.path(), &id).unwrap(),
        source.canonicalize().unwrap()
    );
    fs::write(&source, b"%PDF-1.7\nReplaced content").unwrap();
    assert!(store::paper_path(root.path(), &id)
        .unwrap_err()
        .contains("已变化"));
    let new = attach(root.path(), "database-A", "PAPER001", "ATTACH01", &source).unwrap();
    assert_ne!(new, id);
    store::import_file(root.path(), &source, |_, _| {}).unwrap();
    assert!(
        !store::papers(root.path())
            .unwrap()
            .iter()
            .find(|p| p.id == new)
            .unwrap()
            .external
    );
    c.execute("UPDATE papers SET deleted=1 WHERE id=?1", [&id])
        .unwrap();
    crate::trash::purge(root.path(), &[id]).unwrap();
    assert!(source.exists());
}
#[test]
fn attachment_paths_reject_remote_non_pdf_and_links() {
    for url in [
        "https://example.com/x.pdf",
        "file://server/share/x.pdf",
        "file:///C:/x.pdf?secret=1",
        "file:///C:/x.pdf#part",
        "file:///C:/x.pdf%00",
        "file:////server/share/x.pdf",
        "file:///C:/secret:alternate.pdf",
    ] {
        assert!(path_from_url(url).is_err());
    }
    let root = root();
    let source = root.path().join("fake.pdf");
    fs::write(&source, b"not a pdf").unwrap();
    assert!(validate_pdf(&source).unwrap_err().contains("文件头"));
    assert!(validate_pdf(Path::new("relative.pdf")).is_err());
    #[cfg(windows)]
    {
        let target = root.path().join("target");
        fs::create_dir(&target).unwrap();
        fs::write(target.join("a.pdf"), b"%PDF-1.7\nfixture").unwrap();
        let junction = root.path().join("junction");
        let status = std::process::Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .arg(&junction)
            .arg(&target)
            .output()
            .unwrap();
        assert!(status.status.success());
        assert!(validate_pdf(&junction.join("a.pdf"))
            .unwrap_err()
            .contains("联接"));
        fs::remove_dir(junction).unwrap();
    }
}

#[tokio::test]
async fn standalone_pdf_items_are_readable_and_keep_stable_attachment_identity() {
    let _lock = TEST_SYNC.lock().await;
    let root = root();
    let fixture = Fixture::new();
    {
        let mut d = fixture.data.lock().unwrap();
        let mut file = pdf("SINGLE01", "unused");
        file["data"].as_object_mut().unwrap().remove("parentItem");
        d.objects = vec![file];
    }
    let data = sync(root.path(), &fixture.client()).await.unwrap();
    assert_eq!(data.items.len(), 1);
    assert_eq!(data.items[0].attachments[0].key, "SINGLE01");
    let source = root.path().join("standalone.pdf");
    fs::write(&source, b"%PDF-1.7\nstandalone fixture").unwrap();
    let id = attach(root.path(), "database-A", "SINGLE01", "SINGLE01", &source).unwrap();
    assert_eq!(
        store::paper_path(root.path(), &id).unwrap(),
        source.canonicalize().unwrap()
    );
}
#[test]
fn v2_migration_preserves_library_and_snapshot() {
    let root = root();
    let source = root.path().join("a.pdf");
    fs::write(&source, b"%PDF-1.7\nfixture").unwrap();
    let id = store::import_file(root.path(), &source, |_, _| {}).unwrap();
    let c = db(root.path()).unwrap();
    c.execute_batch("DROP TABLE external_files;DROP TABLE zotero_links;DROP TABLE zotero_objects;DROP TABLE zotero_libraries;PRAGMA user_version=2;").unwrap();
    store::initialize(root.path()).unwrap();
    assert_eq!(store::papers(root.path()).unwrap()[0].id, id);
    assert_eq!(
        fs::read_dir(root.path().join("backups")).unwrap().count(),
        1
    );
}
