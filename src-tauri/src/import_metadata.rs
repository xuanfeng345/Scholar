//! Optional, bounded first-page lookup. Only the new-row path calls this.
//! Missing, encrypted, invalid or slow files fall back to the filename.
use crate::parser_command;
use serde::Deserialize;
use serde_json::json;
use std::{
    io::Write,
    path::Path,
    process::Stdio,
    time::{Duration, Instant},
};

#[derive(Deserialize, Default)]
pub struct Info {
    pub title: String,
    pub authors: String,
    pub year: String,
}

pub fn read(path: &Path) -> Option<Info> {
    let mut command = parser_command().ok()?;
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
        .ok()?;
    let message = json!({"protocol_version":1, "method":"metadata", "path":path});
    let ready = child
        .stdin
        .take()
        .is_some_and(|mut s| writeln!(s, "{message}").is_ok());
    let start = Instant::now();
    while ready && start.elapsed() < Duration::from_secs(6) {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => {
                let output = child.wait_with_output().ok()?;
                let info: Info = serde_json::from_slice(&output.stdout).ok()?;
                if info.title.len() > 768
                    || info.authors.len() > 1536
                    || (!info.year.is_empty()
                        && (info.year.len() != 4 || !info.year.bytes().all(|n| n.is_ascii_digit())))
                {
                    return None;
                }
                return Some(info);
            }
            Ok(Some(_)) => return None,
            Ok(None) => std::thread::sleep(Duration::from_millis(15)),
            Err(_) => break,
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    None
}

#[derive(Debug)]
pub struct Pending {
    pub id: String,
    pub title: String,
    pub sha: String,
    pub created: i64,
}

impl Pending {
    pub fn run(&self, root: &Path) -> crate::store::Result<bool> {
        let path = crate::store::paper_path(root, &self.id)?;
        let Some(info) = read(&path) else {
            return Ok(false);
        };
        self.apply(root, info)
    }

    pub fn apply(&self, root: &Path, mut info: Info) -> crate::store::Result<bool> {
        use crate::store::{db, err, search_form};
        use rusqlite::params;
        if info.title.is_empty() {
            info.title = self.title.clone();
        }
        if info.title == self.title && info.authors.is_empty() && info.year.is_empty() {
            return Ok(false);
        }
        let mut connection = db(root)?;
        let tx = connection.transaction().map_err(err)?;
        // Only fill an untouched, newly copied row. Never modify a duplicate,
        // a Zotero attachment, a deleted reference or a concurrently edited form.
        let changed = tx
            .execute(
                "UPDATE papers SET title=?1,authors=?2,year=?3
          WHERE id=?4 AND sha=?5 AND created=?6 AND updated=?6 AND title=?7
          AND authors='' AND year='' AND deleted=0
          AND NOT EXISTS(SELECT 1 FROM zotero_links WHERE paper_id=?4)",
                params![
                    info.title,
                    info.authors,
                    info.year,
                    self.id,
                    self.sha,
                    self.created,
                    self.title
                ],
            )
            .map_err(err)?;
        if changed == 0 {
            return Ok(false);
        }
        let text = search_form(&format!("{} {} {}", info.title, info.authors, info.year));
        tx.execute(
            "DELETE FROM search WHERE paper_id=?1 AND source='metadata'",
            [&self.id],
        )
        .map_err(err)?;
        tx.execute(
            "INSERT INTO search(paper_id,page,source,text) VALUES(?1,-1,'metadata',?2)",
            params![self.id, text],
        )
        .map_err(err)?;
        tx.commit().map_err(err)?;
        Ok(true)
    }
}
