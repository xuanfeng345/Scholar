//! GET-only bridge to the official local API. No Zotero database discovery or writes.
use crate::{
    store::{self, db, err, Result},
    AppState,
};
use reqwest::{Client, Response};
use rusqlite::{params, OptionalExtension};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::OnceLock,
    time::Duration,
};
use tauri::State;

const LIBRARY: &str = "users/0";
const MAX_BODY: usize = 16 * 1024 * 1024;
static SYNC_LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();

struct LocalApi {
    client: Client,
    base: String,
}
impl LocalApi {
    fn new() -> Result<Self> {
        Self::at(23119)
    }
    fn at(port: u16) -> Result<Self> {
        Ok(Self {
            client: Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .connect_timeout(Duration::from_secs(2))
                .timeout(Duration::from_secs(15))
                .build()
                .map_err(|_| "无法初始化 Zotero 本地连接")?,
            base: format!("http://127.0.0.1:{port}/api/"),
        })
    }
    async fn get(&self, path: &str, server: Option<&str>) -> Result<Response> {
        // Paths are assembled only from fixed endpoints and validated API keys.
        let mut request = self.client.get(format!("{}{path}", self.base));
        if let Some(server) = server {
            request = request
                .header("Zotero-API-Version", "3")
                .header("Zotero-Server-ID", server);
        }
        let response = request
            .send()
            .await
            .map_err(|_| "无法连接 Zotero：请启动 Zotero，并检查本地 API 设置")?;
        match response.status().as_u16() {
            200 => {}
            403 => return Err(
                "Zotero 本地 API 未开启：设置 → 高级 → 允许此计算机上的其他应用程序与 Zotero 通信"
                    .into(),
            ),
            412 => return Err("Zotero 数据库已切换，本次刷新未写入；请重新连接".into()),
            404 => return Err("Zotero 条目或附件已不存在，请刷新文献列表".into()),
            300..=399 => return Err("Zotero 返回了重定向，已拒绝自动访问其他地址".into()),
            code => return Err(format!("Zotero 本地 API 返回 HTTP {code}，请稍后重试")),
        }
        if let Some(server) = server {
            if header(&response, "Zotero-Server-ID").as_deref() != Some(server) {
                return Err("Zotero 数据库身份变化，本次结果已丢弃".into());
            }
        }
        Ok(response)
    }
    async fn bytes(response: Response) -> Result<Vec<u8>> {
        if response
            .content_length()
            .is_some_and(|n| n > MAX_BODY as u64)
        {
            return Err("Zotero 响应过大，请缩小文献库后重试".into());
        }
        let mut response = response;
        let mut bytes = vec![];
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| "读取 Zotero 响应失败，请重试")?
        {
            if bytes.len() + chunk.len() > MAX_BODY {
                return Err("Zotero 响应超过安全上限".into());
            }
            bytes.extend_from_slice(&chunk);
        }
        Ok(bytes)
    }
    async fn json(&self, path: &str, server: &str) -> Result<Value> {
        serde_json::from_slice(&Self::bytes(self.get(path, Some(server)).await?).await?)
            .map_err(|_| "Zotero 返回的数据格式不兼容".into())
    }
    async fn probe(&self) -> Result<Connection> {
        let response = self.get("", None).await?;
        let api = header(&response, "Zotero-API-Version");
        let schema = header(&response, "Zotero-Schema-Version");
        let server = header(&response, "Zotero-Server-ID").filter(|s| {
            !s.is_empty()
                && s.len() <= 256
                && s.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
        });
        Ok(Connection {
            state: if api.as_deref()!=Some("3") {"unsupported"} else if server.is_none() {"legacy"} else {"connected"}.into(),
            message: if api.as_deref()!=Some("3") {"此 Zotero API 版本尚未兼容，只保留本地缓存"}
                else if server.is_none() {"此版本未提供可靠的数据库身份。为避免切库混淆，暂不建立持久关联；请升级支持 Zotero-Server-ID 的版本"}
                else {"已连接 · 官方本地 API · 只读，无需云端 API Key"}.into(),
            api_version:api,schema_version:schema,server_id:server,read_only:true,
        })
    }
}
fn header(response: &Response, name: &str) -> Option<String> {
    response
        .headers()
        .get(name)?
        .to_str()
        .ok()
        .map(str::to_owned)
}
fn valid_key(key: &str) -> bool {
    key.len() == 8
        && key
            .bytes()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
}
fn key(key: &str) -> Result<()> {
    if valid_key(key) {
        Ok(())
    } else {
        Err("Zotero 条目标识无效".into())
    }
}
fn text(value: &Value, field: &str) -> String {
    value[field].as_str().unwrap_or("").to_owned()
}

#[derive(Serialize, Debug)]
pub struct Connection {
    pub state: String,
    pub message: String,
    pub api_version: Option<String>,
    pub schema_version: Option<String>,
    pub server_id: Option<String>,
    pub read_only: bool,
}
#[tauri::command]
pub async fn zotero_status() -> Connection {
    match LocalApi::new() {
        Ok(api) => match api.probe().await {
            Ok(status) => return status,
            Err(message) => Connection {
                state: if message.contains("未开启") {
                    "disabled"
                } else {
                    "offline"
                }
                .into(),
                message,
                api_version: None,
                schema_version: None,
                server_id: None,
                read_only: true,
            },
        },
        Err(message) => Connection {
            state: "offline".into(),
            message,
            api_version: None,
            schema_version: None,
            server_id: None,
            read_only: true,
        },
    }
}

#[derive(Serialize, Debug)]
pub struct Attachment {
    pub key: String,
    pub title: String,
    pub paper_id: Option<String>,
    pub detached: bool,
    pub managed_copy: bool,
}
#[derive(Serialize, Debug)]
pub struct Item {
    pub key: String,
    pub title: String,
    pub authors: String,
    pub year: String,
    pub doi: String,
    pub abstract_text: String,
    pub tags: Vec<String>,
    pub collections: Vec<String>,
    pub attachments: Vec<Attachment>,
    pub missing: bool,
}
#[derive(Serialize, Debug)]
pub struct Collection {
    pub key: String,
    pub name: String,
    pub parent: Option<String>,
}
#[derive(Serialize, Debug)]
pub struct Snapshot {
    pub server_id: Option<String>,
    pub library_id: String,
    pub items: Vec<Item>,
    pub collections: Vec<Collection>,
    pub last_sync: i64,
}

fn active_server(root: &Path) -> Result<Option<String>> {
    db(root)?
        .query_row(
            "SELECT value FROM settings WHERE key='zotero.active_server'",
            [],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)
}
pub fn snapshot(root: &Path) -> Result<Snapshot> {
    let mut result = Snapshot {
        server_id: active_server(root)?,
        library_id: LIBRARY.into(),
        items: vec![],
        collections: vec![],
        last_sync: 0,
    };
    let Some(server) = &result.server_id else {
        return Ok(result);
    };
    let c = db(root)?;
    result.last_sync = c
        .query_row(
            "SELECT last_sync FROM zotero_libraries WHERE server_id=?1 AND library_id=?2",
            params![server, LIBRARY],
            |r| r.get(0),
        )
        .unwrap_or(0);
    let mut stmt=c.prepare("SELECT kind,item_key,data,present FROM zotero_objects WHERE server_id=?1 AND library_id=?2").map_err(err)?;
    let objects = stmt
        .query_map(params![server, LIBRARY], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, bool>(3)?,
            ))
        })
        .map_err(err)?
        .collect::<std::result::Result<Vec<_>, _>>()
        .map_err(err)?;
    let objects: Vec<_> = objects
        .into_iter()
        .map(|(kind, key, data, present)| {
            Ok((
                kind,
                key,
                serde_json::from_str::<Value>(&data).map_err(err)?,
                present,
            ))
        })
        .collect::<Result<_>>()?;
    let mut children: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
    for (index, (kind, k, object, present)) in objects.iter().enumerate() {
        if kind == "items"
            && *present
            && object["data"]["contentType"].as_str() == Some("application/pdf")
        {
            children
                .entry(object["data"]["parentItem"].as_str().unwrap_or(k))
                .or_default()
                .push(index);
        }
    }
    let mut links_stmt=c.prepare("SELECT attachment_key,paper_id,detached,EXISTS(SELECT 1 FROM papers WHERE id=zotero_links.paper_id AND NOT EXISTS(SELECT 1 FROM external_files WHERE paper_id=papers.id)) FROM zotero_links WHERE server_id=?1 AND library_id=?2").map_err(err)?;
    let links: BTreeMap<String, (Option<String>, bool, bool)> = links_stmt
        .query_map(params![server, LIBRARY], |r| {
            Ok((r.get(0)?, (r.get(1)?, r.get(2)?, r.get(3)?)))
        })
        .map_err(err)?
        .collect::<std::result::Result<_, _>>()
        .map_err(err)?;
    let years = regex::Regex::new(r"\b\d{4}\b").unwrap();
    for (kind, k, object, present) in &objects {
        let data = &object["data"];
        if kind == "collections" && *present {
            result.collections.push(Collection {
                key: k.clone(),
                name: text(data, "name"),
                parent: data["parentCollection"].as_str().map(str::to_owned),
            });
        }
        if kind != "items"
            || matches!(data["itemType"].as_str(), Some("note" | "annotation"))
            || data["itemType"].as_str() == Some("attachment")
                && (data["parentItem"].is_string()
                    || data["contentType"].as_str() != Some("application/pdf"))
        {
            continue;
        }
        let authors = data["creators"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|v| {
                let name = text(v, "name");
                if !name.is_empty() {
                    name
                } else {
                    format!("{} {}", text(v, "firstName"), text(v, "lastName"))
                        .trim()
                        .to_string()
                }
            })
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(", ");
        let mut attachments = vec![];
        for index in children.get(k.as_str()).into_iter().flatten() {
            let (_, ak, child, _) = &objects[*index];
            let (paper_id, detached, managed_copy) =
                links.get(ak).cloned().unwrap_or((None, false, false));
            attachments.push(Attachment {
                key: ak.clone(),
                title: text(&child["data"], "title"),
                paper_id,
                detached,
                managed_copy,
            });
        }
        let date = text(data, "date");
        let year = years
            .find(&date)
            .map(|m| m.as_str())
            .unwrap_or("")
            .to_owned();
        result.items.push(Item {
            key: k.clone(),
            title: text(data, "title"),
            authors,
            year,
            doi: text(data, "DOI"),
            abstract_text: text(data, "abstractNote"),
            tags: data["tags"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|v| v["tag"].as_str().map(str::to_owned))
                .collect(),
            collections: data["collections"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|v| v.as_str().map(str::to_owned))
                .collect(),
            attachments,
            missing: !*present,
        });
    }
    result.items.sort_by(|a, b| a.title.cmp(&b.title));
    result.collections.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(result)
}
#[tauri::command]
pub async fn zotero_cached(state: State<'_, AppState>) -> Result<Snapshot> {
    let root = state.root.clone();
    tauri::async_runtime::spawn_blocking(move || snapshot(&root))
        .await
        .map_err(err)?
}

async fn versions(api: &LocalApi, server: &str, kind: &str) -> Result<BTreeMap<String, i64>> {
    let data = api
        .json(&format!("{LIBRARY}/{kind}?format=versions"), server)
        .await?;
    let map = data.as_object().ok_or("Zotero 版本列表格式不兼容")?;
    if map.len() > 100000 {
        return Err("文献库超过当前同步上限（10 万条）".into());
    }
    map.iter()
        .map(|(k, v)| {
            key(k)?;
            let version = v
                .as_i64()
                .filter(|v| *v >= 0)
                .ok_or("Zotero 对象版本无效")?;
            Ok((k.clone(), version))
        })
        .collect()
}
async fn sync(root: &Path, api: &LocalApi) -> Result<Snapshot> {
    let _guard = SYNC_LOCK
        .get_or_init(|| tokio::sync::Mutex::new(()))
        .try_lock()
        .map_err(|_| "Zotero 刷新正在进行，请稍候")?;
    let status = api.probe().await?;
    if status.state != "connected" {
        return Err(status.message);
    }
    let server = status.server_id.ok_or("缺少 Zotero 数据库身份")?;
    let mut batches = vec![];
    for kind in ["items", "collections"] {
        let remote = versions(api, &server, kind).await?;
        let old: BTreeMap<String, i64> = {
            let c = db(root)?;
            let mut stmt=c.prepare("SELECT item_key,version FROM zotero_objects WHERE server_id=?1 AND library_id=?2 AND kind=?3 AND present=1").map_err(err)?;
            let values = stmt
                .query_map(params![server, LIBRARY, kind], |r| {
                    Ok((r.get(0)?, r.get(1)?))
                })
                .map_err(err)?
                .collect::<std::result::Result<_, _>>()
                .map_err(err)?;
            values
        };
        let changed: Vec<_> = remote
            .iter()
            .filter(|(k, v)| old.get(*k) != Some(*v))
            .map(|(k, _)| k.clone())
            .collect();
        let mut updates = vec![];
        for chunk in changed.chunks(50) {
            let data = if kind == "items" {
                api.json(
                    &format!(
                        "{LIBRARY}/items?format=json&itemKey={}&limit=100",
                        chunk.join(",")
                    ),
                    &server,
                )
                .await?
            } else {
                let mut objects = vec![];
                for k in chunk {
                    objects.push(
                        api.json(&format!("{LIBRARY}/collections/{k}?format=json"), &server)
                            .await?,
                    );
                }
                Value::Array(objects)
            };
            let array = data.as_array().ok_or("Zotero 对象列表格式不兼容")?;
            if array.len() != chunk.len() {
                return Err("Zotero 文献在刷新中发生变化，请重试；本地缓存未覆盖".into());
            }
            let mut seen = std::collections::HashSet::new();
            for object in array {
                let k = object["key"].as_str().ok_or("Zotero 对象缺少标识")?;
                if !chunk.iter().any(|x| x == k)
                    || !seen.insert(k)
                    || object["version"].as_i64() != remote.get(k).copied()
                    || object["data"].as_object().is_none()
                    || object["data"]["key"].as_str().is_some_and(|v| v != k)
                {
                    return Err("Zotero 版本或标识已变化，请重试".into());
                }
                updates.push((
                    k.to_string(),
                    remote[k],
                    serde_json::to_string(object).map_err(err)?,
                ));
            }
        }
        batches.push((kind, remote, updates));
    }
    // Detect edits or a database replacement during the complete snapshot.
    for (kind, remote, _) in &batches {
        if &versions(api, &server, kind).await? != remote {
            return Err("Zotero 在读取期间有更新，请再刷新；旧缓存保持不变".into());
        }
    }
    let mut c = db(root)?;
    let tx = c.transaction().map_err(err)?;
    let mut version = 0;
    for (kind, remote, updates) in batches {
        tx.execute(
            "UPDATE zotero_objects SET present=0 WHERE server_id=?1 AND library_id=?2 AND kind=?3",
            params![server, LIBRARY, kind],
        )
        .map_err(err)?;
        for (k, v, data) in updates {
            tx.execute("INSERT INTO zotero_objects(server_id,library_id,kind,item_key,version,data,present) VALUES(?1,?2,?3,?4,?5,?6,1) ON CONFLICT(server_id,library_id,kind,item_key) DO UPDATE SET version=excluded.version,data=excluded.data,present=1",params![server,LIBRARY,kind,k,v,data]).map_err(err)?;
        }
        for (k, v) in remote {
            version = version.max(v);
            tx.execute("UPDATE zotero_objects SET present=1 WHERE server_id=?1 AND library_id=?2 AND kind=?3 AND item_key=?4",params![server,LIBRARY,kind,k]).map_err(err)?;
        }
    }
    // Refresh only the bibliographic mirror of externally managed papers.
    // Reading progress, Scholar collections, annotations and AI results are untouched.
    let mirrors = {
        let mut statement=tx.prepare("SELECT p.id,o.data FROM papers p JOIN external_files f ON f.paper_id=p.id JOIN zotero_links l ON l.paper_id=p.id AND l.detached=0 JOIN zotero_objects o ON o.server_id=l.server_id AND o.library_id=l.library_id AND o.item_key=l.item_key AND o.kind='items' AND o.present=1 WHERE l.server_id=?1 AND l.library_id=?2 ORDER BY l.item_key").map_err(err)?;
        let rows = statement
            .query_map(params![server, LIBRARY], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })
            .map_err(err)?
            .collect::<std::result::Result<Vec<_>, _>>()
            .map_err(err)?;
        rows
    };
    let mut mirrored = std::collections::HashSet::new();
    let years = regex::Regex::new(r"\b\d{4}\b").unwrap();
    for (id, object) in mirrors {
        if !mirrored.insert(id.clone()) {
            continue;
        }
        let object: Value = serde_json::from_str(&object).map_err(err)?;
        let data = &object["data"];
        let title = text(data, "title");
        let date = text(data, "date");
        let year = years.find(&date).map(|m| m.as_str()).unwrap_or("");
        let authors = data["creators"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|v| {
                if v["name"].is_string() {
                    text(v, "name")
                } else {
                    format!("{} {}", text(v, "firstName"), text(v, "lastName"))
                        .trim()
                        .to_string()
                }
            })
            .collect::<Vec<_>>()
            .join(", ");
        let tags = data["tags"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|v| v["tag"].as_str())
            .collect::<Vec<_>>()
            .join(" ");
        tx.execute(
            "UPDATE papers SET title=?1,authors=?2,year=?3,tags=?4 WHERE id=?5",
            params![title, authors, year, tags, id],
        )
        .map_err(err)?;
        tx.execute(
            "DELETE FROM search WHERE paper_id=?1 AND source='metadata'",
            [&id],
        )
        .map_err(err)?;
        tx.execute(
            "INSERT INTO search(paper_id,page,source,text) VALUES(?1,-1,'metadata',?2)",
            params![
                id,
                store::search_form(&format!("{title} {authors} {year} {tags}"))
            ],
        )
        .map_err(err)?;
    }
    tx.execute("INSERT INTO zotero_libraries(server_id,library_id,version,last_sync) VALUES(?1,?2,?3,?4) ON CONFLICT(server_id,library_id) DO UPDATE SET version=excluded.version,last_sync=excluded.last_sync",params![server,LIBRARY,version,store::now()]).map_err(err)?;
    tx.execute(
        "INSERT OR REPLACE INTO settings(key,value) VALUES('zotero.active_server',?1)",
        [&server],
    )
    .map_err(err)?;
    tx.commit().map_err(err)?;
    snapshot(root)
}
#[tauri::command]
pub async fn zotero_sync(state: State<'_, AppState>) -> Result<Snapshot> {
    tokio::time::timeout(
        Duration::from_secs(120),
        sync(&state.root, &LocalApi::new()?),
    )
    .await
    .map_err(|_| "Zotero 刷新超时，本地缓存未覆盖，请重试")?
}

fn path_from_url(value: &str) -> Result<PathBuf> {
    if value.len() > 32768 || value.chars().any(|c| c == '\0' || c == '\r' || c == '\n') {
        return Err("附件路径无效".into());
    }
    let url = reqwest::Url::parse(value.trim()).map_err(|_| "Zotero 附件地址无效")?;
    if url.scheme() != "file"
        || url.host_str().is_some_and(|s| !s.is_empty())
        || url.query().is_some()
        || url.fragment().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("仅允许 Zotero 返回的本机 PDF 路径，不访问网络共享或远程地址".into());
    }
    let path = url.to_file_path().map_err(|_| "附件路径无法识别")?;
    if path.to_string_lossy().contains('\0') {
        return Err("附件路径无效".into());
    }
    local_disk(&path)?;
    Ok(path)
}
fn local_disk(path: &Path) -> Result<()> {
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        if !matches!(path.components().next(),Some(Component::Prefix(prefix)) if matches!(prefix.kind(),Prefix::Disk(_)|Prefix::VerbatimDisk(_)))
        {
            return Err("只允许本机磁盘附件，不访问网络共享或设备路径".into());
        }
        if path.components().skip(1).any(
            |part| matches!(part,Component::Normal(name) if name.to_string_lossy().contains(':')),
        ) {
            return Err("附件路径含备用数据流，已拒绝访问".into());
        }
    }
    #[cfg(not(windows))]
    if !path.is_absolute() {
        return Err("附件路径必须是绝对路径".into());
    }
    Ok(())
}
pub fn validate_pdf(path: &Path) -> Result<(PathBuf, String, u64)> {
    local_disk(path)?;
    if !path.is_absolute()
        || path
            .extension()
            .and_then(|s| s.to_str())
            .is_none_or(|s| !s.eq_ignore_ascii_case("pdf"))
    {
        return Err("附件必须是本机 PDF 文件".into());
    }
    for component in path.ancestors() {
        let meta = fs::symlink_metadata(component)
            .map_err(|_| "Zotero 附件不可用：可能被移动、未下载或没有读取权限")?;
        let linked = meta.file_type().is_symlink();
        #[cfg(windows)]
        let linked = {
            use std::os::windows::fs::MetadataExt;
            linked || meta.file_attributes() & 0x400 != 0
        };
        if linked {
            return Err("附件路径含符号链接或目录联接，请在 Zotero 中关联实际 PDF 文件".into());
        }
    }
    let canonical = path.canonicalize().map_err(|_| "附件路径不可用")?;
    #[cfg(windows)]
    if canonical.to_string_lossy().starts_with(r"\\?\UNC\") {
        return Err("不允许网络共享附件".into());
    }
    let mut file = fs::File::open(&canonical).map_err(|_| "附件无法读取")?;
    let meta = file.metadata().map_err(|_| "附件信息不可用")?;
    if !meta.is_file() || meta.len() < 5 || meta.len() > 2 * 1024 * 1024 * 1024 {
        return Err("附件不是有效 PDF 或超过 2 GB".into());
    }
    let mut hasher = Sha256::new();
    let mut buffer = vec![0; 1024 * 1024];
    let mut first = true;
    loop {
        let n = file.read(&mut buffer).map_err(|_| "读取 PDF 失败")?;
        if n == 0 {
            break;
        }
        if first && !buffer[..n.min(1024)].windows(5).any(|w| w == b"%PDF-") {
            return Err("附件不含有效 PDF 文件头".into());
        }
        first = false;
        hasher.update(&buffer[..n]);
    }
    Ok((canonical, format!("{:x}", hasher.finalize()), meta.len()))
}

fn linked_data(
    root: &Path,
    server: &str,
    parent: &str,
    attachment: &str,
) -> Result<(Value, Value)> {
    key(parent)?;
    key(attachment)?;
    let c = db(root)?;
    let get = |k: &str| -> Result<Value> {
        let data:String=c.query_row("SELECT data FROM zotero_objects WHERE server_id=?1 AND library_id=?2 AND kind='items' AND item_key=?3 AND present=1",params![server,LIBRARY,k],|r|r.get(0)).map_err(|_|"Zotero 条目已移除，请刷新")?;
        serde_json::from_str(&data).map_err(err)
    };
    let item = get(parent)?;
    let file = get(attachment)?;
    if !(file["data"]["parentItem"].as_str() == Some(parent)
        || parent == attachment && file["data"]["parentItem"].is_null())
        || file["data"]["contentType"].as_str() != Some("application/pdf")
        || !matches!(
            file["data"]["linkMode"].as_str(),
            Some("imported_file" | "imported_url" | "linked_file")
        )
    {
        return Err("此 PDF 附件与当前文献不匹配".into());
    }
    Ok((item, file))
}
fn attach(
    root: &Path,
    server: &str,
    parent: &str,
    attachment: &str,
    path: &Path,
) -> Result<String> {
    let (item, _) = linked_data(root, server, parent, attachment)?;
    let (canonical, sha, size) = validate_pdf(path)?;
    let mut c = db(root)?;
    let tx = c.transaction().map_err(err)?;
    let existing: Option<String> = tx
        .query_row("SELECT id FROM papers WHERE sha=?1", [&sha], |r| r.get(0))
        .optional()
        .map_err(err)?;
    let id = existing
        .clone()
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    if existing.is_none() {
        let data = &item["data"];
        let title = text(data, "title");
        let authors = data["creators"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|v| {
                if v["name"].is_string() {
                    text(v, "name")
                } else {
                    format!("{} {}", text(v, "firstName"), text(v, "lastName"))
                        .trim()
                        .to_owned()
                }
            })
            .collect::<Vec<_>>()
            .join(", ");
        let date = text(data, "date");
        let year = regex::Regex::new(r"\b\d{4}\b")
            .unwrap()
            .find(&date)
            .map(|m| m.as_str())
            .unwrap_or("")
            .to_owned();
        let tags = data["tags"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|v| v["tag"].as_str())
            .collect::<Vec<_>>()
            .join(" ");
        tx.execute("INSERT INTO papers(id,sha,title,authors,year,tags,size,created,updated) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?8)",params![id,sha,title,authors,year,tags,size as i64,store::now()]).map_err(err)?;
        tx.execute(
            "INSERT INTO search(paper_id,page,source,text) VALUES(?1,-1,'metadata',?2)",
            params![id, store::search_form(&format!("{title} {authors} {tags}"))],
        )
        .map_err(err)?;
        tx.execute(
            "INSERT INTO external_files(paper_id,path) VALUES(?1,?2)",
            params![id, canonical.to_string_lossy()],
        )
        .map_err(err)?;
    } else {
        // A managed copy is never replaced by an external path. Same content shares caches.
        tx.execute(
            "UPDATE external_files SET path=?1 WHERE paper_id=?2",
            params![canonical.to_string_lossy(), id],
        )
        .map_err(err)?;
        tx.execute("UPDATE papers SET deleted=0 WHERE id=?1", [&id])
            .map_err(err)?;
    }
    tx.execute("INSERT INTO zotero_links(server_id,library_id,item_key,attachment_key,paper_id,detached) VALUES(?1,?2,?3,?4,?5,0) ON CONFLICT(server_id,library_id,attachment_key) DO UPDATE SET item_key=excluded.item_key,paper_id=excluded.paper_id,detached=0",params![server,LIBRARY,parent,attachment,id]).map_err(err)?;
    tx.commit().map_err(err)?;
    Ok(id)
}
#[tauri::command]
pub async fn zotero_open_attachment(
    state: State<'_, AppState>,
    server_id: String,
    item_key: String,
    attachment_key: String,
) -> Result<store::Paper> {
    linked_data(&state.root, &server_id, &item_key, &attachment_key)?;
    let cached:Option<String>=db(&state.root)?.query_row("SELECT paper_id FROM zotero_links WHERE server_id=?1 AND library_id=?2 AND attachment_key=?3 AND detached=0",params![server_id,LIBRARY,attachment_key],|r|r.get(0)).optional().map_err(err)?.flatten();
    if let Some(id) = cached {
        let root = state.root.clone();
        let id2 = id.clone();
        if tauri::async_runtime::spawn_blocking(move || store::paper_path(&root, &id2))
            .await
            .map_err(err)?
            .is_ok()
        {
            if let Some(paper) = store::papers(&state.root)?
                .into_iter()
                .find(|p| p.id == id && !p.deleted)
            {
                return Ok(paper);
            }
        }
    }
    let api = LocalApi::new()?;
    let response = api
        .get(
            &format!("{LIBRARY}/items/{attachment_key}/file/view/url"),
            Some(&server_id),
        )
        .await?;
    let path = path_from_url(
        std::str::from_utf8(&LocalApi::bytes(response).await?)
            .map_err(|_| "Zotero 附件路径编码无效")?,
    )?;
    let root = state.root.clone();
    let server = server_id.clone();
    let id = tauri::async_runtime::spawn_blocking(move || {
        attach(&root, &server, &item_key, &attachment_key, &path)
    })
    .await
    .map_err(err)??;
    store::papers(&state.root)?
        .into_iter()
        .find(|p| p.id == id)
        .ok_or("关联后未找到文献".into())
}
#[tauri::command]
pub fn zotero_unlink(
    state: State<AppState>,
    server_id: String,
    attachment_key: String,
) -> Result<()> {
    key(&attachment_key)?;
    db(&state.root)?.execute("UPDATE zotero_links SET detached=1 WHERE server_id=?1 AND library_id=?2 AND attachment_key=?3",params![server_id,LIBRARY,attachment_key]).map_err(err)?;
    Ok(())
}
#[tauri::command]
pub async fn zotero_create_copy(state: State<'_, AppState>, paper_id: String) -> Result<()> {
    let root = state.root.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let path = store::paper_path(&root, &paper_id)?;
        store::import_file(&root, &path, |_, _| {}).map(|_| ())
    })
    .await
    .map_err(err)?
}
#[tauri::command]
pub async fn zotero_open_original(
    state: State<'_, AppState>,
    server_id: String,
    item_key: String,
) -> Result<()> {
    key(&item_key)?;
    let status = LocalApi::new()?.probe().await?;
    if status.state != "connected" || status.server_id.as_deref() != Some(&server_id) {
        return Err("Zotero 当前数据库与此条目不同，请刷新后再打开原始条目".into());
    }
    let exists:bool=db(&state.root)?.query_row("SELECT EXISTS(SELECT 1 FROM zotero_objects WHERE server_id=?1 AND library_id=?2 AND kind='items' AND item_key=?3)",params![server_id,LIBRARY,item_key],|r|r.get(0)).map_err(err)?;
    if !exists || active_server(&state.root)?.as_deref() != Some(&server_id) {
        return Err("请先连接与此文献对应的 Zotero 数据库".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("explorer.exe")
            .arg(format!("zotero://select/library/items/{item_key}"))
            .creation_flags(0x08000000)
            .spawn()
            .map_err(|_| "无法打开 Zotero 条目")?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        Err("此预览目前只支持 Windows Zotero 条目跳转".into())
    }
}

#[cfg(test)]
mod tests;
