import {chromium} from 'playwright-core';
import {readFile,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
if(process.env.SCHOLAR_LIVE_REVIEW!=='1')throw new Error('Explicit live-review authorization required');
const session=JSON.parse((await readFile('.build/live-review-session.json','utf8')).replace(/^\uFEFF/,''));assert.ok(session.library.includes('\\.build\\live-review\\'));
let browser;for(let i=0;i<50;i++){try{browser=await chromium.connectOverCDP(`http://127.0.0.1:${session.port}`);break;}catch{await new Promise(r=>setTimeout(r,200));}}
assert.ok(browser);const page=browser.contexts()[0].pages()[0];page.setDefaultTimeout(30000);
const call=(command,args={})=>page.evaluate(({command,args})=>window.__TAURI_INTERNALS__.invoke(command,args),{command,args});
const out='.build/qa/live-review';const result=JSON.parse(await readFile(`${out}/result.json`,'utf8'));const manifest=JSON.parse(await readFile('.build/qa/live-manifest.json','utf8'));
const paper=manifest.papers.find(p=>p.filename==='attention-is-all-you-need.pdf'),adam=manifest.papers.find(p=>p.filename==='adam-1412.6980.pdf');
try{
 await page.locator('.library').waitFor();assert.equal((await call('bootstrap')).library.toLowerCase(),session.library.toLowerCase());
 const provider=(await call('ai_providers')).find(p=>p.id===manifest.provider_id);assert.ok(provider);
 const translation=JSON.parse(await readFile(`${out}/translation.json`,'utf8'));
 const cached=await call('ai_run',{request:{id:crypto.randomUUID(),paper_id:paper.id,provider_id:provider.id,kind:'translate',sources:translation.sources,expected_endpoint:provider.endpoint,expected_model:provider.model,allow_remote:false,force:false}});assert.equal(cached.cached,true);console.log('LIVE FINAL PASS legacy translation cache, no remote request');
 const defaults=await call('qa_prepare',{input:{paper_id:adam.id,provider_id:provider.id,kind:'ask',question:'Adam 为什么要对一阶矩和二阶矩做偏差修正？默认 beta1、beta2、epsilon 是多少？给出相关引文。',scope:'paper',thread_id:null,selection:[],context_limit:0}});
 assert.ok(defaults.sources.some(s=>s.quote.includes('Good default settings')&&s.quote.includes('0.999')));assert.ok(defaults.sources.some(s=>s.quote.includes('biased towards zero')));await writeFile(`${out}/adam-retrieval-fixed.json`,JSON.stringify(defaults,null,2));result.adam_retrieval_repair={localEvidencePassed:true,realModelRetested:false,pageOnlySources:defaults.sources.filter(s=>s.confidence==='low').length};console.log('LIVE FINAL PASS Adam algorithm/defaults retrieval, no remote request');
 const report=await call('qa_prepare',{input:{paper_id:paper.id,provider_id:provider.id,kind:'report',question:'生成这篇论文的完整研究档案。实验数值只依据原文；作者局限和你的改进建议分开列出。',scope:'paper',thread_id:null,selection:[],context_limit:0}});
 const budget=JSON.parse(await readFile(`${out}/request-budget.json`,'utf8'));assert.equal(budget.used,8);budget.maximum=9;budget.used++;await writeFile(`${out}/request-budget.json`,JSON.stringify(budget,null,2));console.log('LIVE FINAL START report, final bounded real request');
 const record=result.cases.find(c=>c.name==='report');
 try{const start=Date.now();const answer=await call('qa_send',{request:{id:crypto.randomUUID(),preview_id:report.id,source_ids:report.sources.map(s=>s.id),allow_remote:true,force:false,formula_checked:false}});assert.equal(answer.answer.sections.length,11);await writeFile(`${out}/report.json`,JSON.stringify(answer,null,2));record.previous_error=record.error;delete record.error;Object.assign(record,{passed:true,cached:answer.cached,duration_ms:Date.now()-start});console.log('LIVE FINAL PASS complete report');}
 catch(error){record.error=String(error);console.log(`LIVE FINAL FAIL report: ${String(error)}`);const rejected=(await call('qa_history',{paperId:paper.id})).flatMap(t=>t.turns).filter(t=>t.unvalidated_output);await writeFile(`${out}/final-rejected.json`,JSON.stringify(rejected,null,2));}
 result.passed=result.cases.every(c=>c.passed);result.live_request_budget=budget;await writeFile(`${out}/result.json`,JSON.stringify(result,null,2));
 await page.locator('.paper-row').filter({hasText:'Attention Is All You Need'}).dblclick();await page.locator('.textLayer > span').first().waitFor();await page.getByRole('button',{name:'论文问答',exact:true}).click();await page.locator('.question-turn').first().waitFor();await page.screenshot({path:`${out}/final-real-answer.png`,animations:'disabled'});
}finally{await browser.close().catch(()=>{});}
