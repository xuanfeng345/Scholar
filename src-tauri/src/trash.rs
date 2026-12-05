//! Stage managed copies before committing database deletion. On restart the
//! database determines whether staged copies must be restored or removed.
use crate::store::{db, err, Result};
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
};

#[derive(Serialize, Deserialize)]
struct Entry {
    id: String,
    sha: String,
}
#[derive(Serialize)]
pub struct Purged {
    pub deleted: Vec<String>,
    pub cleanup_pending: bool,
}

fn plain_tree(path: &Path) -> Result<()> {
    let meta = fs::symlink_metadata(path).map_err(err)?;
    let mut linked = meta.file_type().is_symlink();
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        linked |= meta.file_attributes() & 0x400 != 0;
    }
    if linked {
        return Err("文献目录包含链接，已停止清理".into());
    }
    if meta.is_dir() {
        for child in fs::read_dir(path).map_err(err)? {
            plain_tree(&child.map_err(err)?.path())?;
        }
    }
    Ok(())
}
fn within(path: &Path, parent: &Path) -> Result<PathBuf> {
    let actual = path.canonicalize().map_err(err)?;
    if !actual.starts_with(parent.canonicalize().map_err(err)?)
        || actual == parent.canonicalize().map_err(err)?
    {
        return Err("清理路径超出文献库，已停止".into());
    }
    // Inspect the original path: canonicalizing first would hide a junction
    // pointing at a different managed paper inside the same library.
    plain_tree(path)?;
    Ok(actual)
}
fn valid_sha(sha: &str) -> bool {
    sha.len() == 64 && sha.bytes().all(|c| c.is_ascii_hexdigit())
}

pub fn recover(root: &Path) -> Result<()> {
    let pending = root.join(".purge");
    if !pending.exists() {
        return Ok(());
    }
    within(&pending, root)?;
    let c = db(root)?;
    for item in fs::read_dir(&pending).map_err(err)? {
        let batch = item.map_err(err)?.path();
        if !batch.is_dir() {
            return Err("清理日志目录异常".into());
        }
        let batch = within(&batch, &pending)?;
        let journal = batch.join("journal.json");
        if !journal.exists() {
            // Until the synced journal is renamed, no copy has been moved.
            let children: Vec<_> = fs::read_dir(&batch)
                .map_err(err)?
                .collect::<std::io::Result<Vec<_>>>()
                .map_err(err)?;
            if children
                .iter()
                .all(|entry| entry.file_name() == "journal.tmp")
            {
                for entry in children {
                    fs::remove_file(entry.path()).map_err(err)?;
                }
                fs::remove_dir(&batch).map_err(err)?;
                continue;
            }
            return Err("清理日志缺失，副本已保留".into());
        }
        let entries: Vec<Entry> =
            serde_json::from_slice(&fs::read(&journal).map_err(err)?).map_err(err)?;
        for entry in entries {
            if !valid_sha(&entry.sha) {
                return Err("清理日志路径无效".into());
            }
            let copy = batch.join(&entry.sha);
            if !copy.exists() {
                continue;
            }
            let copy = within(&copy, &batch)?;
            let exists: bool = c
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM papers WHERE id=?1 AND sha=?2)",
                    rusqlite::params![entry.id, entry.sha],
                    |r| r.get(0),
                )
                .map_err(err)?;
            if exists {
                let papers = root.join("papers");
                within(&papers, root)?;
                let destination = papers.join(&entry.sha);
                if destination.exists() {
                    return Err("恢复副本时发现同名目录，已保留清理日志".into());
                }
                fs::rename(copy, destination).map_err(err)?;
            } else {
                fs::remove_dir_all(copy).map_err(err)?;
            }
        }
        // Absolute path and entire subtree were checked immediately before deletion.
        let batch = within(&batch, &pending)?;
        fs::remove_dir_all(batch).map_err(err)?;
    }
    Ok(())
}

pub fn purge(root: &Path, ids: &[String]) -> Result<Purged> {
    if ids.is_empty() {
        return Err("没有选择文献".into());
    }
    within(&root.join("papers"), root)?;
    recover(root)?;
    let mut c = db(root)?;
    let tx = c
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    let mut entries = Vec::new();
    for id in ids {
        if entries.iter().any(|entry: &Entry| &entry.id == id) {
            continue;
        }
        let record: Option<(String, bool)> = tx
            .query_row("SELECT sha,deleted FROM papers WHERE id=?1", [id], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .optional()
            .map_err(err)?;
        let (sha, deleted) = record.ok_or("文献不存在，请刷新后重试")?;
        if !deleted {
            return Err("只能永久删除回收站中的文献".into());
        }
        if !valid_sha(&sha) {
            return Err("文献路径校验失败".into());
        }
        let copy = root.join("papers").join(&sha);
        if copy.exists() {
            within(&copy, &root.join("papers"))?;
        }
        entries.push(Entry {
            id: id.clone(),
            sha,
        });
    }
    let pending = root.join(".purge");
    fs::create_dir_all(&pending).map_err(err)?;
    within(&pending, root)?;
    let batch = pending.join(uuid::Uuid::new_v4().to_string());
    fs::create_dir(&batch).map_err(err)?;
    let mut journal = fs::File::create(batch.join("journal.tmp")).map_err(err)?;
    use std::io::Write;
    journal
        .write_all(&serde_json::to_vec(&entries).map_err(err)?)
        .map_err(err)?;
    journal.sync_all().map_err(err)?;
    drop(journal);
    fs::rename(batch.join("journal.tmp"), batch.join("journal.json")).map_err(err)?;
    let result = (|| -> Result<()> {
        for entry in &entries {
            let copy = root.join("papers").join(&entry.sha);
            if copy.exists() {
                let copy = within(&copy, &root.join("papers"))?;
                fs::rename(copy, batch.join(&entry.sha)).map_err(err)?;
            }
            tx.execute("DELETE FROM search WHERE paper_id=?1", [&entry.id])
                .map_err(err)?;
            tx.execute("DELETE FROM papers WHERE id=?1 AND deleted=1", [&entry.id])
                .map_err(err)?;
        }
        tx.commit().map_err(err)
    })();
    if let Err(error) = result {
        return Err(match recover(root) {
            Ok(()) => error,
            Err(recovery) => format!("{error}；副本保留，恢复待重试：{recovery}"),
        });
    }
    Ok(Purged {
        deleted: entries.into_iter().map(|e| e.id).collect(),
        cleanup_pending: recover(root).is_err(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> (tempfile::TempDir, PathBuf, String) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("Library");
        crate::store::initialize(&root).unwrap();
        let source = dir.path().join("source.pdf");
        fs::write(&source, b"%PDF-1.7\ntrash test fixture").unwrap();
        let id = crate::store::import_file(&root, &source, |_, _| {}).unwrap();
        (dir, root, id)
    }
    #[test]
    fn only_trash_is_deleted_and_source_survives() {
        let (dir, root, id) = fixture();
        assert!(purge(&root, &[id.clone()]).is_err());
        let copy = crate::store::paper_path(&root, &id).unwrap();
        db(&root)
            .unwrap()
            .execute("UPDATE papers SET deleted=1 WHERE id=?1", [&id])
            .unwrap();
        let result = purge(&root, &[id.clone(), id]).unwrap();
        assert_eq!(result.deleted.len(), 1);
        assert!(!result.cleanup_pending);
        assert!(!copy.exists());
        assert!(dir.path().join("source.pdf").exists());
        assert!(crate::store::papers(&root).unwrap().is_empty());
        assert_eq!(
            db(&root)
                .unwrap()
                .query_row("SELECT count(*) FROM search", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            0
        );
    }
    #[test]
    fn interrupted_uncommitted_move_is_restored() {
        let (_dir, root, id) = fixture();
        let paper = crate::store::papers(&root).unwrap().remove(0);
        let batch = root.join(".purge").join("interrupted");
        fs::create_dir_all(&batch).unwrap();
        fs::write(
            batch.join("journal.json"),
            serde_json::to_vec(&vec![Entry {
                id,
                sha: paper.sha.clone(),
            }])
            .unwrap(),
        )
        .unwrap();
        fs::rename(root.join("papers").join(&paper.sha), batch.join(&paper.sha)).unwrap();
        recover(&root).unwrap();
        assert!(root
            .join("papers")
            .join(paper.sha)
            .join("original.pdf")
            .exists());
        assert!(!batch.exists());
    }
    #[test]
    fn mixed_selection_is_rejected_before_moving_any_copy() {
        let (_dir, root, first) = fixture();
        db(&root)
            .unwrap()
            .execute("UPDATE papers SET deleted=1 WHERE id=?1", [&first])
            .unwrap();
        let source = root.parent().unwrap().join("second.pdf");
        fs::write(&source, b"%PDF-1.7\nsecond fixture").unwrap();
        let second = crate::store::import_file(&root, &source, |_, _| {}).unwrap();
        let copy = crate::store::paper_path(&root, &first).unwrap();
        assert!(purge(&root, &[first, second]).is_err());
        assert!(copy.exists());
        assert_eq!(crate::store::papers(&root).unwrap().len(), 2);
    }
    #[test]
    fn deletion_cascades_to_reading_notes_and_pages() {
        let (_dir, root, id) = fixture();
        let c = db(&root).unwrap();
        c.execute("INSERT INTO reading VALUES(?1,'{}')", [&id])
            .unwrap();
        c.execute("INSERT INTO pages VALUES(?1,0,'fixture')", [&id])
            .unwrap();
        c.execute(
            "INSERT INTO annotations VALUES('note',?1,0,'[]','quote','note','yellow',1,0,0,0)",
            [&id],
        )
        .unwrap();
        c.execute("UPDATE papers SET deleted=1 WHERE id=?1", [&id])
            .unwrap();
        purge(&root, &[id]).unwrap();
        for table in ["reading", "annotations", "pages"] {
            assert_eq!(
                c.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r
                    .get::<_, i64>(0))
                    .unwrap(),
                0
            );
        }
    }
    #[cfg(windows)]
    #[test]
    fn junction_to_another_managed_copy_is_rejected() {
        use std::os::windows::process::CommandExt;
        let (_dir, root, id) = fixture();
        let target = crate::store::paper_path(&root, &id)
            .unwrap()
            .parent()
            .unwrap()
            .to_path_buf();
        let link = root.join("papers").join("junction-fixture");
        let status = std::process::Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", "$ErrorActionPreference='Stop'; New-Item -ItemType Junction -Path $env:SCHOLAR_TEST_LINK -Target $env:SCHOLAR_TEST_TARGET | Out-Null"])
            .env("SCHOLAR_TEST_LINK", &link).env("SCHOLAR_TEST_TARGET", &target)
            .creation_flags(0x08000000).status().unwrap();
        assert!(status.success());
        assert!(within(&link, &root.join("papers")).is_err());
        // Remove only the junction itself, with no recursive traversal.
        fs::remove_dir(&link).unwrap();
        assert!(target.join("original.pdf").exists());
    }
}
