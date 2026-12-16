//! One CPU-only translator per language while work is active. No inference
//! server is started at boot or by reading, asking or opening settings.
use super::Pack;
use crate::{
    mtran_runtime::{self, Engine},
    store::Result,
};
use reqwest::{Client, Url};
use std::{
    collections::HashMap,
    path::Path,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, OnceLock,
    },
    time::Duration,
};
use tokio::sync::Mutex;

#[derive(Default)]
pub(super) struct Entry {
    engine: Mutex<Option<Engine>>,
    generation: AtomicU64,
}
pub(super) type Pool = HashMap<Pack, Arc<Entry>>;
static POOL: OnceLock<Mutex<Pool>> = OnceLock::new();
pub(super) fn pool() -> &'static Mutex<Pool> {
    POOL.get_or_init(|| Mutex::new(HashMap::new()))
}
pub(super) fn busy(entries: &Pool, model: Pack) -> bool {
    entries
        .get(&model)
        .is_some_and(|entry| Arc::strong_count(entry) > 1)
}

pub(crate) struct Lease {
    entry: Arc<Entry>,
    pub endpoint: (Url, String),
}
impl Drop for Lease {
    fn drop(&mut self) {
        let weak = Arc::downgrade(&self.entry);
        let generation = self.entry.generation.fetch_add(1, Ordering::AcqRel) + 1;
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(30)).await;
            let mut entries = pool().lock().await;
            entries.retain(|_, item| {
                !weak.ptr_eq(&Arc::downgrade(item))
                    || Arc::strong_count(item) > 1
                    || item.generation.load(Ordering::Acquire) != generation
            });
        });
    }
}

pub async fn acquire(pack: Pack, root: &Path) -> Result<Lease> {
    let (entry, path) = {
        let mut entries = pool().lock().await;
        let path = pack.model_dir(root)?;
        entries.retain(|&p, item| p == pack || Arc::strong_count(item) > 1);
        (entries.entry(pack).or_default().clone(), path)
    };
    let mut guard = entry.engine.lock().await;
    let endpoint =
        if let Some(endpoint) = guard.as_mut().and_then(|e| e.alive().then(|| e.endpoint())) {
            endpoint
        } else {
            let client = Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .map_err(|_| "离线翻译引擎初始化失败")?;
            let engine = mtran_runtime::launch(&client, &path, pack.0).await?;
            let endpoint = engine.endpoint();
            *guard = Some(engine);
            endpoint
        };
    drop(guard);
    Ok(Lease { entry, endpoint })
}
