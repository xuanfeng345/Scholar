//! Only pinned Mozilla language files come from the network. No URLs,
//! model IDs, checksums, routing rules or executable code come from the UI.
use crate::mtran_runtime::{DEFAULT_TARGET, TARGETS};
use serde::Deserialize;
use std::{collections::BTreeMap, sync::LazyLock};

#[derive(Clone, Copy, Debug)]
pub(super) struct File {
    pub name: &'static str,
    pub remote: &'static str,
    pub size: u64,
    pub sha256: &'static str,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) struct Pack(pub &'static str);

pub const DEFAULT: Pack = Pack(DEFAULT_TARGET);

static FILES: LazyLock<BTreeMap<&'static str, Vec<File>>> = LazyLock::new(|| {
    // Parse at build-controlled data boundaries only, borrowing from the
    // embedded catalog. The unpacker selects the latest version per file type.
    let raw: &'static str = include_str!("../../../sidecars/parser/firefox-records.json");
    #[derive(Deserialize)]
    struct Data<'a> {
        #[serde(borrow)]
        data: Vec<Record<'a>>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Record<'a> {
        source_language: &'a str,
        target_language: &'a str,
        file_type: &'a str,
        version: &'a str,
        #[serde(borrow)]
        attachment: Attachment<'a>,
    }
    #[derive(Deserialize)]
    struct Attachment<'a> {
        filename: &'a str,
        location: &'a str,
        size: u64,
        hash: &'a str,
    }
    let data: Data<'static> = serde_json::from_str(raw).expect("packaged Mozilla language data");
    let mut languages = BTreeMap::new();
    for &(target, _) in TARGETS {
        let mut latest = BTreeMap::new();
        for item in data
            .data
            .iter()
            .filter(|r| r.source_language == "en" && r.target_language == target)
        {
            let version = item
                .version
                .split('.')
                .map(|s| s.parse::<u32>().unwrap_or_default())
                .collect::<Vec<_>>();
            if latest
                .get(item.file_type)
                .is_some_and(|(previous, _)| previous >= &version)
            {
                continue;
            }
            let f = &item.attachment;
            latest.insert(
                item.file_type,
                (
                    version,
                    File {
                        name: f.filename,
                        remote: f.location,
                        size: f.size,
                        sha256: f.hash,
                    },
                ),
            );
        }
        languages.insert(target, latest.into_values().map(|(_, f)| f).collect());
    }
    languages
});

impl Pack {
    pub fn id(self) -> &'static str {
        if self == DEFAULT {
            "firefox"
        } else {
            self.0
        }
    }
    pub fn name(self) -> &'static str {
        TARGETS
            .iter()
            .find_map(|&(code, label)| (code == self.0).then_some(label))
            .unwrap_or(self.0)
    }
    pub fn from_id(id: &str) -> Result<Self, String> {
        TARGETS
            .iter()
            .map(|t| Pack(t.0))
            .find(|p| p.id() == id)
            .ok_or_else(|| "不支持此语言包".into())
    }
    pub fn url(self) -> &'static str {
        "https://firefox-settings-attachments.cdn.mozilla.net/"
    }
    pub(super) fn files(self) -> &'static [File] {
        FILES.get(self.0).map(Vec::as_slice).unwrap_or_default()
    }
    pub fn bytes(self) -> u64 {
        self.files().iter().map(|file| file.size).sum()
    }
}
