use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
pub type Result<T> = std::result::Result<T, String>;
pub fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
pub fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}
pub fn db(root: &Path) -> Result<Connection> {
    let c = Connection::open(root.join("scholar.sqlite")).map_err(err)?;
    c.busy_timeout(std::time::Duration::from_secs(5))
        .map_err(err)?;
    c.pragma_update(None, "foreign_keys", "ON").map_err(err)?;
    Ok(c)
}
pub(crate) fn backup_snapshot(root: &Path, prefix: &str) -> Result<PathBuf> {
    let directory = root.join("backups");
    fs::create_dir_all(&directory).map_err(err)?;
    let destination = directory.join(format!("{prefix}-{}.sqlite", uuid::Uuid::new_v4()));
    let temporary = destination.with_extension("partial");
    let result = (|| {
        db(root)?
            .backup(rusqlite::DatabaseName::Main, &temporary, None)
            .map_err(err)?;
        {
            let copy =
                Connection::open_with_flags(&temporary, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
                    .map_err(err)?;
            let check: String = copy
                .query_row("PRAGMA quick_check", [], |row| row.get(0))
                .map_err(err)?;
            if check != "ok" {
                return Err("数据库快照完整性检查失败。".into());
            }
        }
        fs::rename(&temporary, &destination).map_err(err)?;
        Ok(destination)
    })();
    if result.is_err() {
        let _ = fs::remove_file(temporary);
    }
    result
}
pub fn initialize(root: &Path) -> Result<()> {
    for dir in ["papers", "staging", "backups"] {
        fs::create_dir_all(root.join(dir)).map_err(err)?;
    }
    let mut c = db(root)?;
    c.pragma_update(None, "journal_mode", "WAL").map_err(err)?;
    let version: i64 = c
        .pragma_query_value(None, "user_version", |r| r.get(0))
        .map_err(err)?;
    if version > 6 {
        return Err("文献库版本高于此程序，请使用更新的 Scholar；数据库未重置".into());
    }
    if version == 0 {
        let tx = c.transaction().map_err(err)?;
        tx.execute_batch("CREATE TABLE papers(id TEXT PRIMARY KEY, sha TEXT UNIQUE NOT NULL, title TEXT NOT NULL, authors TEXT NOT NULL DEFAULT '', year TEXT NOT NULL DEFAULT '', collection TEXT NOT NULL DEFAULT '', tags TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT '未读', size INTEGER NOT NULL, pages INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, updated INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, indexed INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE annotations(id TEXT PRIMARY KEY, paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE, page INTEGER NOT NULL, quads TEXT NOT NULL, quote TEXT NOT NULL, body TEXT NOT NULL, color TEXT NOT NULL, revision INTEGER NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0);
        CREATE INDEX annotations_paper ON annotations(paper_id,page);
        CREATE TABLE reading(paper_id TEXT PRIMARY KEY REFERENCES papers(id) ON DELETE CASCADE, data TEXT NOT NULL);
        CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
        CREATE TABLE pages(paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,page INTEGER NOT NULL,text TEXT NOT NULL,PRIMARY KEY(paper_id,page));
        CREATE VIRTUAL TABLE search USING fts5(paper_id UNINDEXED, page UNINDEXED, source UNINDEXED, text, tokenize='unicode61');
        PRAGMA user_version=1;").map_err(err)?;
        tx.commit().map_err(err)?;
    }
    if version < 2 {
        if version == 1 {
            c.backup(
                rusqlite::DatabaseName::Main,
                root.join("backups")
                    .join(format!("before-ai-v2-{}.sqlite", now())),
                None,
            )
            .map_err(err)?;
        }
        let tx = c.transaction().map_err(err)?;
        tx.execute_batch("CREATE TABLE ai_results(id TEXT PRIMARY KEY, cache_key TEXT NOT NULL, paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE, created INTEGER NOT NULL, data TEXT NOT NULL); CREATE INDEX ai_results_paper ON ai_results(paper_id,created); CREATE INDEX ai_results_cache ON ai_results(cache_key,created); PRAGMA user_version=2;").map_err(err)?;
        tx.commit().map_err(err)?;
    }
    if version < 3 {
        if version == 2 {
            c.backup(
                rusqlite::DatabaseName::Main,
                root.join("backups")
                    .join(format!("before-zotero-v3-{}.sqlite", now())),
                None,
            )
            .map_err(err)?;
        }
        c.execute_batch(include_str!("../migrations/003-zotero.sql"))
            .map_err(err)?;
    }
    if version < 4 {
        if version == 3 {
            c.backup(
                rusqlite::DatabaseName::Main,
                root.join("backups")
                    .join(format!("before-anchors-v4-{}.sqlite", now())),
                None,
            )
            .map_err(err)?;
        }
        c.execute_batch(include_str!("../migrations/004-anchors.sql"))
            .map_err(err)?;
    }
    if version < 5 {
        if version == 4 {
            c.backup(
                rusqlite::DatabaseName::Main,
                root.join("backups")
                    .join(format!("before-questions-v5-{}.sqlite", now())),
                None,
            )
            .map_err(err)?;
        }
        c.execute_batch(include_str!("../migrations/005-questions.sql"))
            .map_err(err)?;
    }
    if version < 6 {
        if version == 5 {
            c.backup(
                rusqlite::DatabaseName::Main,
                root.join("backups")
                    .join(format!("before-ocr-v6-{}.sqlite", now())),
                None,
            )
            .map_err(err)?;
        }
        c.execute_batch(include_str!("../migrations/006-ocr.sql"))
            .map_err(err)?;
    }
    c.query_row("SELECT count(*) FROM search", [], |r| r.get::<_, i64>(0))
        .map_err(err)?;
    Ok(())
}
#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct Paper {
    pub id: String,
    pub sha: String,
    pub title: String,
    pub authors: String,
    pub year: String,
    pub collection: String,
    pub tags: String,
    pub status: String,
    pub size: i64,
    pub pages: i64,
    pub created: i64,
    pub updated: i64,
    pub deleted: bool,
    pub indexed: bool,
    pub external: bool,
    pub zotero: bool,
}
pub fn papers(root: &Path) -> Result<Vec<Paper>> {
    let c = db(root)?;
    let mut s=c.prepare("SELECT id,sha,title,authors,year,collection,tags,status,size,pages,created,updated,deleted,indexed,EXISTS(SELECT 1 FROM external_files WHERE paper_id=papers.id),EXISTS(SELECT 1 FROM zotero_links WHERE paper_id=papers.id AND detached=0) FROM papers ORDER BY updated DESC").map_err(err)?;
    let rows = s
        .query_map([], |r| {
            Ok(Paper {
                id: r.get(0)?,
                sha: r.get(1)?,
                title: r.get(2)?,
                authors: r.get(3)?,
                year: r.get(4)?,
                collection: r.get(5)?,
                tags: r.get(6)?,
                status: r.get(7)?,
                size: r.get(8)?,
                pages: r.get(9)?,
                created: r.get(10)?,
                updated: r.get(11)?,
                deleted: r.get(12)?,
                indexed: r.get(13)?,
                external: r.get(14)?,
                zotero: r.get(15)?,
            })
        })
        .map_err(err)?;
    rows.collect::<std::result::Result<Vec<_>, _>>()
        .map_err(err)
}
pub fn paper_path(root: &Path, id: &str) -> Result<PathBuf> {
    let c = db(root)?;
    let external: Option<(String, String)> = c.query_row(
        "SELECT path,papers.sha FROM external_files JOIN papers ON papers.id=paper_id WHERE paper_id=?1",
        [id], |r| Ok((r.get(0)?,r.get(1)?))).optional().map_err(err)?;
    if let Some((path, sha)) = external {
        let (canonical, actual, _) = crate::zotero::validate_pdf(Path::new(&path))?;
        if sha != actual {
            return Err(
                "Zotero 附件内容已变化，请从 Zotero 列表重新打开；旧批注与翻译仍保留".into(),
            );
        }
        return Ok(canonical);
    }
    let sha: String = c
        .query_row("SELECT sha FROM papers WHERE id=?1", [id], |r| r.get(0))
        .map_err(err)?;
    if sha.len() != 64 || !sha.bytes().all(|x| x.is_ascii_hexdigit()) {
        return Err("文献路径校验失败".into());
    }
    let file = root.join("papers").join(&sha).join("original.pdf");
    let canon = file.canonicalize().map_err(err)?;
    let allowed = root.join("papers").canonicalize().map_err(err)?;
    if !canon.starts_with(allowed) {
        return Err("文献文件超出本地库目录".into());
    }
    let (canon, actual, _) = crate::zotero::validate_pdf(&canon)?;
    if actual != sha {
        return Err("文档内容与已有记录不同，请重新导入；旧批注和翻译保留在原记录中".into());
    }
    Ok(canon)
}
pub fn import_file(root: &Path, source: &Path, progress: impl FnMut(u64, u64)) -> Result<String> {
    import_with_metadata(root, source, progress).map(|(id, _)| id)
}

pub fn import_with_metadata(
    root: &Path,
    source: &Path,
    mut progress: impl FnMut(u64, u64),
) -> Result<(String, Option<crate::import_metadata::Pending>)> {
    let meta = source.metadata().map_err(err)?;
    if !meta.is_file() || meta.len() > 2 * 1024 * 1024 * 1024 || meta.len() < 5 {
        return Err("仅接受大小不超过 2 GB 的 PDF 文件".into());
    }
    let mut input = fs::File::open(source).map_err(err)?;
    let mut header = [0u8; 1024];
    let n = input.read(&mut header).map_err(err)?;
    if !header[..n].windows(5).any(|w| w == b"%PDF-") {
        return Err("文件不包含有效 PDF 文件头".into());
    }
    use std::io::Seek;
    input.rewind().map_err(err)?;
    let stage = root
        .join("staging")
        .join(format!("{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| {
        let mut output = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&stage)
            .map_err(err)?;
        let mut hash = Sha256::new();
        let mut buf = vec![0; 1024 * 1024];
        let mut done = 0;
        loop {
            let count = input.read(&mut buf).map_err(err)?;
            if count == 0 {
                break;
            }
            hash.update(&buf[..count]);
            output.write_all(&buf[..count]).map_err(err)?;
            done += count as u64;
            progress(done, meta.len());
        }
        output.sync_all().map_err(err)?;
        drop(output);
        let sha = format!("{:x}", hash.finalize());
        let mut c = db(root)?;
        let existing: Option<String> = c
            .query_row("SELECT id FROM papers WHERE sha=?1", [&sha], |r| r.get(0))
            .optional()
            .map_err(err)?;
        if let Some(id) = existing {
            let external: bool = c
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM external_files WHERE paper_id=?1)",
                    [&id],
                    |r| r.get(0),
                )
                .map_err(err)?;
            if external {
                let dest = root.join("papers").join(&sha);
                fs::create_dir_all(&dest).map_err(err)?;
                let allowed = root.join("papers").canonicalize().map_err(err)?;
                if !dest.canonicalize().map_err(err)?.starts_with(allowed) {
                    return Err("副本目录校验失败".into());
                }
                let original = dest.join("original.pdf");
                if !original.exists() {
                    fs::rename(&stage, &original).map_err(err)?;
                }
                c.execute("DELETE FROM external_files WHERE paper_id=?1", [&id])
                    .map_err(err)?;
            }
            c.execute(
                "UPDATE papers SET deleted=0,updated=?1 WHERE id=?2",
                params![now(), id],
            )
            .map_err(err)?;
            return Ok((id, None));
        }
        let dest = root.join("papers").join(&sha);
        fs::create_dir_all(&dest).map_err(err)?;
        let original = dest.join("original.pdf");
        if !original.exists() {
            fs::rename(&stage, &original).map_err(err)?;
        }
        let title = source
            .file_stem()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        let id = uuid::Uuid::new_v4().to_string();
        let time = now();
        let tx = c.transaction().map_err(err)?;
        tx.execute(
            "INSERT INTO papers(id,sha,title,size,created,updated) VALUES(?1,?2,?3,?4,?5,?5)",
            params![id, sha, title, meta.len() as i64, time],
        )
        .map_err(err)?;
        tx.execute(
            "INSERT INTO search(paper_id,page,source,text) VALUES(?1,-1,'metadata',?2)",
            params![id, search_form(&title)],
        )
        .map_err(err)?;
        tx.commit().map_err(err)?;
        let pending = crate::import_metadata::Pending {
            id: id.clone(),
            title,
            sha,
            created: time,
        };
        Ok((id, Some(pending)))
    })();
    // The staging file belongs to this import. Never touch the source or other jobs.
    if stage.exists() {
        let _ = fs::remove_file(stage);
    }
    result
}
// CJK unigrams + overlapping bigrams, Latin words preserved; originals stay intact.
pub fn search_form(text: &str) -> String {
    let mut result = String::new();
    let chars: Vec<char> = text.chars().collect();
    let cjk = |ch: char| matches!(ch as u32,0x3400..=0x9fff|0xf900..=0xfaff|0x20000..=0x2fa1f);
    for (i, &ch) in chars.iter().enumerate() {
        if cjk(ch) {
            result.push(' ');
            result.push(ch);
            result.push(' ');
            if i + 1 < chars.len() && cjk(chars[i + 1]) {
                result.push(ch);
                result.push(chars[i + 1]);
                result.push(' ');
            }
        } else {
            result.push(ch);
        }
    }
    result
}
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Annotation {
    pub id: String,
    pub paper_id: String,
    pub page: i64,
    pub quads: Vec<[f64; 4]>,
    pub quote: String,
    pub body: String,
    pub color: String,
    pub revision: i64,
    pub created: i64,
    pub updated: i64,
    pub deleted: bool,
}
pub fn annotations(root: &Path, id: &str) -> Result<Vec<Annotation>> {
    let c = db(root)?;
    let mut s=c.prepare("SELECT id,paper_id,page,quads,quote,body,color,revision,created,updated,deleted FROM annotations WHERE paper_id=?1 ORDER BY page,created").map_err(err)?;
    let rows = s
        .query_map([id], |r| {
            let data: String = r.get(3)?;
            let quads = serde_json::from_str(&data).map_err(|e| {
                rusqlite::Error::FromSqlConversionFailure(
                    3,
                    rusqlite::types::Type::Text,
                    Box::new(e),
                )
            })?;
            Ok(Annotation {
                id: r.get(0)?,
                paper_id: r.get(1)?,
                page: r.get(2)?,
                quads,
                quote: r.get(4)?,
                body: r.get(5)?,
                color: r.get(6)?,
                revision: r.get(7)?,
                created: r.get(8)?,
                updated: r.get(9)?,
                deleted: r.get(10)?,
            })
        })
        .map_err(err)?;
    rows.collect::<std::result::Result<Vec<_>, _>>()
        .map_err(err)
}
pub fn save_annotation(root: &Path, mut a: Annotation) -> Result<Annotation> {
    if a.page < 0
        || a.page > 100000
        || a.body.len() > 200000
        || a.quote.len() > 100000
        || a.quads.len() > 5000
        || !a
            .quads
            .iter()
            .flatten()
            .all(|n| n.is_finite() && n.abs() < 1e7)
        || !["yellow", "blue", "green", "purple", "underline"].contains(&a.color.as_str())
    {
        return Err("批注数据不合法或过大".into());
    }
    let c = db(root)?;
    let old: Option<(i64, String)> = c
        .query_row(
            "SELECT revision,paper_id FROM annotations WHERE id=?1",
            [&a.id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(err)?;
    if let Some((rev, paper)) = old {
        if rev != a.revision || paper != a.paper_id {
            return Err("批注已发生变化，请重新载入后保存；当前编辑内容已保留".into());
        }
    } else {
        a.id = uuid::Uuid::new_v4().to_string();
        a.created = now();
        a.revision = 0;
    }
    a.updated = now();
    let mut c = c;
    let tx = c.transaction().map_err(err)?;
    let count=tx.execute("INSERT INTO annotations(id,paper_id,page,quads,quote,body,color,revision,created,updated,deleted) VALUES(?1,?2,?3,?4,?5,?6,?7,1,?8,?9,?10) ON CONFLICT(id) DO UPDATE SET body=excluded.body,color=excluded.color,deleted=excluded.deleted,revision=annotations.revision+1,updated=excluded.updated WHERE annotations.revision=?11",params![a.id,a.paper_id,a.page,serde_json::to_string(&a.quads).map_err(err)?,a.quote,a.body,a.color,a.created,a.updated,a.deleted,a.revision]).map_err(err)?;
    if count != 1 {
        return Err("批注版本冲突，编辑内容未覆盖".into());
    }
    tx.execute(
        "DELETE FROM search WHERE source=?1",
        [format!("note:{}", a.id)],
    )
    .map_err(err)?;
    if !a.deleted {
        tx.execute(
            "INSERT INTO search(paper_id,page,source,text) VALUES(?1,?2,?3,?4)",
            params![
                a.paper_id,
                a.page,
                format!("note:{}", a.id),
                search_form(&format!("{} {}", a.quote, a.body))
            ],
        )
        .map_err(err)?;
    }
    tx.commit().map_err(err)?;
    a.revision += 1;
    Ok(a)
}
#[derive(Serialize)]
pub struct SearchHit {
    pub paper_id: String,
    pub page: i64,
    pub source: String,
    pub excerpt: String,
}
pub fn search(root: &Path, query: &str) -> Result<Vec<SearchHit>> {
    if query.trim().is_empty() {
        return Ok(vec![]);
    }
    if query.len() > 1000 {
        return Err("搜索词过长".into());
    }
    let form = search_form(query);
    let tokens: Vec<String> = form
        .split_whitespace()
        .map(|s| format!("\"{}\"", s.replace('"', "\"\"")))
        .collect();
    let phrase = tokens.join(" AND ");
    if phrase.is_empty() {
        return Ok(vec![]);
    }
    let c = db(root)?;
    let mut s=c.prepare("SELECT s.paper_id,s.page,s.source,CASE WHEN s.source='body' THEN COALESCE(p.text,'') WHEN s.source='metadata' THEN d.title ELSE COALESCE(a.quote||' '||a.body,'') END FROM search s JOIN papers d ON d.id=s.paper_id LEFT JOIN pages p ON p.paper_id=s.paper_id AND p.page=s.page LEFT JOIN annotations a ON s.source='note:'||a.id WHERE search MATCH ?1 AND d.deleted=0 ORDER BY rank LIMIT 100").map_err(err)?;
    let rows = s
        .query_map([phrase], |r| {
            Ok(SearchHit {
                paper_id: r.get(0)?,
                page: r.get(1)?,
                source: r.get(2)?,
                excerpt: r.get::<_, String>(3)?.chars().take(280).collect(),
            })
        })
        .map_err(err)?;
    rows.collect::<std::result::Result<Vec<_>, _>>()
        .map_err(err)
}
pub fn index_page(root: &Path, id: &str, page: i64, text: &str) -> Result<()> {
    let mut c = db(root)?;
    let tx = c.transaction().map_err(err)?;
    tx.execute("INSERT INTO pages VALUES(?1,?2,?3) ON CONFLICT(paper_id,page) DO UPDATE SET text=excluded.text",params![id,page,text]).map_err(err)?;
    tx.execute(
        "DELETE FROM search WHERE paper_id=?1 AND page=?2 AND source='body'",
        params![id, page],
    )
    .map_err(err)?;
    tx.execute(
        "INSERT INTO search(paper_id,page,source,text) VALUES(?1,?2,'body',?3)",
        params![id, page, search_form(text)],
    )
    .map_err(err)?;
    tx.commit().map_err(err)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> tempfile::TempDir {
        let t = tempfile::tempdir().unwrap();
        initialize(t.path()).unwrap();
        t
    }
    #[test]
    fn import_preserves_source_and_deduplicates() {
        let t = fixture();
        let source = t.path().join("source.pdf");
        let bytes = b"%PDF-1.7\nfixture";
        fs::write(&source, bytes).unwrap();
        let a = import_file(t.path(), &source, |_, _| {}).unwrap();
        let b = import_file(t.path(), &source, |_, _| {}).unwrap();
        assert_eq!(a, b);
        assert_eq!(papers(t.path()).unwrap().len(), 1);
        assert_eq!(fs::read(source).unwrap(), bytes);
        assert_eq!(fs::read(paper_path(t.path(), &a).unwrap()).unwrap(), bytes);
    }
    #[test]
    fn metadata_only_updates_untouched_new_imports() {
        use crate::import_metadata::Info;
        let t = fixture();
        let source = t.path().join("paper.pdf");
        fs::write(&source, b"%PDF-1.7\nnew").unwrap();
        let (id, first) = import_with_metadata(t.path(), &source, |_, _| {}).unwrap();
        let first = first.unwrap();
        assert!(first
            .apply(
                t.path(),
                Info {
                    title: "A title".into(),
                    authors: "A. Curie".into(),
                    year: "2026".into()
                }
            )
            .unwrap());
        let paper = papers(t.path()).unwrap().remove(0);
        assert_eq!(
            (
                paper.title.as_str(),
                paper.authors.as_str(),
                paper.year.as_str()
            ),
            ("A title", "A. Curie", "2026")
        );
        assert!(!first
            .apply(
                t.path(),
                Info {
                    title: "overwrite".into(),
                    ..Info::default()
                }
            )
            .unwrap());
        let (same, second) = import_with_metadata(t.path(), &source, |_, _| {}).unwrap();
        assert_eq!(id, same);
        assert!(second.is_none());
        fs::write(&source, b"%PDF-1.7\nother").unwrap();
        let (other, pending) = import_with_metadata(t.path(), &source, |_, _| {}).unwrap();
        db(t.path())
            .unwrap()
            .execute(
                "UPDATE papers SET title='hand entered' WHERE id=?1",
                [&other],
            )
            .unwrap();
        assert!(!pending
            .unwrap()
            .apply(
                t.path(),
                Info {
                    title: "overwrite".into(),
                    ..Info::default()
                }
            )
            .unwrap());
    }
    #[test]
    fn rejects_non_pdf_without_db_record() {
        let t = fixture();
        let source = t.path().join("bad.pdf");
        fs::write(&source, b"not a pdf at all").unwrap();
        assert!(import_file(t.path(), &source, |_, _| {}).is_err());
        assert!(papers(t.path()).unwrap().is_empty());
    }
    #[test]
    fn chinese_short_queries_and_page_evidence() {
        let t = fixture();
        let source = t.path().join("测试.pdf");
        fs::write(&source, b"%PDF-1.7\nfixture").unwrap();
        let id = import_file(t.path(), &source, |_, _| {}).unwrap();
        index_page(t.path(), &id, 3, "科学研究中的人工智能 research methods").unwrap();
        for q in ["人", "人工", "人工智能", "research"] {
            let hits = search(t.path(), q).unwrap();
            assert_eq!(hits.len(), 1, "{q}");
            assert_eq!(hits[0].page, 3);
            assert!(hits[0].excerpt.contains("人工智能"));
        }
        assert!(search(t.path(), "\" OR *").is_ok());
    }
    #[test]
    fn annotation_conflicts_do_not_overwrite() {
        let t = fixture();
        let source = t.path().join("a.pdf");
        fs::write(&source, b"%PDF-1.7\nfixture").unwrap();
        let id = import_file(t.path(), &source, |_, _| {}).unwrap();
        let a = Annotation {
            id: "".into(),
            paper_id: id.clone(),
            page: 0,
            quads: vec![[10., 20., 30., 40.]],
            quote: "source".into(),
            body: "first".into(),
            color: "yellow".into(),
            revision: 0,
            created: 0,
            updated: 0,
            deleted: false,
        };
        let saved = save_annotation(t.path(), a).unwrap();
        let mut edit = saved.clone();
        edit.body = "new".into();
        save_annotation(t.path(), edit).unwrap();
        assert!(save_annotation(t.path(), saved).is_err());
        assert_eq!(annotations(t.path(), &id).unwrap()[0].body, "new");
    }
    #[test]
    fn newer_schema_is_not_reset() {
        let t = fixture();
        db(t.path())
            .unwrap()
            .pragma_update(None, "user_version", 9)
            .unwrap();
        assert!(initialize(t.path()).is_err());
        assert_eq!(
            db(t.path())
                .unwrap()
                .pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
                .unwrap(),
            9
        );
    }
}
