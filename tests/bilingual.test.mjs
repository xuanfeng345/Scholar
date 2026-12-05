import test from "node:test";
import assert from "node:assert/strict";
import {
  hitTranslations,
  clampPanelWidth,
  paragraphForSelection,
  cachedSelection,
  groupByPage,
  readingOrder,
} from "../src/bilingual.ts";
test("reverse translation targets use PDF coordinates and never auto-pick ambiguous ranges", () => {
  const base = {
    page_index: 0,
    block_id: "b",
    original: "Exact evidence",
    quads: [[10, 20, 200, 40]],
    confidence: "high",
  };
  const links = [
    { ...base, record_id: "old", created: 1 },
    { ...base, record_id: "recent", created: 2 },
    { ...base, record_id: "unsafe", confidence: "low", created: 3 },
  ];
  assert.deepEqual(
    hitTranslations(links, 0, 20, 30).map((l) => l.record_id),
    ["recent"],
  );
  assert.equal(hitTranslations(links, 1, 20, 30).length, 0);
  assert.equal(
    hitTranslations(
      [...links, { ...base, original: "Other selected text", created: 4 }],
      0,
      20,
      30,
    ).length,
    2,
  );
});
test("cached selections use page coordinates and keep both sides of a page break", () => {
  const blocks = [
    {
      block_id: "a",
      page_index: 0,
      text: "A continued paragraph",
      quads: [[10, 20, 200, 40]],
      confidence: "high",
    },
    {
      block_id: "b",
      page_index: 1,
      text: "on the next page.",
      quads: [[10, 20, 200, 40]],
      confidence: "high",
    },
    {
      block_id: "other",
      page_index: 1,
      text: "on the next page.",
      quads: [[230, 20, 400, 40]],
      confidence: "high",
    },
  ];
  const links = blocks.map((block) => ({ ...block, original: block.text }));
  const groups = [
    { page: 0, quote: "paragraph", quads: [[100, 21, 190, 39]] },
    { page: 1, quote: "on the next", quads: [[15, 21, 110, 39]] },
  ];
  assert.deepEqual(
    cachedSelection(groups, groupByPage(blocks), groupByPage(links)).map(
      (link) => link.block_id,
    ),
    ["a", "b"],
  );
});
test("two-column reading order keeps titles full width and reads each column in turn", () => {
  const block = (block_id, x, right, top) => ({
    block_id,
    quads: [[x, top - 20, right, top]],
    text: "paragraph ".repeat(10),
  });
  const blocks = [
    block("title", 10, 390, 800),
    block("left 1", 10, 190, 700),
    block("right 1", 210, 390, 690),
    block("left 2", 10, 190, 600),
    block("right 2", 210, 390, 580),
  ];
  assert.deepEqual(
    readingOrder(blocks).map((item) => item.block_id),
    ["title", "left 1", "left 2", "right 1", "right 2"],
  );
});
test("panel sizing is bounded and selection-to-paragraph requires unique matching text and position", () => {
  assert.equal(clampPanelWidth(1000, 1000), 640);
  assert.equal(clampPanelWidth(NaN, 1000), 380);
  assert.equal(clampPanelWidth(20, 900), 280);
  const block = {
    block_id: "a",
    page_index: 0,
    text: "Exact paragraph evidence",
    quads: [[10, 20, 200, 40]],
    confidence: "high",
  };
  const selection = [
    { page: 0, quote: "paragraph", quads: [[50, 20, 120, 40]] },
  ];
  assert.equal(paragraphForSelection([block], selection).block_id, "a");
  assert.equal(
    paragraphForSelection([block, { ...block, block_id: "b" }], selection),
    null,
  );
  assert.equal(
    paragraphForSelection([{ ...block, confidence: "low" }], selection),
    null,
  );
});
