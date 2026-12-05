import { chromium } from "playwright-core";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";

const session = JSON.parse(
  (await readFile(".build/search-review-session.json", "utf8")).replace(
    /^\uFEFF/,
    "",
  ),
);
assert.ok(session.library.includes("\\.build\\search-review\\"));
let browser;
for (let i = 0; i < 50; i++) {
  try {
    browser = await chromium.connectOverCDP("http://127.0.0.1:9439");
    break;
  } catch {
    await new Promise((r) => setTimeout(r, 200));
  }
}
assert.ok(browser);
const page = browser.contexts()[0].pages()[0];
page.setDefaultTimeout(15000);
await page.reload();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await mkdir(".build/qa", { recursive: true });
const input = page.getByRole("textbox", { name: "文内查找", exact: true });
const status = page.getByRole("status", { name: "查找状态", exact: true });
const next = page.getByTitle("下一个匹配", { exact: true });
const previous = page.getByTitle("上一个匹配", { exact: true });
async function result(pattern) {
  await page.waitForFunction(
    ({ pattern }) =>
      new RegExp(pattern).test(
        document.querySelector('[aria-label="查找状态"]')?.textContent || "",
      ),
    { pattern },
  );
}
try {
  await page.getByRole("heading", { name: "所有文献", exact: true }).waitFor();
  const seed = spawnSync(
    process.cwd() + "/.venv/Scripts/python.exe",
    ["tests/seed_ui.py", ".build/search-review-session.json"],
    { encoding: "utf8" },
  );
  assert.equal(seed.status, 0, seed.stderr);
  await page.reload();
  await page.locator(".paper-row").first().dblclick();
  await page.keyboard.press("Control+f");
  await input.fill("PDF");
  // No Enter: typing while the document initializes must eventually find text.
  await result("^1 / [2-9]");
  await page.locator(".textLayer .highlight.selected").first().waitFor();
  const total = Number((await status.textContent()).match(/\/ (\d+)/)[1]);
  const pages = new Set();
  for (let index = 1; index <= total; index++) {
    pages.add(
      await page
        .getByRole("spinbutton", { name: "跳转页码", exact: true })
        .inputValue(),
    );
    await next.click();
    await result(`^${index === total ? 1 : index + 1} / ${total}`);
  }
  assert.deepEqual([...pages].sort(), ["1", "2"]);
  assert.match(await status.textContent(), /已循环/);
  await input.press("Shift+Enter");
  await result(`^${total} / ${total}`);
  await previous.click();
  await result(`^${total - 1} / ${total}`);
  await input.fill("zzScholarNoMatchingTextzz");
  await result("未找到匹配");
  assert.equal(await next.isDisabled(), true);
  await input.fill("这是一份");
  await result("^1 / 1");
  assert.equal(
    await page
      .getByRole("spinbutton", { name: "跳转页码", exact: true })
      .inputValue(),
    "2",
  );
  await input.fill("");
  await result("输入关键词");
  assert.equal(await previous.isDisabled(), true);
  await page.waitForFunction(
    () => !document.querySelector(".textLayer .highlight"),
  );
  await input.dispatchEvent("compositionstart");
  await input.fill("zhong");
  await input.press("Enter");
  assert.equal(await next.isDisabled(), true);
  await input.fill("批注");
  await input.dispatchEvent("compositionend");
  await result("^1 / [1-9]");
  await input.fill("impossible");
  await input.fill("reference");
  await result("^1 / 1");
  await page.keyboard.press("Control+f");
  assert.equal(
    await input.evaluate((el) => el.selectionEnd - el.selectionStart),
    "reference".length,
  );
  await input.press("Escape");
  assert.equal(await input.count(), 0);
  await page.waitForFunction(
    () => !document.querySelector(".textLayer .highlight"),
  );
  await page.keyboard.press("Control+f");
  await input.fill("PDF");
  await result(`^1 / ${total}`);
  await page.screenshot({
    path: ".build/qa/search-fixed.png",
    animations: "disabled",
  });
  await page.getByRole("button", { name: "关闭文内查找" }).click();
  await page.keyboard.press("Control+f");
  await input.fill("reference");
  await input.press("Escape");
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(await page.locator(".textLayer .highlight").count(), 0);
  assert.deepEqual(errors, []);
  await writeFile(
    ".build/qa/search-result.json",
    JSON.stringify(
      {
        passed: true,
        total,
        pages: [...pages],
        errors,
        checks: [
          "incremental search without Enter",
          "query immediately after opening reader",
          "selected highlight",
          "every match and page navigation",
          "forward and backward wrap",
          "not-found recovery",
          "Chinese text",
          "IME composition",
          "clear removes highlights",
          "rapid replacement",
          "Ctrl+F selects query",
          "close/reopen",
          "close cancels pending search",
        ],
      },
      null,
      2,
    ),
  );
  const disconnected = new Promise((r) => browser.once("disconnected", r));
  await page.getByRole("button", { name: "关闭窗口", exact: true }).click();
  await Promise.race([
    disconnected,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error("close timeout")), 10000),
    ),
  ]);
  console.log("SEARCH INTERACTION PASS");
} catch (error) {
  await page
    .screenshot({ path: ".build/qa/search-failure.png" })
    .catch(() => {});
  throw error;
} finally {
  await browser.close().catch(() => {});
}
