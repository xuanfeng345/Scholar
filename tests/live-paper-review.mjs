// Explicit, bounded, real-model review. Never included in automated unit tests.
import {chromium} from 'playwright-core';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
if(process.env.SCHOLAR_LIVE_REVIEW!=='1')throw new Error('Explicit live-review authorization required');
const session=JSON.parse((await readFile('.build/live-review-session.json','utf8')).replace(/^\uFEFF/,''));
assert.ok(session.library.includes('\\.build\\live-review\\'));
const browser=await chromium.connectOverCDP(`http://127.0.0.1:${session.port}`);
const page=browser.contexts()[0].pages()[0];page.setDefaultTimeout(30000);
const call=(command,args={})=>page.evaluate(({command,args})=>window.__TAURI_INTERNALS__.invoke(command,args),{command,args});
const results={date:'2026-11-18',realModelTested:true,provider:'DeepSeek (existing configuration)',attempts:0,cases:[],errors:[]};
const output='.build/qa/live-review';await mkdir(output,{recursive:true});
const save=()=>writeFile(`${output}/result.json`,JSON.stringify(results,null,2));
let budget;try{budget=JSON.parse(await readFile(`${output}/request-budget.json`,'utf8'));}catch{budget={maximum:8,used:2};}
const saveBudget=()=>writeFile(`${output}/request-budget.json`,JSON.stringify(budget,null,2));
async function attempt(name,fn){
 if(results.attempts>=6 || budget.used>=budget.maximum)throw new Error('Live request cap reached');
 budget.used++;await saveBudget();
 results.attempts++;const start=Date.now();console.log(`LIVE START ${name}`);await save();
 try{const value=await fn();if(value?.cached){budget.used--;await saveBudget();}results.cases.push({name,passed:true,duration_ms:Date.now()-start,cached:value?.cached??false});await writeFile(`${output}/${name}.json`,JSON.stringify(value,null,2));console.log(`LIVE PASS ${name}`);await save();return value;}
 catch(error){results.cases.push({name,passed:false,duration_ms:Date.now()-start,error:String(error)});await save();console.log(`LIVE FAIL ${name}: ${String(error)}`);for(const paper of manifest?.papers??[]){const threads=await call('qa_history',{paperId:paper.id});const rejected=threads.flatMap(t=>t.turns).filter(t=>t.unvalidated_output);if(rejected.length)await writeFile(`${output}/${paper.id}-rejected.json`,JSON.stringify(rejected,null,2));}if(/认证|余额|HTTP 402|限流|无法连接/.test(String(error)))throw error;return null;}
}
async function send(preview){
 return call('qa_send',{request:{id:crypto.randomUUID(),preview_id:preview.id,source_ids:preview.sources.map(s=>s.id),allow_remote:true,force:false,formula_checked:true}});
}
async function prepare(paper,question,kind='ask',threadId=null,selection=[]){
 const value=await call('qa_prepare',{input:{paper_id:paper.id,provider_id:manifest.provider_id,kind,question,scope:kind==='formula'?'selection':'paper',thread_id:threadId,selection,context_limit:threadId?2:0}});
 assert.ok(value.sources.length,'No local evidence');await writeFile(`${output}/${kind}-preview.json`,JSON.stringify(value,null,2));return value;
}
let manifest;
try{
 await page.locator('.library').waitFor();assert.equal((await call('bootstrap')).library.toLowerCase(),session.library.toLowerCase());
 const seeded=spawnSync(process.cwd()+'/.venv/Scripts/python.exe',['tests/seed_live_review.py'],{encoding:'utf8',env:process.env});assert.equal(seeded.status,0,seeded.stderr);
 manifest=JSON.parse(await readFile('.build/qa/live-manifest.json','utf8'));const provider=(await call('ai_providers')).find(p=>p.id===manifest.provider_id);assert.ok(provider);await page.reload();await page.locator('.library').waitFor();
 const paper=manifest.papers.find(p=>p.filename==='attention-is-all-you-need.pdf');assert.ok(paper);
 await call('parse_paper',{id:paper.id});const index=await call('document_blocks',{paperId:paper.id});assert.equal(index.complete,true);
 const original=index.blocks.find(b=>b.page_index===0&&b.text.includes('We propose')&&b.text.length>150&&b.confidence==='high');assert.ok(original);
 const source={id:'',page:original.page_index,quote:original.text,quads:original.quads};
 await attempt('translation',()=>call('ai_run',{request:{id:crypto.randomUUID(),paper_id:paper.id,provider_id:manifest.provider_id,kind:'translate',sources:[source],expected_endpoint:provider.endpoint,expected_model:provider.model,allow_remote:true,force:false}}));
 const resultPreview=await prepare(paper,'论文在 WMT 2014 英德和英法翻译任务上的 BLEU 成绩分别是多少？请区分单模型成绩和相较基线的提升，并给出引文。');
 const result=await attempt('results-question',()=>send(resultPreview));
 if(result)await attempt('followup',async()=>send(await prepare(paper,'这些结果对应的训练时间和硬件是什么？请区分两个翻译任务，不要将一个任务的时间套用到另一个。','ask',result.thread_id)));
 const formulaBlock=index.blocks.find(b=>b.page_index===3&&b.text.includes('Attention('));assert.ok(formulaBlock);
 const formula=await prepare(paper,'解释缩放点积注意力公式中 Q、K、V、d_k 的含义，除以根号 d_k 的理由及 softmax 的作用。','formula',null,[{id:'',page:formulaBlock.page_index,quote:formulaBlock.text,quads:formulaBlock.quads}]);
 await attempt('formula',()=>send(formula));
 await attempt('report',async()=>send(await prepare(paper,'生成这篇论文的完整研究档案。实验数值只依据原文；作者局限和你的改进建议分开列出。','report')));
 const adam=manifest.papers.find(p=>p.filename==='adam-1412.6980.pdf');
 if(adam){await call('parse_paper',{id:adam.id});await attempt('adam-question',async()=>send(await prepare(adam,'Adam 为什么要对一阶矩和二阶矩做偏差修正？默认 beta1、beta2、epsilon 是多少？给出相关引文。')));}
 await page.locator('.paper-row').filter({hasText:'Attention Is All You Need'}).dblclick();await page.locator('.textLayer > span').first().waitFor();await page.getByRole('button',{name:'论文问答',exact:true}).click();await page.locator('.question-turn').first().waitFor();await page.screenshot({path:`${output}/live-answer.png`,animations:'disabled'});
 results.completed=true;results.passed=results.cases.every(c=>c.passed);await save();
}catch(error){results.errors.push(String(error));await save();throw error;}
finally{await browser.close().catch(()=>{});}
