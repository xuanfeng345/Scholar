use crate::{
    credentials,
    local_models::{self, DEFAULT},
    store::{self, db, err, Result},
    AppState,
};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    sync::Mutex,
    time::Duration,
};
use tauri::{AppHandle, Emitter, State};
use tokio_util::sync::CancellationToken;

pub const PROMPT_VERSION: &str = "selection-v1";
const MAX_TEXT: usize = 6000;
const MAX_BODY: usize = 1024 * 1024;

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Provider {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_output_tokens: Option<u32>,
    pub id: String,
    pub name: String,
    pub endpoint: String,
    pub model: String,
    pub json_mode: bool,
    pub temperature: Option<f64>,
    #[serde(default = "chat_transport")]
    pub transport: String,
    #[serde(default)]
    pub codex_path: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub runtime_path: String,
}
#[derive(Serialize)]
pub struct PublicProvider {
    #[serde(flatten)]
    pub provider: Provider,
    pub has_credential: bool,
    pub local: bool,
}
#[derive(Clone, Deserialize, Serialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct Source {
    pub id: String,
    pub page: u32,
    pub quads: Vec<[f64; 4]>,
    pub quote: String,
}
#[derive(Clone, Deserialize, Serialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct Translation {
    pub id: String,
    pub translation: String,
    #[serde(default)]
    pub uncertain_terms: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sentences: Vec<SentencePair>,
}
#[derive(Clone, Deserialize, Serialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct SentencePair {
    pub source: String,
    pub translation: String,
}
#[derive(Clone, Deserialize, Serialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct Evidence {
    pub block_id: String,
    pub quote: String,
}
#[derive(Clone, Deserialize, Serialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct Point {
    pub text: String,
    pub evidence: Vec<Evidence>,
}
#[derive(Clone, Deserialize, Serialize, Debug, Default)]
#[serde(deny_unknown_fields)]
pub struct Output {
    #[serde(default)]
    pub blocks: Vec<Translation>,
    #[serde(default)]
    pub points: Vec<Point>,
}
#[derive(Clone, Deserialize, Serialize, Debug)]
pub struct Record {
    pub id: String,
    pub paper_id: String,
    pub kind: String,
    pub provider_id: String,
    pub provider_name: String,
    pub endpoint: String,
    pub model: String,
    pub document_sha: String,
    pub prompt_version: String,
    pub sources: Vec<Source>,
    pub output: Output,
    pub warnings: Vec<String>,
    pub created: i64,
    pub cached: bool,
    #[serde(default)]
    pub edited_output: Option<Output>,
    #[serde(default)]
    pub edited_at: Option<i64>,
    #[serde(default)]
    pub edited_warnings: Option<Vec<String>>,
}
#[derive(Deserialize)]
pub struct Request {
    pub id: String,
    pub paper_id: String,
    pub provider_id: String,
    pub kind: String,
    pub sources: Vec<Source>,
    pub allow_remote: bool,
    pub force: bool,
    pub expected_endpoint: String,
    pub expected_model: String,
}
struct Running {
    paper_id: String,
    cancel: CancellationToken,
    scope: Option<String>,
    slots: usize,
}
#[derive(Default)]
pub struct ModelRouter {
    jobs: Mutex<HashMap<String, Running>>,
    cancelled: Mutex<HashSet<String>>,
}
impl ModelRouter {
    pub fn start(
        &self,
        id: &str,
        paper_id: &str,
        scope: Option<&str>,
    ) -> Result<CancellationToken> {
        self.start_with_slots(id, paper_id, scope, 1)
    }
    fn start_with_slots(
        &self,
        id: &str,
        paper_id: &str,
        scope: Option<&str>,
        slots: usize,
    ) -> Result<CancellationToken> {
        uuid::Uuid::parse_str(id).map_err(|_| "任务编号无效")?;
        let mut jobs = self.jobs.lock().map_err(err)?;
        if self.cancelled.lock().map_err(err)?.remove(id) {
            return Err("任务已取消".into());
        }
        if jobs.contains_key(id)
            || jobs.values().map(|job| job.slots).sum::<usize>() + slots > 3
            || scope
                .is_some_and(|scope| jobs.values().any(|job| job.scope.as_deref() == Some(scope)))
        {
            return Err("已有相关模型任务在运行，请取消或等待完成".into());
        }
        let cancel = CancellationToken::new();
        jobs.insert(
            id.into(),
            Running {
                paper_id: paper_id.into(),
                cancel: cancel.clone(),
                scope: scope.map(str::to_owned),
                slots,
            },
        );
        Ok(cancel)
    }
    pub fn finish(&self, id: &str) -> Result<()> {
        self.jobs.lock().map_err(err)?.remove(id);
        Ok(())
    }
    pub fn active(&self, id: &str) -> bool {
        self.jobs.lock().is_ok_and(|jobs| jobs.contains_key(id))
    }
    pub fn busy(&self, ids: &[String]) -> Result<bool> {
        Ok(self
            .jobs
            .lock()
            .map_err(err)?
            .values()
            .any(|j| ids.contains(&j.paper_id)))
    }
    pub(crate) fn has_running_jobs(&self) -> Result<bool> {
        Ok(!self.jobs.lock().map_err(err)?.is_empty())
    }
    pub fn cancel(&self, id: &str) -> Result<bool> {
        uuid::Uuid::parse_str(id).map_err(|_| "任务编号无效")?;
        let jobs = self.jobs.lock().map_err(err)?;
        if let Some(job) = jobs.get(id) {
            job.cancel.cancel();
            Ok(true)
        } else {
            let mut cancelled = self.cancelled.lock().map_err(err)?;
            if cancelled.len() >= 512 {
                cancelled.clear();
            }
            cancelled.insert(id.to_owned());
            Ok(false)
        }
    }
    pub fn cancel_all(&self) {
        if let Ok(jobs) = self.jobs.lock() {
            for job in jobs.values() {
                job.cancel.cancel();
            }
        }
    }
}

fn chat_transport() -> String {
    "chat_completions".into()
}
fn codex_provider(p: &Provider) -> bool {
    p.transport == "codex"
}
fn fast_provider(provider: &Provider) -> bool {
    matches!(
        provider.transport.as_str(),
        "libretranslate" | "mtranserver" | "google_translate"
    )
}
fn owns_authentication(p: &Provider) -> bool {
    codex_provider(p) || p.transport == "claude_code"
}
fn provider_is_local(p: &Provider) -> Result<bool> {
    if codex_provider(p) || crate::model_plugins::endpoint(&p.transport).is_some() {
        Ok(false)
    } else {
        Ok(endpoint(&p.endpoint)?.1)
    }
}
fn hash(value: &[u8]) -> String {
    format!("{:x}", Sha256::digest(value))
}
fn normalize(value: &str) -> String {
    value.split_whitespace().collect::<Vec<_>>().join(" ")
}
fn local_url(url: &reqwest::Url) -> bool {
    let host = url.host_str().unwrap_or("").trim_matches(['[', ']']);
    host.eq_ignore_ascii_case("localhost")
        || host
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback())
}
fn endpoint(value: &str) -> Result<(reqwest::Url, bool)> {
    let url = reqwest::Url::parse(value.trim())
        .map_err(|_| "API 地址无效，请填写完整的 /chat/completions 地址")?;
    let local = local_url(&url);
    if !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("API 地址不能包含用户名、密码、查询参数或片段；密钥请单独填写".into());
    }
    if url.scheme() != "https" && !(local && url.scheme() == "http") {
        return Err("远程 API 必须使用 HTTPS；HTTP 仅允许本机回环地址".into());
    }
    if url.host_str().is_none() {
        return Err("API 地址缺少主机".into());
    }
    Ok((url, local))
}
fn stored_providers(root: &Path) -> Result<Vec<Provider>> {
    let text: Option<String> = db(root)?
        .query_row(
            "SELECT value FROM settings WHERE key='ai.providers'",
            [],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?;
    text.map(|s| serde_json::from_str(&s).map_err(err))
        .unwrap_or_else(|| Ok(vec![]))
}
fn managed_translation(provider: &Provider) -> bool {
    provider.transport == "mtranserver"
        && provider.endpoint == crate::mtran_runtime::MANAGED_ENDPOINT
}
fn local_translation() -> Provider {
    Provider {
        id: crate::mtran_runtime::PROVIDER_ID.into(),
        name: "离线速译 · 英译简中".into(),
        endpoint: crate::mtran_runtime::MANAGED_ENDPOINT.into(),
        model: DEFAULT.id().into(),
        transport: "mtranserver".into(),
        json_mode: false,
        temperature: None,
        max_output_tokens: None,
        codex_path: String::new(),
        runtime_path: String::new(),
    }
}
fn providers(root: &Path) -> Result<Vec<Provider>> {
    let mut entries = stored_providers(root)?;
    entries.retain(|provider| {
        !fast_provider(provider) && provider.id != crate::mtran_runtime::PROVIDER_ID
    });
    if DEFAULT.available(root) {
        entries.insert(0, local_translation());
    }
    Ok(entries)
}
pub fn provider_for(root: &Path, id: &str) -> Result<Provider> {
    providers(root)?
        .into_iter()
        .find(|provider| provider.id == id)
        .ok_or("请先在设置添加并选择模型".into())
}
pub fn route_fingerprint(provider: &Provider) -> Result<String> {
    Ok(hash(&serde_json::to_vec(provider).map_err(err)?))
}
fn matching_secret(root: &Path, expected: &Provider) -> Result<Option<String>> {
    if expected.id == crate::mtran_runtime::PROVIDER_ID {
        let current = provider_for(root, &expected.id)?;
        if route_fingerprint(&current)? == route_fingerprint(expected)? {
            return Ok(None);
        }
        return Err("翻译语言包已变化，请重新选择".into());
    }
    // Read route and credential from the same SQLite snapshot. An address edit
    // must never pair a new key with a previously read target address.
    let mut c = db(root)?;
    let tx = c.transaction().map_err(err)?;
    let text: String = tx
        .query_row(
            "SELECT value FROM settings WHERE key='ai.providers'",
            [],
            |row| row.get(0),
        )
        .map_err(|_| "模型配置已移除")?;
    let current = serde_json::from_str::<Vec<Provider>>(&text)
        .map_err(err)?
        .into_iter()
        .find(|provider| provider.id == expected.id)
        .ok_or("模型配置已移除")?;
    if route_fingerprint(&current)? != route_fingerprint(expected)? {
        return Err("模型配置已变化，请重新准备并确认发送目标".into());
    }
    let secret: Option<String> = if owns_authentication(expected) || managed_translation(expected) {
        None
    } else {
        tx.query_row(
            "SELECT value FROM settings WHERE key=?1",
            [format!("ai.secret.{}", expected.id)],
            |row| row.get(0),
        )
        .optional()
        .map_err(err)?
    };
    tx.commit().map_err(err)?;
    secret.map(|value| credentials::reveal(&value)).transpose()
}
pub fn deepseek_tool_key(root: &Path, id: &str) -> Result<String> {
    let provider = provider_for(root, id)?;
    let url = reqwest::Url::parse(&provider.endpoint).map_err(err)?;
    if url.origin().ascii_serialization() != "https://api.deepseek.com"
        || !matches!(provider.transport.as_str(), "chat_completions" | "dsh")
    {
        return Err("请选择使用官方 API 的 DeepSeek 配置".into());
    }
    matching_secret(root, &provider)?.ok_or_else(|| "请先在模型连接中保存 DeepSeek API 密钥".into())
}
pub fn canonical_sources(paper: &store::Paper, input: Vec<Source>) -> Result<Vec<Source>> {
    sources(paper, input)
}
pub async fn complete(
    root: &Path,
    provider: &Provider,
    allow_remote: bool,
    messages: Vec<Value>,
    cancel: CancellationToken,
) -> Result<String> {
    if fast_provider(provider) {
        return Err("快速翻译服务仅用于翻译。".into());
    }
    let local = provider_is_local(provider)?;
    if !local && !allow_remote {
        return Err("尚未确认向此模型服务发送当前问题与原文证据".into());
    }
    let secret = matching_secret(root, provider)?;
    let operation = async {
        if codex_provider(provider) {
            let prompt = messages
                .iter()
                .filter_map(|message| message["content"].as_str())
                .collect::<Vec<_>>()
                .join("\n\n");
            crate::codex::run(
                root.to_path_buf(),
                provider.codex_path.clone(),
                provider.model.clone(),
                prompt,
                cancel.clone(),
            )
            .await
        } else if crate::model_plugins::endpoint(&provider.transport).is_some() {
            crate::model_plugins::complete(
                root.to_path_buf(),
                provider.clone(),
                secret,
                messages,
                cancel.clone(),
            )
            .await
        } else {
            ChatCompletionsAdapter::complete(provider, secret.as_deref(), messages).await
        }
    };
    let output = tokio::select! {biased;_=cancel.cancelled()=>return Err("任务已取消，不保存迟到结果".into()),output=operation=>output?};
    if cancel.is_cancelled() {
        return Err("任务已取消".into());
    }
    Ok(output)
}
fn credential(root: &Path, id: &str) -> Result<Option<String>> {
    db(root)?
        .query_row(
            "SELECT value FROM settings WHERE key=?1",
            [format!("ai.secret.{id}")],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)
}
#[tauri::command]
pub fn ai_providers(state: State<AppState>) -> Result<Vec<PublicProvider>> {
    providers(&state.root)?
        .into_iter()
        .map(|provider| {
            let local = provider_is_local(&provider)?;
            Ok(PublicProvider {
                has_credential: !managed_translation(&provider)
                    && credential(&state.root, &provider.id)?.is_some(),
                provider,
                local,
            })
        })
        .collect()
}
#[tauri::command]
pub fn ai_save_provider(
    state: State<AppState>,
    mut provider: Provider,
    api_key: Option<String>,
    clear_key: bool,
) -> Result<String> {
    if provider.id.is_empty() {
        provider.id = uuid::Uuid::new_v4().to_string();
    }
    uuid::Uuid::parse_str(&provider.id).map_err(|_| "模型配置编号无效")?;
    provider.name = provider.name.trim().into();
    provider.model = provider.model.trim().into();
    if provider.name.is_empty()
        || provider.name.chars().count() > 80
        || provider.model.is_empty()
        || provider.model.chars().count() > 180
    {
        return Err("请填写名称（至多 80 字）与模型标识（至多 180 字）".into());
    }
    if codex_provider(&provider) {
        provider.endpoint = "codex://local".into();
        provider.max_output_tokens = None;
        provider.runtime_path.clear();
    } else if let Some(destination) = crate::model_plugins::endpoint(&provider.transport) {
        if provider.model.starts_with('-')
            || provider.model.chars().any(char::is_control)
            || provider.runtime_path.len() > 4096
            || provider.runtime_path.chars().any(char::is_control)
        {
            return Err("插件模型或运行时路径格式无效。".into());
        }
        provider.endpoint = destination.into();
        provider.runtime_path = provider.runtime_path.trim().into();
        provider.codex_path.clear();
        provider.json_mode = false;
        if provider.transport != "dsh" {
            provider.temperature = None;
            provider.max_output_tokens = None;
        }
    } else if provider.transport == "chat_completions" {
        provider.endpoint = endpoint(&provider.endpoint)?.0.to_string();
        provider.runtime_path.clear();
    } else {
        return Err("不支持的接入方式".into());
    }
    if provider
        .temperature
        .is_some_and(|t| !t.is_finite() || !(0.0..=2.0).contains(&t))
    {
        return Err("temperature 必须在 0 到 2 之间，或不发送此参数".into());
    }
    if provider
        .max_output_tokens
        .is_some_and(|value| !(256..=32768).contains(&value))
    {
        return Err("输出长度需要在 256–32768 之间".into());
    }
    let api_key = if owns_authentication(&provider) {
        None
    } else {
        api_key
    };
    let encrypted = api_key
        .filter(|k| !k.trim().is_empty())
        .map(|k| {
            if k.len() > 8192 || k.contains(['\r', '\n']) {
                return Err("API 密钥格式无效".into());
            }
            credentials::protect(k.trim())
        })
        .transpose()?;
    let mut entries = stored_providers(&state.root)?;
    let changed_host = entries
        .iter()
        .find(|p| p.id == provider.id)
        .is_some_and(|old| {
            old.endpoint != provider.endpoint || old.transport != provider.transport
        });
    let clear_key = clear_key || changed_host || owns_authentication(&provider);
    entries.retain(|p| p.id != provider.id);
    if entries.len() >= 12 {
        return Err("至多保留 12 个模型配置".into());
    }
    let id = provider.id.clone();
    entries.push(provider);
    let mut c = db(&state.root)?;
    let tx = c.transaction().map_err(err)?;
    tx.execute(
        "INSERT OR REPLACE INTO settings VALUES('ai.providers',?1)",
        [serde_json::to_string(&entries).map_err(err)?],
    )
    .map_err(err)?;
    if clear_key {
        tx.execute(
            "DELETE FROM settings WHERE key=?1",
            [format!("ai.secret.{id}")],
        )
        .map_err(err)?;
    }
    if let Some(encrypted) = encrypted {
        tx.execute(
            "INSERT OR REPLACE INTO settings VALUES(?1,?2)",
            params![format!("ai.secret.{id}"), encrypted],
        )
        .map_err(err)?;
    }
    tx.commit().map_err(err)?;
    Ok(id)
}
#[tauri::command]
pub fn ai_remove_provider(state: State<AppState>, id: String) -> Result<()> {
    if id == crate::mtran_runtime::PROVIDER_ID {
        return Err("本机翻译由程序旁的可选组件提供。".into());
    }
    let mut entries = stored_providers(&state.root)?;
    entries.retain(|p| p.id != id);
    let mut c = db(&state.root)?;
    let tx = c.transaction().map_err(err)?;
    tx.execute(
        "INSERT OR REPLACE INTO settings VALUES('ai.providers',?1)",
        [serde_json::to_string(&entries).map_err(err)?],
    )
    .map_err(err)?;
    tx.execute(
        "DELETE FROM settings WHERE key=?1",
        [format!("ai.secret.{id}")],
    )
    .map_err(err)?;
    tx.commit().map_err(err)?;
    Ok(())
}
fn sources(paper: &store::Paper, input: Vec<Source>) -> Result<Vec<Source>> {
    if input.is_empty() || input.len() > 6 {
        return Err("请选择正文文字；一次至多跨 6 页".into());
    }
    let mut total = 0;
    let mut result = vec![];
    for mut block in input {
        block.quote = block.quote.trim().to_string();
        total += block.quote.chars().count();
        if block.quote.is_empty()
            || block.page >= paper.pages as u32
            || block.quads.is_empty()
            || block.quads.len() > 600
            || block.quads.iter().any(|q| {
                q.iter().any(|v| !v.is_finite() || v.abs() > 100000.0)
                    || q[0] >= q[2]
                    || q[1] >= q[3]
            })
        {
            return Err("原文位置无效，请重新选择 PDF 正文".into());
        }
        // Keep precise rectangles for rendering; identity uses text and a coarse
        // origin so subpixel changes after zoom do not invalidate the cache.
        let first = block.quads[0];
        let origin = [
            (first[0] / 2.0).round() as i64,
            (first[1] / 2.0).round() as i64,
        ];
        block.id = hash(
            &serde_json::to_vec(&(paper.sha.clone(), block.page, origin, &block.quote))
                .map_err(err)?,
        )[..24]
            .to_string();
        if result.iter().any(|s: &Source| s.id == block.id) {
            return Err("选段包含重复位置，请重新选择".into());
        }
        result.push(block);
    }
    if total > MAX_TEXT {
        return Err("选段超过 6000 字符，请缩小范围；当前不发送整篇论文".into());
    }
    Ok(result)
}
fn messages(kind: &str, blocks: &[Source]) -> Vec<Value> {
    let common = include_str!("../prompts/selection-common.txt");
    let task = if kind == "translate" {
        include_str!("../prompts/selection-translate.txt")
    } else {
        include_str!("../prompts/selection-summarize.txt")
    };
    vec![
        json!({"role":"system","content":format!("{common}\n{task}")}),
        json!({"role":"user","content":serde_json::to_string(&json!({"scope":"selected_text_only","blocks":blocks.iter().map(|s|json!({"id":s.id,"quote":s.quote})).collect::<Vec<_>>()})).unwrap()}),
    ]
}
fn validate(kind: &str, blocks: &[Source], raw: &str) -> Result<(Output, Vec<String>)> {
    let text = raw.trim();
    let text = if let Some(body) = text
        .strip_prefix("```json")
        .or_else(|| text.strip_prefix("```"))
    {
        body.trim()
            .strip_suffix("```")
            .ok_or("模型 JSON 代码块未闭合")?
            .trim()
    } else {
        text
    };
    let mut output: Output = serde_json::from_str(text)
        .map_err(|_| "模型未返回所需结构，本次结果未保存；请重试或更换模型")?;
    let mut warnings = vec![];
    if kind == "translate" {
        if !output.points.is_empty() || output.blocks.len() != blocks.len() {
            return Err("译文段落数量与原文不符，本次结果未保存".into());
        }
        let mut seen = HashSet::new();
        let numbers = regex::Regex::new(r"[+-]?\d+(?:[.,]\d+)*(?:[eE][+-]?\d+)?%?").unwrap();
        let citations = regex::Regex::new(r"\[\s*\d+(?:\s*[,，–—\-]\s*\d+)*\s*\]").unwrap();
        for block in &mut output.blocks {
            let source = blocks
                .iter()
                .find(|b| b.id == block.id)
                .ok_or("模型返回了未知段落编号，结果已拒绝")?;
            if !seen.insert(&block.id)
                || block.translation.trim().is_empty()
                || block.translation.chars().count() > 24000
                || block.uncertain_terms.len() > 40
                || block
                    .uncertain_terms
                    .iter()
                    .any(|t| t.chars().count() > 200)
            {
                return Err("译文存在重复编号、空段落或异常长度，结果已拒绝".into());
            }
            if !block.sentences.is_empty() && !valid_sentence_pairs(source, block) {
                block.sentences.clear();
                warnings.push(format!(
                    "第 {} 页：句子对应无法核对，使用段落定位。",
                    source.page + 1
                ));
            }
            let numeric = |s: &str| {
                let mut tokens = numbers
                    .find_iter(s)
                    .map(|m| m.as_str().to_string())
                    .collect::<Vec<_>>();
                tokens.sort();
                tokens
            };
            if numeric(&source.quote) != numeric(&block.translation) {
                warnings.push(format!(
                    "第 {} 页：数字或百分号出现差异，请对照原文核对。",
                    source.page + 1
                ));
            }
            let units = regex::Regex::new(r"(?i)([+-]?\d+(?:[.,]\d+)*(?:[eE][+-]?\d+)?)\s*(mmHg|mmol|kg|mg|[µμu]g|ng|mm|cm|km|nm|[µμu]m|mL|[µμu]L|ms|g|m|L|s|h|°C|°F|千克|毫克|微克|纳克|克|毫米|厘米|千米|纳米|微米|米|毫升|微升|升|毫秒|秒|小时)(?:\b|$|[\s，。,.;:()（）\p{Han}])").unwrap();
            let pairs = |text: &str| {
                let mut pairs = units
                    .captures_iter(text)
                    .map(|c| {
                        let unit = c[2].replace('μ', "µ").to_lowercase();
                        let unit = match unit.as_str() {
                            "千克" => "kg",
                            "毫克" => "mg",
                            "微克" | "ug" => "µg",
                            "纳克" => "ng",
                            "克" => "g",
                            "毫米" => "mm",
                            "厘米" => "cm",
                            "千米" => "km",
                            "纳米" => "nm",
                            "微米" | "um" => "µm",
                            "米" => "m",
                            "毫升" => "ml",
                            "微升" | "ul" => "µl",
                            "升" => "l",
                            "毫秒" => "ms",
                            "秒" => "s",
                            "小时" => "h",
                            other => other,
                        };
                        format!("{}:{unit}", &c[1])
                    })
                    .collect::<Vec<_>>();
                pairs.sort();
                pairs
            };
            if pairs(&source.quote) != pairs(&block.translation) {
                warnings.push(format!(
                    "第 {} 页：常用单位或它关联的数值出现差异，请核对。",
                    source.page + 1
                ));
            }
            if citations
                .find_iter(&source.quote)
                .any(|m| !block.translation.contains(m.as_str()))
            {
                warnings.push(format!(
                    "第 {} 页：部分引用编号未原样保留。",
                    source.page + 1
                ));
            }
            if !block.uncertain_terms.is_empty() {
                warnings.push(format!("第 {} 页：存在待核对的术语。", source.page + 1));
            }
        }
        output
            .blocks
            .sort_by_key(|b| blocks.iter().position(|s| s.id == b.id).unwrap());
    } else {
        if !output.blocks.is_empty() || output.points.is_empty() || output.points.len() > 6 {
            return Err("总结结构不符，结果已拒绝".into());
        }
        for point in &output.points {
            if point.text.trim().is_empty()
                || point.text.chars().count() > 1600
                || point.evidence.is_empty()
                || point.evidence.len() > 6
            {
                return Err("总结缺少要点或原文依据，结果已拒绝".into());
            }
            for evidence in &point.evidence {
                let source = blocks
                    .iter()
                    .find(|s| s.id == evidence.block_id)
                    .ok_or("总结引用了选段以外的位置，结果已拒绝")?;
                let quote = normalize(&evidence.quote);
                if quote.chars().count() < 3
                    || quote.chars().count() > 500
                    || !normalize(&source.quote).contains(&quote)
                {
                    return Err("总结引文无法匹配选中原文，本次结果未保存；请重试或更换模型".into());
                }
            }
        }
    }
    Ok((output, warnings))
}

fn valid_sentence_pairs(source: &Source, block: &Translation) -> bool {
    use crate::anchors::compact;
    let sentences = &block.sentences;
    (2..=64).contains(&sentences.len())
        && sentences.iter().all(|sentence| {
            !sentence.source.trim().is_empty() && !sentence.translation.trim().is_empty()
        })
        && sentences
            .iter()
            .map(|sentence| compact(&sentence.source))
            .collect::<String>()
            == compact(&source.quote)
        && sentences
            .iter()
            .map(|sentence| compact(&sentence.translation))
            .collect::<String>()
            == compact(&block.translation)
}

// Adapter boundary: the router/cache/anchors do not depend on a model vendor.
struct ChatCompletionsAdapter;
impl ChatCompletionsAdapter {
    async fn complete(
        provider: &Provider,
        secret: Option<&str>,
        messages: Vec<Value>,
    ) -> Result<String> {
        let (url, _) = endpoint(&provider.endpoint)?;
        let timeout = 120;
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(timeout))
            .build()
            .map_err(|_| "无法初始化 HTTPS 客户端")?;
        let report = messages
            .iter()
            .filter(|message| message["role"] == "user")
            .filter_map(|message| message["content"].as_str())
            .filter_map(|text| serde_json::from_str::<Value>(text).ok())
            .any(|input| input["task"] == "report");
        let limit = provider
            .max_output_tokens
            .unwrap_or(if report { 16384 } else { 8192 });
        let mut body = json!({"model":provider.model,"messages":messages,"stream":false});
        if url.host_str() == Some("api.openai.com") {
            body["max_completion_tokens"] = json!(limit);
        } else {
            body["max_tokens"] = json!(limit);
        }
        if provider.json_mode {
            body["response_format"] = json!({"type":"json_object"});
        }
        if let Some(t) = provider.temperature {
            body["temperature"] = json!(t);
        }
        let mut req = client.post(url).json(&body);
        if let Some(secret) = secret {
            req = req.bearer_auth(secret);
        }
        let map_error = |e: reqwest::Error| {
            if e.is_timeout() {
                format!("模型请求超时（{timeout} 秒），请重试")
            } else {
                "无法连接模型服务，请检查地址、证书或网络；请求未自动重试".to_string()
            }
        };
        let mut response = req.send().await.map_err(map_error)?;
        let status = response.status();
        if !status.is_success() {
            return Err(match status.as_u16() {
                401 | 403 => "模型服务拒绝认证，请检查密钥和权限".into(),
                429 => "模型服务限流或余额不足，请稍后重试".into(),
                400 | 404 | 422 => format!(
                    "服务返回 HTTP {}，请检查完整接口地址、模型名和兼容选项",
                    status.as_u16()
                ),
                300..=399 => "API 发生重定向，已停止发送；请在设置填写最终 HTTPS 地址".into(),
                _ => format!("模型服务返回 HTTP {}，可稍后重试", status.as_u16()),
            });
        }
        let mut bytes = vec![];
        while let Some(chunk) = response.chunk().await.map_err(map_error)? {
            if bytes.len() + chunk.len() > MAX_BODY {
                return Err("模型响应超过 1 MiB，已停止接收".into());
            }
            bytes.extend_from_slice(&chunk);
        }
        let value: Value = serde_json::from_slice(&bytes).map_err(|_| "模型服务未返回有效 JSON")?;
        let choice = &value["choices"][0];
        if choice["finish_reason"].as_str() != Some("stop") {
            return Err(match choice["finish_reason"].as_str() {
                Some("length") => "输出达到上限，请在模型设置提高输出长度后重试。".into(),
                Some("content_filter") => "模型服务拒绝生成这项内容。".into(),
                _ => "模型未完成回答，请重试。".into(),
            });
        }
        let content = choice["message"]["content"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .ok_or("模型未返回文本；此接口可能不兼容")?;
        if secret.is_some_and(|s| s.len() >= 8 && content.contains(s)) {
            return Err("服务响应包含凭据内容，已丢弃".into());
        }
        Ok(content.into())
    }
}
fn history(root: &Path, paper_id: &str, limit: i64) -> Result<Vec<Record>> {
    let c = db(root)?;
    let mut q = c
        .prepare("SELECT data FROM ai_results WHERE paper_id=?1 ORDER BY created DESC,rowid DESC LIMIT ?2")
        .map_err(err)?;
    let rows = q
        .query_map(params![paper_id, limit], |r| r.get::<_, String>(0))
        .map_err(err)?;
    rows.map(|r| {
        serde_json::from_str::<Record>(&r.map_err(err)?)
            .map(|mut r| {
                r.cached = true;
                r
            })
            .map_err(err)
    })
    .collect()
}
#[tauri::command]
pub fn ai_history(state: State<AppState>, paper_id: String) -> Result<Vec<Record>> {
    history(&state.root, &paper_id, 100)
}
#[tauri::command]
pub fn ai_cancel(state: State<AppState>, id: String) -> Result<bool> {
    state.ai.cancel(&id)
}
#[tauri::command]
pub async fn ai_run(state: State<'_, AppState>, request: Request) -> Result<Record> {
    uuid::Uuid::parse_str(&request.id).map_err(|_| "任务编号无效")?;
    if !["translate", "summarize"].contains(&request.kind.as_str()) {
        return Err("当前仅支持选段翻译和选段总结".into());
    }
    if request.kind == "translate" && request.provider_id != crate::mtran_runtime::PROVIDER_ID {
        return Err("选段翻译使用本机翻译组件".into());
    }
    let cancel = state.ai.start(&request.id, &request.paper_id, None)?;
    let result = run(&state.root, &request, cancel).await;
    state.ai.finish(&request.id)?;
    result
}

#[derive(Serialize)]
pub struct DocumentTranslation {
    completed: usize,
    total: usize,
    unsupported: usize,
    failed_pages: Vec<u32>,
}

fn invalid_translation_segment(error: &str) -> bool {
    ["段落数", "空段落", "未知段落编号"]
        .iter()
        .any(|key| error.contains(key))
}

#[tauri::command]
pub async fn translate_document(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    paper_id: String,
    document_sha: String,
    expected_provider: Provider,
    concurrency: usize,
    allow_remote: bool,
) -> Result<DocumentTranslation> {
    if !(1..=2).contains(&concurrency) {
        return Err("并发数必须为 1 或 2".into());
    }
    if expected_provider.id != crate::mtran_runtime::PROVIDER_ID {
        return Err("全文翻译使用本机翻译组件".into());
    }
    let scope = format!("document-translation:{paper_id}");
    let cancel = state
        .ai
        .start_with_slots(&id, &paper_id, Some(&scope), concurrency)?;
    let result = async {
        let root = &state.root;
        let paper = store::papers(root)?
            .into_iter()
            .find(|paper| paper.id == paper_id && !paper.deleted && paper.sha == document_sha)
            .ok_or("当前 PDF 已变化，请重新打开文献")?;
        let provider = provider_for(root, &expected_provider.id)?;
        if route_fingerprint(&provider)? != route_fingerprint(&expected_provider)? {
            return Err("模型配置已变化，请重新选择并确认发送目标".into());
        }
        let index = crate::anchors::read(root, &paper_id)?;
        if !index.complete || index.blocks.is_empty() {
            return Err("没有可用的全文段落索引。扫描件需要 OCR。".into());
        }
        let links =
            crate::anchors::links_for_blocks(root, &paper_id, &document_sha, &index.blocks, None)?;
        let translated: HashSet<_> = links
            .iter()
            .filter(|link| link.block_ids.len() == 1)
            .map(|link| {
                (
                    link.block_id.as_str(),
                    crate::anchors::compact(&link.original),
                )
            })
            .collect();
        let mut progress = DocumentTranslation {
            completed: 0,
            total: index
                .blocks
                .iter()
                .filter(|block| block.translation_eligible)
                .count(),
            unsupported: 0,
            failed_pages: vec![],
        };
        let mut batches = Vec::new();
        let mut batch = Vec::new();
        let mut chars = 0;
        let batch_limit = if fast_provider(&provider) { 6 } else { 4 };
        for block in index.blocks {
            if !block.translation_eligible {
                continue;
            }
            if translated.contains(&(
                block.block_id.as_str(),
                crate::anchors::compact(&block.text),
            )) {
                progress.completed += 1;
                continue;
            }
            let len = block.text.chars().count();
            if len > MAX_TEXT || block.quads.len() > 600 {
                progress.unsupported += 1;
                continue;
            }
            if !batch.is_empty() && (batch.len() == batch_limit || chars + len > 3500) {
                batches.push(sources(&paper, std::mem::take(&mut batch))?);
                chars = 0;
            }
            chars += len;
            batch.push(Source {
                id: String::new(),
                page: block.page_index,
                quads: block.quads,
                quote: block.text,
            });
        }
        if !batch.is_empty() {
            batches.push(sources(&paper, batch)?);
        }
        let request = Request {
            id: id.clone(),
            paper_id,
            provider_id: provider.id.clone(),
            kind: "translate".into(),
            sources: Vec::new(),
            allow_remote,
            force: false,
            expected_endpoint: provider.endpoint.clone(),
            expected_model: provider.model.clone(),
        };
        let send_progress = |progress: &DocumentTranslation| {
            let _ = app.emit(
                "scholar:document-translation",
                json!({
                    "id": id, "completed": progress.completed, "total": progress.total,
                    "unsupported": progress.unsupported, "failed_pages": progress.failed_pages,
                }),
            );
        };
        send_progress(&progress);
        let run_batch = |blocks: Vec<Source>| {
            let run = |blocks| {
                run_sources(
                    root,
                    &paper,
                    &provider,
                    &request,
                    blocks,
                    false,
                    cancel.clone(),
                )
            };
            let cancel = &cancel;
            async move {
                match run(blocks.clone()).await {
                    Ok(record) => (record.sources.len(), vec![], None),
                    Err(error) if invalid_translation_segment(&error) => {
                        if blocks.len() == 1 {
                            return (0, vec![blocks[0].page + 1], None);
                        }
                        let mut completed = 0;
                        let mut failed_pages = Vec::new();
                        for block in blocks {
                            if cancel.is_cancelled() {
                                return (completed, failed_pages, Some("已暂停全文翻译".into()));
                            }
                            let page = block.page + 1;
                            match run(vec![block]).await {
                                Ok(_) => completed += 1,
                                Err(error) if invalid_translation_segment(&error) => {
                                    failed_pages.push(page)
                                }
                                Err(error) => return (completed, failed_pages, Some(error)),
                            }
                        }
                        (completed, failed_pages, None)
                    }
                    Err(error) => (0, vec![], Some(error)),
                }
            }
        };
        let mut pending = batches.into_iter();
        while let Some(first) = pending.next() {
            if cancel.is_cancelled() {
                return Err("已暂停全文翻译，已保存的段落可继续阅读".into());
            }
            let (first, second) = tokio::join!(run_batch(first), async {
                if concurrency == 2 {
                    if let Some(batch) = pending.next() {
                        return Some(run_batch(batch).await);
                    }
                }
                None
            });
            let mut error = None;
            for (completed, failed_pages, failure) in [Some(first), second].into_iter().flatten() {
                progress.completed += completed;
                progress.failed_pages.extend(failed_pages);
                if let Some(problem) = failure {
                    error.get_or_insert(problem);
                }
            }
            progress.failed_pages.sort_unstable();
            progress.failed_pages.dedup();
            send_progress(&progress);
            if let Some(error) = error {
                return Err(error);
            }
        }
        Ok(progress)
    }
    .await;
    state.ai.finish(&id)?;
    result
}

async fn run(root: &Path, request: &Request, cancel: CancellationToken) -> Result<Record> {
    let paper = store::papers(root)?
        .into_iter()
        .find(|p| p.id == request.paper_id && !p.deleted)
        .ok_or("文献不存在或已移入回收站")?;
    let blocks = sources(&paper, request.sources.clone())?;
    let provider = providers(root)?
        .into_iter()
        .find(|p| p.id == request.provider_id)
        .ok_or("请先在设置添加模型配置")?;
    if request.expected_endpoint != provider.endpoint || request.expected_model != provider.model {
        return Err("模型配置已变化，请重新选择并确认发送目标".into());
    }
    run_sources(root, &paper, &provider, request, blocks, true, cancel).await
}

async fn run_sources(
    root: &Path,
    paper: &store::Paper,
    provider: &Provider,
    request: &Request,
    blocks: Vec<Source>,
    match_old_selection: bool,
    cancel: CancellationToken,
) -> Result<Record> {
    let local = provider_is_local(provider)?;
    let key = cache_key(&paper.sha, &request.kind, provider, &blocks)?;
    if !request.force {
        let cached: Option<String> = db(root)?
            .query_row("SELECT data FROM ai_results WHERE cache_key=?1 ORDER BY created DESC,rowid DESC LIMIT 1", [&key], |r| {
                r.get(0)
            })
            .optional()
            .map_err(err)?;
        if let Some(cached) = cached {
            let mut record: Record = serde_json::from_str(&cached).map_err(err)?;
            record.cached = true;
            return Ok(record);
        }
        // PDF.js selection rectangles and parser line boxes can differ slightly.
        // Reuse the old result only when text, page, area AND every route option match.
        if match_old_selection {
            if let Some(record) = equivalent_cache(root, paper, &request.kind, provider, &blocks)? {
                return Ok(record);
            }
        }
    }
    if !local && !request.allow_remote {
        return Err("尚未确认向此远程服务发送当前选段".into());
    }
    let raw = if request.kind == "translate" && fast_provider(provider) {
        fast_translation(root, provider, &blocks, &cancel).await?
    } else {
        complete(
            root,
            provider,
            request.allow_remote,
            messages(&request.kind, &blocks),
            cancel.clone(),
        )
        .await?
    };
    if cancel.is_cancelled() {
        return Err("任务已取消".into());
    }
    let (output, warnings) = validate(&request.kind, &blocks, &raw)?;
    let record = Record {
        id: uuid::Uuid::new_v4().to_string(),
        paper_id: paper.id.clone(),
        kind: request.kind.clone(),
        provider_id: provider.id.clone(),
        provider_name: provider.name.clone(),
        endpoint: provider.endpoint.clone(),
        model: provider.model.clone(),
        document_sha: paper.sha.clone(),
        prompt_version: PROMPT_VERSION.into(),
        sources: blocks,
        output,
        warnings,
        created: store::now(),
        cached: false,
        edited_output: None,
        edited_at: None,
        edited_warnings: None,
    };
    save_result(root, record, key, &cancel)
}

fn save_result(
    root: &Path,
    record: Record,
    key: String,
    cancel: &CancellationToken,
) -> Result<Record> {
    if cancel.is_cancelled() {
        return Err("任务已取消".into());
    }
    let mut c = db(root)?;
    let tx = c
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    let active: bool = tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM papers WHERE id=?1 AND deleted=0 AND sha=?2)",
            params![record.paper_id, record.document_sha],
            |r| r.get(0),
        )
        .map_err(err)?;
    if !active {
        return Err("文献状态已变化，结果未保存".into());
    }
    tx.execute(
        "INSERT INTO ai_results(id,cache_key,paper_id,created,data) VALUES(?1,?2,?3,?4,?5)",
        params![
            record.id,
            key,
            record.paper_id,
            record.created,
            serde_json::to_string(&record).map_err(err)?
        ],
    )
    .map_err(err)?;
    tx.commit().map_err(err)?;
    Ok(record)
}

async fn fast_translation(
    root: &Path,
    provider: &Provider,
    blocks: &[Source],
    cancel: &CancellationToken,
) -> Result<String> {
    let texts = blocks.iter().map(|block| &block.quote).collect::<Vec<_>>();
    let translate = async {
        matching_secret(root, provider)?;
        let lease = local_models::acquire(DEFAULT, root).await?;
        let (url, token) = &lease.endpoint;
        let translated = {
            let body = json!({"texts": texts, "from": "en", "to": "zh-Hans", "html": false});
            let client = reqwest::Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(90))
                .build()
                .map_err(err)?;
            let request = client.post(url.clone()).bearer_auth(token).json(&body);
            let mut response = request
                .send()
                .await
                .map_err(|_| "无法连接快速翻译服务，请确认服务已启动")?;
            if !response.status().is_success() {
                return Err(format!("快速翻译服务返回 HTTP {}", response.status()));
            }
            let mut bytes = Vec::new();
            while let Some(chunk) = response.chunk().await.map_err(|_| "无法读取快速翻译响应")?
            {
                if bytes.len() + chunk.len() > MAX_BODY {
                    return Err("快速翻译响应超过大小限制".into());
                }
                bytes.extend_from_slice(&chunk);
            }
            #[derive(Deserialize)]
            struct Response {
                #[serde(rename = "translatedText", alias = "results")]
                translated_text: Vec<String>,
            }
            serde_json::from_slice::<Response>(&bytes)
                .map_err(|_| "快速翻译服务未返回有效批量响应")?
                .translated_text
        };
        if translated.len() != blocks.len() {
            return Err("快速翻译服务返回的段落数不符，这批可重试".into());
        }
        let output = Output {
            blocks: blocks
                .iter()
                .zip(translated)
                .map(|(source, translation)| Translation {
                    id: source.id.clone(),
                    translation,
                    uncertain_terms: Vec::new(),
                    sentences: Vec::new(),
                })
                .collect(),
            points: Vec::new(),
        };
        serde_json::to_string(&output).map_err(err)
    };
    tokio::select! {
        biased;
        _ = cancel.cancelled() => Err("已取消快速翻译".into()),
        result = translate => result,
    }
}

fn cache_key(
    document_sha: &str,
    kind: &str,
    provider: &Provider,
    blocks: &[Source],
) -> Result<String> {
    Ok(hash(
        &serde_json::to_vec(&(
            PROMPT_VERSION,
            document_sha,
            kind,
            provider,
            blocks.iter().map(|b| (&b.id, &b.quote)).collect::<Vec<_>>(),
        ))
        .map_err(err)?,
    ))
}
fn same_area(a: &[[f64; 4]], b: &[[f64; 4]]) -> bool {
    if !crate::anchors::valid_quads(a) || !crate::anchors::valid_quads(b) {
        return false;
    }
    let bounds = |values: &[[f64; 4]]| {
        values.iter().fold(
            [
                f64::INFINITY,
                f64::INFINITY,
                f64::NEG_INFINITY,
                f64::NEG_INFINITY,
            ],
            |s, q| {
                [
                    s[0].min(q[0]),
                    s[1].min(q[1]),
                    s[2].max(q[2]),
                    s[3].max(q[3]),
                ]
            },
        )
    };
    let a = bounds(a);
    let b = bounds(b);
    let intersection =
        (a[2].min(b[2]) - a[0].max(b[0])).max(0.) * (a[3].min(b[3]) - a[1].max(b[1])).max(0.);
    let union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - intersection;
    intersection / union.max(0.001) >= 0.7
}
fn equivalent_cache(
    root: &Path,
    paper: &store::Paper,
    kind: &str,
    provider: &Provider,
    blocks: &[Source],
) -> Result<Option<Record>> {
    let c = db(root)?;
    let mut statement=c.prepare("SELECT cache_key,data FROM ai_results WHERE paper_id=?1 ORDER BY created DESC,rowid DESC").map_err(err)?;
    let rows = statement
        .query_map([&paper.id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })
        .map_err(err)?;
    for row in rows {
        let (key, data) = row.map_err(err)?;
        let Ok(mut record) = serde_json::from_str::<Record>(&data) else {
            continue;
        };
        if record.kind != kind
            || record.document_sha != paper.sha
            || record.prompt_version != PROMPT_VERSION
            || record.sources.len() != blocks.len()
        {
            continue;
        }
        if cache_key(&paper.sha, kind, provider, &record.sources)? != key {
            continue;
        }
        if record.sources.iter().zip(blocks).all(|(old, new)| {
            old.page == new.page
                && normalize(&old.quote) == normalize(&new.quote)
                && same_area(&old.quads, &new.quads)
        }) {
            record.cached = true;
            return Ok(Some(record));
        }
    }
    Ok(None)
}

pub fn saved_results(root: &Path, paper_id: &str) -> Result<Vec<Record>> {
    history(root, paper_id, -1)
}
#[tauri::command]
pub fn ai_edit_record(
    state: State<AppState>,
    id: String,
    texts: Vec<String>,
    expected_edited_at: Option<i64>,
) -> Result<Record> {
    edit_record(&state.root, id, texts, expected_edited_at)
}
fn edit_record(
    root: &Path,
    id: String,
    texts: Vec<String>,
    expected_edited_at: Option<i64>,
) -> Result<Record> {
    let mut c = db(root)?;
    let tx = c
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    let text: String = tx
        .query_row("SELECT data FROM ai_results WHERE id=?1", [&id], |r| {
            r.get(0)
        })
        .map_err(err)?;
    let mut record: Record = serde_json::from_str(&text).map_err(err)?;
    if record.edited_at != expected_edited_at {
        return Err("结果已被修改，请重新打开后再编辑".into());
    }
    let mut output = record
        .edited_output
        .clone()
        .unwrap_or_else(|| record.output.clone());
    let expected = if record.kind == "translate" {
        output.blocks.len()
    } else {
        output.points.len()
    };
    if texts.len() != expected {
        return Err("修订段落数量不符".into());
    }
    if record.kind == "translate" {
        for (block, text) in output.blocks.iter_mut().zip(texts) {
            block.translation = text;
        }
    } else {
        for (point, text) in output.points.iter_mut().zip(texts) {
            point.text = text;
        }
    }
    let (output, warnings) = validate(
        &record.kind,
        &record.sources,
        &serde_json::to_string(&output).map_err(err)?,
    )?;
    record.edited_output = Some(output);
    record.edited_warnings = Some(warnings);
    record.edited_at = Some(store::now().max(record.edited_at.map(|t| t + 1).unwrap_or(0)));
    record.cached = true;
    tx.execute(
        "UPDATE ai_results SET data=?1 WHERE id=?2",
        params![serde_json::to_string(&record).map_err(err)?, record.id],
    )
    .map_err(err)?;
    tx.commit().map_err(err)?;
    Ok(record)
}
pub fn markdown(records: &[Record]) -> String {
    let escape = |s: &str| {
        s.replace('\\', "\\\\")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
            .replace('[', "\\[")
            .replace(']', "\\]")
    };
    let mut text = String::new();
    for r in records {
        text.push_str(&format!(
            "\n## {}（仅选段）\n\n模型：{} / {}\n\nPrompt：{}；保存时间：{}；{}\n",
            if r.kind == "translate" {
                "翻译"
            } else {
                "总结"
            },
            escape(&r.provider_name),
            escape(&r.model),
            r.prompt_version,
            r.created,
            if r.edited_output.is_some() {
                "展示本地修订，原始模型结果保存在 JSON 导出中"
            } else {
                "原始模型结果"
            }
        ));
        for s in &r.sources {
            text.push_str(&format!(
                "\n### 原文 · 第 {} 页 · {}\n\n> {}\n",
                s.page + 1,
                s.id,
                escape(&s.quote).replace('\n', "\n> ")
            ));
        }
        let output = r.edited_output.as_ref().unwrap_or(&r.output);
        for b in &output.blocks {
            text.push_str(&format!(
                "\n### 译文 · 段落 {}\n\n{}\n",
                b.id,
                escape(&b.translation)
            ));
        }
        for p in &output.points {
            text.push_str(&format!("\n- {}\n", escape(&p.text)));
            for e in &p.evidence {
                text.push_str(&format!(
                    "  - 原文依据（{}）：{}\n",
                    e.block_id,
                    escape(&e.quote)
                ));
            }
        }
        for w in r.edited_warnings.as_ref().unwrap_or(&r.warnings) {
            text.push_str(&format!("\n待核对：{}\n", escape(w)));
        }
        text.push_str("\nAI 输出或本地修订均需对照原文核对；引文匹配不等于语义正确。\n");
    }
    text
}

#[cfg(test)]
#[path = "ai_tests.rs"]
mod tests;

#[tauri::command]
pub async fn ai_codex_status(
    state: State<'_, AppState>,
    path: String,
) -> Result<crate::codex::Status> {
    let root = state.root.clone();
    tokio::task::spawn_blocking(move || crate::codex::status(&root, &path))
        .await
        .map_err(err)?
}
fn listing_endpoint(address: &str) -> Result<reqwest::Url> {
    let (mut url, _) = endpoint(address)?;
    let base = url
        .path()
        .trim_end_matches('/')
        .strip_suffix("/chat/completions")
        .ok_or("请填写兼容 Chat Completions 的接口地址")?;
    let route = format!("{base}/models");
    url.set_path(&route);
    Ok(url)
}

#[tauri::command]
pub async fn ai_list_models(
    state: State<'_, AppState>,
    address: String,
    provider_id: Option<String>,
    api_key: Option<String>,
) -> Result<Vec<String>> {
    let url = listing_endpoint(&address)?;
    let secret = if let Some(key) = api_key.filter(|k| !k.trim().is_empty()) {
        if key.len() > 8192 || key.contains(['\r', '\n']) {
            return Err("API 密钥格式无效".into());
        }
        Some(key.trim().to_string())
    } else if let Some(id) = provider_id.filter(|id| !id.is_empty()) {
        let saved = provider_for(&state.root, &id)?;
        // A draft address can never be paired with a different saved credential.
        if saved.transport != "chat_completions"
            || endpoint(&saved.endpoint)?.0 != endpoint(&address)?.0
        {
            return Err("地址已更改，请重新输入密钥或手动填写模型".into());
        }
        matching_secret(&state.root, &saved)?
    } else {
        None
    };
    let mut request = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(18))
        .build()
        .map_err(|_| "无法初始化模型服务")?
        .get(url);
    if let Some(token) = secret.as_deref() {
        request = request.bearer_auth(token);
    }
    let mut response = request
        .send()
        .await
        .map_err(|_| "暂时连不上服务，可手动填写模型标识")?;
    if !response.status().is_success() {
        return Err(match response.status().as_u16() {
            401 | 403 => "服务拒绝访问，请检查密钥和权限",
            429 => "请求过于频繁，请稍后再试",
            _ => "服务未提供模型列表，可手动填写模型标识",
        }
        .into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "读取模型列表失败")? {
        if bytes.len() + chunk.len() > MAX_BODY * 4 {
            return Err("模型列表过大，请手动填写".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    let data: Value =
        serde_json::from_slice(&bytes).map_err(|_| "未返回有效模型列表，请手动填写")?;
    let mut ids = data["data"]
        .as_array()
        .ok_or("服务未提供兼容的模型列表，可手动填写")?
        .iter()
        .filter_map(|m| m["id"].as_str())
        .map(str::trim)
        .filter(|s| {
            !s.is_empty()
                && s.chars().count() <= 180
                && !s.chars().any(char::is_control)
                && !secret
                    .as_ref()
                    .is_some_and(|key| key.len() >= 8 && s.contains(key.as_str()))
        })
        .take(2000)
        .map(str::to_string)
        .collect::<Vec<_>>();
    ids.sort_unstable();
    ids.dedup();
    if ids.is_empty() {
        return Err("当前账号没有可列出的模型，可手动填写".into());
    }
    Ok(ids)
}

#[tauri::command]
pub async fn ai_test_provider(
    state: State<'_, AppState>,
    provider_id: String,
    job: Option<String>,
) -> Result<String> {
    let provider = providers(&state.root)?
        .into_iter()
        .find(|p| p.id == provider_id)
        .ok_or("请先保存配置")?;
    let input = Source {
        id: "probe".into(),
        page: 0,
        quads: vec![[0., 0., 1., 1.]],
        quote: "Hello.".into(),
    };
    let cancel = if let Some(id) = &job {
        state.ai.start(id, "", Some("model-probe"))?
    } else {
        CancellationToken::new()
    };
    let result = async {
        let raw = if fast_provider(&provider) {
            fast_translation(&state.root, &provider, &[input.clone()], &cancel).await?
        } else {
            complete(
                &state.root,
                &provider,
                true,
                messages("translate", &[input.clone()]),
                cancel,
            )
            .await?
        };
        validate("translate", &[input], &raw)?;
        Ok("连接成功：已完成短文本请求和结果格式检查；未发送论文。".into())
    }
    .await;
    if let Some(id) = &job {
        state.ai.finish(id)?;
    }
    result
}
