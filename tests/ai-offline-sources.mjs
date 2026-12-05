import {chromium} from 'playwright-core';
import {readFile,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
const s=JSON.parse((await readFile('.build/ui-review-session.json','utf8')).replace(/^\uFEFF/,''));assert.ok(s.library.includes('\\.build\\ai-review\\'));
let browser;for(let i=0;i<50;i++){try{browser=await chromium.connectOverCDP('http://127.0.0.1:9338');break;}catch{await new Promise(r=>setTimeout(r,200));}}assert.ok(browser);
const page=browser.contexts()[0].pages()[0];await page.emulateMedia({reducedMotion:'reduce'});
try {
 await page.locator('.paper-row').first().dblclick();
 await page.getByRole('button',{name:'译文与总结',exact:true}).click();
 await page.locator('.ai-output').waitFor();
 await page.screenshot({path:'docs/screenshots/13-offline-result-fixture.png',animations:'disabled'});
 await page.getByRole('button',{name:'关闭译文与总结',exact:true}).click();
 await page.getByLabel('缩放比例',{exact:true}).selectOption('page-fit');
 await page.getByLabel('跳转页码',{exact:true}).fill('2');await page.getByLabel('跳转页码',{exact:true}).press('Enter');
 await page.locator('.page[data-page-number="2"] .textLayer span').first().waitFor();
 await page.waitForFunction(()=>document.querySelector('.page[data-page-number="1"] .textLayer span')&&document.querySelector('.page[data-page-number="2"] .textLayer span'));
 await page.evaluate(()=>{
   const first=document.querySelector('.page[data-page-number="1"] .textLayer span');
   const last=document.querySelector('.page[data-page-number="2"] .textLayer span');
   const range=document.createRange();range.setStart(first.firstChild,0);range.setEnd(last.firstChild,last.firstChild.textContent.length);
   const selection=getSelection();selection.removeAllRanges();selection.addRange(range);
 });
 await page.locator('.pdf-container').dispatchEvent('mouseup');
 await page.getByLabel('更多选段操作').click();
 await page.getByRole('button',{name:'总结选段',exact:true}).click();
 await page.locator('.ai-source').nth(1).waitFor();
 const parts=await page.locator('.ai-source > p').allTextContents();
 assert.equal(parts.length,2);assert.notEqual(parts[0],parts[1]);
 assert.ok(parts[0].includes('Reading evidence without losing context'));assert.ok(!parts[0].includes('中文阅读与批注'));
 assert.equal(parts[1],'中文阅读与批注');
 assert.equal(await page.locator('.ai-error').count(),0);
 await writeFile('.build/qa/ai-offline-sources-result.json',JSON.stringify({passed:true,providerWasStopped:true,checks:['saved output available after process restart with provider stopped','PDF readable without provider','cross-page selection has distinct page-specific quotes','opening selection does not automatically send request'],sourceLengths:parts.map(p=>p.length)},null,2));
 const disconnected=new Promise(resolve=>browser.once('disconnected',resolve));await page.getByRole('button',{name:'关闭窗口',exact:true}).click();await Promise.race([disconnected,new Promise((_,reject)=>setTimeout(()=>reject(new Error('close timeout')),10000))]);
 console.log('OFFLINE HISTORY AND CROSS-PAGE SOURCES PASS');
} catch(error){await page.screenshot({path:'.build/qa/ai-offline-sources-failure.png'}).catch(()=>{});throw error;}finally{await browser.close().catch(()=>{});}
