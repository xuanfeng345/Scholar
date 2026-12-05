//! Session-scoped opaque PDF handles: external absolute paths never reach the UI.
use crate::store::Result;
use std::{
    collections::HashMap,
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
    sync::{Arc, Mutex, OnceLock},
};
use tauri::http::{Request, Response};
type Lease = Arc<Mutex<File>>;
static DOCUMENTS: OnceLock<Mutex<HashMap<String, Lease>>> = OnceLock::new();
pub fn open(path: &Path) -> Result<String> {
    let file = File::open(path).map_err(|_| "PDF 无法读取，请检查附件是否可用")?;
    let token = uuid::Uuid::new_v4().to_string();
    let mut documents = DOCUMENTS
        .get_or_init(Mutex::default)
        .lock()
        .map_err(|_| "PDF 会话锁不可用")?;
    if documents.len() >= 32 {
        return Err("打开的 PDF 会话过多，请关闭文献后重试".into());
    }
    documents.insert(token.clone(), Arc::new(Mutex::new(file)));
    Ok(token)
}
#[tauri::command]
pub fn close_document(token: String) {
    if let Some(documents) = DOCUMENTS.get() {
        if let Ok(mut documents) = documents.lock() {
            documents.remove(&token);
        }
    }
}
fn allowed_origin(origin: &str) -> bool {
    matches!(
        origin,
        "http://tauri.localhost" | "https://tauri.localhost" | "tauri://localhost"
    ) || cfg!(debug_assertions)
        && matches!(origin, "http://127.0.0.1:1420" | "http://localhost:1420")
}
pub fn response(request: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let origin = request
        .headers()
        .get("Origin")
        .and_then(|h| h.to_str().ok())
        .unwrap_or("http://tauri.localhost");
    if !allowed_origin(origin) {
        return Response::builder().status(403).body(vec![]).unwrap();
    }
    let base = Response::builder()
        .header("Access-Control-Allow-Origin", origin)
        .header("Vary", "Origin")
        .header(
            "Access-Control-Expose-Headers",
            "Content-Length, Content-Range, Accept-Ranges",
        )
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff");
    if request.method() == "OPTIONS" {
        return base
            .status(204)
            .header("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
            .header("Access-Control-Allow-Headers", "Range")
            .body(vec![])
            .unwrap();
    }
    if request.method() != "GET" && request.method() != "HEAD" {
        return base.status(405).body(vec![]).unwrap();
    }
    let token = request.uri().path().trim_start_matches('/');
    if request.uri().query().is_some() || uuid::Uuid::parse_str(token).is_err() {
        return base.status(404).body(vec![]).unwrap();
    }
    let lease = DOCUMENTS
        .get()
        .and_then(|m| m.lock().ok()?.get(token).cloned());
    let Some(lease) = lease else {
        return base.status(404).body(vec![]).unwrap();
    };
    let Ok(mut file) = lease.lock() else {
        return base.status(500).body(vec![]).unwrap();
    };
    let Ok(meta) = file.metadata() else {
        return base.status(404).body(vec![]).unwrap();
    };
    let len = meta.len();
    let range = request.headers().get("Range").and_then(|h| h.to_str().ok());
    let selection = range.map(|range| parse_range(range, len));
    let (start, end, status) = match selection {
        Some(Some((start, end))) => (start, end, 206),
        Some(None) => {
            return base
                .status(416)
                .header("Content-Range", format!("bytes */{len}"))
                .body(vec![])
                .unwrap()
        }
        None if len > 0 => (0, len - 1, 200),
        _ => return base.status(404).body(vec![]).unwrap(),
    };
    let mut response = base
        .status(status)
        .header("Content-Type", "application/pdf")
        .header("Accept-Ranges", "bytes")
        .header("Content-Length", (end - start + 1).to_string());
    if status == 206 {
        response = response.header("Content-Range", format!("bytes {start}-{end}/{len}"));
    }
    let mut bytes = vec![];
    if request.method() != "HEAD"
        && (file.seek(SeekFrom::Start(start)).is_err()
            || (&mut *file)
                .take(end - start + 1)
                .read_to_end(&mut bytes)
                .is_err())
    {
        return Response::builder().status(500).body(vec![]).unwrap();
    }
    response.body(bytes).unwrap()
}
fn parse_range(value: &str, len: u64) -> Option<(u64, u64)> {
    let (start, end) = value.strip_prefix("bytes=")?.split_once('-')?;
    if start.is_empty() {
        let suffix = end.parse::<u64>().ok()?.min(len);
        if suffix == 0 {
            return None;
        }
        return Some((len - suffix, len - 1));
    }
    let start = start.parse::<u64>().ok()?;
    let end = if end.is_empty() {
        len.checked_sub(1)?
    } else {
        end.parse::<u64>().ok()?.min(len.checked_sub(1)?)
    };
    if start > end || start >= len {
        return None;
    }
    Some((start, end.min(start.saturating_add(8 * 1024 * 1024 - 1))))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn opaque_handles_ranges_and_origin_restriction() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("private.pdf");
        std::fs::write(&path, b"%PDF-1.7\nfixture").unwrap();
        let token = open(&path).unwrap();
        let request = || Request::builder().uri(format!("http://scholar-pdf.localhost/{token}"));
        let full = response(request().body(vec![]).unwrap());
        assert_eq!(full.status(), 200);
        assert_eq!(full.body(), b"%PDF-1.7\nfixture");
        let part = response(request().header("Range", "bytes=0-4").body(vec![]).unwrap());
        assert_eq!(part.status(), 206);
        assert_eq!(part.body(), b"%PDF-");
        assert_eq!(
            response(
                request()
                    .header("Range", "bytes=999-1000")
                    .body(vec![])
                    .unwrap()
            )
            .status(),
            416
        );
        assert_eq!(
            response(
                request()
                    .header("Origin", "https://remote.example")
                    .body(vec![])
                    .unwrap()
            )
            .status(),
            403
        );
        close_document(token.clone());
        assert_eq!(response(request().body(vec![]).unwrap()).status(), 404);
    }
}
