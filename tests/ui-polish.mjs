// Runs only against the isolated .build/frame-review portable test window.
import { chromium } from 'playwright-core';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
const session = JSON.parse((await readFile('.build/ui-review-session.json','utf8')).replace(/^\uFEFF/,''));
assert.ok(session.library.includes('\\.build\\frame-review\\'));
let browser;
for(let i=0;i<40;i++) {
  try { browser=await chromium.connectOverCDP(`http://127.0.0.1:${session.port}`); break; }
  catch { await new Promise(r=>setTimeout(r,200)); }
}
assert.ok(browser);
const page=browser.contexts()[0].pages()[0];
const errors=[];page.on('pageerror',e=>errors.push(e.message));
await page.emulateMedia({reducedMotion:'reduce'});
await mkdir('docs/screenshots',{recursive:true});
const call=(command,args={})=>page.evaluate(({command,args})=>window.__TAURI_INTERNALS__.invoke(command,args),{command,args});
const shot=name=>page.screenshot({path:`docs/screenshots/${name}.png`,animations:'disabled'});
try {
  await page.locator('.library').waitFor();
  const previous = await call('list_papers');
  for (const paper of previous) {
    assert.equal(paper.id, 'ui-sample');
    await call('update_paper', {paper:{...paper,deleted:true}});
  }
  if (previous.length) await call('purge_papers',{ids:previous.map(p=>p.id)});
  await page.reload();await page.locator('.library').waitFor();
  const metrics=await page.evaluate(()=>({width:innerWidth,height:innerHeight,dpr:devicePixelRatio}));
  await page.getByRole('button',{name:'设置',exact:true}).click();
  await page.locator('.settings-modal select').selectOption('light');
  await page.locator('.settings-modal').getByRole('button',{name:'关闭',exact:true}).click();
  await shot('06-frame-empty-light');
  const seed=spawnSync(process.cwd()+'/.venv/Scripts/python.exe',['tests/seed_ui.py'],{encoding:'utf8'});
  assert.equal(seed.status,0,seed.stderr);
  await page.reload();await page.locator('.paper-row').first().waitFor();
  await shot('07-frame-library-light');
  // Native maximize/restore via the actual chrome controls.
  await page.getByRole('button',{name:'最大化窗口',exact:true}).click();
  await page.getByRole('button',{name:'还原窗口',exact:true}).waitFor();
  await page.getByRole('button',{name:'还原窗口',exact:true}).click();
  await page.getByRole('button',{name:'最大化窗口',exact:true}).waitFor();
  await page.locator('.paper-row').first().dblclick();
  await page.waitForFunction(()=>{
    const canvas=document.querySelector('.page .canvasWrapper canvas');if(!canvas?.width)return false;
    const pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,Math.max(1,Math.floor(canvas.height/3))).data;
    for(let i=0;i<pixels.length;i+=16)if(pixels[i+3]>0&&pixels[i]+pixels[i+1]+pixels[i+2]<500)return true;return false;
  },{timeout:20000});
  await shot('08-frame-reader-light');
  await page.getByRole('button',{name:'← 文献库',exact:true}).click();
  await page.locator('.paper-row').first().click();
  await page.getByRole('button',{name:'移入回收站',exact:true}).click();
  await page.getByRole('button',{name:/回收站\s*1/}).click();
  if (await page.getByRole('button',{name:'关闭文献信息'}).count()) await page.getByRole('button',{name:'关闭文献信息'}).click();
  await page.locator('.trash-actions').getByRole('button',{name:'恢复',exact:true}).click();
  await page.getByRole('heading',{name:'回收站为空',exact:true}).waitFor();
  const papers=await call('list_papers');assert.equal(papers.length,1);assert.equal(papers[0].deleted,false);
  await call('update_paper',{paper:{...papers[0],deleted:true}});await page.reload();
  await page.getByRole('button',{name:/回收站\s*1/}).click();
  await page.locator('.trash-actions').waitFor();
  await page.getByRole('button',{name:'清空回收站',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'清空回收站？',exact:true});await dialog.waitFor();
  assert.equal(await page.evaluate(()=>document.activeElement?.textContent),'取消');
  await shot('09-trash-confirm-light');
  await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});
  assert.equal((await call('list_papers')).length,1);
  await page.locator('.trash-actions').getByRole('button',{name:'永久删除',exact:true}).click();
  await page.getByRole('dialog').getByRole('button',{name:'取消',exact:true}).click();
  await page.getByRole('button',{name:'切换为深色主题',exact:true}).click();
  await shot('10-trash-dark');
  await page.getByRole('button',{name:'清空回收站',exact:true}).click();
  await page.getByRole('dialog').getByRole('button',{name:'清空回收站',exact:true}).click();
  await page.getByRole('heading',{name:'回收站为空',exact:true}).waitFor();
  assert.deepEqual(await call('list_papers'),[]);
  const source=await readFile('.build/fixtures/Scholar-ui-sample.pdf');assert.ok(source.length>5);
  assert.deepEqual(errors,[]);
  await writeFile('.build/qa/ui-polish-result.json',JSON.stringify({passed:true,metrics,checks:['native maximize/restore','PDF visible with inset frame','restore from trash','Escape cancels deletion','cancel selected deletion','default focus on cancel','clear trash via confirmation','source retained','light and dark'],errors},null,2));
  // This is our isolated test window, never the user's library.
  const disconnected=new Promise(resolve=>browser.once('disconnected',resolve));
  await page.getByRole('button',{name:'关闭窗口',exact:true}).click();
  await Promise.race([disconnected,new Promise((_,reject)=>setTimeout(()=>reject(new Error('close timeout')),10000))]);
  console.log('UI POLISH PASS',metrics);
} catch(error) {
  await page.screenshot({path:'.build/qa/ui-polish-failure.png'}).catch(()=>{});throw error;
} finally { await browser.close().catch(()=>{}); }
