import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { enterWorkspace } from "./enter-workspace.mjs";

const session = JSON.parse(
  (await readFile(".build/bilingual-review-session.json", "utf8")).replace(
    /^\uFEFF/,
    "",
  ),
);
assert.match(session.library, /[\\/]\.build[\\/]bilingual-review[\\/]/i);
let browser;
for (let retry = 0; retry < 40 && !browser; retry++) {
  try {
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${session.port}`);
  } catch {
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}
assert.ok(browser);
const page = browser.contexts()[0].pages()[0];
page.setDefaultTimeout(45000);
const call = (command, args = {}) =>
  page.evaluate(
    ({ command, args }) => window.__TAURI_INTERNALS__.invoke(command, args),
    { command, args },
  );
try {
  await enterWorkspace(page);
  assert.equal(
    (await call("bootstrap")).library.toLowerCase(),
    session.library.toLowerCase(),
  );
  const seed = spawnSync(
    ".venv/Scripts/python.exe",
    ["tests/seed_bilingual.py"],
    { encoding: "utf8" },
  );
  assert.equal(seed.status, 0, seed.stderr);
  await page.reload();
  await page.locator(".paper-row").filter({ hasText: "全文翻译" }).dblclick();
  await page.locator(".original-pdf-stage .textLayer > span").first().waitFor();
  await page.getByRole("button", { name: "双语对照", exact: true }).click();
  assert.equal(
    await page.getByRole("combobox", { name: "全文翻译模型" }).count(),
    0,
  );
  const providers = await call("ai_providers");
  assert.equal(providers.length, 1);
  const selected = providers[0];
  assert.equal(selected.transport, "mtranserver");
  assert.equal(selected.local, true);
  await page.getByRole("button", { name: "双 PDF", exact: true }).click();
  const toolbar = page.locator(".dual-pdf-toolbar");
  const start = performance.now();
  await toolbar
    .getByRole("button", { name: "翻译并生成 PDF", exact: true })
    .click();
  await page.waitForFunction(
    () => document.querySelector(
      '.translated-pdf-stage .textLayer > span, .bilingual-reader [role="alert"]',
    ),
    null,
    { timeout: 120000 },
  );
  assert.deepEqual(
    await page.locator('.bilingual-reader [role="alert"]').allTextContents(),
    [],
  );
  const pdfSeconds = Math.round((performance.now() - start) / 100) / 10;
  const links = await call("translation_links", {
    paperId: "document-fixture",
    pageIndex: null,
  });
  assert.equal(links.length, 18);
  assert.ok(links.every((item) => /\p{Script=Han}/u.test(item.translation)));
  await page.getByRole("button", { name: "译文与总结", exact: true }).click();
  await page.locator(".translation-block").first().waitFor();
  assert.equal(await page.getByText("大模型校对", { exact: true }).count(), 0);
  await assert.rejects(
    () =>
      call("ai_save_provider", {
        provider: {
          id: "",
          name: "已移除的翻译服务",
          transport: "google_translate",
          endpoint: "https://translation.googleapis.com/language/translate/v2",
          model: "test",
          codex_path: "",
          json_mode: false,
          temperature: null,
        },
        apiKey: null,
        clearKey: false,
      }),
    /不支持的接入方式/,
  );
  await writeFile(
    ".build/qa/portable-local-translation.json",
    JSON.stringify(
      {
        engine: "MTranServer 5.4.6 · actual local en→zh-Hans",
        autoDetectedInCleanLibrary: true,
        translationProviderSelectorRemoved: true,
        completed: links.length,
        pdfSeconds,
        sample: links[0].translation,
      },
      null,
      2,
    ),
  );
  console.log("MANAGED LOCAL TRANSLATION PASS");
} finally {
  await browser.close().catch(() => {});
}
