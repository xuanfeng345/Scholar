use crate::{
    ai, anchors,
    store::{db, err, Result},
    AppState,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{Client, Response, Url};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{path::Path, time::Duration};
use tauri::State;

const HOST: &str = "https://api.deepseek.com";

fn client(seconds: u64) -> Result<Client> {
    Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(seconds))
        .build()
        .map_err(err)
}

async fn read_response<T: serde::de::DeserializeOwned>(mut response: Response) -> Result<T> {
    if !response.status().is_success() {
        return Err(format!("DeepSeek 返回 HTTP {}", response.status()));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(err)? {
        if bytes.len() + chunk.len() > 2 * 1024 * 1024 {
            return Err("DeepSeek 响应过长".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| "DeepSeek 未返回完整的工具结果".into())
}

#[derive(Deserialize, Serialize)]
pub struct SearchHit {
    title: String,
    url: String,
    snippet: String,
}

fn webpage(value: &str) -> Result<Url> {
    let url = Url::parse(value).map_err(err)?;
    if value.len() > 8192
        || !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("网页地址无效".into());
    }
    Ok(url)
}

#[tauri::command]
pub fn open_search_page(url: String) -> Result<()> {
    crate::discovery::open_web_url(&webpage(&url)?)
}

#[tauri::command]
pub async fn deepseek_web_search(
    state: State<'_, AppState>,
    id: String,
    provider_id: String,
    query: String,
    approved: bool,
) -> Result<Vec<SearchHit>> {
    let query = query.trim();
    if !approved
        || query.is_empty()
        || query.chars().count() > 128
        || query.chars().any(char::is_control)
    {
        return Err("确认发送一条 1 至 128 字符的网页检索式".into());
    }
    let key = ai::deepseek_tool_key(&state.root, &provider_id)?;
    let cancel = state.ai.start(&id, "deepseek-web", None)?;
    let search = async {
        #[derive(Deserialize)]
        struct SearchResponse {
            results: Vec<SearchHit>,
        }
        let response = client(35)?
            .post(format!("{HOST}/v1/tools/search"))
            .bearer_auth(key)
            .json(&json!({"query":query,"count":8,"need_content":false}))
            .send()
            .await
            .map_err(err)?;
        let response: SearchResponse = read_response(response).await?;
        Ok(response
            .results
            .into_iter()
            .filter(|hit| webpage(&hit.url).is_ok() && !hit.title.trim().is_empty())
            .take(8)
            .map(|hit| SearchHit {
                title: hit.title.chars().take(240).collect(),
                snippet: hit.snippet.chars().take(450).collect(),
                ..hit
            })
            .collect())
    };
    let result = tokio::select! {
        _ = cancel.cancelled() => Err("已取消网页检索".into()),
        result = search => result,
    };
    state.ai.finish(&id)?;
    result
}

#[derive(Serialize, Deserialize)]
pub struct Region {
    pub text: String,
    pub quads: Vec<[f64; 4]>,
}

fn regions(text: &str, axes: [[f64; 2]; 3]) -> Result<Vec<Region>> {
    let markers = regex::Regex::new(r"(?s)<[｜|]ref[｜|]>(.*?)<[｜|]/ref[｜|]>\s*<[｜|]box[｜|]>\s*(\[\[[\d\s,.\[\]-]+\]\])<[｜|]/box[｜|]>").unwrap();
    let position = |x: f64, y: f64| {
        std::array::from_fn::<_, 2, _>(|i| {
            axes[0][i]
                + x / 1000.0 * (axes[1][i] - axes[0][i])
                + y / 1000.0 * (axes[2][i] - axes[0][i])
        })
    };
    let mut output = Vec::new();
    for item in markers.captures_iter(text).take(400) {
        let text = item[1].trim();
        if text.is_empty() || text.chars().count() > 6000 {
            continue;
        }
        let boxes: Vec<[f64; 4]> = match serde_json::from_str(&item[2]) {
            Ok(value) => value,
            Err(_) => continue,
        };
        let mut quads = Vec::new();
        for [left, top, right, bottom] in boxes {
            if ![left, top, right, bottom]
                .into_iter()
                .all(|value| (0.0..=1000.0).contains(&value))
                || left >= right
                || top >= bottom
            {
                continue;
            }
            let a = position(left, top);
            let b = position(right, bottom);
            quads.push([
                a[0].min(b[0]),
                a[1].min(b[1]),
                a[0].max(b[0]),
                a[1].max(b[1]),
            ]);
        }
        if anchors::valid_quads(&quads) {
            output.push(Region {
                text: text.into(),
                quads,
            });
        }
    }
    if output.is_empty() {
        return Err("识别结果没有可定位的文字。请核对页面清晰度。".into());
    }
    Ok(output)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OcrRequest {
    paper_id: String,
    page: u32,
    document_sha: String,
    provider_id: String,
    png: String,
    axes: [[f64; 2]; 3],
    approved: bool,
}

pub fn saved(root: &Path, paper_id: &str, sha: &str, page: u32) -> Result<Option<usize>> {
    let data: Option<String> = db(root)?
        .query_row(
            "SELECT data FROM ocr_pages WHERE paper_id=?1 AND document_sha=?2 AND page=?3",
            params![paper_id, sha, page],
            |row| row.get(0),
        )
        .optional()
        .map_err(err)?;
    data.map(|data| {
        serde_json::from_str::<Vec<Region>>(&data)
            .map(|value| value.len())
            .map_err(err)
    })
    .transpose()
}

#[tauri::command]
pub async fn deepseek_ocr_page(state: State<'_, AppState>, request: OcrRequest) -> Result<usize> {
    let OcrRequest {
        paper_id,
        page,
        document_sha,
        provider_id,
        png,
        axes,
        approved,
    } = request;
    let root = &state.root;
    if let Some(count) = saved(root, &paper_id, &document_sha, page)? {
        return Ok(count);
    }
    if !approved
        || png.len() > 8 * 1024 * 1024
        || !axes
            .iter()
            .flatten()
            .all(|value| value.is_finite() && value.abs() < 100000.0)
    {
        return Err("请确认上传当前单页图像".into());
    }
    let active: bool = db(root)?
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM papers WHERE id=?1 AND sha=?2 AND deleted=0 AND pages>?3)",
            params![paper_id, document_sha, page],
            |row| row.get(0),
        )
        .map_err(err)?;
    if !active {
        return Err("PDF 已变化，请重新打开文献".into());
    }
    let png = STANDARD.decode(png).map_err(|_| "单页图像解码失败")?;
    if !png.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("OCR 输入必须是当前页 PNG 图像".into());
    }
    let key = ai::deepseek_tool_key(root, &provider_id)?;
    let boundary = uuid::Uuid::new_v4().simple().to_string();
    let header = format!("--{boundary}\r\nContent-Disposition: form-data; name=\"purpose\"\r\n\r\nrich_layout_recognition\r\n--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"page.png\"\r\nContent-Type: image/png\r\n\r\n");
    let mut body = header.into_bytes();
    body.extend_from_slice(&png);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    let response = client(190)?
        .post(format!("{HOST}/v1/tools/ocr"))
        .bearer_auth(key)
        .header(
            "Content-Type",
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(body)
        .send()
        .await
        .map_err(err)?;
    #[derive(Deserialize)]
    struct OcrPage {
        index: u32,
        text: String,
        finish_reason: String,
    }
    #[derive(Deserialize)]
    struct OcrResponse {
        pages: Vec<OcrPage>,
    }
    let OcrResponse { pages } = read_response(response).await?;
    let [hit] = pages.as_slice() else {
        return Err("DeepSeek 未返回单页结果".into());
    };
    if hit.index != 0 || hit.finish_reason != "stop" {
        return Err("单页识别未完整返回，未保存结果".into());
    }
    let regions = regions(&hit.text, axes)?;
    let size = regions.len();
    let changed = db(root)?.execute(
        "INSERT INTO ocr_pages(paper_id,page,document_sha,data)
         SELECT id,?3,sha,?4 FROM papers WHERE id=?1 AND sha=?2 AND deleted=0
         ON CONFLICT(paper_id,page) DO UPDATE SET document_sha=excluded.document_sha,data=excluded.data",
        params![paper_id, document_sha, page, serde_json::to_string(&regions).map_err(err)?],
    ).map_err(err)?;
    if changed == 0 {
        return Err("文献状态已变化，识别结果未保存".into());
    }
    Ok(size)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_box_and_maps_rotated_page_coordinates() {
        let raw = "<｜ref｜>Optical evidence on a scanned page.<｜/ref｜><｜box｜>[[100,200,400,300]]<｜/box｜>";
        let axes = [[10., 20.], [10., 420.], [210., 20.]];
        let result = regions(raw, axes).unwrap();
        assert_eq!(result.len(), 1);
        assert_eq!(result[0].quads, vec![[50., 60., 70., 180.]]);
        assert!(regions(&raw.replace("400", "1100"), axes).is_err());
    }

    #[test]
    fn web_results_must_be_http_urls_without_credentials() {
        assert!(webpage("https://example.org/paper?q=test").is_ok());
        assert!(webpage("file:///C:/data").is_err());
        assert!(webpage("https://user:secret@example.org").is_err());
        assert!(webpage("javascript:alert(1)").is_err());
    }
}
