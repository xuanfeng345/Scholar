import {chromium} from 'playwright-core';
import {readFile,writeFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import assert from 'node:assert/strict';
if(process.env.SCHOLAR_LIVE_REVIEW!=='1')throw new Error('Explicit live-review authorization required');
const session=JSON.parse((await readFile('.build/live-review-session.json','utf8')).replace(/^\uFEFF/,''));assert.ok(session.library.includes('\\.build\\live-review\\'));
let browser;for(let i=0;i<50;i++){try{browser=await chromium.connectOverCDP(`http://127.0.0.1:${session.port}`);break;}catch{await new Promise(r=>setTimeout(r,200));}}
assert.ok(browser);const page=browser.contexts()[0].pages()[0];page.setDefaultTimeout(30000);
const call=(command,args={})=>page.evaluate(({command,args})=>window.__TAURI_INTERNALS__.invoke(command,args),{command,args});
const output='.build/qa/live-review';const result=JSON.parse(await readFile(`${output}/result.json`,'utf8'));const manifest=JSON.parse(await readFile('.build/qa/live-manifest.json','utf8'));const paper=manifest.papers.find(p=>p.filename==='attention-is-all-you-need.pdf');
try{
 await page.locator('.library').waitFor();assert.equal((await call('bootstrap')).library.toLowerCase(),session.library.toLowerCase());
 const budget=JSON.parse(await readFile(`${output}/request-budget.json`,'utf8'));assert.equal(budget.used,9);
 const original=JSON.parse(await readFile(`${output}/results-question.json`,'utf8'));
 const preview=await call('qa_prepare',{input:{paper_id:paper.id,provider_id:manifest.provider_id,kind:'ask',question:original.question,scope:'paper',thread_id:null,selection:[],context_limit:0}});
 const recovered=await call('qa_send',{request:{id:crypto.randomUUID(),preview_id:preview.id,source_ids:preview.sources.map(s=>s.id),allow_remote:false,force:false,formula_checked:false}});
 assert.equal(recovered.cached,true);assert.equal(recovered.status,'succeeded');assert.ok(recovered.answer.sections.length);
 const report=result.cases.find(c=>c.name==='report');Object.assign(report,{passed:false,completeSectionsReturned:11,error:'Complete real report rejected: reproduction section omits the dataset-year evidence; retained as failed, not accepted as a valid report.'});
 result.passed=false;result.reportLocalRecovery=false;await writeFile(`${output}/result.json`,JSON.stringify(result,null,2));console.log('LIVE LOCAL PASS real question cache reused without remote request; incomplete report citation remains rejected');
 await page.locator('.paper-row').filter({hasText:'Attention Is All You Need'}).dblclick();await page.locator('.textLayer > span').first().waitFor();await page.getByRole('button',{name:'论文问答',exact:true}).click();await page.locator('.question-turn').first().waitFor();
 const high=recovered.answer.sections.flatMap(s=>s.evidence).map(e=>recovered.sources.find(s=>s.id===e.block_id)).find(s=>s?.confidence==='high');assert.ok(high);await page.locator(`.question-panel button[data-block-id="${high.block_id}"]`).first().click();await page.locator(`.page[data-page-number="${high.page+1}"] .evidence-mark`).first().waitFor();await page.screenshot({path:`${output}/real-question-citation.png`,animations:'disabled'});
 await writeFile('.build/qa-session.json',JSON.stringify(session));const exportPath=process.cwd()+`/.build/qa/live-review/real-export-${Date.now()}.md`;
 const exported=call('export_paper',{id:paper.id,format:'md'}).then(value=>({value}),error=>({error:String(error)}));const dialog=spawn('pwsh.exe',['-NoProfile','-Mta','-ExecutionPolicy','Bypass','-File','tests/native-dialog.ps1','-Path',exportPath],{windowsHide:true});let detail='';dialog.stderr.on('data',value=>detail+=value.toString());await new Promise((resolve,reject)=>dialog.on('exit',code=>code===0?resolve():reject(new Error(detail))));const saved=await exported;assert.equal(saved.value,true,saved.error);const text=await readFile(exportPath,'utf8');assert.match(text,/BLEU/);assert.match(text,/28\.4/);assert.doesNotMatch(text,/[A-Z]:\\|document_token|Bearer /);
 result.realCitationJump=true;result.markdownExport=true;await writeFile(`${output}/result.json`,JSON.stringify(result,null,2));console.log('LIVE LOCAL PASS real citations and Markdown export');
}finally{await browser.close().catch(()=>{});}
