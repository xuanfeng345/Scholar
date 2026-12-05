use super::{source, EvidenceSource};
use crate::{anchors, store::Result};
use std::{collections::HashSet, path::Path};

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
fn area(q: &[f64; 4]) -> f64 {
    (q[2] - q[0]).max(0.) * (q[3] - q[1]).max(0.)
}
fn intersection(a: &[f64; 4], b: &[f64; 4]) -> f64 {
    area(&[
        a[0].max(b[0]),
        a[1].max(b[1]),
        a[2].min(b[2]),
        a[3].min(b[3]),
    ])
}
fn damaged(text: &str) -> bool {
    text.contains('\u{fffd}')
        || text
            .chars()
            .any(|c| c.is_control() && !c.is_whitespace() && c != '\u{0002}')
}

/// Coordinates choose the containing block. Lexical similarity alone never completes a formula.
pub(super) fn expand(
    root: &Path,
    paper_id: &str,
    mut selected: Vec<EvidenceSource>,
) -> Result<(Vec<EvidenceSource>, bool)> {
    for item in &mut selected {
        item.origin = "selection".into();
    }
    let mut review = selected.iter().any(|item| damaged(&item.quote));
    let index = anchors::read(root, paper_id)?;
    if !index.complete {
        return Ok((selected, review));
    }
    let mut seeds = HashSet::new();
    for item in &selected {
        for quad in &item.quads {
            let mut hits = index
                .blocks
                .iter()
                .filter(|block| block.page_index == item.page)
                .filter_map(|block| {
                    let ratio = block
                        .quads
                        .iter()
                        .map(|rect| intersection(rect, quad))
                        .sum::<f64>()
                        / area(quad).max(1.);
                    (ratio >= 0.6).then_some((ratio, block))
                })
                .collect::<Vec<_>>();
            hits.sort_by(|a, b| b.0.total_cmp(&a.0));
            if let Some((score, block)) = hits.first() {
                if hits.get(1).is_none_or(|other| other.0 < score * 0.9) {
                    seeds.insert(block.block_id.clone());
                }
            }
        }
    }
    let anchors = index
        .blocks
        .iter()
        .filter(|block| seeds.contains(&block.block_id))
        .collect::<Vec<_>>();
    let mut candidates = anchors
        .iter()
        .map(|block| (*block, "formula"))
        .collect::<Vec<_>>();
    let mut nearby = index
        .blocks
        .iter()
        .filter(|block| {
            block.confidence == "high"
                && !seeds.contains(&block.block_id)
                && block.text.chars().count() > 12
        })
        .filter_map(|block| {
            let rect = bounds(&block.quads);
            let distance = anchors
                .iter()
                .filter(|seed| seed.page_index == block.page_index)
                .filter_map(|seed| {
                    let a = bounds(&seed.quads);
                    let overlap = (a[2].min(rect[2]) - a[0].max(rect[0])).max(0.)
                        / (a[2] - a[0]).min(rect[2] - rect[0]).max(1.);
                    let gap = (a[1] - rect[3]).max(rect[1] - a[3]).max(0.);
                    (overlap >= 0.45 && gap < 150.).then_some(gap)
                })
                .min_by(f64::total_cmp);
            distance.map(|gap| (gap, block))
        })
        .collect::<Vec<_>>();
    nearby.sort_by(|a, b| {
        a.0.total_cmp(&b.0)
            .then(a.1.page_index.cmp(&b.1.page_index))
            .then(a.1.block_id.cmp(&b.1.block_id))
    });
    candidates.extend(
        nearby
            .into_iter()
            .take(4)
            .map(|(_, block)| (block, "nearby")),
    );
    // Definitions elsewhere must share notation and substantive vocabulary with the anchored formula.
    let seed_text = anchors
        .iter()
        .map(|b| b.text.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    let symbols = regex::Regex::new(r"\b[A-Z](?:_[a-zA-Z0-9]+)?\b|[\p{Greek}]")
        .unwrap()
        .find_iter(&seed_text)
        .map(|m| m.as_str().to_owned())
        .collect::<HashSet<_>>();
    let vocabulary = regex::Regex::new(r"[A-Za-z]{4,}")
        .unwrap()
        .find_iter(&seed_text)
        .map(|m| m.as_str().to_lowercase())
        .filter(|word| {
            ![
                "this", "that", "with", "from", "have", "which", "where", "these", "those", "into",
                "each", "they", "also", "than", "them",
            ]
            .contains(&word.as_str())
        })
        .collect::<HashSet<_>>();
    let mut definitions = index
        .blocks
        .iter()
        .filter(|block| block.confidence == "high" && !seeds.contains(&block.block_id))
        .filter_map(|block| {
            let lower = block.text.to_lowercase();
            if ![
                "where ",
                "denote",
                "defined",
                "represent",
                "dimension",
                "定义",
                "表示",
            ]
            .iter()
            .any(|word| lower.contains(word))
            {
                return None;
            }
            let words = block
                .text
                .split(|c: char| !c.is_alphanumeric() && c != '_')
                .collect::<HashSet<_>>();
            let notation = symbols
                .iter()
                .filter(|symbol| words.contains(symbol.as_str()))
                .count();
            let shared = vocabulary
                .iter()
                .filter(|word| lower.contains(word.as_str()))
                .count();
            (notation >= 2 || notation >= 1 && shared >= 2)
                .then_some((notation * 3 + shared, block))
        })
        .collect::<Vec<_>>();
    definitions.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then(a.1.page_index.cmp(&b.1.page_index))
            .then(a.1.block_id.cmp(&b.1.block_id))
    });
    candidates.extend(
        definitions
            .into_iter()
            .take(2)
            .map(|(_, block)| (block, "definition")),
    );
    let mut seen = HashSet::new();
    let mut budget =
        10000usize.saturating_sub(selected.iter().map(|s| s.quote.chars().count()).sum());
    for (block, origin) in candidates {
        if !seen.insert(&block.block_id) {
            continue;
        }
        if origin == "formula" {
            review |= damaged(&block.text);
        }
        if selected.iter().any(|s| {
            s.page == block.page_index
                && anchors::compact(&s.quote) == anchors::compact(&block.text)
        }) {
            continue;
        }
        if selected.len() >= 8 || budget < 100 {
            break;
        }
        let mut evidence = source(block, budget.min(2500));
        evidence.origin = origin.into();
        budget -= evidence.quote.chars().count();
        selected.push(evidence);
    }
    Ok((selected, review))
}
