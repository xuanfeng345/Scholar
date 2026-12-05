import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { enterWorkspace } from "./enter-workspace.mjs";

const sessionFile = ".build/bilingual-review-session.json";
const session = JSON.parse(
  (await readFile(sessionFile, "utf8")).replace(/^\uFEFF/, ""),
);
assert.match(session.library, /[\\/]\.build[\\/]bilingual-review[\\/]/i);
const folder = "output/pdf/public-layout-qa";
await mkdir(folder, { recursive: true });
let browser;
for (let i = 0; i < 60 && !browser; i++) {
  try {
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${session.port}`);
  } catch {
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}
assert.ok(browser);
const page = browser.contexts()[0].pages()[0];
const call = (command, args = {}) =>
  page.evaluate(
    ({ command, args }) => window.__TAURI_INTERNALS__.invoke(command, args),
    { command, args },
  );
const hash = (path) =>
  readFile(path).then((bytes) =>
    createHash("sha256").update(bytes).digest("hex"),
  );
const cases = [
  {
    id: "public-fixture",
    name: "Transformer",
    file: "attention-is-all-you-need.pdf",
  },
  { id: "adam-public-fixture", name: "Adam", file: "adam-1412.6980.pdf" },
];
const observations = [];
try {
  await enterWorkspace(page);
  assert.equal(
    (await call("bootstrap")).library.toLowerCase(),
    session.library.toLowerCase(),
  );
  const seed = spawnSync(
    ".venv/Scripts/python.exe",
    ["tests/seed_bilingual.py", sessionFile, "--public-qa"],
    { encoding: "utf8" },
  );
  assert.equal(seed.status, 0, seed.stderr);
  const configured = await call("ai_providers");
  const { local, has_credential, ...expectedProvider } = configured.find(
    (provider) => provider.id === "scholar-local-translation",
  );
  assert.equal(local, true);
  assert.equal(has_credential, false);
  for (const item of cases) {
    const source = join(".build/fixtures", item.file);
    const documentSha = await hash(source);
    await call("parse_paper", { id: item.id });
    const index = await call("document_blocks", { paperId: item.id });
    assert.equal(index.parser_version, "pdf-blocks-v2");
    const eligible = index.blocks.filter((block) => block.translation_eligible);
    const start = performance.now();
    const progress = await call("translate_document", {
      id: crypto.randomUUID(),
      paperId: item.id,
      documentSha,
      expectedProvider,
      concurrency: 2,
      allowRemote: false,
    });
    const seconds = Math.round((performance.now() - start) / 100) / 10;
    const links = await call("translation_links", {
      paperId: item.id,
      pageIndex: null,
    });
    const artifact = await call("translated_pdf", {
      id: item.id,
      generate: true,
    });
    const shaFolder = join(session.library, "papers", documentSha);
    const output = join(folder, `${item.name}-zh.pdf`);
    await copyFile(
      join(shaFolder, "translated", `${artifact.revision}.pdf`),
      output,
    );
    await call("close_document", { token: artifact.token });
    assert.equal(await hash(join(shaFolder, "original.pdf")), documentSha);
    assert.equal(progress.total, eligible.length);
    assert.equal(links.length, progress.completed);
    assert.ok(artifact.anchors.length > 0);
    const finding = {
      title: item.name,
      source,
      output,
      pages: artifact.pages,
      indexed: index.blocks.length,
      translationSeconds: seconds,
      ...progress,
      submitted: artifact.submitted,
      replaced: artifact.anchors.length,
    };
    if (item.name === "Transformer") {
      const figure = index.blocks.filter((block) => block.page_index === 12);
      const caption = figure.find((block) => /^Figure 3/.test(block.text));
      assert.equal(caption.translation_eligible, true);
      assert.ok(
        figure.some(
          (block) => /<pad>/.test(block.text) && !block.translation_eligible,
        ),
      );
      assert.ok(links.some((link) => link.block_id === caption.block_id));
      assert.ok(!progress.failed_pages.includes(13));
      assert.ok(links.some((link) => link.page_index > 12));
      finding.caption13Replaced = artifact.anchors.some(
        (anchor) => anchor.id === caption.block_id,
      );
      finding.translatablePage13 = figure.filter(
        (block) => block.translation_eligible,
      ).length;
      finding.categorizedPage13 = figure.length;
    }
    observations.push(finding);
    await writeFile(
      join(folder, "results.json"),
      JSON.stringify(observations, null, 2),
    );
  }
  console.log("PUBLIC PDF REAL LOCAL TRANSLATION PASS");
} finally {
  await browser.close().catch(() => {});
}
