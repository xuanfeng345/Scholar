import { chromium } from "playwright-core";
import { DatabaseSync } from "node:sqlite";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";
import { enterWorkspace } from "./enter-workspace.mjs";

const session = JSON.parse(
  (await readFile(".build/bilingual-review-session.json", "utf8")).replace(/^\uFEFF/, ""),
);
assert.match(session.library, /[\\/]\.build[\\/]bilingual-review[\\/]/i);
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
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
const library = page.locator(".library");
const progress = page.getByRole("progressbar", { name: "启动进度" });
let db;
try {
  await enterWorkspace(page);
  assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
  const stages = await page.evaluate(async () => {
    const { invoke, transformCallback } = window.__TAURI_INTERNALS__;
    const received = [];
    let completed;
    const end = new Promise((done) => { completed = done; });
    const callback = transformCallback((event) => {
      if ("message" in event) received.push(event.message);
      if (event.end) completed();
    });
    await invoke("bootstrap", { progress: `__CHANNEL__:${callback}` });
    await end;
    return received;
  });
  assert.deepEqual(stages, [1, 2, 3, 4]);

  await page.addInitScript(() => {
    window.scholarSawStartup = false;
    new MutationObserver(() => {
      if (document.querySelector(".startup-mark")) window.scholarSawStartup = true;
    }).observe(document, { childList: true, subtree: true });
  });
  await page.reload();
  await library.waitFor();
  assert.equal(await page.evaluate(() => window.scholarSawStartup), false);

  db = new DatabaseSync(join(session.library, "scholar.sqlite"));
  db.exec("PRAGMA busy_timeout=1500; PRAGMA journal_mode=DELETE; BEGIN EXCLUSIVE;");
  try {
    await page.reload({ waitUntil: "domcontentloaded" });
    await progress.waitFor({ timeout: 2600 });
    assert.equal(await progress.getAttribute("aria-valuenow"), "0");
    await page.screenshot({ path: ".build/qa/startup-slow.png", animations: "disabled" });
  } finally {
    db.exec("ROLLBACK;");
  }
  await library.waitFor();
  assert.equal(await progress.count(), 0);

  db.exec("PRAGMA user_version=6");
  await page.reload();
  await page.locator(".startup-screen .boot-error").waitFor();
  assert.match(await page.locator(".startup-screen .boot-error").textContent(), /版本高于此程序/);
  db.exec("PRAGMA user_version=5");
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await library.waitFor();
  const toggle = page.getByRole("button", { name: "切换为深色主题", exact: true });
  await toggle.click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  await page.reload();
  await library.waitFor();
  assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
  assert.deepEqual(errors, []);
  await writeFile(".build/qa/startup-result.json", JSON.stringify({
    passed: true, phases: stages, fastStartSkipsSplash: true, realDatabaseLockShowsSplash: true,
    databaseVersionErrorCanRetry: true, defaultLightAndSavedDark: true,
  }, null, 2));
} finally {
  db?.close();
  await page.getByRole("button", { name: "关闭窗口", exact: true }).click({ timeout: 1500 }).catch(() => {});
  await browser.close().catch(() => {});
}
