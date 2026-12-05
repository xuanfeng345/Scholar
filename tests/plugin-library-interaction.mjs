import { chromium } from "playwright-core";
import { readFile, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { enterWorkspace } from "./enter-workspace.mjs";

const session = JSON.parse(
  (await readFile(".build/bilingual-review-session.json", "utf8")).replace(
    /^\uFEFF/,
    "",
  ),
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
const call = (command, args) =>
  page.evaluate(
    ({ command, args }) => window.__TAURI_INTERNALS__.invoke(command, args),
    { command, args },
  );
try {
  await enterWorkspace(page);
  await page.getByRole("button", { name: "设置", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "设置" });
  await settings.getByRole("tab", { name: "插件库" }).click();
  const service = settings.getByRole("combobox", { name: "接入方式" });
  for (const name of [
    "Codex 订阅",
    "OpenAI API",
    "Claude Code",
    "Google Antigravity",
    "DSH · DeepSeek Harness",
    "Claude API（Pi）",
    "OpenRouter（Pi）",
  ]) {
    await service.getByRole("option", { name, exact: true }).waitFor({ state: "attached" });
  }
  await service.selectOption("claude_code");
  await settings.getByRole("textbox", { name: "Claude Code 程序路径" }).fill(`${session.library}\\missing.exe`);
  await settings.getByRole("button", { name: "检测本机登录" }).click();
  await settings.getByText(/请先安装 Claude Code/).waitFor();
  await service.selectOption("dsh");
  const dsh = process.env.SCHOLAR_DSH_TEST_ROOT;
  assert.ok(dsh);
  await settings
    .getByRole("textbox", { name: "DSH Desktop 安装目录" })
    .fill(dsh);
  await settings.getByRole("button", { name: "检测运行时" }).click();
  await settings.getByText(/已找到可用的 DSH 模型组件/).waitFor();
  await settings.getByLabel("模型 API 密钥").fill("local-fixture-only");
  await settings.getByRole("button", { name: "保存配置", exact: true }).click();
  await settings.getByText(/配置已保存/).waitFor();
  const providers = await call("ai_providers", {});
  const profile = providers.find((provider) => provider.transport === "dsh");
  assert.equal(profile.endpoint, "https://api.deepseek.com/chat/completions");
  assert.equal(profile.runtime_path, dsh);
  assert.equal(profile.has_credential, true);
  assert.equal(profile.local, false);
  assert.ok(!JSON.stringify(profile).includes("local-fixture-only"));
  const { has_credential, local, ...expectedProvider } = profile;
  await assert.rejects(
    call("plan_paper_search", {
      id: crypto.randomUUID(),
      question: "如何评估多孔材料的耐久性？",
      expectedProvider,
      allowRemote: false,
    }),
    /尚未确认/,
  );
  await page.screenshot({
    path: ".build/qa/model-plugin-library.png",
    animations: "disabled",
  });
  const sdk = process.env.SCHOLAR_ANTIGRAVITY_TEST_PYTHON;
  if (sdk) {
    await settings.getByRole("combobox", { name: "已保存的配置" }).selectOption("");
    await service.selectOption("antigravity");
    await settings
      .getByRole("textbox", { name: "Antigravity Python 程序路径" })
      .fill(sdk);
    await settings.getByRole("button", { name: "检测运行时" }).click();
    await settings.getByText(/已找到 Antigravity SDK/).waitFor();
  }
  await settings.getByRole("button", { name: "关闭", exact: true }).click();
  await page.getByRole("button", { name: "发现论文", exact: true }).click();
  const discovery = page.getByRole("dialog", { name: "发现论文" });
  await discovery
    .getByRole("combobox", { name: "检索模型" })
    .getByRole("option", { name: "DSH · DeepSeek Harness" })
    .waitFor({ state: "attached" });
  await discovery.getByRole("button", { name: "关闭", exact: true }).click();
  await call("ai_remove_provider", { id: profile.id });
  assert.ok(
    !(await call("ai_providers", {})).some(
      (provider) => provider.id === profile.id,
    ),
  );
  await writeFile(
    ".build/qa/model-plugin-library-result.json",
    JSON.stringify(
      {
        registeredProviders: true,
      claudeMissingRuntimeHandled: true,
        dshRuntimeLoaded: true,
        dshSavedAndVisibleInDiscovery: true,
        syntheticCredentialRemoved: true,
        remoteConsentEnforced: true,
        antigravityRuntimeLoaded: !!sdk,
      },
      null,
      2,
    ),
  );
} finally {
  await page
    .getByRole("button", { name: "关闭窗口", exact: true })
    .click()
    .catch(() => {});
  await browser.close().catch(() => {});
}
