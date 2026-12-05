import {chromium} from 'playwright-core';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {spawn,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const session=JSON.parse((await readFile('.build/questions-review-session.json','utf8')).replace(/^\uFEFF/,''));
assert.ok(session.library.includes('\\.build\\questions-review\\'));
let browser;for(let i=0;i<60;i++){try{browser=await chromium.connectOverCDP('http://127.0.0.1:9471');break;}catch{await new Promise(r=>setTimeout(r,200));}}
assert.ok(browser);const page=browser.contexts()[0].pages()[0];page.setDefaultTimeout(25000);await page.emulateMedia({reducedMotion:'no-preference'});
const errors=[];page.on('pageerror',error=>errors.push(error.message));
const call=(command,args={})=>page.evaluate(({command,args})=>window.__TAURI_INTERNALS__.invoke(command,args),{command,args});
const requests=async()=>JSON.parse(await readFile('.build/qa/questions-ai-requests.json','utf8'));
const control=data=>writeFile('.build/qa/questions-ai-control.json',JSON.stringify(data));
const panel=page.getByRole('complementary',{name:'论文问答',exact:true});
const preview=panel.getByRole('region',{name:'问答发送预览'});
const open=async title=>{await page.locator('.paper-row').filter({hasText:title}).dblclick();await page.locator('.textLayer > span').first().waitFor();};
const back=()=>page.getByTitle('返回文献库',{exact:true}).click();
const waitFor=async check=>{for(let i=0;i<150;i++){if(await check())return;await new Promise(r=>setTimeout(r,100));}throw new Error('condition timeout');};
const history=()=>call('qa_history',{paperId:'public-fixture'});
const turns=async()=>(await history()).flatMap(t=>t.turns);
async function prepare(question,{fresh=false}={}){
  if(fresh)await panel.getByRole('button',{name:'新建论文对话'}).click();
  await panel.getByRole('textbox',{name:'论文问题'}).fill(question);
  await panel.getByRole('button',{name:'检索证据并预览',exact:true}).click();
  await preview.waitFor();
  assert.ok(await preview.locator('.question-preview-source').count());
}
async function send(){const count=(await turns()).length;await panel.getByRole('button',{name:/^(发送问题与已勾选原文|发送并解释)$/}).click();await waitFor(async()=>{const ts=await turns();return ts.length>count&&ts.every(t=>t.status!=='running');});await panel.getByRole('button',{name:'取消问答',exact:true}).waitFor({state:'hidden'});return (await turns()).sort((a,b)=>b.created-a.created)[0];}
await mkdir('.build/qa',{recursive:true});
try{
 await page.locator('.library').waitFor();assert.equal((await call('bootstrap')).library.toLowerCase(),session.library.toLowerCase());
 const seed=spawnSync(process.cwd()+'/.venv/Scripts/python.exe',['tests/seed_bilingual.py','.build/questions-review-session.json'],{encoding:'utf8'});assert.equal(seed.status,0,seed.stderr);
 const manifest=JSON.parse(await readFile('.build/qa/bilingual-manifest.json','utf8'));
 const provider={id:'',name:'问答协议样本（非真实模型）',endpoint:'http://127.0.0.1:9472/v1/chat/completions',model:'questions-fixture',transport:'chat_completions',codex_path:'',json_mode:false,temperature:null};
 const providerId=await call('ai_save_provider',{provider,apiKey:'fake-qa-key-never-real',clearKey:false});
 await call('set_theme',{theme:'light'});await page.reload();await page.locator('.library').waitFor();assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--panel').trim()),'#faf9f6');await page.screenshot({path:'.build/qa/comfort-library-light.png',animations:'disabled'});await open('公开论文');await page.getByRole('button',{name:'论文问答',exact:true}).click();
 await panel.getByRole('textbox',{name:'论文问题'}).fill('这篇论文的主要贡献是什么？');await panel.getByRole('textbox',{name:'论文问题'}).press('Control+Enter');await preview.waitFor();assert.equal(await preview.locator('.related-sources').getAttribute('open'),null);assert.equal((await requests()).length,0);
 await preview.locator('.related-sources > summary').click(); const checks=preview.getByRole('checkbox');for(let i=1;i<await checks.count();i++)await checks.nth(i).uncheck();
 const first=await send();assert.equal(first.status,'succeeded');assert.equal(first.sources.length,1);
 const payload=(await requests())[0].selected;assert.equal(payload.evidence.length,1);assert.equal(payload.evidence[0].id,first.sources[0].id);
 assert.doesNotMatch(JSON.stringify(payload),/quads|fake-qa-key|scholar-pdf|original\.pdf|\\\\|document_token/);
 await panel.getByRole('button',{name:`引用第 ${first.sources[0].page+1} 页原文`,exact:true}).first().click();await page.locator(`.page[data-page-number="${first.sources[0].page+1}"] .evidence-mark`).first().waitFor();
 await prepare('它为什么有这个贡献？');assert.match(await preview.textContent(),/带入 1 轮历史/);const follow=await send();assert.equal(follow.context_turn_ids.length,1);
 await prepare('这篇论文的主要贡献是什么？',{fresh:true});await preview.locator('.related-sources > summary').click();const c2=preview.getByRole('checkbox');for(let i=1;i<await c2.count();i++)await c2.nth(i).uncheck();const beforeCache=(await requests()).length;assert.equal((await send()).cached,true);assert.equal((await requests()).length,beforeCache);
 await page.screenshot({path:'.build/qa/questions-public.png',animations:'disabled'});
 await page.evaluate(()=>{window.__scholarCopied='';Object.defineProperty(navigator.clipboard,'writeText',{configurable:true,value:async text=>{window.__scholarCopied=text;}});});
 await panel.getByRole('button',{name:'复制',exact:true}).last().click();await panel.getByRole('button',{name:'已复制',exact:true}).waitFor();assert.match(await page.evaluate(()=>window.__scholarCopied),/第 \d+ 页/);
 const settings=panel.getByRole('button',{name:'问答模型设置'});await page.keyboard.press('Tab');await settings.focus();assert.equal(await settings.evaluate(el=>getComputedStyle(el).outlineStyle),'solid');
 const beforeHover=await settings.evaluate(el=>getComputedStyle(el).backgroundColor);await settings.hover();await page.waitForTimeout(170);assert.notEqual(await settings.evaluate(el=>getComputedStyle(el).backgroundColor),beforeHover);
 await page.mouse.down();await page.waitForTimeout(120);assert.notEqual(await settings.evaluate(el=>getComputedStyle(el).transform),'none');await page.mouse.move(20,20);await page.mouse.up();
 await page.getByRole('button',{name:'切换为深色主题'}).click();await waitFor(async()=>await page.evaluate(()=>document.documentElement.dataset.theme)==='dark');await page.screenshot({path:'.build/qa/comfort-answer-dark.png',animations:'disabled'});
 await page.getByRole('button',{name:'切换为浅色主题'}).click();await waitFor(async()=>await page.evaluate(()=>document.documentElement.dataset.theme)==='light');await page.screenshot({path:'.build/qa/comfort-answer-light.png',animations:'disabled'});

 // Native text selection enters the existing reader selection workflow.
 await panel.getByRole('button',{name:'关闭论文问答'}).click();
 await page.evaluate(()=>{const spans=[...document.querySelectorAll('.page[data-page-number="1"] .textLayer > span')];const el=spans.find(el=>el.textContent.includes('Attention Is All You Need'))??spans.find(el=>el.textContent.trim().length>15);el.scrollIntoView();const range=document.createRange();range.selectNodeContents(el);const s=window.getSelection();s.removeAllRanges();s.addRange(range);document.dispatchEvent(new Event('selectionchange'));el.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));});
 await page.getByLabel('更多选段操作').click();await page.getByRole('button',{name:'提问选段',exact:true}).click();await panel.getByRole('combobox',{name:'论文提问范围'}).waitFor();assert.equal(await panel.getByRole('combobox',{name:'论文提问范围'}).inputValue(),'selection');
 await panel.getByRole('button',{name:'新建论文对话'}).click();await prepare('解释这段文字');const selected=await send();assert.equal(selected.scope,'selection');assert.equal(selected.sources.length,1);
 await panel.getByRole('combobox',{name:'论文提问范围'}).selectOption('paper');
 for(const [flag,question] of [['qa_wrong_id','方法架构怎么工作？'],['qa_bad_quote','实验数据集有哪些？'],['qa_number','训练结果是什么？']]){
   await control({[flag]:true});await prepare(question,{fresh:true});assert.equal((await send()).status,'failed');
 }
 const feedback=panel.locator('.question-failed .task-feedback').last();assert.equal(await feedback.locator('details').getAttribute('open'),null);assert.match(await feedback.locator(':scope > p').innerText(),/引用未对齐/);await feedback.locator('summary').click();assert.ok((await feedback.locator('details p').innerText()).length>0);await feedback.locator('summary').click();
 await control({qa_insufficient:true});await prepare('论文实验还缺乏什么信息？',{fresh:true});const insufficient=await send();assert.equal(insufficient.answer.status,'insufficient');assert.ok(insufficient.answer.sections.every(s=>s.basis==='uncertain'));
 await control({status:503});await prepare('作者使用什么训练优化方法？',{fresh:true});const failed=await send();assert.equal(failed.status,'failed');const countFailed=(await requests()).length;
 await panel.getByRole('button',{name:'重新准备并重试'}).last().click();assert.equal((await requests()).length,countFailed);await control({});await prepare('作者使用什么训练优化方法？');assert.equal((await send()).status,'succeeded');
 // Cancel from the global task list while the question panel is hidden.
 await control({delay:15});await prepare('训练 learning rate 如何选择？',{fresh:true});const n=(await requests()).length;await panel.getByRole('button',{name:/^(发送问题与已勾选原文|发送并解释)$/}).click();await waitFor(async()=>(await requests()).length>n);
 await panel.getByRole('tab',{name:'翻译',exact:true}).click();await page.getByRole('button',{name:/^任务/}).click();await page.locator('.jobs-popover').getByRole('button',{name:'取消问答',exact:true}).last().click();await waitFor(async()=>(await turns()).some(t=>t.question==='训练 learning rate 如何选择？'&&t.status==='canceled'));await page.getByRole('button',{name:/^任务/}).click();
 await control({});await new Promise(r=>setTimeout(r,15500));assert.ok(!(await turns()).find(t=>t.question==='训练 learning rate 如何选择？').answer);
 await page.getByRole('button',{name:'论文问答',exact:true}).click();await panel.waitFor();
 await panel.getByRole('button',{name:'关闭论文问答'}).click();
 await page.getByRole('spinbutton',{name:'跳转页码'}).fill('4');await page.getByRole('spinbutton',{name:'跳转页码'}).press('Enter');await page.locator('.page[data-page-number="4"] .textLayer > span').first().waitFor();
 await page.evaluate(()=>{const spans=[...document.querySelectorAll('.page[data-page-number="4"] .textLayer > span')];const n=spans.findIndex(el=>el.textContent.replace(/\s/g,'').includes('Attention('));if(n<0)throw new Error('formula span absent');const range=document.createRange();range.setStart(spans[n+1].firstChild,0);range.setEnd(spans[n+1].firstChild,1);spans[n].scrollIntoView();const s=window.getSelection();s.removeAllRanges();s.addRange(range);document.dispatchEvent(new Event('selectionchange'));spans[n].dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));});
 const beforeAuto=(await requests()).length;await page.getByLabel('更多选段操作').click();await page.getByRole('button',{name:'解释公式',exact:true}).click();await preview.waitFor();assert.equal((await requests()).length,beforeAuto);assert.equal(await panel.locator('.footer-caption').count(),0);assert.equal(await panel.getByRole('combobox',{name:'科研辅助任务'}).inputValue(),'formula');
 await prepare('解释所选注意力公式的符号与假设',{fresh:true});const formulaSend=panel.getByRole('button',{name:/^(发送问题与已勾选原文|发送并解释)$/});const review=preview.getByRole('checkbox',{name:'部分符号未识别，使用当前文字解释'});if(await review.count()){assert.equal(await formulaSend.isDisabled(),true);await review.check();}else{assert.equal(await formulaSend.isDisabled(),false);}
 const formula=await send();assert.equal(formula.kind,'formula');assert.equal(formula.answer.sections.length,4);assert.equal(formula.sources[0].quote,'Q');assert.equal(formula.sources[0].origin,'selection');assert.ok(formula.sources.some(s=>s.origin==='formula'&&s.quote.includes('Attention')));assert.ok(formula.sources.some(s=>s.origin==='nearby'));assert.equal(await panel.locator('.formula-detail').count(),2);await panel.getByRole('button',{name:'引用第 4 页原文',exact:true}).first().click();await page.locator('.page[data-page-number="4"] .evidence-mark').first().waitFor();await page.screenshot({path:'.build/qa/questions-formula.png',animations:'disabled'});
 await control({status:503});await prepare('解释这个公式，重点说明变量维度',{fresh:true});{const review=preview.getByRole('checkbox',{name:'部分符号未识别，使用当前文字解释'});if(await review.count())await review.check();}assert.equal((await send()).status,'failed');
 await control({});await panel.getByRole('button',{name:'重新准备并重试'}).last().click();await prepare('解释这个公式，重点说明变量维度');{const review=preview.getByRole('checkbox',{name:'部分符号未识别，使用当前文字解释'});if(await review.count())await review.check();}const retriedFormula=await send();assert.equal(retriedFormula.status,'succeeded');assert.equal(retriedFormula.sources.filter(s=>s.origin==='selection').length,1);assert.equal(retriedFormula.sources[0].quote,'Q');assert.ok(retriedFormula.sources.reduce((n,s)=>n+[...s.quote].length,0)<=10000);
 await control({qa_insufficient:true});await prepare('这个提取公式是否可以可靠辨认？',{fresh:true});{const review=preview.getByRole('checkbox',{name:'部分符号未识别，使用当前文字解释'});if(await review.count())await review.check();}assert.equal((await send()).answer.status,'insufficient');await control({});
 await panel.getByRole('combobox',{name:'科研辅助任务'}).selectOption('report');const reportQuestion=await panel.getByRole('textbox',{name:'论文问题'}).inputValue();await prepare(reportQuestion);assert.match(await preview.textContent(),/带入 0 轮历史/);assert.ok(await preview.locator('.question-preview-source').count()<=24);const report=await send();assert.equal(report.kind,'report');assert.equal(report.answer.sections.length,11);assert.equal(report.prompt_version,'report-evidence-v2');const reportPayload=(await requests()).filter(request=>request.selected?.task==='report').at(-1).selected;assert.equal(reportPayload.report_sections.length,11);assert.ok(reportPayload.report_sections.every(section=>section.evidence_ids.every(id=>reportPayload.evidence.some(source=>source.id===id))));assert.equal(report.answer.sections[9].basis,'inference');assert.equal(report.answer.sections[8].basis,'source');assert.equal(await panel.getByText('研究档案草稿 · 待你核对引用；尚未同步到 Zotero。',{exact:true}).count(),0);await page.screenshot({path:'.build/qa/questions-report.png',animations:'disabled'});
 const reportCount=(await requests()).length;await prepare(reportQuestion,{fresh:true});assert.equal((await send()).cached,true);assert.equal((await requests()).length,reportCount);
 await control({analysis_missing:true});await prepare('生成研究档案：重点核对训练与实验。',{fresh:true});assert.equal((await send()).status,'failed');await control({analysis_wrong_basis:true});await prepare('生成研究档案：区分作者局限和潜在改进。',{fresh:true});assert.equal((await send()).status,'failed');
 const snapshot=await turns();await control({status:503});await page.reload();await open('公开论文');await page.getByRole('button',{name:'论文问答',exact:true}).click();await panel.locator('.question-turn').first().waitFor();assert.equal((await turns()).length,snapshot.length);
 await writeFile('.build/qa-session.json',JSON.stringify(session));const exportPath=process.cwd()+`/.build/qa/questions-export-${Date.now()}.md`;
 const exported=call('export_paper',{id:'public-fixture',format:'md'}).then(value=>({value}),error=>({error:String(error)}));const dialog=spawn('pwsh.exe',['-NoProfile','-Mta','-ExecutionPolicy','Bypass','-File','tests/native-dialog.ps1','-Path',exportPath],{windowsHide:true});let detail='';dialog.stderr.on('data',data=>detail+=data.toString());await new Promise((resolve,reject)=>dialog.on('exit',code=>code===0?resolve():reject(new Error(`export dialog ${code}: ${detail}`))));const exportResult=await exported;assert.equal(exportResult.value,true,exportResult.error);
 const md=await readFile(exportPath,'utf8');assert.match(md,/主要贡献/);assert.match(md,/研究档案/);assert.match(md,/数学推导思路/);assert.match(md,/原文|引用/);assert.doesNotMatch(md,/fake-qa-key|[A-Z]:\\|document_token/);
 await panel.getByRole('button',{name:'关闭论文问答'}).click();await back();await open('双语联动');await page.getByRole('button',{name:'论文问答',exact:true}).click();assert.equal((await call('qa_history',{paperId:'bilingual-fixture'})).length,0);
 assert.equal(createHash('sha256').update(await readFile('.build/fixtures/attention-is-all-you-need.pdf')).digest('hex'),manifest.public_sha);assert.deepEqual(errors,[]);
 await writeFile('.build/qa/questions-result.json',JSON.stringify({passed:true,realModelTested:false,publicSource:'https://arxiv.org/pdf/1706.03762',requests:(await requests()).length,turns:snapshot.length,checks:['local retrieval without inference','explicit evidence subset send','clickable PDF citations','followup context','new thread cache reuse','native selected-text question','invalid citation and number rejection','evidence-insufficient answer','503 manual retry','global cancel with hidden panel and no late result','single character formula selection auto-completes context locally','compact formula answer with expandable derivation and page citation','formula retry rebuilds context from original selection without duplication','unreliable formula is uncertain','eleven-section report with source/inference distinction','report cache avoids repeat API request','incomplete report and wrong inference basis rejected','offline persisted history','native Markdown export without secrets or paths','cross-paper isolation','original PDF hash unchanged','warm light and neutral dark themes','Ctrl+Enter prepares without remote send','evidence details collapsed by default','copy answer includes source pages','hover pressed and keyboard focus states','report section plan contains only transmitted evidence'],errors},null,2));
 console.log('QUESTIONS INTERACTION PASS');
}catch(error){await page.screenshot({path:'.build/qa/questions-failure.png'}).catch(()=>{});throw error;}
finally{await browser.close().catch(()=>{});}
