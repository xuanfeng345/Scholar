import { chromium } from "playwright-core";
import { readFile, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { enterWorkspace } from "./enter-workspace.mjs";
const session = JSON.parse(
  (await readFile(".build/bilingual-review-session.json", "utf8")).replace(
    /^\uFEFF/,
    "",
  ),
);
assert.ok(session.library.includes("\\.build\\bilingual-review\\"));
let browser;
for (let i = 0; i < 60; i++) {
  try {
    browser = await chromium.connectOverCDP("http://127.0.0.1:9461");
    break;
  } catch {
    await new Promise((r) => setTimeout(r, 200));
  }
}
assert.ok(browser);
const context = browser.contexts()[0],
  page = context.pages()[0];
page.setDefaultTimeout(25000);
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
const call = (command, args = {}) =>
  page.evaluate(
    ({ command, args }) => window.__TAURI_INTERNALS__.invoke(command, args),
    { command, args },
  );
const requests = async () =>
  JSON.parse(await readFile(".build/qa/bilingual-ai-requests.json", "utf8"));

try {
  await enterWorkspace(page);
  assert.equal(
    (await call("bootstrap")).library.toLowerCase(),
    session.library.toLowerCase(),
  );
  const seed = spawnSync(
    process.cwd() + "/.venv/Scripts/python.exe",
    ["tests/seed_bilingual.py"],
    { encoding: "utf8" },
  );
  assert.equal(seed.status, 0, seed.stderr);
  const manifest = JSON.parse(
    await readFile(".build/qa/bilingual-manifest.json", "utf8"),
  );
  await page.reload();
  await page.locator(".paper-row").filter({ hasText: "全文翻译" }).dblclick();
  await page.locator(".textLayer > span").first().waitFor();
  await page.getByRole("button", { name: "双语对照", exact: true }).click();
  await page
    .locator(".bilingual-progress")
    .getByText(/已译 0 \/ 18 段/)
    .waitFor();
  const provider = {
    id: "",
    name: "校对协议样本",
    endpoint: "http://127.0.0.1:9462/v1/chat/completions",
    model: "bilingual-fixture",
    transport: "chat_completions",
    codex_path: "",
    json_mode: false,
    temperature: null,
  };
  const providerId = await call("ai_save_provider", {
    provider,
    apiKey: null,
    clearKey: false,
  });
  const fastId = await call("ai_save_provider", {
    provider: {
      ...provider,
      id: "",
      name: "本地快速翻译协议样本",
      transport: "libretranslate",
      endpoint: "http://127.0.0.1:9462",
      model: "auto→zh",
    },
    apiKey: null,
    clearKey: false,
  });
  const configured = await call("ai_providers");
  const { local, has_credential, ...expectedFast } = configured.find(
    (item) => item.id === fastId,
  );
  const {
    local: modelLocal,
    has_credential: modelCredential,
    ...expectedModel
  } = configured.find((item) => item.id === providerId);
  assert.equal(local, true);
  assert.equal(expectedFast.endpoint, "http://127.0.0.1:9462/translate");
  const fastStart = (await requests()).length;
  await writeFile(
    ".build/qa/bilingual-ai-control.json",
    JSON.stringify({ drop_batch_translation: true }),
  );
  const fastArgs = {
    paperId: "document-fixture",
    documentSha: manifest.document_sha,
    expectedProvider: expectedFast,
    concurrency: 1,
    allowRemote: false,
  };
  await page.getByRole("button", { name: "双 PDF", exact: true }).click();
  const dual = page.locator(".dual-pdf-toolbar");
  await dual
    .getByRole("button", { name: "翻译并生成 PDF", exact: true })
    .click();
  await dual.getByText("已替换 18 / 18 个文字块", { exact: true }).waitFor();
  await page
    .locator(".translated-pdf-stage .textLayer > span")
    .first()
    .waitFor();
  const quickRequests = (await requests()).slice(fastStart);
  assert.ok(
    quickRequests.some(
      (item) => item.path === "/translate" && item.paragraphs > 1,
    ),
  );
  assert.ok(
    quickRequests.some(
      (item) => item.path === "/translate" && item.paragraphs === 1,
    ),
  );
  await call("translate_document", { id: crypto.randomUUID(), ...fastArgs });
  assert.equal((await requests()).length, fastStart + quickRequests.length);
  await writeFile(".build/qa/bilingual-ai-control.json", "{}");
  const initialFast = (
    await call("ai_history", { paperId: "document-fixture" })
  ).find((item) => item.provider_id === fastId);
  const polished = await call("ai_polish_translation", {
    id: crypto.randomUUID(),
    paperId: "document-fixture",
    recordId: initialFast.id,
    expectedProvider: expectedModel,
    allowRemote: false,
  });
  assert.notEqual(polished.id, initialFast.id);
  assert.deepEqual(polished.sources, initialFast.sources);
  assert.equal(
    (await requests()).at(-1).selected.blocks[0].draft,
    initialFast.output.blocks[0].translation,
  );
  await page
    .locator(".translated-pdf-stage .textLayer > span")
    .first()
    .waitFor();
  assert.match(await dual.textContent(), /已替换/);
  const touchStart = (await requests()).length;
  const touchSpan = page
    .locator(
      '.original-pdf-stage .page[data-page-number="1"] .textLayer > span',
    )
    .filter({ hasText: "Page 1, paragraph 1." })
    .first();
  await touchSpan.scrollIntoViewIfNeeded();
  const touchBox = await touchSpan.boundingBox();
  assert.ok(touchBox);
  const touchClient = await context.newCDPSession(page);
  await touchClient.send("Emulation.setTouchEmulationEnabled", {
    enabled: true,
    maxTouchPoints: 5,
  });
  await touchClient.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [
      {
        x: touchBox.x + touchBox.width / 2,
        y: touchBox.y + touchBox.height / 2,
      },
    ],
  });
  await touchClient.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  const touchMark = page
    .locator(".translated-pdf-stage .scholar-target-layer .evidence-mark")
    .first();
  await touchMark.waitFor();
  const tapPosition = await touchMark.evaluate((mark) => mark.style.top);
  const secondTouchSpan = page
    .locator(
      '.original-pdf-stage .page[data-page-number="1"] .textLayer > span',
    )
    .filter({ hasText: "Page 1, paragraph 2." })
    .first();
  await secondTouchSpan.evaluate((span) => {
    const range = document.createRange();
    range.selectNodeContents(span);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await page.waitForFunction(
    (previous) =>
      document.querySelector(
        ".translated-pdf-stage .scholar-target-layer .evidence-mark",
      )?.style.top !== previous &&
      !!document.querySelector(
        ".translated-pdf-stage .scholar-target-layer .evidence-mark",
      ),
    tapPosition,
  );
  assert.equal((await requests()).length, touchStart);
  await touchClient.send("Emulation.setTouchEmulationEnabled", {
    enabled: false,
  });
  await touchClient.detach();
  await page.getByRole("button", { name: "← 文献库", exact: true }).click();
  await page
    .locator(".paper-row")
    .filter({ hasText: "Attention Is All You Need" })
    .dblclick();
  await page.locator(".textLayer > span").first().waitFor();
  const publicStart = (await requests()).length;
  await page.getByRole("button", { name: "双 PDF", exact: true }).click();
  await dual
    .getByRole("button", { name: "翻译并生成 PDF", exact: true })
    .click();
  await dual
    .getByText(/已替换 \d+ \/ \d+ 个文字块/)
    .waitFor({ timeout: 120_000 });
  const publicArtifact = await call("translated_pdf", {
    id: "public-fixture",
    generate: false,
  });
  assert.equal(publicArtifact.pages, 15);
  assert.ok(publicArtifact.submitted > 50);
  assert.ok(publicArtifact.anchors.length > 0);
  await call("close_document", { token: publicArtifact.token });
  await writeFile(
    ".build/qa/fast-translation-result.json",
    JSON.stringify(
      {
        engine: "loopback protocol fixture",
        completed: 18,
        translatedRequests: quickRequests,
        repeatRequests: 0,
        proofreadStoredAsNewRecord: true,
        webviewTouchSelection: true,
        publicPdf: {
          doi: "10.48550/arXiv.1706.03762",
          pages: publicArtifact.pages,
          indexed: publicArtifact.total,
          submitted: publicArtifact.submitted,
          replaced: publicArtifact.anchors.length,
          requests: (await requests()).length - publicStart,
        },
      },
      null,
      2,
    ),
  );

  assert.deepEqual(errors, []);
  console.log("FAST TRANSLATION AND TOUCH PASS");
} catch (error) {
  await page
    .screenshot({ path: ".build/qa/fast-translation-failure.png" })
    .catch(() => {});
  throw error;
} finally {
  await browser.close().catch(() => {});
}
