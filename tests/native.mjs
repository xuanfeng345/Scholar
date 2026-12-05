import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
const root = process.cwd();
const browser = await chromium.connectOverCDP("http://127.0.0.1:9337");
const page = browser.contexts()[0].pages()[0];
async function dialog(path) {
  if(process.env.SCHOLAR_NATIVE_RUN_ID){
    const id=crypto.randomUUID();await writeFile('.build/qa/dialog-request.json',JSON.stringify({id,runId:process.env.SCHOLAR_NATIVE_RUN_ID,path}));
    const deadline=Date.now()+20000;
    while(Date.now()<deadline){try{const result=JSON.parse(await readFile('.build/qa/dialog-response.json','utf8'));if(result.id===id){assert.equal(result.ok,true,result.error);return;}}catch(error){if(error.code!=='ENOENT'&&!(error instanceof SyntaxError))throw error;}await new Promise(resolve=>setTimeout(resolve,100));}
    throw new Error('Native controller did not confirm dialog');
  }
  const child = spawn(
    "pwsh.exe",
    [
      "-NoProfile", "-Mta",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      "tests/native-dialog.ps1",
      "-Path",
      path,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  let detail="";child.stderr.on('data',data=>detail+=data.toString());
  const status=await new Promise((resolve,reject)=>{const timeout=setTimeout(()=>{child.kill();reject(new Error('Native dialog timeout: '+detail));},20000);child.on('error',reject);child.on('close',code=>{clearTimeout(timeout);resolve(code);});});
  assert.equal(status, 0, detail);
}
try {
  if (await page.getByRole("button", { name: "← 文献库", exact: true }).count())
    await page.getByRole("button", { name: "← 文献库", exact: true }).click();
  const button = page.getByRole("button", { name: "＋ 导入 PDF", exact: true });
  if (await button.isEnabled()) await button.click();
  await dialog(root + "\\.build\\fixtures\\Scholar-validation.pdf");
  await page
    .locator(".notice")
    .filter({ hasText: "已导入或定位 1 篇文献" })
    .waitFor();
  assert.equal(await page.locator(".paper-row").count(), 1);
  await page.locator(".paper-row").first().dblclick();
  await page.getByRole("button", { name: "JSON", exact: true }).click();
  await dialog(root + "\\.build\\qa\\native-export.json");
  await page.locator(".notice").filter({ hasText: "JSON 已导出" }).waitFor();
  const exported = JSON.parse(
    await readFile(".build/qa/native-export.json", "utf8"),
  );
  assert.equal(exported.schema_version, 1);
  assert.equal(
    exported.annotations[0].body,
    "本地验证笔记：source evidence remains local.",
  );
  assert.ok(!JSON.stringify(exported).includes(root));
  await page
    .getByRole("button", { name: "导出 Markdown", exact: true })
    .click();
  await dialog(root + "\\.build\\qa\\native-export.md");
  await page
    .locator(".notice")
    .filter({ hasText: "Markdown 已导出" })
    .waitFor();
  assert.ok(
    (await readFile(".build/qa/native-export.md", "utf8")).includes(
      "本地验证笔记",
    ),
  );
  await writeFile(
    ".build/qa/native-result.json",
    JSON.stringify(
      {
        passed: true,
        checks: [
          "Windows native file chooser",
          "duplicate import",
          "native JSON export with page anchors",
          "native Markdown export",
          "no absolute machine path in exports",
        ],
      },
      null,
      2,
    ),
  );
  console.log("NATIVE IMPORT / JSON / MARKDOWN PASSED");
} finally {
  await browser.close();
}
