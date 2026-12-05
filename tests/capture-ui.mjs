import {chromium} from 'playwright-core';
import {mkdir,writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
let browser;
for(let attempt=0;attempt<40;attempt++){try{browser=await chromium.connectOverCDP('http://127.0.0.1:9338');break;}catch{await new Promise(resolve=>setTimeout(resolve,200));}}
if(!browser)throw new Error('UI review window did not expose the local test endpoint');
const page=browser.contexts()[0].pages()[0];
await page.setViewportSize({width:1440,height:900});await page.emulateMedia({reducedMotion:'reduce'});
const out='docs/screenshots';await mkdir(out,{recursive:true});const errors=[];page.on('pageerror',error=>errors.push(error.message));
async function readable(){await page.waitForFunction(()=>{const number=document.querySelector('.page-input')?.value??'1';const canvas=document.querySelector(`.page[data-page-number="${number}"] .canvasWrapper canvas`);if(!canvas||!canvas.width)return false;const g=canvas.getContext('2d');if(!g)return false;const data=g.getImageData(0,0,canvas.width,Math.max(1,Math.floor(canvas.height/3))).data;for(let i=0;i<data.length;i+=16)if(data[i+3]>0&&data[i]+data[i+1]+data[i+2]<500)return true;return false;},{timeout:20000});}
try{
 await page.getByRole('button',{name:'设置',exact:true}).click();await page.locator('.settings-modal select').selectOption('light');await page.locator('.settings-modal').getByRole('button',{name:'关闭',exact:true}).click();
 await page.screenshot({path:`${out}/01-empty-light.png`,animations:'disabled'});
 const seed=spawnSync(process.cwd()+'/.venv/Scripts/python.exe',['tests/seed_ui.py'],{encoding:'utf8'});assert.equal(seed.status,0,seed.stderr);await page.reload();
 await page.locator('.paper-row').first().waitFor();assert.equal(await page.locator('.details').count(),0);await page.screenshot({path:`${out}/02-library-light.png`,animations:'disabled'});
 await page.locator('.paper-row').first().dblclick();await readable();assert.equal(await page.locator('.notes-panel').count(),0);await page.screenshot({path:`${out}/03-reader-focus-light.png`,animations:'disabled'});
 await page.locator('.textLayer span').first().evaluate(span=>{const range=document.createRange();range.selectNodeContents(span);const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);});await page.locator('.pdf-container').dispatchEvent('mouseup');await page.getByRole('button',{name:'添加笔记',exact:true}).click();
 await page.locator('.note-editor textarea').fill('保留原文证据，并记录页码与阅读判断。');await page.getByRole('button',{name:'保存笔记',exact:true}).click();await page.locator('.note-editor small').filter({hasText:'已保存'}).waitFor();await readable();await page.screenshot({path:`${out}/04-reader-notes-light.png`,animations:'disabled'});
 await page.getByRole('button',{name:'切换为深色主题',exact:true}).click();await readable();await page.screenshot({path:`${out}/05-reader-dark.png`,animations:'disabled'});
 assert.deepEqual(errors,[]);await writeFile('.build/qa/ui-review-result.json',JSON.stringify({passed:true,viewport:{width:1440,height:900},devicePixelRatio:await page.evaluate(()=>devicePixelRatio),checks:['compact library','details closed initially','PDF focus with notes closed initially','selection opens note editor','note save','light/dark native preview'],errors},null,2));console.log('UI REVIEW CAPTURED');
}catch(error){await page.screenshot({path:'.build/qa/ui-review-failure.png'}).catch(()=>{});throw error;}finally{await browser.close();}
