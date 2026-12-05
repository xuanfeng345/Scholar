import {chromium} from 'playwright-core';
import {readFile,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
if(process.env.SCHOLAR_LIVE_REVIEW!=='1')throw new Error('Explicit live-review authorization required');
const session=JSON.parse((await readFile('.build/live-review-session.json','utf8')).replace(/^\uFEFF/,''));
assert.ok(session.library.includes('\\.build\\live-review\\'));
let browser;for(let i=0;i<50;i++){try{browser=await chromium.connectOverCDP(`http://127.0.0.1:${session.port}`);break;}catch{await new Promise(r=>setTimeout(r,200));}}
assert.ok(browser);const page=browser.contexts()[0].pages()[0];page.setDefaultTimeout(30000);
const call=(command,args={})=>page.evaluate(({command,args})=>window.__TAURI_INTERNALS__.invoke(command,args),{command,args});
const output='.build/qa/live-review';const result=JSON.parse(await readFile(`${output}/result.json`,'utf8'));
const manifest=JSON.parse(await readFile('.build/qa/live-manifest.json','utf8'));
const paper=manifest.papers.find(p=>p.filename==='attention-is-all-you-need.pdf');
const update=(name,values)=>{const record=result.cases.find(c=>c.name===name);if(record.error)record.previous_error=record.error;Object.assign(record,values);delete record.error;};
try{
 await page.locator('.library').waitFor();assert.equal((await call('bootstrap')).library.toLowerCase(),session.library.toLowerCase());
 const turns=(await call('qa_history',{paperId:paper.id})).flatMap(t=>t.turns);
 const rejected=turns.find(t=>t.status==='failed'&&t.unvalidated_output&&t.question.startsWith('这些结果对应的训练时间'));
 assert.ok(rejected);
 // Reuse the original immutable preview. No remote consent: this must recover locally or fail.
 const recovered=await call('qa_send',{request:{id:crypto.randomUUID(),preview_id:rejected.preview_id,source_ids:rejected.sources.map(s=>s.id),allow_remote:false,force:false,formula_checked:false}});
 assert.equal(recovered.cached,true);assert.equal(recovered.status,'succeeded');await writeFile(`${output}/followup-recovered.json`,JSON.stringify(recovered,null,2));update('followup',{passed:true,cached:true,verification:'revalidated stored real response locally; no model request'});console.log('LIVE REPAIR PASS followup, no remote request');
 const budget=JSON.parse(await readFile(`${output}/request-budget.json`,'utf8'));assert.ok(budget.used<budget.maximum,'Live request cap reached');
 const report=await call('qa_prepare',{input:{paper_id:paper.id,provider_id:manifest.provider_id,kind:'report',question:'生成这篇论文的完整研究档案。实验数值只依据原文；作者局限和你的改进建议分开列出。',scope:'paper',thread_id:null,selection:[],context_limit:0}});
 budget.used++;await writeFile(`${output}/request-budget.json`,JSON.stringify(budget,null,2));console.log('LIVE START compact report');
 try{
  const start=Date.now();const value=await call('qa_send',{request:{id:crypto.randomUUID(),preview_id:report.id,source_ids:report.sources.map(s=>s.id),allow_remote:true,force:false,formula_checked:false}});assert.equal(value.answer.sections.length,11);await writeFile(`${output}/report.json`,JSON.stringify(value,null,2));update('report',{passed:true,cached:value.cached,duration_ms:Date.now()-start});console.log('LIVE REPAIR PASS compact report');
 }catch(error){result.cases.find(c=>c.name==='report').error=String(error);console.log(`LIVE REPAIR FAIL report: ${String(error)}`);}
 result.passed=result.cases.every(c=>c.passed);result.live_request_budget=budget;await writeFile(`${output}/result.json`,JSON.stringify(result,null,2));
 await page.locator('.paper-row').filter({hasText:'Attention Is All You Need'}).dblclick();await page.locator('.textLayer > span').first().waitFor();await page.getByRole('button',{name:'论文问答',exact:true}).click();await page.locator('.question-turn').first().waitFor();await page.screenshot({path:`${output}/repaired-real-answer.png`,animations:'disabled'});
}finally{await browser.close().catch(()=>{});}
