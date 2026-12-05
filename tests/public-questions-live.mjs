import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { enterWorkspace } from "./enter-workspace.mjs";

assert.equal(process.env.SCHOLAR_LIVE_PUBLIC_QUESTIONS, "1");
const sessionFile = ".build/questions-review-session.json";
const session = JSON.parse(
  (await readFile(sessionFile, "utf8")).replace(/^\uFEFF/, ""),
);
assert.match(session.library, /[\\/]\.build[\\/]questions-review[\\/]/i);
let browser;
for (let i = 0; i < 50 && !browser; i++) {
  try {
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${session.port}`);
  } catch {
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}
assert.ok(browser);
const page = browser.contexts()[0].pages()[0];
const call = (command, args = {}) =>
  page.evaluate(
    ({ command, args }) => window.__TAURI_INTERNALS__.invoke(command, args),
    { command, args },
  );
const checks = [
  {
    paper_id: "public-fixture",
    question:
      "这篇论文的现实意义是什么？举一个 2017 年后有代表性的技术迁移例子，并解释现实部署中得到的好处和代价。",
    rubric: (sections) =>
      sections.some(
        (item) =>
          item.basis === "knowledge" &&
          /ViT|视觉|GPT|图像|BERT|语音/i.test(item.text),
      ),
  },
  {
    paper_id: "adam-public-fixture",
    question:
      "工程上为什么后来会有人用 AdamW 代替 Adam？请解释解耦权重衰减的实践意义，再说什么时候仍可使用 Adam。",
    omitEvidence: true,
    rubric: (sections) =>
      sections.some(
        (item) =>
          item.basis === "knowledge" &&
          /权重衰减/.test(item.text) &&
          /解耦|分开|分离|耦合/.test(item.text),
      ),
  },
  {
    paper_id: "public-fixture",
    question:
      "论文在 WMT 2014 English-to-German 任务上报告的 Transformer big BLEU 是多少？请给出原文。",
    rubric: (sections) =>
      sections.some(
        (item) =>
          item.basis === "source" &&
          /28\.4/.test(item.text) &&
          item.evidence.some((entry) => /28\.4/.test(entry.quote)),
      ),
  },
];
const results = [];
try {
  await enterWorkspace(page);
  const bootstrap = await call("bootstrap");
  assert.equal(bootstrap.library.toLowerCase(), session.library.toLowerCase());
  const seeded = spawnSync(
    ".venv/Scripts/python.exe",
    ["tests/seed_bilingual.py", sessionFile, "--public-qa"],
    { encoding: "utf8" },
  );
  assert.equal(seeded.status, 0, seeded.stderr);
  const model = process.env.SCHOLAR_TEST_MODEL || "gpt-6-luna";
  const provider_id = await call("ai_save_provider", {
    provider: {
      id: "",
      name: "公开论文真实验收",
      endpoint: "codex://local",
      model,
      transport: "codex",
      codex_path: process.env.SCHOLAR_TEST_CODEX_PATH ?? "",
      json_mode: false,
      temperature: null,
    },
    apiKey: null,
    clearKey: false,
  });
  for (const { paper_id, question, omitEvidence, rubric } of checks) {
    try {
      if (
        !omitEvidence &&
        !(await call("document_blocks", { paperId: paper_id })).complete
      ) {
        await call("parse_paper", { id: paper_id });
      }
      const preview = await call("qa_prepare", {
        input: {
          kind: "ask",
          paper_id,
          thread_id: null,
          provider_id,
          question,
          scope: "paper",
          selection: [],
          context_limit: 0,
        },
      });
      const source_ids = omitEvidence
        ? []
        : preview.sources.map((item) => item.id);
      const started = performance.now();
      const turn = await call("qa_send", {
        request: {
          id: crypto.randomUUID(),
          preview_id: preview.id,
          source_ids,
          allow_remote: true,
          force: false,
        },
      });
      results.push({
        question,
        model,
        sourceCount: source_ids.length,
        seconds: Math.round((performance.now() - started) / 100) / 10,
        passed: !!turn.answer && rubric(turn.answer.sections),
        answer: turn.answer,
        error: turn.error,
      });
    } catch (error) {
      results.push({ question, model, passed: false, error: String(error) });
    }
    await writeFile(
      ".build/qa/public-questions-live.json",
      JSON.stringify(results, null, 2),
    );
  }
  assert.ok(
    results.every((item) => item.passed),
    "See .build/qa/public-questions-live.json",
  );
  console.log("PUBLIC PAPER LIVE QA PASS");
} finally {
  await browser.close().catch(() => {});
}
