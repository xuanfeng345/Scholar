import { chromium } from "playwright-core";
import { readFile, writeFile } from "node:fs/promises";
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
page.setDefaultTimeout(20000);
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
const call = (command, args) => page.evaluate(
  ({ command, args }) => window.__TAURI_INTERNALS__.invoke(command, args), { command, args },
);
const result = {};
const fixturePort = process.env.SCHOLAR_DISCOVERY_FIXTURE_PORT;
try {
  await enterWorkspace(page);
  const providerId = (fixturePort || process.env.SCHOLAR_TEST_CODEX_PATH) && await call("ai_save_provider", {
    provider: {
      id: "", transport: fixturePort ? "chat_completions" : "codex",
      endpoint: fixturePort ? `http://127.0.0.1:${fixturePort}/v1/chat/completions` : "codex://local",
      name: fixturePort ? "检索式回放" : "Codex 文献检索验收",
      model: fixturePort ? "discovery-fixture" : "gpt-6-luna",
      json_mode: false, codex_path: process.env.SCHOLAR_TEST_CODEX_PATH ?? "", temperature: null,
    },
    apiKey: null, clearKey: false,
  });
  await page.getByRole("button", { name: "发现论文", exact: true }).click();
  const discovery = page.getByRole("dialog", { name: "发现论文" });
  const query = discovery.getByRole("textbox", { name: "发往 Crossref 的检索式" });
  await query.fill("Deep Residual Learning for Image Recognition");
  await discovery.getByRole("button", { name: "联网检索" }).click();
  await discovery.locator(".discovery-results").waitFor();
  result.directTitleSearch = await discovery.locator(".discovery-results article").count();
  if (result.directTitleSearch) {
    const named = discovery.getByRole("heading", { name: "Deep Residual Learning for Image Recognition", exact: true });
    await named.first().waitFor();
    assert.match(await named.first().locator("xpath=..").textContent(), /10\.1109\/cvpr\.2016\.90/i);
  } else {
    result.sourceError = await discovery.locator(".discovery-error").first().textContent().catch(() => "empty");
  }
  if (providerId) {
    await discovery.getByRole("textbox", { name: "研究问题" }).fill("查找用深层残差网络进行图像分类的基础论文，关注跳跃连接和超深网络的训练。");
    await discovery.getByRole("combobox", { name: "检索模型" }).selectOption(providerId);
    await discovery.getByRole("button", { name: "生成检索式" }).click();
    if (!fixturePort) {
      const confirmation = page.getByRole("dialog", { name: "使用模型生成检索式" });
      await confirmation.getByRole("button", { name: "取消", exact: true }).click();
      assert.equal(await query.inputValue(), "Deep Residual Learning for Image Recognition");
      await discovery.getByRole("button", { name: "生成检索式" }).click();
      await confirmation.getByRole("button", { name: "发送研究问题", exact: true }).click();
    }
    await discovery.getByRole("status").waitFor({ state: "hidden", timeout: 135000 });
    const expanded = (await query.inputValue()).split("\n");
    if (!(await discovery.locator(".discovery-results").count())) {
      result.modelQueries = expanded;
      assert.ok(expanded.length >= 1 && expanded.length <= 3);
      assert.equal(await discovery.locator(".discovery-results").count(), 0);
      await discovery.getByRole("button", { name: "联网检索" }).click();
      await discovery.locator(".discovery-results").waitFor({ timeout: 45000 });
      result.modelSearchResults = await discovery.locator(".discovery-results article").count();
      result.modelTopTitles = (await discovery.locator(".discovery-results article h4").allTextContents()).slice(0, 6);
      result.originalResNetFound = /10\.1109\/cvpr\.2016\.90/i.test(await discovery.locator(".discovery-results").textContent());
      if (!result.modelSearchResults) result.modelSearchSourceError =
        await discovery.locator(".discovery-error").first().textContent().catch(() => "empty");
    } else {
      result.modelError = await discovery.getByRole("alert").textContent();
    }
  }
  if (fixturePort) assert.equal(result.originalResNetFound, true);
  const report = fixturePort ? "paper-discovery-replay" : "paper-discovery";
  await page.screenshot({ path: `.build/qa/${report}.png`, animations: "disabled" });
  await discovery.getByRole("combobox", { name: "检索来源" }).selectOption("google");
  const googleQuery = discovery.getByRole("textbox", { name: "发往 Google 学术的检索式" });
  await googleQuery.fill('unrelated keywords\ninvalid\ttab');
  await discovery.getByRole("combobox", { name: "要打开的检索式" }).selectOption("1");
  await discovery.getByRole("textbox", { name: "起始年份" }).fill("2015");
  await assert.rejects(call("open_google_scholar", { query: "", since: null }), /Google 学术/);
  const googleOpen = discovery.getByRole("button", { name: "在 Google 学术打开" });
  await googleOpen.click();
  await discovery.getByText("请填写一条不超过 240 字符的 Google 学术检索式。").waitFor();
  await googleQuery.fill('unrelated keywords\n"Deep Residual Learning for Image Recognition" author:He');
  await googleOpen.click();
  await discovery.getByRole("status").waitFor({ state: "hidden" });
  assert.equal(await discovery.getByRole("alert").count(), 0);
  result.googleBrowserHandoff = true;
  await page.screenshot({ path: ".build/qa/paper-discovery-google.png", animations: "disabled" });
  await discovery.getByRole("button", { name: "关闭", exact: true }).click();
  await libraryIsVisible();
  assert.deepEqual(errors, []);
  await writeFile(`.build/qa/${report}-result.json`, JSON.stringify(result, null, 2));
} finally {
  await page.getByRole("button", { name: "关闭窗口", exact: true }).click().catch(() => {});
  await browser.close().catch(() => {});
}

async function libraryIsVisible() {
  await page.locator(".library").waitFor();
  assert.equal(await page.getByRole("dialog", { name: "发现论文" }).count(), 0);
}
