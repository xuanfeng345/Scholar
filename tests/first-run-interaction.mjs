import { chromium } from "playwright-core";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import assert from "node:assert/strict";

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
let restarted;
page.setDefaultTimeout(15000);
const errors = [];
page.on("pageerror", error => errors.push(error.message));
const firstRun = page.locator(".first-run");
const button = (name) => firstRun.getByRole("button", { name, exact: true });
const next = () => button("继续").click();
const call = (command) => page.evaluate(command => window.__TAURI_INTERNALS__.invoke(command, {}), command);
const waitTheme = theme => page.waitForFunction(expected => document.documentElement.dataset.theme === expected, theme);
await mkdir(".build/qa", { recursive: true });
try {
  await firstRun.getByRole("heading", { name: "欢迎使用 Scholar", exact: true }).waitFor();
  assert.equal((await firstRun.locator(".setup-window-name").textContent()).trim(), "Scholar");
  assert.equal(await firstRun.locator(".setup-window-name img, .setup-window-name svg").count(), 0);
  assert.equal((await call("bootstrap")).needs_setup, true);
  const art = firstRun.locator(".setup-hero");
  await art.evaluate(async element => {
    const source = getComputedStyle(element).maskImage.match(/url\("?([^"\)]+)"?\)/)?.[1];
    if (!source?.includes("welcome-wave-field")) throw new Error("缺少插图遮罩资源");
    const image = new Image();
    image.src = source;
    await image.decode();
    if (image.naturalWidth !== 1440) {
      throw new Error("首启干涉波场插图未正确加载");
    }
  });
  await page.screenshot({ path: ".build/qa/first-run-welcome.png", animations: "disabled" });
  const display = await browser.contexts()[0].newCDPSession(page);
  await display.send("Emulation.setDeviceMetricsOverride", { width: 650, height: 610, deviceScaleFactor: 1, mobile: false });
  await page.waitForFunction(() => window.innerWidth === 650);
  assert.ok(await firstRun.locator(".setup-layout").evaluate(element => element.scrollWidth <= element.clientWidth));
  assert.ok((await button("开始设置").boundingBox())?.y < 610);
  assert.equal(await art.evaluate(element => getComputedStyle(element).maskSize), "contain");
  await page.screenshot({ path: ".build/qa/first-run-compact.png", animations: "disabled" });
  await display.send("Emulation.clearDeviceMetricsOverride");
  await display.detach();
  await button("开始设置").click();
  await button("深色").click();
  await waitTheme("dark");
  await page.screenshot({ path: ".build/qa/first-run-appearance.png", animations: "disabled" });
  await button("继续").evaluate((control) => {
    const style = getComputedStyle(control);
    const expected = style.getPropertyValue("--setup-accent").trim();
    const probe = document.createElement("span");
    probe.style.color = expected;
    control.append(probe);
    const accent = getComputedStyle(probe).color;
    probe.remove();
    if (style.backgroundColor !== accent) throw new Error("深色向导主按钮未使用统一强调色");
  });
  await button("欢迎").click();
  await art.waitFor();
  await page.screenshot({ path: ".build/qa/first-run-welcome-dark.png", animations: "disabled" });
  await button("开始设置").click();
  await next();
  assert.equal(await firstRun.locator(".setup-box code").textContent(), session.library);
  await next();
  await button("检测 Zotero").click();
  await firstRun.locator(".setup-box [role=status]").waitFor();
  await button("稍后连接").click();
  await firstRun.getByRole("heading", { name: "用模型发现论文" }).waitFor();
  await firstRun.getByRole("button", { name: "自定义服务", exact: true }).waitFor();
  await page.screenshot({ path: ".build/qa/first-run-model.png", animations: "disabled" });
  await button("自定义服务").click();
  await firstRun.getByRole("textbox", { name: "模型标识" }).fill("local-search");
  await firstRun.getByRole("textbox", { name: "模型显示名称" }).fill("首启测试模型");
  await firstRun.getByRole("textbox", { name: "模型 API 地址" }).fill("http://127.0.0.1:9012/v1");
  await button("保存配置").click();
  await firstRun.getByRole("combobox", { name: "已保存的配置" }).waitFor();
  await next();
  await button("Measurements were repeated three times.").click();
  assert.equal(await button("测量重复进行了三次。").getAttribute("aria-pressed"), "true");
  await page.screenshot({ path: ".build/qa/first-run-reader.png", animations: "disabled" });
  await button("去发现论文").click();
  const discovery = page.getByRole("dialog", { name: "发现论文" });
  await discovery.getByRole("combobox", { name: "检索模型" }).getByRole("option", { name: "首启测试模型" }).waitFor({ state: "attached" });
  await discovery.getByRole("button", { name: "关闭", exact: true }).click();
  assert.equal((await call("bootstrap")).needs_setup, false);
  await page.reload();
  await page.locator(".library").waitFor();
  await waitTheme("dark");
  assert.equal(await firstRun.count(), 0);
  assert.equal((await page.locator(".brand").textContent()).trim(), "Scholar");
  assert.equal(await page.locator(".brand img, .brand svg").count(), 0);
  await page.screenshot({ path: ".build/qa/workstation-brand.png", animations: "disabled" });
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("tab", { name: "常规" }).click();
  await page.getByRole("heading", { name: /软件更新/ }).waitFor();
  await page.getByRole("button", { name: "重新打开首次设置", exact: true }).click();
  await firstRun.waitFor();
  await button("跳过配置").click();
  await page.locator(".library").waitFor();
  assert.deepEqual(errors, []);
  const disconnected = new Promise(resolve => browser.once("disconnected", resolve));
  await page.getByRole("button", { name: "关闭窗口", exact: true }).click();
  await Promise.race([disconnected, new Promise((_, reject) => setTimeout(() => reject(new Error("首启测试进程未关闭")), 8000))]);
  const folder = dirname(session.library);
  const child = spawn(join(folder, "Scholar.exe"), ["--portable"], {
    cwd: folder, windowsHide: true, detached: true, stdio: "ignore",
    env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${session.port}` },
  });
  child.unref();
  for (let i = 0; i < 50 && !restarted; i++) {
    try {
      restarted = await chromium.connectOverCDP(`http://127.0.0.1:${session.port}`);
    } catch {
      await new Promise(resolve => setTimeout(resolve, 200));
    }
  }
  assert.ok(restarted);
  const second = restarted.contexts()[0].pages()[0];
  await second.locator(".library").waitFor();
  assert.equal(await second.locator(".first-run").count(), 0);
  assert.equal(await second.locator("html").getAttribute("data-theme"), "dark");
  await writeFile(".build/qa/first-run-result.json", JSON.stringify({
    freshLaunch: true, welcomeArtDecoded: true, compactViewport: true, themePreviewAndPersistence: true, libraryPath: true, zoteroProbe: true,
    modelSavedAndVisibleInDiscovery: true, linkedReadingDemo: true, skipAndReopen: true, realProcessRestart: true,
  }, null, 2));
} finally {
  await restarted?.contexts()[0].pages()[0].getByRole("button", { name: "关闭窗口", exact: true }).click({ timeout: 1500 }).catch(() => {});
  await restarted?.close().catch(() => {});
  await page.getByRole("button", { name: "关闭窗口", exact: true }).click({ timeout: 1500 }).catch(() => {});
  await browser.close().catch(() => {});
}
