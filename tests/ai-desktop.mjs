import {chromium} from 'playwright-core';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
const session=JSON.parse((await readFile('.build/ui-review-session.json','utf8')).replace(/^\uFEFF/,''));
assert.ok(session.library.includes('\\.build\\ai-review\\'));
let browser;
for(let i=0;i<50;i++){try{browser=await chromium.connectOverCDP('http://127.0.0.1:9338');break;}catch{await new Promise(r=>setTimeout(r,200));}}
assert.ok(browser);const page=browser.contexts()[0].pages()[0];
await page.emulateMedia({reducedMotion:'reduce'});await mkdir('docs/screenshots',{recursive:true});
const errors=[];page.on('pageerror',e=>errors.push(e.message));
const call=(command,args={})=>page.evaluate(({command,args})=>window.__TAURI_INTERNALS__.invoke(command,args),{command,args});
const control=value=>writeFile('.build/qa/ai-fixture-control.json',JSON.stringify(value));
const requests=async()=>JSON.parse(await readFile('.build/qa/ai-fixture-requests.json','utf8'));
const selectText=async(kind)=>{
  await page.locator('.textLayer span').first().waitFor();
  await page.locator('.textLayer span').first().evaluate(span=>{const range=document.createRange();range.selectNodeContents(span);const sel=getSelection();sel.removeAllRanges();sel.addRange(range);});
  await page.locator('.pdf-container').dispatchEvent('mouseup');
  if (kind !== 'translate') await page.getByLabel('更多选段操作').click();
  await page.getByRole('button',{name:kind==='translate'?'翻译选段':'总结选段',exact:true}).click();
  await page.locator('.ai-sources').waitFor();
};
const send=async(kind)=>{
  await page.getByRole('button',{name:kind==='translate'?'在本机翻译':'在本机总结',exact:true}).click();
};
const settings=async()=>{
  await page.getByRole('button',{name:'设置',exact:true}).click();
  return page.locator('.settings-modal');
};
try {
 await page.locator('.library').waitFor();
 const modal=await settings();
 await modal.locator('select').first().selectOption('light');
 await modal.getByLabel('模型显示名称',{exact:true}).fill('协议测试服务（非真实模型）');
 await modal.getByLabel('模型 API 地址',{exact:true}).fill('http://127.0.0.1:9340/v1/chat/completions');
 await modal.getByLabel('模型标识',{exact:true}).fill('fixture-model');
 await modal.getByLabel('模型 API 密钥',{exact:true}).fill('scholar-fixture-key-not-real');
 await modal.getByRole('button',{name:'保存模型配置',exact:true}).click();
 await modal.getByText('模型配置已保存。保存设置不会发送论文或测试请求。',{exact:true}).waitFor();
 assert.equal((await requests()).length,0);
 const providers=await call('ai_providers');assert.equal(providers.length,1);assert.equal(providers[0].has_credential,true);assert.ok(!JSON.stringify(providers).includes('scholar-fixture-key-not-real'));
 await modal.getByRole('button',{name:'关闭',exact:true}).click();
 const seed=spawnSync(process.cwd()+'/.venv/Scripts/python.exe',['tests/seed_ui.py'],{encoding:'utf8'});assert.equal(seed.status,0,seed.stderr);
 await page.reload();await page.locator('.paper-row').first().dblclick();
 await page.waitForFunction(()=>!!document.querySelector('.textLayer span'));
 await selectText('translate');assert.equal((await requests()).length,0);
 await send('translate');await page.locator('.translation-block').waitFor();
 const translation=await call('ai_history',{paperId:'ui-sample'});assert.equal(translation.length,1);assert.equal(translation[0].sources.length,1);
 assert.ok(translation[0].sources[0].id.length>0);assert.equal((await requests()).length,1);
 await page.screenshot({path:'docs/screenshots/11-selection-translation-fixture.png',animations:'disabled'});
 await page.getByRole('button',{name:'修订文字（仅保存在本地）',exact:true}).click();
 await page.getByLabel('本地修订 1',{exact:true}).fill('本地修订：阅读时保留证据及其上下文。');
 await page.getByRole('button',{name:'关闭窗口',exact:true}).click();
 await page.getByRole('alert').filter({hasText:'当前内容尚未保存'}).waitFor();
 assert.equal(await page.getByLabel('本地修订 1',{exact:true}).inputValue(),'本地修订：阅读时保留证据及其上下文。');
 await page.locator('.notice.error').getByRole('button',{name:'关闭',exact:true}).click();
 await page.getByRole('button',{name:'保存本地修订',exact:true}).click();
 await page.getByText('本地修订已保存，模型原始结果仍保留。没有发送请求。',{exact:true}).waitFor();
 assert.equal((await requests()).length,1);
 const edited=(await call('ai_history',{paperId:'ui-sample'}))[0];assert.ok(edited.edited_output);assert.notEqual(edited.output.blocks[0].translation,edited.edited_output.blocks[0].translation);
 await page.getByRole('button',{name:'关闭译文与总结',exact:true}).click();
 await selectText('translate');await send('translate');await page.getByText('已读取本地缓存，本次没有发送请求。',{exact:true}).waitFor();assert.equal((await requests()).length,1);
 await selectText('summarize');await send('summarize');await page.locator('.summary-points').waitFor();
 await page.locator('.evidence-quote').first().click();await page.locator('.evidence-mark').first().waitFor();
 await page.screenshot({path:'docs/screenshots/12-selection-summary-fixture.png',animations:'disabled'});
 // Fabricated evidence is refused rather than displayed or cached.
 await control({bad_evidence:true});await page.getByRole('button',{name:'重新生成（本机）',exact:true}).click();
 await page.getByRole('alert').filter({hasText:'总结引文无法匹配'}).waitFor();
 assert.equal((await call('ai_history',{paperId:'ui-sample'})).length,2);
 // A delayed response can be cancelled and must not create another record.
 await control({delay:1.5});await selectText('translate');
 const before=(await requests()).length;
 // Existing selection is cached, so explicitly force a network request.
 await send('translate');await page.locator('.translation-block').waitFor();
 await page.getByRole('button',{name:'重新生成（本机）',exact:true}).click();
 for(let i=0;i<30&&(await requests()).length===before;i++)await new Promise(r=>setTimeout(r,50));
 await page.getByRole('button',{name:'取消请求',exact:true}).click();await new Promise(r=>setTimeout(r,1700));
 assert.equal((await call('ai_history',{paperId:'ui-sample'})).length,2);
 await control({wrong_id:true});await page.getByRole('button',{name:'在本机翻译',exact:true}).click();
 // Cache can still be read; force a request to test invalid IDs.
 await page.locator('.translation-block').waitFor();await page.getByRole('button',{name:'重新生成（本机）',exact:true}).click();
 await page.getByRole('alert').filter({hasText:'未知段落编号'}).waitFor();
 await control({changed_number:true});await page.getByRole('button',{name:'重试',exact:true}).click();await page.locator('.ai-warnings').waitFor();
 // History survives a full WebView reload and does not call the provider.
 const count=(await requests()).length;await page.reload();await page.locator('.paper-row').first().dblclick();await page.getByRole('button',{name:'译文与总结',exact:true}).click();
 await page.locator('.ai-output').waitFor();assert.equal((await requests()).length,count);
 assert.ok((await page.locator('.ai-panel').innerText()).includes('数字或百分号'));
 const captured=await requests();for(const item of captured){assert.equal(item.path,'/v1/chat/completions');for(const b of item.selected.blocks){assert.deepEqual(Object.keys(b).sort(),['id','quote']);}}
 assert.deepEqual(errors,[]);
 await writeFile('.build/qa/ai-desktop-result.json',JSON.stringify({passed:true,realModelTested:false,checks:['settings do not send requests','credential never returned','selection confirmation','translation source anchors','local revision preserves original','unsaved AI revision blocks window close','cache hit without request','summary evidence navigation','fabricated evidence rejected','cancel drops late result','wrong block ID rejected','numeric warning','reload history without network','selected text only'],requests:captured.length,errors},null,2));
 const disconnected=new Promise(resolve=>browser.once('disconnected',resolve));await page.getByRole('button',{name:'关闭窗口',exact:true}).click();await Promise.race([disconnected,new Promise((_,reject)=>setTimeout(()=>reject(new Error('close timeout')),10000))]);
 console.log('AI DESKTOP PROTOCOL PASS; real model quality is not evaluated.');
}catch(error){await page.screenshot({path:'.build/qa/ai-desktop-failure.png'}).catch(()=>{});throw error;}finally{await browser.close().catch(()=>{});}
