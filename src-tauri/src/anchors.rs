//! Paragraph anchors in immutable PDF user coordinates. Translation records remain authoritative.
use crate::{
    ai,
    store::{self, db, err, Result},
    AppState,
};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{collections::HashMap, path::Path};
use tauri::State;

pub const VERSION: &str = "pdf-blocks-v2";
#[derive(Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct Input {
    pub text: String,
    pub quads: Vec<[f64; 4]>,
    pub confidence: String,
}
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Block {
    pub paper_id: String,
    pub page_index: u32,
    pub block_id: String,
    pub document_sha: String,
    pub text: String,
    pub quads: Vec<[f64; 4]>,
    pub confidence: String,
    pub translation_eligible: bool,
}
#[derive(Serialize, Debug)]
pub struct Index {
    pub complete: bool,
    pub parser_version: String,
    pub blocks: Vec<Block>,
}
#[derive(Serialize, Clone, Debug)]
pub struct TranslationLink {
    pub paper_id: String,
    pub page_index: u32,
    pub block_id: String,
    pub block_ids: Vec<String>,
    pub record_id: String,
    pub source_id: String,
    pub document_sha: String,
    pub quads: Vec<[f64; 4]>,
    pub original: String,
    pub translation: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub sentences: Vec<ai::SentencePair>,
    pub confidence: String,
    pub reason: String,
    pub created: i64,
}
pub fn compact(text: &str) -> String {
    text.chars()
        .filter(|c| !c.is_whitespace() && !matches!(c, '\u{00ad}' | '\u{0002}'))
        .collect()
}
pub fn valid_quads(quads: &[[f64; 4]]) -> bool {
    !quads.is_empty()
        && quads.len() <= 600
        && quads.iter().all(|q| {
            q.iter().all(|v| v.is_finite() && v.abs() < 100000.) && q[0] < q[2] && q[1] < q[3]
        })
}
fn sha(root: &Path, id: &str) -> Result<String> {
    db(root)?
        .query_row(
            "SELECT sha FROM papers WHERE id=?1 AND deleted=0",
            [id],
            |r| r.get(0),
        )
        .map_err(|_| "文献不可用，段落定位未更新".into())
}
pub fn begin(root: &Path, id: &str) -> Result<()> {
    db(root)?.execute("INSERT INTO block_index(paper_id,document_sha,complete,parser_version,updated) VALUES(?1,?2,0,'',?3) ON CONFLICT(paper_id) DO UPDATE SET document_sha=excluded.document_sha,complete=0,parser_version='',updated=excluded.updated",params![id,sha(root,id)?,store::now()]).map_err(err)?;
    Ok(())
}
pub fn index_page(root: &Path, id: &str, page: u32, input: Vec<Input>) -> Result<()> {
    if input.len() > 10000 {
        return Err("单页段落过多，已停止定位解析".into());
    }
    let document_sha = sha(root, id)?;
    let mut c = db(root)?;
    let tx = c.transaction().map_err(err)?;
    tx.execute(
        "DELETE FROM document_blocks WHERE paper_id=?1 AND page_index=?2",
        params![id, page],
    )
    .map_err(err)?;
    for block in input {
        if block.text.trim().is_empty() {
            continue;
        }
        if block.text.len() > 512 * 1024
            || !valid_quads(&block.quads)
            || !matches!(
                block.confidence.as_str(),
                "high" | "low" | "protected-high" | "protected-low"
            )
        {
            return Err("段落坐标或文字无效，本次定位不会启用".into());
        }
        let points = block
            .quads
            .iter()
            .map(|q| q.map(|v| (v * 100.).round() as i64))
            .collect::<Vec<_>>();
        let block_id = format!(
            "b_{:x}",
            Sha256::digest(
                serde_json::to_vec(&(
                    &document_sha,
                    page,
                    points,
                    compact(&block.text),
                    "pdf-blocks-v1"
                ))
                .map_err(err)?
            )
        );
        tx.execute("INSERT OR REPLACE INTO document_blocks(paper_id,page_index,block_id,document_sha,text,quads,confidence,parser_version) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",params![id,page,block_id,document_sha,block.text,serde_json::to_string(&block.quads).map_err(err)?,block.confidence,VERSION]).map_err(err)?;
    }
    tx.commit().map_err(err)
}
pub fn finish(root: &Path, id: &str) -> Result<()> {
    // External attachments must still be the same content at completion.
    store::paper_path(root, id)?;
    db(root)?.execute("UPDATE block_index SET complete=1,parser_version=?1,updated=?2 WHERE paper_id=?3 AND document_sha=?4",params![VERSION,store::now(),id,sha(root,id)?]).map_err(err)?;
    Ok(())
}
pub fn read(root: &Path, id: &str) -> Result<Index> {
    let c = db(root)?;
    let document_sha = sha(root, id)?;
    let (complete, parser_version): (bool, String) = c
        .query_row(
            "SELECT complete,parser_version FROM block_index WHERE paper_id=?1 AND document_sha=?2",
            params![id, document_sha],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(err)?
        .unwrap_or((false, String::new()));
    let mut result = Index {
        complete: complete && parser_version == VERSION,
        parser_version,
        blocks: vec![],
    };
    if !result.complete {
        return Ok(result);
    }
    let mut stmt=c.prepare("SELECT page_index,block_id,text,quads,confidence FROM document_blocks WHERE paper_id=?1 AND document_sha=?2 ORDER BY page_index,rowid").map_err(err)?;
    let rows = stmt
        .query_map(params![id, document_sha], |r| {
            Ok((
                r.get::<_, u32>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
            ))
        })
        .map_err(err)?
        .collect::<std::result::Result<Vec<_>, _>>()
        .map_err(err)?;
    for (page_index, block_id, text, quads, confidence) in rows {
        let protected = confidence.strip_prefix("protected-");
        result.blocks.push(Block {
            paper_id: id.into(),
            page_index,
            block_id,
            document_sha: document_sha.clone(),
            text,
            quads: serde_json::from_str(&quads).map_err(err)?,
            confidence: protected.unwrap_or(&confidence).to_owned(),
            translation_eligible: protected.is_none(),
        });
    }
    let mut ocr = c
        .prepare(
            "SELECT page,data FROM ocr_pages WHERE paper_id=?1 AND document_sha=?2 ORDER BY page",
        )
        .map_err(err)?;
    let saved_pages = ocr
        .query_map(params![id, document_sha], |row| {
            Ok((row.get::<_, u32>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(err)?;
    for saved in saved_pages {
        let (page_index, data) = saved.map_err(err)?;
        let regions: Vec<crate::deepseek_tools::Region> =
            serde_json::from_str(&data).map_err(err)?;
        for (index, region) in regions.into_iter().enumerate() {
            if result.blocks.iter().any(|native| {
                native.page_index == page_index
                    && !native.block_id.starts_with("ocr_")
                    && (coverage(&region.quads, &native.quads) > 0.65
                        || compact(&native.text).contains(&compact(&region.text)))
            }) {
                continue;
            }
            result.blocks.push(Block {
                paper_id: id.into(),
                page_index,
                block_id: format!("ocr_{page_index}_{index}"),
                document_sha: document_sha.clone(),
                text: region.text,
                quads: region.quads,
                confidence: "low".into(),
                translation_eligible: true,
            });
        }
    }
    result.blocks.sort_by_key(|block| block.page_index);
    Ok(result)
}
#[tauri::command]
pub async fn document_blocks(state: State<'_, AppState>, paper_id: String) -> Result<Index> {
    let root = state.root.clone();
    tauri::async_runtime::spawn_blocking(move || read(&root, &paper_id))
        .await
        .map_err(err)?
}

fn bounds(quads: &[[f64; 4]]) -> [f64; 4] {
    quads.iter().fold(
        [
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        ],
        |a, q| {
            [
                a[0].min(q[0]),
                a[1].min(q[1]),
                a[2].max(q[2]),
                a[3].max(q[3]),
            ]
        },
    )
}
fn coverage(source: &[[f64; 4]], target: &[[f64; 4]]) -> f64 {
    if !valid_quads(source) || !valid_quads(target) {
        return 0.;
    }
    let b = bounds(target);
    let mut area = 0.;
    let mut inside = 0.;
    for a in source {
        area += (a[2] - a[0]) * (a[3] - a[1]);
        inside += (a[2].min(b[2] + 3.) - a[0].max(b[0] - 3.)).max(0.)
            * (a[3].min(b[3] + 3.) - a[1].max(b[1] - 3.)).max(0.);
    }
    inside / area.max(0.001)
}
pub fn links(root: &Path, id: &str, page: Option<u32>) -> Result<Vec<TranslationLink>> {
    let document_sha = sha(root, id)?;
    let blocks = read(root, id)?.blocks;
    links_for_blocks(root, id, &document_sha, &blocks, page)
}

pub fn links_for_blocks(
    root: &Path,
    id: &str,
    document_sha: &str,
    blocks: &[Block],
    page: Option<u32>,
) -> Result<Vec<TranslationLink>> {
    let mut by_page: HashMap<u32, Vec<(&Block, String)>> = HashMap::new();
    for block in blocks {
        by_page
            .entry(block.page_index)
            .or_default()
            .push((block, compact(&block.text)));
    }
    let mut result = vec![];
    for record in ai::saved_results(root, id)?
        .into_iter()
        .filter(|r| r.kind == "translate" && r.document_sha == document_sha)
    {
        let output = record.edited_output.as_ref().unwrap_or(&record.output);
        for translation in &output.blocks {
            let Some(source) = record.sources.iter().find(|s| s.id == translation.id) else {
                continue;
            };
            if page.is_some_and(|page| page != source.page) {
                continue;
            }
            let quote = compact(&source.quote);
            let blocks = by_page
                .get(&source.page)
                .map(Vec::as_slice)
                .unwrap_or_default();
            let exact = blocks
                .iter()
                .filter(|(block, text)| *text == quote && block.quads == source.quads)
                .map(|(block, _)| *block)
                .collect::<Vec<_>>();
            let candidates = blocks
                .iter()
                .filter(|(b, text)| {
                    b.confidence == "high"
                        && text.contains(&quote)
                        && coverage(&source.quads, &b.quads) > 0.75
                })
                .map(|(block, _)| *block)
                .collect::<Vec<_>>();
            let ranges = blocks
                .iter()
                .filter(|(b, text)| {
                    b.confidence == "high"
                        && quote.contains(text.as_str())
                        && coverage(&b.quads, &source.quads) > 0.75
                })
                .collect::<Vec<_>>();
            let (ids, confidence, reason) = if exact.len() == 1 && exact[0].confidence == "low" {
                (
                    vec![exact[0].block_id.clone()],
                    "low",
                    "原文块位置置信度低，仅定位页码",
                )
            } else if !quote.is_empty() && candidates.len() == 1 {
                (
                    vec![candidates[0].block_id.clone()],
                    "high",
                    "已核对原文段落与 PDF 坐标",
                )
            } else if ranges.len() > 1
                && ranges
                    .iter()
                    .map(|(_, text)| text.as_str())
                    .collect::<String>()
                    == quote
            {
                (
                    ranges.iter().map(|(b, _)| b.block_id.clone()).collect(),
                    "range",
                    "跨段选区译文，保留整个选区对应关系",
                )
            } else {
                (
                    vec![],
                    "low",
                    "段落对应关系尚不能可靠核对；仅定位页码，请对照原文",
                )
            };
            result.push(TranslationLink {
                paper_id: id.into(),
                page_index: source.page,
                block_id: ids
                    .first()
                    .cloned()
                    .unwrap_or_else(|| format!("selection:{}", source.id)),
                block_ids: ids,
                record_id: record.id.clone(),
                source_id: source.id.clone(),
                document_sha: document_sha.into(),
                quads: source.quads.clone(),
                original: source.quote.clone(),
                translation: translation.translation.clone(),
                sentences: translation.sentences.clone(),
                confidence: confidence.into(),
                reason: reason.into(),
                created: record.edited_at.unwrap_or(record.created),
            });
        }
    }
    result.sort_by_key(|link| std::cmp::Reverse(link.created));
    Ok(result)
}
#[tauri::command]
pub async fn translation_links(
    state: State<'_, AppState>,
    paper_id: String,
    page_index: Option<u32>,
) -> Result<Vec<TranslationLink>> {
    let root = state.root.clone();
    tauri::async_runtime::spawn_blocking(move || links(&root, &paper_id, page_index))
        .await
        .map_err(err)?
}
#[tauri::command]
pub fn ai_get_record(
    state: State<AppState>,
    paper_id: String,
    record_id: String,
) -> Result<ai::Record> {
    let document_sha = sha(&state.root, &paper_id)?;
    let text: String = db(&state.root)?
        .query_row(
            "SELECT data FROM ai_results WHERE id=?1 AND paper_id=?2",
            params![record_id, paper_id],
            |r| r.get(0),
        )
        .map_err(|_| "该翻译记录不存在")?;
    let mut record: ai::Record = serde_json::from_str(&text).map_err(err)?;
    if record.document_sha != document_sha {
        return Err("记录对应另一文档版本，已停止定位".into());
    }
    record.cached = true;
    Ok(record)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn anchors_hide_partial_index_and_keep_deterministic_ids() {
        let root = tempfile::tempdir().unwrap();
        store::initialize(root.path()).unwrap();
        let path = root.path().join("a.pdf");
        std::fs::write(&path, b"%PDF-1.7\nfixture").unwrap();
        let id = store::import_file(root.path(), &path, |_, _| {}).unwrap();
        let input = || {
            vec![Input {
                text: "Exact paragraph evidence.".into(),
                quads: vec![[10., 20., 200., 40.]],
                confidence: "high".into(),
            }]
        };
        begin(root.path(), &id).unwrap();
        index_page(root.path(), &id, 0, input()).unwrap();
        assert!(read(root.path(), &id).unwrap().blocks.is_empty());
        finish(root.path(), &id).unwrap();
        let first = read(root.path(), &id).unwrap().blocks[0].block_id.clone();
        begin(root.path(), &id).unwrap();
        index_page(root.path(), &id, 0, input()).unwrap();
        finish(root.path(), &id).unwrap();
        assert_eq!(read(root.path(), &id).unwrap().blocks[0].block_id, first);
        let record = json!({"id":"record","paper_id":id,"kind":"translate","provider_id":"provider","provider_name":"fixture","endpoint":"http://127.0.0.1:1","model":"fixture","document_sha":sha(root.path(),&id).unwrap(),"prompt_version":"selection-v1","sources":[{"id":"old-source","page":0,"quads":[[10.,20.,200.,40.]],"quote":"Exact paragraph evidence."}],"output":{"blocks":[{"id":"old-source","translation":"精确的段落证据。","uncertain_terms":[]}],"points":[]},"warnings":[],"created":1,"cached":false});
        db(root.path())
            .unwrap()
            .execute(
                "INSERT INTO ai_results VALUES('record','cache',?1,1,?2)",
                params![id, record.to_string()],
            )
            .unwrap();
        let mapped = links(root.path(), &id, None).unwrap();
        assert_eq!(mapped[0].block_id, first);
        assert_eq!(mapped[0].confidence, "high");
        begin(root.path(), &id).unwrap();
        assert_eq!(links(root.path(), &id, None).unwrap()[0].confidence, "low");
    }
}
