import { chromium } from "playwright-core";
import { readFile, writeFile, readdir, rename, mkdir } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
const session = JSON.parse(
  (await readFile(".build/zotero-review-session.json", "utf8")).replace(
    /^\uFEFF/,
    "",
  ),
);
assert.ok(session.library.includes("\\.build\\zotero-review\\"));
let browser;
for (let i = 0; i < 60; i++) {
  try {
    browser = await chromium.connectOverCDP("http://127.0.0.1:9451");
    break;
  } catch {
    await new Promise((r) => setTimeout(r, 200));
  }
}
assert.ok(browser);
const context = browser.contexts()[0],
  page = context.pages()[0];
page.setDefaultTimeout(20000);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const call = (command, args = {}) =>
  page.evaluate(
    ({ command, args }) => window.__TAURI_INTERNALS__.invoke(command, args),
    { command, args },
  );
const control = async (value) => {
  await writeFile(
    ".build/qa/zotero-fixture-control.new",
    JSON.stringify(value),
  );
  await rename(
    ".build/qa/zotero-fixture-control.new",
    ".build/qa/zotero-fixture-control.json",
  );
};
const aiRequests = async () =>
  JSON.parse(await readFile(".build/qa/zotero-ai-requests.json", "utf8"));
const nav = async () =>
  page.getByRole("button", { name: /我的 Zotero 文献/ }).click();
const refresh = async () => {
  await page
    .getByRole("button", { name: /^(刷新 Zotero|读取 Zotero 文献)$/ })
    .click();
  await page.waitForFunction(
    () =>
      !document.querySelector(".zotero-workspace .library-heading button")
        ?.disabled,
  );
};
const firstItem = () =>
  page.locator(".zotero-item").filter({ hasText: "Zotero 原位阅读样本" });
const selectFirst = async () => {
  await firstItem().click();
  await page.getByRole("complementary", { name: "Zotero 文献信息" }).waitFor();
};
const back = async () => page.getByTitle("返回文献库", { exact: true }).click();
const hash = async () =>
  createHash("sha256")
    .update(await readFile(".build/fixtures/Zotero-original-fixture.pdf"))
    .digest("hex");
const sourceHash = await hash();
await mkdir(".build/qa", { recursive: true });
try {
  await page.locator(".library").waitFor();
  assert.equal(
    (await call("bootstrap")).library.toLowerCase(),
    session.library.toLowerCase(),
    "CDP connected to a different test library",
  );
  await page.locator(".library").waitFor();
  await nav();
  await page
    .getByLabel("Zotero 连接状态", { exact: true })
    .getByText("Zotero 未连接", { exact: true })
    .waitFor();
  assert.equal((await call("zotero_cached")).items.length, 0);
  const seed = spawnSync(
    process.cwd() + "/.venv/Scripts/python.exe",
    ["tests/seed_ui.py", ".build/zotero-review-session.json"],
    { encoding: "utf8" },
  );
  assert.equal(seed.status, 0, seed.stderr);
  const originalFolders = await readdir(session.library + "/papers");
  await control({ mode: "disabled" });
  await refresh();
  await page
    .getByRole("alert")
    .filter({ hasText: "本地 API 未开启" })
    .waitFor();
  await control({});
  await refresh();
  await firstItem().waitFor();
  assert.equal(await page.locator(".zotero-item").count(), 2);
  assert.equal((await call("zotero_cached")).collections.length, 2);
  await page.locator(".zotero-collections summary").click();
  await page.getByTitle("研究方法 / 子集合", { exact: true }).click();
  assert.equal(await page.locator(".zotero-item").count(), 1);
  await page.getByTitle("研究方法", { exact: true }).click();
  assert.equal(await page.locator(".zotero-item").count(), 2);
  await nav();
  await page.getByRole("textbox", { name: "搜索 Zotero 缓存" }).fill("10.0000");
  assert.equal(await page.locator(".zotero-item").count(), 2);
  await page.getByRole("button", { name: "清除", exact: true }).click();
  await selectFirst();
  await page.getByRole("button", { name: "打开 PDF", exact: true }).click();
  await page.locator(".textLayer > span").first().waitFor();
  let papers = await call("list_papers");
  const linked = papers.find((p) => p.external);
  assert.ok(linked);
  assert.equal(linked.zotero, true);
  assert.deepEqual(await readdir(session.library + "/papers"), originalFolders);
  const opened = await call("open_paper", { id: linked.id });
  assert.ok(opened.document_token);
  assert.equal(opened.path, undefined);
  await call("close_document", { token: opened.document_token });
  await page.keyboard.press("Control+f");
  await page.getByRole("textbox", { name: "文内查找" }).fill("PDF");
  await page.waitForFunction(() =>
    /^1 \/ [1-9]/.test(
      document.querySelector('[aria-label="查找状态"]')?.textContent || "",
    ),
  );
  await page.getByRole("button", { name: "关闭文内查找" }).click();
  const provider = {
    id: "",
    name: "Zotero 联动协议样本（非真实模型）",
    endpoint: "http://127.0.0.1:9452/v1/chat/completions",
    model: "zotero-fixture",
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
  await page
    .locator(".textLayer > span")
    .first()
    .evaluate((span) => {
      const range = document.createRange();
      range.selectNodeContents(span);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
    });
  await page.locator(".pdf-container").dispatchEvent("mouseup");
  await page
    .getByRole("toolbar", { name: "文字选择操作" })
    .getByRole("button", { name: "翻译选段", exact: true })
    .click();
  const panel = page.getByRole("complementary", { name: "选段翻译与总结" });
  await panel
    .getByRole("combobox", { name: "选段处理模型" })
    .selectOption(providerId);
  assert.equal((await aiRequests()).length, 0);
  await panel.getByRole("button", { name: "翻译选段", exact: true }).click();
  await panel.locator(".translation-block").waitFor();
  assert.equal((await aiRequests()).length, 1);
  const record = (await call("ai_history", { paperId: linked.id }))[0];
  assert.equal(record.paper_id, linked.id);
  const source = record.sources[0];
  await call("save_annotation", {
    annotation: {
      id: "",
      paper_id: linked.id,
      page: source.page,
      quads: source.quads,
      quote: source.quote,
      body: "Zotero 集成验证笔记",
      color: "yellow",
      revision: 0,
      created: 0,
      updated: 0,
      deleted: false,
    },
  });
  await panel.getByRole("button", { name: "修订", exact: true }).click();
  const editor = panel.getByLabel("本地修订 1", { exact: true });
  await editor.fill("尚未保存的本地修订，取消时必须保留。");
  await page
    .getByRole("button", { name: "关闭译文与总结", exact: true })
    .click();
  let confirmation = page.getByRole("dialog", {
    name: "放弃未保存的更改？",
    exact: true,
  });
  await confirmation.waitFor();
  assert.equal(
    await confirmation
      .getByRole("button", { name: "取消", exact: true })
      .evaluate((el) => el === document.activeElement),
    true,
  );
  await confirmation.press("Escape");
  assert.match(await editor.inputValue(), /必须保留/);
  await back();
  await confirmation.getByRole("button", { name: "取消", exact: true }).click();
  assert.equal(await page.locator(".reader-shell").count(), 1);
  await panel.getByRole("tab", { name: "总结", exact: true }).click();
  await confirmation.getByRole("button", { name: "取消", exact: true }).click();
  assert.match(await editor.inputValue(), /必须保留/);
  await panel.getByRole("button", { name: "取消", exact: true }).click();
  await confirmation
    .getByRole("button", { name: "放弃更改", exact: true })
    .click();
  await panel.locator(".translation-block").waitFor();
  assert.equal((await aiRequests()).length, 1);
  await page.getByRole("button", { name: "关闭译文与总结" }).click();
  await back();
  await control({ revision: 2 });
  await refresh();
  await page
    .locator(".zotero-item")
    .filter({ hasText: "元数据已更新" })
    .waitFor();
  const updated = (await call("list_papers")).find((p) => p.id === linked.id);
  assert.match(updated.title, /元数据已更新/);
  assert.equal((await call("ai_history", { paperId: linked.id })).length, 1);
  assert.equal((await call("get_annotations", { id: linked.id })).length, 1);
  await page.screenshot({
    path: ".build/qa/zotero-library.png",
    animations: "disabled",
  });
  await page
    .locator(".zotero-item")
    .filter({ hasText: "相同 PDF 的另一个关联条目" })
    .dblclick();
  await page.locator(".textLayer > span").first().waitFor();
  const duplicate = (await call("zotero_cached")).items.find(
    (i) => i.key === "PAPER002",
  ).attachments[0];
  assert.equal(duplicate.paper_id, linked.id);
  assert.deepEqual(await readdir(session.library + "/papers"), originalFolders);
  await writeFile(
    ".build/qa/zotero-ai-control.json",
    JSON.stringify({ status: 503 }),
  );
  const cached = await call("ai_run", {
    request: {
      id: crypto.randomUUID(),
      paper_id: linked.id,
      provider_id: providerId,
      kind: "translate",
      sources: record.sources,
      expected_endpoint: provider.endpoint,
      expected_model: provider.model,
      allow_remote: false,
      force: false,
    },
  });
  assert.equal(cached.cached, true);
  assert.equal((await aiRequests()).length, 1);
  await back();
  await selectFirst();
  await page.getByRole("button", { name: "解除关联", exact: true }).click();
  confirmation = page.getByRole("dialog", {
    name: "解除 Zotero 关联？",
    exact: true,
  });
  await confirmation.getByRole("button", { name: "取消", exact: true }).click();
  assert.equal(
    (await call("zotero_cached")).items.find((i) => i.key === "PAPER001")
      .attachments[0].detached,
    false,
  );
  await page.getByRole("button", { name: "解除关联", exact: true }).click();
  await confirmation
    .getByRole("button", { name: "解除关联", exact: true })
    .click();
  await page
    .getByRole("button", { name: "重新关联并打开", exact: true })
    .waitFor();
  assert.equal((await call("ai_history", { paperId: linked.id })).length, 1);
  assert.equal(await hash(), sourceHash);
  await page
    .locator(".zotero-item")
    .filter({ hasText: "相同 PDF 的另一个关联条目" })
    .click();
  await page.getByRole("button", { name: "创建独立副本", exact: true }).click();
  await page
    .getByRole("status")
    .filter({ hasText: "独立副本已保存" })
    .waitFor();
  assert.equal(
    (await readdir(session.library + "/papers")).length,
    originalFolders.length + 1,
  );
  assert.equal(
    (await call("list_papers")).find((p) => p.id === linked.id).external,
    false,
  );
  await control({ server: "fixture-B" });
  await refresh();
  await page
    .locator(".zotero-item")
    .filter({ hasText: "另一个数据库中的同名键" })
    .waitFor();
  const other = await call("zotero_cached");
  assert.equal(other.server_id, "fixture-B");
  assert.equal(
    other.items.find((i) => i.key === "PAPER001").attachments[0].paper_id,
    null,
  );
  await control({ revision: 3, deleted: true });
  await refresh();
  await page
    .locator(".zotero-item")
    .filter({ hasText: "来源已移除" })
    .waitFor();
  assert.equal((await call("ai_history", { paperId: linked.id })).length, 1);
  await control({ mode: "offline" });
  await context.setOffline(true);
  await page.reload();
  await page.locator(".library").waitFor();
  await nav();
  await page
    .locator(".zotero-item")
    .filter({ hasText: "相同 PDF 的另一个关联条目" })
    .dblclick();
  await page.locator(".textLayer > span").first().waitFor();
  assert.equal((await call("ai_history", { paperId: linked.id })).length, 1);
  await page.getByRole("button", { name: "译文与总结", exact: true }).click();
  await page.locator(".translation-block").waitFor();
  assert.equal((await aiRequests()).length, 1);
  await page.screenshot({
    path: ".build/qa/zotero-offline-reading.png",
    animations: "disabled",
  });
  await page.getByRole("button", { name: "关闭译文与总结" }).click();
  await back();
  await page.getByRole("button", { name: "所有文献", exact: false }).click();
  await page.locator(".paper-row").filter({ hasText: "演示样本" }).dblclick();
  await page.locator(".textLayer > span").first().waitFor();
  await back();
  await context.setOffline(false);
  // Delete only the owned managed copy after explicit conversion. The source remains unchanged.
  const paper = (await call("list_papers")).find((p) => p.id === linked.id);
  await call("update_paper", { paper: { ...paper, deleted: true } });
  await call("purge_papers", { ids: [paper.id] });
  assert.equal(await hash(), sourceHash);
  const requests = JSON.parse(
    await readFile(".build/qa/zotero-fixture-requests.json", "utf8"),
  );
  assert.ok(requests.every((r) => r.method === "GET"));
  assert.deepEqual(errors, []);
  await writeFile(
    ".build/qa/zotero-interaction-result.json",
    JSON.stringify(
      {
        passed: true,
        realZoteroTested: false,
        realModelTested: false,
        sourceHashUnchanged: true,
        aiRequests: (await aiRequests()).length,
        checks: [
          "unavailable API does not block startup",
          "403 instructions",
          "personal library and nested collections",
          "cached DOI search",
          "opaque PDF handle with no absolute path",
          "in-place PDF reading",
          "original reader search works",
          "explicit translation request",
          "translation reused across attachment aliases",
          "metadata refresh preserves annotations and AI cache",
          "unlink preserves source and cache",
          "explicit independent copy only",
          "database switch partitions identical item keys",
          "removed source is labelled",
          "offline startup and cached reading/translation",
          "independent Scholar library remains readable",
          "purge never deletes Zotero original",
          "GET-only requests",
          "Escape and cancel preserve AI revisions and reader",
          "cancelled unlink keeps association",
        ],
        errors,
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
  console.log("ZOTERO INTERACTION PASS");
} catch (error) {
  await page
    .screenshot({ path: ".build/qa/zotero-failure.png" })
    .catch(() => {});
  throw error;
} finally {
  await browser.close().catch(() => {});
}
