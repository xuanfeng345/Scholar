import { chromium } from "playwright-core";
import { mkdir, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
const root = process.cwd(),
  out = `${root}/.build/qa`;
await mkdir(out, { recursive: true });
const browser = await chromium.connectOverCDP("http://127.0.0.1:9337");
const context = browser.contexts()[0];
const page = context.pages()[0];
const errors = [],
  requests = [];
page.on("pageerror", (error) => errors.push(error.message));
page.on("console", (message) => {
  if (message.type() === "error") errors.push(message.text());
});
page.on("request", (request) => requests.push(request.url()));
try {
  await page
    .getByRole("button", { name: "＋ 导入 PDF", exact: true })
    .waitFor({ timeout: 20000 });
  await page
    .getByRole("button", { name: "☀ 浅色", exact: true })
    .click()
    .catch(() => {});
  await page.screenshot({ path: `${out}/01-library-light.png` });
  const seed = spawnSync(
    `${root}/.venv/Scripts/python.exe`,
    [`${root}/tests/seed_qa.py`],
    { encoding: "utf8" },
  );
  assert.equal(seed.status, 0, seed.stderr);
  await page.reload();
  await page
    .getByRole("button")
    .filter({ hasText: "验证样本 · 自制英中科研阅读 PDF" })
    .first()
    .dblclick();
  await page
    .locator(".pdfViewer .textLayer span")
    .first()
    .waitFor({ timeout: 20000 });
  await page.screenshot({ path: `${out}/02-reader-light.png` });
  await page
    .locator(".textLayer span")
    .first()
    .evaluate((span) => {
      const range = document.createRange();
      range.selectNodeContents(span);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    });
  await page.locator(".pdf-container").dispatchEvent("mouseup");
  await page.getByRole("button", { name: "yellow 高亮", exact: true }).click();
  await page.locator(".note-card").first().waitFor();
  await page.locator(".note-card").first().click();
  await page
    .locator(".note-editor textarea")
    .fill("本地验证笔记：source evidence remains local.");
  await page.getByRole("button", { name: "保存笔记", exact: true }).click();
  await page
    .locator(".note-editor small")
    .filter({ hasText: "已保存" })
    .waitFor();
  await page.screenshot({ path: `${out}/03-note-saved-light.png` });
  await page.getByRole("button", { name: "☾ 深色", exact: true }).click();
  await page.screenshot({ path: `${out}/04-reader-dark.png` });
  await page.getByRole("button", { name: "建立全文索引", exact: true }).click();
  await page
    .locator(".job")
    .filter({ hasText: "全文索引" })
    .filter({ hasText: "已完成" })
    .waitFor({ timeout: 20000 });
  await page
    .locator(".jobs-popover")
    .getByRole("button", { name: "关闭", exact: true })
    .click();
  await page.getByRole("button", { name: "← 文献库", exact: true }).click();
  await page.getByRole("textbox", { name: "搜索文献与笔记" }).fill("人工智能");
  await page
    .locator(".search-results button")
    .filter({ hasText: "第 2 页" })
    .waitFor();
  await page.screenshot({ path: `${out}/05-chinese-search.png` });
  await page.locator(".search-results button").first().click();
  await page.locator(".page-input").waitFor();
  await page.waitForFunction(
    () => document.querySelector(".page-input")?.value === "2",
  );
  await page.getByRole("button", { name: "← 文献库", exact: true }).click();
  await page.getByRole("button", { name: "清除", exact: true }).click();
  await page.reload();
  await page
    .getByRole("button")
    .filter({ hasText: "验证样本 · 自制英中科研阅读 PDF" })
    .first()
    .dblclick();
  await page
    .locator(".note-card")
    .filter({ hasText: "本地验证笔记" })
    .waitFor();
  await context.setOffline(true);
  await page.getByRole("button", { name: "← 文献库", exact: true }).click();
  await page
    .getByRole("button")
    .filter({ hasText: "验证样本 · 自制英中科研阅读 PDF" })
    .first()
    .dblclick();
  await page.locator(".pdfViewer .textLayer span").first().waitFor();
  await page.screenshot({ path: `${out}/06-offline-reader.png` });
  await context.setOffline(false);
  const external = requests.filter(
    (url) =>
      !url.startsWith("http://tauri.localhost") &&
      !url.startsWith("http://asset.localhost") &&
      !url.startsWith("tauri:") &&
      !url.startsWith("asset:") &&
      !url.startsWith("blob:") &&
      !url.startsWith("data:") &&
      !url.startsWith("http://ipc.localhost") &&
      !url.startsWith("ipc:"),
  );
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  await writeFile(
    `${out}/desktop-result.json`,
    JSON.stringify(
      {
        passed: true,
        checks: [
          "native WebView2 bootstrap",
          "PDF text layer",
          "selection highlight",
          "SQLite note save",
          "light/dark theme",
          "real Python parser",
          "Chinese page evidence",
          "reload persistence",
          "offline reader",
        ],
        errors,
        external_requests: external,
        requests,
      },
      null,
      2,
    ),
  );
  console.log("DESKTOP QA PASSED");
} catch (error) {
  await page.screenshot({ path: `${out}/failure.png` }).catch(() => {});
  await writeFile(
    `${out}/desktop-result.json`,
    JSON.stringify(
      { passed: false, error: String(error), errors, requests },
      null,
      2,
    ),
  );
  throw error;
} finally {
  await context.setOffline(false).catch(() => {});
  await browser.close();
}
