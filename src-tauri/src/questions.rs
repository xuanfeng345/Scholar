//! Evidence retrieval is local. Only an explicit send uses the existing ModelRouter.
use crate::{
    ai, anchors,
    store::{self, db, err, Result},
    AppState,
};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    path::Path,
};
use tauri::State;
use tokio_util::sync::CancellationToken;

fn prompt_version(kind: &str) -> &'static str {
    if kind == "formula" {
        "formula-context-v1"
    } else if kind == "report" {
        "report-evidence-v2"
    } else {
        "paper-qa-open-v2"
    }
}
const MAX_EVIDENCE: usize = 10000;
mod formula_context;
const REPORT_KEYS: [(&str, &str); 11] = [
    ("metadata", "论文基本信息"),
    ("problem", "研究背景和问题"),
    ("contributions", "主要贡献和创新点"),
    ("architecture", "方法整体架构"),
    ("formulas", "关键数学公式"),
    ("experiments", "实验设置和数据集"),
    ("results", "实验结果与对比基线"),
    ("ablations", "消融实验"),
    ("limitations", "作者明确指出的局限"),
    ("improvements", "AI 推导的潜在改进方向"),
    ("reproduction", "代码、数据和复现条件"),
];
const FORMULA_KEYS: [(&str, &str); 4] = [
    ("symbols", "符号与定义"),
    ("derivation", "数学推导思路"),
    ("meaning", "工程或物理意义"),
    ("method", "与论文方法的联系"),
];
fn ask_kind() -> String {
    "ask".into()
}
#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct EvidenceSource {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub origin: String,
    pub id: String,
    pub block_id: String,
    pub page: u32,
    pub quads: Vec<[f64; 4]>,
    pub quote: String,
    pub confidence: String,
    pub excerpted: bool,
}
#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct Context {
    pub turn_id: String,
    pub question: String,
    pub answer: String,
    pub truncated: bool,
    #[serde(default)]
    pub evidence_ids: Vec<String>,
}
#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct Target {
    pub id: String,
    pub name: String,
    pub endpoint: String,
    pub model: String,
    pub fingerprint: String,
}
#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct Preview {
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub report_sources: BTreeMap<String, Vec<String>>,
    #[serde(default)]
    pub formula_review_required: bool,
    pub id: String,
    pub paper_id: String,
    pub document_sha: String,
    pub thread_id: String,
    pub thread_version: i64,
    pub question: String,
    pub scope: String,
    pub kind: String,
    pub sources: Vec<EvidenceSource>,
    pub context: Vec<Context>,
    pub target: Target,
    pub paper_title: String,
    pub authors: String,
    pub year: String,
    pub notices: Vec<String>,
    pub created: i64,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Prepare {
    #[serde(default = "ask_kind")]
    pub kind: String,
    pub paper_id: String,
    pub thread_id: Option<String>,
    pub provider_id: String,
    pub question: String,
    pub scope: String,
    pub selection: Vec<ai::Source>,
    pub context_limit: u8,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Send {
    #[serde(default)]
    pub formula_checked: bool,
    pub id: String,
    pub preview_id: String,
    pub source_ids: Vec<String>,
    pub allow_remote: bool,
    pub force: bool,
}
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct Section {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    pub title: String,
    pub text: String,
    pub basis: String,
    pub evidence: Vec<ai::Evidence>,
}
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct Answer {
    pub status: String,
    pub sections: Vec<Section>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub followups: Vec<String>,
}
#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct Turn {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unvalidated_output: Option<String>,
    pub id: String,
    pub preview_id: String,
    pub paper_id: String,
    pub document_sha: String,
    pub thread_id: String,
    pub question: String,
    pub scope: String,
    pub kind: String,
    pub sources: Vec<EvidenceSource>,
    pub context_turn_ids: Vec<String>,
    pub target: Target,
    pub prompt_version: String,
    pub status: String,
    pub answer: Option<Answer>,
    pub error: Option<String>,
    pub cached: bool,
    pub created: i64,
}
#[derive(Serialize, Debug)]
pub struct Thread {
    pub id: String,
    pub title: String,
    pub updated: i64,
    pub turns: Vec<Turn>,
}
fn paper(root: &Path, id: &str) -> Result<store::Paper> {
    store::papers(root)?
        .into_iter()
        .find(|paper| paper.id == id && !paper.deleted)
        .ok_or("文献不存在或已在回收站".into())
}
fn normalize(text: &str) -> String {
    let joined = regex::Regex::new(r"-[ \t]*\r?\n[ \t]*")
        .unwrap()
        .replace_all(text, "-");
    joined.split_whitespace().collect::<Vec<_>>().join(" ")
}
pub(crate) fn tokens(text: &str) -> Vec<String> {
    static EXPRESSION: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r"[a-zA-Z][a-zA-Z0-9_-]{1,}|[\p{Han}]{2,}").unwrap()
    });
    let mut result = vec![];
    for found in EXPRESSION.find_iter(text) {
        let term = found.as_str().to_lowercase();
        if term.chars().all(|c| !c.is_ascii()) {
            let chars = term.chars().collect::<Vec<_>>();
            for pair in chars.windows(2) {
                result.push(pair.iter().collect());
            }
        } else if ![
            "the", "this", "that", "what", "how", "does", "paper", "please",
        ]
        .contains(&term.as_str())
        {
            result.push(term);
        }
    }
    let lower = text.to_lowercase();
    for (triggers, terms) in [
        (
            vec![
                "默认",
                "超参数",
                "default",
                "hyperparameter",
                "beta",
                "epsilon",
            ],
            vec![
                "default",
                "settings",
                "algorithm",
                "hyper-parameters",
                "β1",
                "β2",
                "ϵ",
            ],
        ),
        (
            vec!["偏差", "偏置", "bias", "矩估计", "moment"],
            vec![
                "bias",
                "biased",
                "initializ",
                "moment",
                "zero",
                "correction",
            ],
        ),
        (
            vec!["背景", "研究问题", "problem", "background"],
            vec![
                "problem",
                "challenge",
                "sequence",
                "existing",
                "introduction",
            ],
        ),
        (
            vec!["基本信息", "metadata"],
            vec!["abstract", "university", "institute", "research"],
        ),
        (
            vec!["贡献", "创新", "contribution", "novel"],
            vec!["contribution", "novel", "propose", "introduce"],
        ),
        (
            vec!["方法", "架构", "机制", "method", "approach"],
            vec![
                "method",
                "architecture",
                "approach",
                "framework",
                "model",
                "propose",
            ],
        ),
        (
            vec![
                "结果",
                "效果",
                "性能",
                "精度",
                "准确率",
                "result",
                "performance",
            ],
            vec![
                "results",
                "performance",
                "achieve",
                "outperform",
                "accuracy",
            ],
        ),
        (
            vec!["数据集", "实验", "dataset", "experiment"],
            vec!["dataset", "experiment", "evaluation", "benchmark"],
        ),
        (
            vec![
                "成功率",
                "准确率",
                "识别率",
                "辨别率",
                "accuracy",
                "success rate",
            ],
            vec!["success rate", "accuracy", "discrimination"],
        ),
        (
            vec!["消融", "ablation"],
            vec!["ablation", "variant", "component"],
        ),
        (
            vec!["局限", "不足", "limitation"],
            vec!["limitation", "future work", "drawback", "limited"],
        ),
        (
            vec!["复现", "代码", "开源", "code", "reproduce"],
            vec!["code", "github", "implementation", "reproduce"],
        ),
        (
            vec!["训练", "优化", "train", "optim"],
            vec!["training", "optimizer", "learning rate", "adam"],
        ),
        (
            vec!["公式", "符号", "推导", "equation", "formula"],
            vec!["equation", "where", "defined", "attention"],
        ),
        (
            vec!["讲什么", "概述", "主要内容", "overview", "summarize"],
            vec!["abstract", "introduction", "propose", "contribution"],
        ),
    ] {
        if triggers.iter().any(|term| lower.contains(term)) {
            result.extend(terms.into_iter().map(str::to_owned));
        }
    }
    result.sort();
    result.dedup();
    result
}
fn source(block: &anchors::Block, limit: usize) -> EvidenceSource {
    let quote = block.text.chars().take(limit).collect::<String>();
    EvidenceSource {
        origin: if block.block_id.starts_with("ocr_") {
            "ocr".into()
        } else {
            String::new()
        },
        id: block.block_id.clone(),
        block_id: block.block_id.clone(),
        page: block.page_index,
        quads: block.quads.clone(),
        excerpted: quote.chars().count() < block.text.chars().count(),
        quote,
        confidence: block.confidence.clone(),
    }
}
// Compare entire percentages. A question about 8% must not boost 18%,
// and a repeated number in a table counts only once.
fn percentages(value: &str) -> HashSet<String> {
    static PERCENT: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r"[−+-]?[0-9]+(?:\.[0-9]+)?\s*[%％]").unwrap()
    });
    PERCENT
        .find_iter(value)
        .map(|m| {
            let number = m
                .as_str()
                .trim_end_matches(['%', '％'])
                .trim()
                .replace('−', "-");
            let number = number.strip_prefix('+').unwrap_or(&number);
            if number.contains('.') {
                number
                    .trim_end_matches('0')
                    .trim_end_matches('.')
                    .to_owned()
            } else {
                number.to_owned()
            }
        })
        .collect()
}

fn metric_match(question: &HashSet<String>, quote: &str) -> usize {
    if question.is_empty() || !quote.contains(['%', '％']) {
        return 0;
    }
    let values = percentages(quote);
    let count = values.intersection(question).count();
    count.min(6) * 20
        + if count == question.len() && count > 1 {
            32
        } else {
            0
        }
}

// Inline model names and symbols are protected during translation. The PDF
// index can therefore split a result into "our model", "π… scored", "87.5%".
// Rejoin only contiguous prose on the same column for this search. The stored
// index and the ID of the result line stay intact. Preview shows every line.
fn attach_metric_context(blocks: &mut Vec<anchors::Block>, metrics: &HashSet<String>) {
    if metrics.is_empty() {
        return;
    }
    fn continuation(a: &anchors::Block, b: &anchors::Block) -> bool {
        let (Some(left), Some(right)) = (a.quads.last(), b.quads.first()) else {
            return false;
        };
        let height = (left[3] - left[1]).max(right[3] - right[1]);
        let gap = left[1] - right[3];
        a.page_index == b.page_index
            && a.confidence == "high"
            && b.confidence == "high"
            && (!a.translation_eligible || !b.translation_eligible)
            && !a
                .text
                .trim_end()
                .ends_with(['.', '!', '?', '。', '！', '？'])
            && a.quads.len() == a.text.lines().count()
            && b.quads.len() == b.text.lines().count()
            && height > 0.
            && gap >= -0.25 * height
            && gap <= 0.6 * height
            && (left[0] - right[0]).abs() < 2. * height
            && left[2].min(right[2]) - left[0].max(right[0]) >= 5. * height
    }
    let mut joined: Vec<anchors::Block> = Vec::with_capacity(blocks.len());
    for mut hit in std::mem::take(blocks) {
        if metric_match(metrics, &hit.text) > 0 {
            let mut start = joined.len();
            let mut count = hit.text.chars().count();
            let mut next = &hit;
            for before in joined.iter().rev().take(2) {
                if !continuation(before, next) {
                    break;
                }
                count += before.text.chars().count() + 1;
                if count > 2200 {
                    break;
                }
                start -= 1;
                next = before;
            }
            if start < joined.len() {
                let range = joined[start..].iter().chain(std::iter::once(&hit));
                let text = range
                    .clone()
                    .map(|b| b.text.as_str())
                    .collect::<Vec<_>>()
                    .join("\n");
                hit.quads = range.flat_map(|b| b.quads.iter().copied()).collect();
                hit.text = text;
                joined.truncate(start);
            }
        }
        joined.push(hit);
    }
    *blocks = joined;
}

fn retrieve(
    root: &Path,
    paper_id: &str,
    question: &str,
    previous: &[Context],
) -> Result<(Vec<EvidenceSource>, Vec<String>)> {
    let mut index = anchors::read(root, paper_id)?;
    if !index.complete {
        return Err("请先完成本地段落定位，再检索论文证据".into());
    }
    let mut terms = tokens(question);
    if terms.is_empty() {
        if let Some(last) = previous.last() {
            terms = tokens(&last.question);
        }
    }
    let refers_back = question.starts_with('那')
        || [
            "它",
            "这个方法",
            "这一方法",
            "这个结论",
            "这一结论",
            "这个模型",
            "这一模型",
            "上述",
            "该方法",
            "该模型",
            "这种",
            "为什么",
        ]
        .iter()
        .any(|term| question.contains(term))
        || regex::Regex::new(r"(?i)\b(it|this|that|why)\b")
            .unwrap()
            .is_match(question);
    let previous_terms = if refers_back {
        previous
            .last()
            .map(|context| tokens(&context.question))
            .unwrap_or_default()
    } else {
        vec![]
    };
    let previous_ids = if refers_back {
        previous
            .last()
            .map(|context| context.evidence_ids.as_slice())
            .unwrap_or(&[])
    } else {
        &[]
    };
    let mut boosts: BTreeMap<String, usize> = BTreeMap::new();
    // Chinese terms can also find English paragraphs through already cached translations.
    for link in anchors::links(root, paper_id, None)?
        .into_iter()
        .filter(|link| link.confidence != "low")
    {
        let translation = link.translation.to_lowercase();
        let score = terms
            .iter()
            .filter(|term| translation.contains(term.as_str()))
            .count();
        if score > 0 {
            for block in link.block_ids {
                *boosts.entry(block).or_default() += score * 4;
            }
        }
    }
    let pages = store::search(root, question)
        .unwrap_or_default()
        .into_iter()
        .filter(|hit| hit.paper_id == paper_id && hit.source == "body")
        .map(|hit| hit.page)
        .collect::<HashSet<_>>();
    let explicit_page = regex::Regex::new(r"第\s*(\d+)\s*页")
        .unwrap()
        .captures(question)
        .and_then(|m| m[1].parse::<u32>().ok())
        .and_then(|number| number.checked_sub(1));
    let metrics = percentages(question);
    attach_metric_context(&mut index.blocks, &metrics);
    let mut ranked = index
        .blocks
        .iter()
        .filter(|block| {
            block.confidence == "high"
                || (block.text.chars().filter(|c| c.is_alphabetic()).count() >= 12
                    && !block.text.contains('\u{fffd}')
                    && !block
                        .text
                        .chars()
                        .any(|c| c.is_control() && !c.is_whitespace()))
        })
        .filter_map(|block| {
            let text = block.text.to_lowercase();
            let mut score = terms
                .iter()
                .map(|term| text.matches(term.as_str()).count().min(4))
                .sum::<usize>()
                * 3
                + previous_terms
                    .iter()
                    .map(|term| text.matches(term.as_str()).count().min(2))
                    .sum::<usize>()
                + if previous_ids.contains(&block.block_id) {
                    8
                } else {
                    0
                }
                + metric_match(&metrics, &text)
                + boosts.get(&block.block_id).copied().unwrap_or(0)
                + if pages.contains(&(block.page_index as i64)) {
                    2
                } else {
                    0
                }
                + if explicit_page == Some(block.page_index) {
                    20
                } else {
                    0
                };
            if ["贡献", "创新", "contribution", "novel"]
                .iter()
                .any(|term| question.to_lowercase().contains(term))
            {
                score += ["we propose", "we introduce", "our model", "our approach"]
                    .iter()
                    .filter(|term| text.contains(**term))
                    .count()
                    * 8;
                if [
                    "equal contribution",
                    "listing order",
                    "author contributions",
                    "acknowledg",
                ]
                .iter()
                .any(|term| text.contains(term))
                {
                    score /= 20;
                }
            }
            (score > 0).then_some((score, block))
        })
        .collect::<Vec<_>>();
    ranked.sort_by(|(sa, a), (sb, b)| {
        sb.cmp(sa)
            .then(a.page_index.cmp(&b.page_index))
            .then(a.block_id.cmp(&b.block_id))
    });
    // A compound question must not lose its short default-settings paragraph to long
    // paragraphs repeating the other topic. Reserve one evidence slot for that aspect.
    if ["默认", "超参数", "default", "hyperparameter"]
        .iter()
        .any(|term| question.to_lowercase().contains(term))
    {
        let requested = regex::Regex::new(r"[A-Za-z][A-Za-z0-9_-]{2,}")
            .unwrap()
            .find_iter(question)
            .map(|word| word.as_str().to_lowercase())
            .collect::<HashSet<_>>();
        let choice = ranked
            .iter()
            .enumerate()
            .filter(|(_, (_, block))| {
                let text = block.text.to_lowercase();
                text.contains("default settings")
                    || text.contains("default values")
                    || text.contains("默认值")
            })
            .min_by_key(|(_, (_, block))| {
                let words = block
                    .text
                    .split(|c: char| !c.is_alphanumeric() && c != '_')
                    .map(str::to_lowercase)
                    .collect::<HashSet<_>>();
                (
                    std::cmp::Reverse(requested.intersection(&words).count()),
                    block.page_index,
                )
            })
            .map(|(index, _)| index);
        if let Some(index) = choice {
            let candidate = ranked.remove(index);
            ranked.insert(0, candidate);
        }
    }
    let mut result = vec![];
    let mut budget = MAX_EVIDENCE;
    for (_, block) in ranked.into_iter().take(8) {
        if budget < 100 {
            break;
        }
        let selected = source(block, budget.min(2500));
        budget -= selected.quote.chars().count();
        result.push(selected);
    }
    let mut notices = vec!["检索片段不代表整篇论文的全部内容。".into()];
    if result.is_empty() {
        notices.push("未找到可核对的相关原文。".into());
    }
    if index.blocks.iter().any(|block| block.confidence == "low") {
        notices.push("排版复杂的段落按页定位。".into());
    }
    Ok((result, notices))
}
pub fn prepare(root: &Path, mut input: Prepare) -> Result<Preview> {
    if !matches!(input.kind.as_str(), "ask" | "formula" | "report") {
        return Err("不支持的论文辅助任务".into());
    }
    if input.kind == "formula" && input.scope != "selection" {
        return Err("请先选中公式及相邻定义，再核对提取文字".into());
    }
    if input.kind == "report" && input.scope != "paper" {
        return Err("研究档案需要从当前整篇论文检索证据".into());
    }
    if input.kind == "report" {
        input.context_limit = 0;
    }
    let question = input.question.trim().to_string();
    if question.is_empty()
        || question.chars().count() > 2000
        || !matches!(input.scope.as_str(), "paper" | "selection")
        || input.context_limit > 4
    {
        return Err("请输入 1–2000 字问题，并选择有效的提问范围与历史轮数".into());
    }
    let paper = paper(root, &input.paper_id)?;
    let provider = ai::provider_for(root, &input.provider_id)?;
    let mut c = db(root)?;
    let tx = c.transaction().map_err(err)?;
    let thread_id = if let Some(id) = input.thread_id {
        uuid::Uuid::parse_str(&id).map_err(|_| "对话编号无效")?;
        id
    } else {
        let id = uuid::Uuid::new_v4().to_string();
        tx.execute("INSERT INTO qa_threads(id,paper_id,document_sha,title,created,updated) VALUES(?1,?2,?3,?4,?5,?5)",params![id,paper.id,paper.sha,question.chars().take(40).collect::<String>(),store::now()]).map_err(err)?;
        id
    };
    let thread_version: i64 = tx
        .query_row(
            "SELECT version FROM qa_threads WHERE id=?1 AND paper_id=?2 AND document_sha=?3",
            params![thread_id, paper.id, paper.sha],
            |row| row.get(0),
        )
        .map_err(|_| "此对话属于其他文献或文档版本，请新建对话")?;
    let context = {
        let mut statement=tx.prepare("SELECT data FROM qa_turns WHERE thread_id=?1 AND status='succeeded' ORDER BY created DESC,rowid DESC LIMIT ?2").map_err(err)?;
        let rows = statement
            .query_map(params![thread_id, input.context_limit], |row| {
                row.get::<_, String>(0)
            })
            .map_err(err)?
            .collect::<std::result::Result<Vec<_>, _>>()
            .map_err(err)?;
        let mut context = vec![];
        for row in rows.into_iter().rev() {
            let turn: Turn = serde_json::from_str(&row).map_err(err)?;
            if let Some(answer) = turn.answer {
                let evidence_ids = answer
                    .sections
                    .iter()
                    .flat_map(|section| {
                        section
                            .evidence
                            .iter()
                            .map(|evidence| evidence.block_id.clone())
                    })
                    .collect();
                let answer = answer
                    .sections
                    .iter()
                    .map(|section| section.text.as_str())
                    .collect::<Vec<_>>()
                    .join("\n");
                context.push(Context {
                    turn_id: turn.id,
                    question: turn.question.chars().take(500).collect(),
                    answer: answer.chars().take(1500).collect(),
                    truncated: turn.question.chars().count() > 500 || answer.chars().count() > 1500,
                    evidence_ids,
                });
            }
        }
        context
    };
    tx.commit().map_err(err)?;
    let mut report_sources = BTreeMap::new();
    let (mut sources, mut notices) = if input.kind == "report" {
        let mut sources = vec![];
        let mut seen = HashSet::new();
        let mut budget = 20000;
        // Round-robin section coverage prevents one highly repetitive section consuming the budget.
        let buckets = REPORT_KEYS
            .iter()
            .map(|(key, title)| {
                let query = if *key == "reproduction" {
                    "代码 implementation github 数据集 dataset 训练 training 硬件 GPU 复现条件"
                } else {
                    title
                };
                retrieve(root, &paper.id, query, &[]).map(|value| value.0)
            })
            .collect::<Result<Vec<_>>>()?;
        for ((key, _), bucket) in REPORT_KEYS.iter().zip(&buckets) {
            report_sources.insert(
                (*key).to_owned(),
                bucket.iter().map(|source| source.id.clone()).collect(),
            );
        }
        for rank in 0..8 {
            for bucket in &buckets {
                if let Some(candidate) = bucket.get(rank) {
                    if sources.len() < 24 && budget >= 100 && seen.insert(candidate.id.clone()) {
                        let mut candidate = candidate.clone();
                        if candidate.quote.chars().count() > budget {
                            candidate.quote = candidate.quote.chars().take(budget).collect();
                            candidate.excerpted = true;
                        }
                        budget -= candidate.quote.chars().count();
                        sources.push(candidate);
                    }
                }
            }
        }
        (sources,vec!["这是基于检索片段的研究档案草稿，不等于模型读取了整篇 PDF。最多 24 段、20,000 字符；缺失内容必须明确保留。".into(),"公式、表格和图像可能未被完整提取；实验结果、消融与作者局限请重点核对原文。".into()])
    } else if input.scope == "paper" {
        if anchors::read(root, &paper.id)?.complete {
            retrieve(root, &paper.id, &question, &context)?
        } else {
            (
                Vec::new(),
                vec!["尚无本地段落索引。模型可用论文标题和问题提供背景。".into()],
            )
        }
    } else {
        let sources = ai::canonical_sources(&paper, input.selection)?
            .into_iter()
            .map(|selection| EvidenceSource {
                origin: "selection".into(),
                id: selection.id.clone(),
                block_id: format!("selection:{}", selection.id),
                page: selection.page,
                quads: selection.quads,
                quote: selection.quote,
                confidence: "selection".into(),
                excerpted: false,
            })
            .collect();
        (sources, vec!["发送范围为当前选中文字。".into()])
    };
    if context.iter().any(|context| context.truncated) {
        notices.push("带入的历史有长度截取；历史内容不是新的论文证据。".into());
    }
    if input.kind == "ask" {
        let lower = question.to_lowercase();
        if input.scope == "paper"
            && sources.is_empty()
            && [
                "意义",
                "影响",
                "应用",
                "场景",
                "落地",
                "迁移",
                "实践",
                "现实",
                "impact",
                "implication",
                "real-world",
                "practical",
                "application",
                "significance",
            ]
            .iter()
            .any(|term| lower.contains(term))
        {
            let index = anchors::read(root, &paper.id)?;
            let front = index.blocks.iter().filter(|block| block.page_index <= 1);
            let abstract_block = front
                .clone()
                .find(|block| {
                    block
                        .text
                        .trim_start()
                        .to_lowercase()
                        .starts_with("abstract")
                        && block.text.chars().count() >= 100
                })
                .or_else(|| {
                    front
                        .filter(|block| {
                            block.confidence == "high" && block.text.chars().count() >= 150
                        })
                        .max_by_key(|block| {
                            (block.page_index == 0, block.text.chars().count().min(1600))
                        })
                });
            if let Some(block) = abstract_block {
                sources.push(source(block, 1800));
                notices.retain(|notice| notice != "未找到可核对的相关原文。");
                notices.push("已带入论文前页作为背景。".into());
            }
        }
        notices.push("模型可补充论文以外的知识，回答会标明依据。".into());
    }
    if input.kind == "formula" {
        notices.push("公式提取可能丢失上下标、分式或特殊符号。请先对照 PDF 核对所选原文；无法可靠识别时不要发送，可在问题中补充你核对过的 LaTeX。补充内容不冒充原文证据。".into());
    }
    let (sources, formula_review_required) = if input.kind == "formula" {
        formula_context::expand(root, &paper.id, sources)?
    } else {
        (sources, false)
    };
    let preview = Preview {
        report_sources,
        formula_review_required,
        id: uuid::Uuid::new_v4().to_string(),
        paper_id: paper.id,
        document_sha: paper.sha,
        thread_id,
        thread_version,
        question,
        scope: input.scope,
        kind: input.kind,
        sources,
        context,
        target: Target {
            id: provider.id.clone(),
            name: provider.name.clone(),
            endpoint: provider.endpoint.clone(),
            model: provider.model.clone(),
            fingerprint: ai::route_fingerprint(&provider)?,
        },
        paper_title: paper.title,
        authors: paper.authors,
        year: paper.year,
        notices,
        created: store::now(),
    };
    db(root)?
        .execute(
            "INSERT INTO qa_previews(id,paper_id,thread_id,created,data) VALUES(?1,?2,?3,?4,?5)",
            params![
                preview.id,
                preview.paper_id,
                preview.thread_id,
                preview.created,
                serde_json::to_string(&preview).map_err(err)?
            ],
        )
        .map_err(err)?;
    Ok(preview)
}
#[tauri::command]
pub async fn qa_prepare(state: State<'_, AppState>, input: Prepare) -> Result<Preview> {
    let root = state.root.clone();
    tauri::async_runtime::spawn_blocking(move || prepare(&root, input))
        .await
        .map_err(err)?
}
pub fn load_preview(root: &Path, id: &str) -> Result<Preview> {
    uuid::Uuid::parse_str(id).map_err(|_| "证据预览编号无效")?;
    let text: String = db(root)?
        .query_row("SELECT data FROM qa_previews WHERE id=?1", [id], |row| {
            row.get(0)
        })
        .map_err(|_| "证据预览不存在，请重新检索")?;
    let preview: Preview = serde_json::from_str(&text).map_err(err)?;
    if store::now() - preview.created > 30 * 60 * 1000 {
        return Err("证据预览已过期，请重新检索并确认发送范围".into());
    }
    Ok(preview)
}
fn validate(preview: &Preview, raw: &str) -> Result<Answer> {
    let raw = raw.trim();
    let raw = raw
        .strip_prefix("```json")
        .or_else(|| raw.strip_prefix("```"))
        .map(|raw| raw.trim().strip_suffix("```").unwrap_or(raw).trim())
        .unwrap_or(raw);
    let mut answer: Answer = serde_json::from_str(raw)
        .map_err(|_| "回答格式不兼容，本次回答未保存为有效结果；可重试")?;
    let open = preview.kind == "ask";
    if !(matches!(
        answer.status.as_str(),
        "supported" | "partial" | "insufficient"
    ) || open && answer.status == "contextual")
        || answer.sections.is_empty()
        || answer.sections.len() > if preview.kind == "report" { 11 } else { 8 }
    {
        return Err("回答状态或结构无效，未保存结论".into());
    }
    let expected: &[(&str, &str)] = match preview.kind.as_str() {
        "formula" => &FORMULA_KEYS,
        "report" => &REPORT_KEYS,
        _ => &[],
    };
    if !expected.is_empty() {
        if answer.sections.len() != expected.len() {
            return Err("分析章节不完整，未保存为有效档案；可重试".into());
        }
        for (section, (key, title)) in answer.sections.iter_mut().zip(expected) {
            if section.key.as_deref() != Some(*key) {
                return Err("分析章节编号或顺序错误，未保存为有效档案".into());
            }
            section.title = title.to_string();
            if *key == "improvements" && section.basis == "source" {
                return Err("潜在改进必须标为 AI 推断或证据不足".into());
            }
            if *key == "limitations" && section.basis == "inference" {
                return Err("作者局限不得混入 AI 推断".into());
            }
        }
    }
    for section in &mut answer.sections {
        if section.title.chars().count() > 100
            || section.text.trim().is_empty()
            || section.text.chars().count() > 6000
            || section.evidence.len() > 8
            || !(matches!(section.basis.as_str(), "source" | "inference" | "uncertain")
                || open && section.basis == "knowledge")
        {
            return Err("回答段落结构无效，未保存结论".into());
        }
        if matches!(section.basis.as_str(), "source" | "inference") && section.evidence.is_empty() {
            return Err("结论或推断缺少原文引用，回答已拒绝".into());
        }
        if section.basis == "knowledge" && !section.evidence.is_empty() {
            return Err("模型知识不得标为论文引用".into());
        }
        if answer.status == "contextual" && matches!(section.basis.as_str(), "source" | "inference")
        {
            return Err("背景回答夹带了论文结论".into());
        }
        if answer.status == "insufficient" && section.basis != "uncertain" {
            return Err("证据不足的回答夹带了确定结论，已拒绝".into());
        }
        for evidence in &mut section.evidence {
            let source = preview
                .sources
                .iter()
                .find(|source| source.id == evidence.block_id)
                .ok_or("回答引用了未提供的原文编号，已拒绝")?;
            if evidence.quote.trim().is_empty()
                || evidence.quote.chars().count() > 1200
                || !repair_quote(&source.quote, &mut evidence.quote)
            {
                return Err("回答中的引文不能在对应原文中逐字核对，已拒绝".into());
            }
        }
        if section.basis == "source" {
            let cited = section
                .evidence
                .iter()
                .filter_map(|evidence| {
                    preview
                        .sources
                        .iter()
                        .find(|source| source.id == evidence.block_id)
                })
                .map(|source| source.quote.as_str())
                .collect::<Vec<_>>()
                .join("\n");
            let list = regex::Regex::new(r"(?m)(?:^|\s|[：:])\d+[.)、]\s+").unwrap();
            let text = list.replace_all(&section.text, " ");
            if !numeric_tokens(&text).is_subset(&numeric_tokens(&cited)) {
                return Err(format!("{}：回答中的数字无法在本节引用原文核对；请补充本节对应引文，或将推导标为 AI 推断",section.title));
            }
            let available_identifiers = preview
                .sources
                .iter()
                .flat_map(|source| source.quote.chars())
                .filter(|c| !c.is_whitespace())
                .collect::<String>();
            if identifiers(&section.text)
                .iter()
                .any(|id| !available_identifiers.contains(id))
            {
                return Err("回答出现原文未提供的型号或变量编号，已拒绝".into());
            }
        }
    }
    if open {
        let mut seen = HashSet::new();
        answer.followups.retain_mut(|value| {
            *value = value.trim().to_string();
            !value.is_empty()
                && value.chars().count() <= 120
                && !value.chars().any(char::is_control)
                && seen.insert(value.clone())
        });
        answer.followups.truncate(4);
    } else {
        answer.followups.clear();
    }
    Ok(answer)
}
fn numeric_tokens(text: &str) -> HashSet<String> {
    let numbers = regex::Regex::new(r"[+-]?\d+(?:[.,]\d+)*(?:[eE][+-]?\d+)?%?").unwrap();
    let text = text.replace('−', "-");
    let mut tokens = numbers
        .find_iter(&text)
        .filter(|m| {
            !text[..m.start()]
                .chars()
                .last()
                .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
        })
        .map(|m| {
            let token = m.as_str();
            let numeric = token.trim_end_matches('%').replace(',', "");
            let value = numeric
                .parse::<f64>()
                .map(|v| {
                    (v * if token.ends_with('%') {
                        1.
                    } else {
                        count_scale(&text[m.end()..])
                    })
                    .to_string()
                })
                .unwrap_or(numeric);
            format!("{value}{}", if token.ends_with('%') { "%" } else { "" })
        })
        .collect::<HashSet<_>>();
    let words = regex::Regex::new(
        r"(?i)\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b",
    )
    .unwrap();
    for word in words.find_iter(&text) {
        if let Some(index) = [
            "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
            "eleven", "twelve",
        ]
        .iter()
        .position(|value| value.eq_ignore_ascii_case(word.as_str()))
        {
            tokens.insert(index.to_string());
        }
    }
    tokens
}
fn count_scale(tail: &str) -> f64 {
    let tail = tail.trim_start();
    for (unit, scale) in [
        ("billion", 1e9),
        ("million", 1e6),
        ("thousand", 1e3),
        ("千万", 1e7),
        ("百万", 1e6),
        ("亿", 1e8),
        ("万", 1e4),
        ("千", 1e3),
        ("k", 1e3),
        ("M", 1e6),
    ] {
        if let Some(rest) = tail.strip_prefix(unit) {
            if !unit.is_ascii()
                || !rest
                    .chars()
                    .next()
                    .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
            {
                return scale;
            }
        }
    }
    1.
}
fn identifiers(text: &str) -> HashSet<String> {
    regex::Regex::new(r"[A-Za-z][A-Za-z_]*\d[A-Za-z0-9_]*")
        .unwrap()
        .find_iter(text)
        .map(|item| item.as_str().to_owned())
        .collect()
}
fn repair_quote(original: &str, quote: &mut String) -> bool {
    if normalize(original).contains(&normalize(quote)) {
        return true;
    }
    // Some JSON responses double-escape line breaks. Only repair when the line boundaries
    // themselves match the provided PDF text, without changing words, numbers or LaTeX.
    if quote.contains("\\n") && original.contains('\n') {
        let decoded = quote.replace("\\r\\n", "\n").replace("\\n", "\n");
        let lines = |text: &str| text.lines().map(normalize).collect::<Vec<_>>().join("\n");
        if lines(original).contains(&lines(&decoded)) {
            *quote = decoded;
            return true;
        }
    }
    false
}
fn messages(preview: &Preview) -> Vec<Value> {
    let mut prompt = if preview.kind == "ask" {
        include_str!("../prompts/open-question.txt")
    } else {
        include_str!("../prompts/question.txt")
    }
    .to_string();
    if preview.kind == "formula" {
        prompt.push_str(include_str!("../prompts/formula.txt"));
    }
    if preview.kind == "report" {
        prompt.push_str(include_str!("../prompts/report.txt"));
    }
    let mut content = json!({"task":preview.kind,"paper":{"title":preview.paper_title,"authors":preview.authors,"year":preview.year},"question":preview.question,"scope":preview.scope,"evidence":preview.sources.iter().map(|source|json!({"id":source.id,"page":source.page+1,"text":source.quote,"origin":source.origin})).collect::<Vec<_>>(),"context":preview.context.iter().map(|context|json!({"question":context.question,"answer":context.answer,"truncated":context.truncated})).collect::<Vec<_>>()});
    if preview.kind == "report" {
        let plan = report_evidence(preview);
        content["report_sections"] = json!(REPORT_KEYS.iter().map(|(key,title)|json!({"key":key,"title":title,"evidence_ids":plan.get(*key).cloned().unwrap_or_default()})).collect::<Vec<_>>());
    }
    vec![
        json!({"role":"system","content":prompt}),
        json!({"role":"user","content":serde_json::to_string(&content).unwrap()}),
    ]
}
fn report_evidence(preview: &Preview) -> BTreeMap<String, Vec<String>> {
    preview
        .report_sources
        .iter()
        .map(|(key, ids)| {
            (
                key.clone(),
                ids.iter()
                    .filter(|id| preview.sources.iter().any(|source| &source.id == *id))
                    .cloned()
                    .collect(),
            )
        })
        .collect()
}
fn key(preview: &Preview) -> Result<String> {
    let mut digest = Sha256::new();
    digest.update(
        serde_json::to_vec(&(
            prompt_version(&preview.kind),
            &preview.document_sha,
            &preview.paper_title,
            &preview.authors,
            &preview.year,
            &preview.target.fingerprint,
            &preview.question,
            &preview.scope,
            &preview.kind,
            preview
                .sources
                .iter()
                .map(|source| (&source.id, &source.quote))
                .collect::<Vec<_>>(),
            preview
                .context
                .iter()
                .map(|context| (&context.question, &context.answer, context.truncated))
                .collect::<Vec<_>>(),
        ))
        .map_err(err)?,
    );
    if preview.kind == "report" {
        digest.update(serde_json::to_vec(&report_evidence(preview)).map_err(err)?);
    }
    Ok(format!("{:x}", digest.finalize()))
}

fn save(root: &Path, turn: &Turn, cache_key: &str) -> Result<()> {
    db(root)?.execute("INSERT INTO qa_turns(id,paper_id,thread_id,created,status,cache_key,data) VALUES(?1,?2,?3,?4,?5,?6,?7) ON CONFLICT(id) DO UPDATE SET status=excluded.status,data=excluded.data",params![turn.id,turn.paper_id,turn.thread_id,turn.created,turn.status,cache_key,serde_json::to_string(turn).map_err(err)?]).map_err(err)?;
    Ok(())
}
async fn run(
    root: &Path,
    request: &Send,
    mut preview: Preview,
    cancel: CancellationToken,
) -> Result<Turn> {
    if preview.kind == "formula" && preview.formula_review_required && !request.formula_checked {
        return Err("请先核对 PDF 中的公式及提取文字，再确认发送".into());
    }
    if cancel.is_cancelled() {
        return Err("任务已取消".into());
    }
    let paper = paper(root, &preview.paper_id)?;
    if paper.sha != preview.document_sha {
        return Err("文档版本已变化，请重新检索证据".into());
    }
    let root_copy = root.to_path_buf();
    let id = paper.id.clone();
    tauri::async_runtime::spawn_blocking(move || store::paper_path(&root_copy, &id))
        .await
        .map_err(err)??;
    let provider = ai::provider_for(root, &preview.target.id)?;
    if ai::route_fingerprint(&provider)? != preview.target.fingerprint {
        return Err("模型配置已变化，请重新准备证据与发送目标".into());
    }
    let version: i64 = db(root)?
        .query_row(
            "SELECT version FROM qa_threads WHERE id=?1 AND paper_id=?2",
            params![preview.thread_id, paper.id],
            |row| row.get(0),
        )
        .map_err(err)?;
    if version != preview.thread_version {
        return Err("对话已有新回答，请重新准备证据和历史上下文".into());
    }
    let ids = request.source_ids.iter().collect::<HashSet<_>>();
    if ids.len() != request.source_ids.len()
        || ids
            .iter()
            .any(|id| !preview.sources.iter().any(|source| &source.id == *id))
    {
        return Err("发送范围包含未知或重复原文编号".into());
    }
    preview.sources.retain(|source| ids.contains(&source.id));
    if preview.sources.is_empty() && preview.kind != "ask" {
        return Err("没有可发送的原文证据，未调用模型。请选中段落或修改问题".into());
    }
    let cache_key = key(&preview)?;
    let mut turn = Turn {
        unvalidated_output: None,
        id: request.id.clone(),
        preview_id: preview.id.clone(),
        paper_id: paper.id.clone(),
        document_sha: paper.sha.clone(),
        thread_id: preview.thread_id.clone(),
        question: preview.question.clone(),
        scope: preview.scope.clone(),
        kind: preview.kind.clone(),
        sources: preview.sources.clone(),
        context_turn_ids: preview
            .context
            .iter()
            .map(|context| context.turn_id.clone())
            .collect(),
        target: preview.target.clone(),
        prompt_version: prompt_version(&preview.kind).into(),
        status: "running".into(),
        answer: None,
        error: None,
        cached: false,
        created: store::now(),
    };
    save(root, &turn, &cache_key)?;
    let result:Result<Answer>=async {
        if !request.force {
            let cached:Option<String>=db(root)?.query_row("SELECT data FROM qa_turns WHERE cache_key=?1 AND status='succeeded' ORDER BY created DESC,rowid DESC LIMIT 1",[&cache_key],|row|row.get(0)).optional().map_err(err)?;
            if let Some(data)=cached {let cached:Turn=serde_json::from_str(&data).map_err(err)?;if let Some(answer)=cached.answer{turn.cached=true;return Ok(answer);}}
            let rejected:Vec<String>={let c=db(root)?;let mut statement=c.prepare("SELECT data FROM qa_turns WHERE cache_key=?1 AND status='failed' ORDER BY created DESC,rowid DESC LIMIT 5").map_err(err)?;let rows=statement.query_map([&cache_key],|row|row.get::<_,String>(0)).map_err(err)?.collect::<std::result::Result<Vec<_>,_>>().map_err(err)?;rows};
            for data in rejected {let previous:Turn=serde_json::from_str(&data).map_err(err)?;if let Some(raw)=previous.unvalidated_output {if let Ok(answer)=validate(&preview,&raw){turn.cached=true;return Ok(answer);}}}
        }
        let raw=ai::complete(root,&provider,request.allow_remote,messages(&preview),cancel.clone()).await?;
        match validate(&preview,&raw) {
            Ok(answer)=>Ok(answer),
            Err(error)=>{turn.unvalidated_output=Some(raw.chars().take(64000).collect());Err(error)}
        }
    }.await;
    if cancel.is_cancelled() {
        turn.unvalidated_output = None;
        turn.status = "canceled".into();
        turn.error = Some("任务已取消，没有保存迟到回答".into());
        save(root, &turn, &cache_key)?;
        return Err(turn.error.unwrap());
    }
    match result {
        Ok(answer) => {
            let mut c = db(root)?;
            let tx = c
                .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
                .map_err(err)?;
            let active: bool = tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM papers WHERE id=?1 AND deleted=0 AND sha=?2)",
                    params![paper.id, paper.sha],
                    |row| row.get(0),
                )
                .map_err(err)?;
            let updated = if active {
                tx.execute(
                    "UPDATE qa_threads SET version=version+1,updated=?1 WHERE id=?2 AND version=?3",
                    params![store::now(), preview.thread_id, preview.thread_version],
                )
                .map_err(err)?
            } else {
                0
            };
            if updated != 1 {
                drop(tx);
                turn.status = "failed".into();
                turn.error = Some("文献或对话状态已变化，回答未作为有效结果保存".into());
                save(root, &turn, &cache_key)?;
                return Err(turn.error.unwrap());
            }
            turn.status = "succeeded".into();
            turn.answer = Some(answer);
            tx.execute(
                "UPDATE qa_turns SET status='succeeded',data=?1 WHERE id=?2",
                params![serde_json::to_string(&turn).map_err(err)?, turn.id],
            )
            .map_err(err)?;
            tx.commit().map_err(err)?;
            Ok(turn)
        }
        Err(error) => {
            turn.status = "failed".into();
            turn.error = Some(error.clone());
            save(root, &turn, &cache_key)?;
            Err(error)
        }
    }
}
#[tauri::command]
pub async fn qa_send(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    request: Send,
) -> Result<Turn> {
    uuid::Uuid::parse_str(&request.id).map_err(|_| "任务编号无效")?;
    let preview = load_preview(&state.root, &request.preview_id)?;
    let existing: Option<String> = db(&state.root)?
        .query_row(
            "SELECT data FROM qa_turns WHERE id=?1",
            [&request.id],
            |row| row.get(0),
        )
        .optional()
        .map_err(err)?;
    if let Some(data) = existing {
        let turn: Turn = serde_json::from_str(&data).map_err(err)?;
        if turn.preview_id == request.preview_id && turn.status == "succeeded" {
            return Ok(turn);
        }
        return Err("此任务编号已使用，请通过重试准备新任务".into());
    }
    let cancel = state.ai.start(
        &request.id,
        &preview.paper_id,
        Some(&format!("question:{}", preview.thread_id)),
    )?;
    crate::progress(&app, &request.id, "论文问答", 0, None, "running", None);
    let result = run(&state.root, &request, preview, cancel.clone()).await;
    state.ai.finish(&request.id)?;
    crate::progress(
        &app,
        &request.id,
        "论文问答",
        if result.is_ok() { 1 } else { 0 },
        Some(1),
        if result.is_ok() {
            "succeeded"
        } else if cancel.is_cancelled() {
            "canceled"
        } else {
            "failed"
        },
        result.as_ref().err().cloned(),
    );
    result
}
pub fn history(root: &Path, paper_id: &str) -> Result<Vec<Thread>> {
    let c = db(root)?;
    let mut statement=c.prepare("SELECT id,title,updated FROM qa_threads WHERE paper_id=?1 ORDER BY updated DESC,rowid DESC").map_err(err)?;
    let threads = statement
        .query_map([paper_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
            ))
        })
        .map_err(err)?
        .collect::<std::result::Result<Vec<_>, _>>()
        .map_err(err)?;
    let mut result = vec![];
    for (id, title, updated) in threads {
        let mut statement = c
            .prepare("SELECT data FROM qa_turns WHERE thread_id=?1 ORDER BY created,rowid")
            .map_err(err)?;
        let rows = statement
            .query_map([&id], |row| row.get::<_, String>(0))
            .map_err(err)?
            .collect::<std::result::Result<Vec<_>, _>>()
            .map_err(err)?;
        let turns = rows
            .into_iter()
            .map(|data| serde_json::from_str::<Turn>(&data).map_err(err))
            .collect::<Result<Vec<_>>>()?;
        result.push(Thread {
            id,
            title,
            updated,
            turns,
        });
    }
    Ok(result)
}
#[tauri::command]
pub async fn qa_history(state: State<'_, AppState>, paper_id: String) -> Result<Vec<Thread>> {
    let root = state.root.clone();
    let mut history = tauri::async_runtime::spawn_blocking(move || history(&root, &paper_id))
        .await
        .map_err(err)??;
    for thread in &mut history {
        for turn in &mut thread.turns {
            if turn.status == "running" && !state.ai.active(&turn.id) {
                turn.status = "interrupted".into();
                turn.error = Some("上次任务已中断，可重新准备并重试".into());
            }
        }
    }
    Ok(history)
}
pub fn markdown(threads: &[Thread]) -> String {
    let escape = |text: &str| {
        text.replace('<', "&lt;")
            .replace('>', "&gt;")
            .replace('[', "\\[")
            .replace(']', "\\]")
    };
    let mut output = String::new();
    if !threads.is_empty() {
        output.push_str("\n# 论文问答\n\n\n");
    }
    for thread in threads {
        output.push_str(&format!("\n## {}\n", escape(&thread.title)));
        for turn in &thread.turns {
            if turn.kind == "report" {
                output.push_str("\n**研究档案**\n");
            }
            if turn.kind == "formula" {
                output.push_str("\n**公式解释**\n");
            }
            output.push_str(&format!(
                "\n### 问：{}\n\n模型：{} / {}\n\n",
                escape(&turn.question),
                escape(&turn.target.name),
                escape(&turn.target.model)
            ));
            if let Some(answer) = &turn.answer {
                for section in &answer.sections {
                    output.push_str(&format!(
                        "\n#### {} · {}\n\n{}\n",
                        escape(&section.title),
                        match section.basis.as_str() {
                            "source" => "论文证据",
                            "inference" => "AI 推断",
                            "knowledge" => "模型知识",
                            _ => "证据不足",
                        },
                        escape(&section.text)
                    ));
                    for evidence in &section.evidence {
                        if let Some(source) = turn
                            .sources
                            .iter()
                            .find(|source| source.id == evidence.block_id)
                        {
                            output.push_str(&format!(
                                "\n> 第 {} 页 · 段落 `{}`\n> {}\n",
                                source.page + 1,
                                source.block_id,
                                escape(&evidence.quote).replace('\n', "\n> ")
                            ));
                        }
                    }
                }
            } else {
                output.push_str(&format!(
                    "状态：{}；{}\n",
                    turn.status,
                    escape(turn.error.as_deref().unwrap_or("任务尚未完成"))
                ));
            }
        }
    }
    output
}

#[cfg(test)]
#[test]
fn metric_lookup_matches_whole_values() {
    let requested = percentages("8% 和 37.50％ 分别指什么？");
    assert_eq!(metric_match(&requested, "18% and 137.5%"), 0);
    assert_eq!(
        metric_match(&requested, "8% 8%"),
        metric_match(&requested, "8.0 %")
    );
    assert!(metric_match(&requested, "37.5% and 8 %") > metric_match(&requested, "8%"));
    assert_eq!(metric_match(&percentages("−8%"), "8%"), 0);
}

#[cfg(test)]
#[test]
fn metric_context_keeps_model_lines_and_respects_columns() {
    let line = |text: &str, y: f64, protected: bool| anchors::Block {
        paper_id: "p".into(),
        page_index: 5,
        block_id: format!("line{y}"),
        document_sha: "hash".into(),
        text: text.into(),
        quads: vec![[310., y, 540., y + 10.]],
        confidence: "high".into(),
        translation_eligible: !protected,
    };
    let before = line("After adding a distractor the models", 122., false);
    let model = line("A and B improved their success rates", 111., true);
    let hit = line("from 10% and 30% to 70% and 80%.", 100., false);
    let values = percentages("Why 70%?");
    let mut rows = vec![before.clone(), model.clone(), hit.clone()];
    attach_metric_context(&mut rows, &values);
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].block_id, hit.block_id);
    assert_eq!(
        rows[0].text,
        [before.text, model.text.clone(), hit.text.clone()].join("\n")
    );
    assert_eq!(rows[0].quads.len(), 3);
    for case in 0..6 {
        let mut previous = model.clone();
        match case {
            0 => previous.page_index -= 1,
            1 => previous.quads[0] = [50., 111., 280., 121.],
            2 => previous.text.push('.'),
            3 => previous.confidence = "low".into(),
            4 => previous.quads[0] = [310., 140., 540., 150.],
            _ => previous.text.push_str("\nmissing coordinates"),
        }
        let mut rows = vec![previous, hit.clone()];
        attach_metric_context(&mut rows, &values);
        assert_eq!(rows.len(), 2);
    }
    let mut rows = vec![model, hit];
    attach_metric_context(&mut rows, &percentages("17%"));
    assert_eq!(rows.len(), 2);
}

#[cfg(test)]
mod tests;
