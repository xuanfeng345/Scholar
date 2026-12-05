import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { enterWorkspace } from "./enter-workspace.mjs";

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
page.setDefaultTimeout(25000);
const call = (command, args = {}) =>
  page.evaluate(
    ({ command, args }) => window.__TAURI_INTERNALS__.invoke(command, args),
    { command, args },
  );
const requests = async () =>
  JSON.parse(await readFile(".build/qa/questions-ai-requests.json", "utf8"));
const followup = "原始 Transformer 的注意力在长序列部署时有什么代价？";
const panel = page.getByRole("complementary", {
  name: "论文问答",
  exact: true,
});
const discovery = page.getByRole("dialog", { name: "发现论文" });
const closeDiscovery = () =>
  discovery.getByRole("button", { name: "关闭", exact: true }).click();
try {
  await enterWorkspace(page);
  assert.equal(
    (await call("bootstrap")).library.toLowerCase(),
    session.library.toLowerCase(),
  );
  const seeded = spawnSync(
    ".venv/Scripts/python.exe",
    ["tests/seed_bilingual.py", sessionFile, "--public-qa"],
    { encoding: "utf8" },
  );
  assert.equal(seeded.status, 0, seeded.stderr);
  await call("ai_save_provider", {
    provider: {
      id: "",
      name: "问答协议样本",
      endpoint: "http://127.0.0.1:9472/v1/chat/completions",
      model: "questions-fixture",
      transport: "chat_completions",
      codex_path: "",
      json_mode: false,
      temperature: null,
    },
    apiKey: null,
    clearKey: false,
  });
  await writeFile(
    ".build/qa/questions-ai-control.json",
    JSON.stringify({ followups: [followup, followup] }),
  );
  await page.reload();
  await page
    .locator(".paper-row")
    .filter({ hasText: "Attention Is All You Need" })
    .dblclick();
  await page.locator(".textLayer > span").first().waitFor();
  await page.getByRole("button", { name: "论文问答", exact: true }).click();
  const preview = panel.getByRole("region", { name: "问答发送预览" });
  await panel
    .getByRole("textbox", { name: "论文问题" })
    .fill("论文在 WMT 2014 English-to-German 上的主要贡献是什么？");
  await panel.getByRole("button", { name: "检索证据并预览" }).click();
  await preview.waitFor();
  assert.equal((await requests()).length, 0);
  const send = panel.getByRole("button", { name: "发送问题与已勾选原文" });
  await send.click();
  const suggested = panel.getByRole("button", { name: followup, exact: true });
  await suggested.waitFor();
  assert.equal(await suggested.count(), 1);
  await panel.getByRole("button", { name: "查相关论文", exact: true }).click();
  await discovery.waitFor();
  assert.match(
    await page.getByLabel("发往 Crossref 的检索式").inputValue(),
    /Attention Is All You Need/,
  );
  await closeDiscovery();
  await panel.getByRole("button", { name: "查网页来源", exact: true }).click();
  await discovery.waitFor();
  assert.match(
    await page.getByLabel("发往 DeepSeek 网页检索的检索式").inputValue(),
    /Attention Is All You Need/,
  );
  await page.getByRole("button", { name: "联网检索", exact: true }).click();
  await page
    .getByText("请先在模型连接中配置 DeepSeek API 密钥。", { exact: true })
    .waitFor();
  await closeDiscovery();
  await suggested.click();
  await preview.waitFor();
  assert.equal((await requests()).length, 1);
  await send.click();
  await panel
    .locator(".question-turn")
    .nth(1)
    .locator(".answer-section")
    .first()
    .waitFor();
  const second = (await requests())[1].selected;
  assert.equal(second.question, followup);
  assert.equal(second.context.length, 1);
  await page.getByLabel("更多 PDF 操作", { exact: true }).click();
  await page.getByRole("button", { name: "DeepSeek OCR 当前页" }).click();
  await page
    .getByText("请先在「设置 → 模型连接」保存 DeepSeek API 密钥。", {
      exact: true,
    })
    .waitFor();
  await page.screenshot({ path: ".build/qa/explore-questions-preview.png" });
  await call("ai_save_provider", {
    provider: {
      id: "",
      name: "DeepSeek 授权界面样本",
      endpoint: "https://api.deepseek.com/chat/completions",
      model: "deepseek-flash",
      transport: "chat_completions",
      codex_path: "",
      json_mode: false,
      temperature: null,
    },
    apiKey: "fake-key-never-sent",
    clearKey: false,
  });
  await page.getByLabel("更多 PDF 操作", { exact: true }).click();
  await page.getByRole("button", { name: "DeepSeek OCR 当前页" }).click();
  const ocrConfirmation = page.getByRole("dialog", { name: "识别当前页" });
  assert.match(await ocrConfirmation.textContent(), /第 1 页渲染为图片/);
  await ocrConfirmation
    .getByRole("button", { name: "取消", exact: true })
    .click();
  await ocrConfirmation.waitFor({ state: "hidden" });
  await writeFile(
    ".build/qa/explore-questions-result.json",
    JSON.stringify(
      {
        pdf: "https://arxiv.org/abs/1706.03762",
        engine: "loopback protocol fixture",
        suggestions: true,
        selectedFollowupUsesHistory: true,
        searchHandoff: true,
        ocrEntry: true,
        singlePageConfirmation: true,
        deepSeekRequests: 0,
      },
      null,
      2,
    ),
  );
  console.log("EXPLORE QUESTIONS PASS");
} finally {
  await browser.close().catch(() => {});
}
