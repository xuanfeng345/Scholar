import {chromium} from 'playwright-core';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {spawn,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {enterWorkspace} from './enter-workspace.mjs';
const session=JSON.parse((await readFile('.build/bilingual-review-session.json','utf8')).replace(/^\uFEFF/,''));
assert.ok(session.library.includes('\\.build\\bilingual-review\\'));
let browser;for(let i=0;i<60;i++){try{browser=await chromium.connectOverCDP('http://127.0.0.1:9461');break;}catch{await new Promise(r=>setTimeout(r,200));}}
assert.ok(browser);const context=browser.contexts()[0],page=context.pages()[0];page.setDefaultTimeout(25000);
const errors=[];page.on('pageerror',error=>errors.push(error.message));
const call=(command,args={})=>page.evaluate(({command,args})=>window.__TAURI_INTERNALS__.invoke(command,args),{command,args});
const requests=async()=>JSON.parse(await readFile('.build/qa/bilingual-ai-requests.json','utf8'));
const panel=page.getByRole('complementary',{name:'选段翻译与总结'});
const back=()=>page.getByRole('button',{name:'← 文献库',exact:true}).click();
const open=async title=>{await page.locator('.paper-row').filter({hasText:title}).dblclick();await page.locator('.textLayer > span').first().waitFor();};
const waitIndex=async id=>{for(let i=0;i<100;i++){const index=await call('document_blocks',{paperId:id});if(index.complete)return index;await new Promise(r=>setTimeout(r,100));}throw new Error('paragraph index did not complete');};
async function overlap(source,label){
  const firstLine=source.quote.split('\n').find(s=>s.trim().length>10)?.trim()??source.quote.slice(0,20);
  await page.waitForFunction(({pageIndex})=>document.querySelector(`.page[data-page-number="${pageIndex+1}"] .evidence-mark`) && document.querySelector(`.page[data-page-number="${pageIndex+1}"] .textLayer span`),{pageIndex:source.page});
  const measure=()=>page.evaluate(({pageIndex,line})=>{
    const root=document.querySelector(`.page[data-page-number="${pageIndex+1}"]`);
    const marks=[...root.querySelectorAll('.evidence-mark')].map(el=>el.getBoundingClientRect());
    const compact=s=>s.replace(/\s/g,'');
    const spans=[...root.querySelectorAll('.textLayer > span')].filter(el=>el.textContent.trim().length>4&&compact(line).includes(compact(el.textContent)));
    let best=0;
    for(const span of spans){const b=span.getBoundingClientRect();for(const a of marks){const area=Math.max(0,Math.min(a.right,b.right)-Math.max(a.left,b.left))*Math.max(0,Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top));best=Math.max(best,area/Math.max(1,b.width*b.height));}}
    return {best,spans:spans.length,marks:marks.length};
  },{pageIndex:source.page,line:firstLine});
  let result;
  for(let i=0;i<30;i++){result=await measure();if(result.best>.7)break;await new Promise(r=>setTimeout(r,100));}
  assert.ok(result.best>.7,`${label}: ${JSON.stringify(result)}`);return {label,...result};
}
async function clickSource(source){
  const first=source.quote.split('\n').find(s=>s.trim().length>10)?.trim()??source.quote.slice(0,20);
  const spans=page.locator(`.page[data-page-number="${source.page+1}"] .textLayer > span`);
  const index=await spans.evaluateAll((spans,text)=>spans.findIndex(el=>el.textContent.trim().length>4&&text.replace(/\s/g,'').includes(el.textContent.replace(/\s/g,''))),first);
  assert.ok(index>=0);await spans.nth(index).click();
}
await mkdir('.build/qa',{recursive:true});
try{
  await enterWorkspace(page);assert.equal((await call('bootstrap')).library.toLowerCase(),session.library.toLowerCase());
  const seed=spawnSync(process.cwd()+'/.venv/Scripts/python.exe',['tests/seed_bilingual.py'],{encoding:'utf8'});assert.equal(seed.status,0,seed.stderr);
  const manifest=JSON.parse(await readFile('.build/qa/bilingual-manifest.json','utf8'));
  await page.reload();await open('双语联动');
  await page.locator('.page[data-page-number="1"] .textLayer > span').first().evaluate(span => {
    const range = document.createRange();
    range.selectNodeContents(span);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await page.locator('.pdf-container').dispatchEvent('mouseup');
  await page.getByRole('button', {name: '下划线', exact: true}).click();
  const underline = page.locator('.page[data-page-number="1"] .pdf-underline').first();
  await underline.waitFor();
  assert.equal(await underline.evaluate(el => el.style.backgroundColor), 'transparent');
  assert.equal(await underline.evaluate(el => el.style.borderBottomWidth), '2px');
  assert.equal(await page.locator('.notes-panel').count(), 0);
  await back();
  await open('双语联动');
  await underline.waitFor();
  const provider={id:'',name:'段落定位协议样本（非真实模型）',endpoint:'http://127.0.0.1:9462/v1/chat/completions',model:'bilingual-fixture',transport:'chat_completions',codex_path:'',json_mode:false,temperature:null};
  const providerId=await call('ai_save_provider',{provider,apiKey:null,clearKey:false});
  const translate=async(paperId,source)=>call('ai_run',{request:{id:crypto.randomUUID(),paper_id:paperId,provider_id:providerId,kind:'translate',sources:[source],expected_endpoint:provider.endpoint,expected_model:provider.model,allow_remote:false,force:false}});
  assert.equal((await call('document_blocks',{paperId:'bilingual-fixture'})).complete,false);
  const record=await translate('bilingual-fixture',manifest.legacy_source);assert.equal((await requests()).length,1);
  assert.equal((await call('translation_links',{paperId:'bilingual-fixture',pageIndex:null}))[0].confidence,'low');
  await page.getByRole('button',{name:'译文与总结',exact:true}).click();await panel.locator('.translation-block').waitFor();
  const index=await waitIndex('bilingual-fixture');assert.ok(index.blocks.length>=5);
  await panel.locator('.translation-block').first().waitFor();assert.equal(await panel.getByText('已核对定位',{exact:true}).count(),0);
  const links=await call('translation_links',{paperId:'bilingual-fixture',pageIndex:null});const link=links.find(l=>l.record_id===record.id);assert.equal(link.confidence,'high');assert.ok(index.blocks.some(b=>b.block_id===link.block_id));
  assert.equal((await call('ai_history',{paperId:'bilingual-fixture'})).length,1);
  const measurements=[];
  await panel.getByRole('button',{name:'定位第 1 页原文段落',exact:true}).click();measurements.push(await overlap(record.sources[0],'original'));
  for(const scale of ['0.75','1.5']){await page.getByRole('combobox',{name:'缩放比例'}).selectOption(scale);await panel.getByRole('button',{name:'定位第 1 页原文段落',exact:true}).click();measurements.push(await overlap(record.sources[0],`scale ${scale}`));}
  for(const [angle, edge] of [[90,'left'],[180,'top'],[270,'right'],[360,'bottom']]){await page.getByLabel('更多 PDF 操作',{exact:true}).click();await page.getByRole('button',{name:'顺时针旋转 90°',exact:true}).click();await panel.getByRole('button',{name:'定位第 1 页原文段落',exact:true}).click();measurements.push(await overlap(record.sources[0],`rotation ${angle}`));assert.equal(await underline.evaluate((el, side) => el.style.getPropertyValue(`border-${side}-width`), edge), '2px');}
  await clickSource(record.sources[0]);await panel.getByText('已定位本地译文，没有发送模型请求。',{exact:true}).waitFor();assert.equal((await requests()).length,1);
  const separator=page.getByRole('separator',{name:'调整阅读辅助面板宽度',exact:true});
  const before=await page.locator('.assistant-slot').evaluate(el=>el.getBoundingClientRect().width);await separator.focus();await separator.press('ArrowLeft');const after=await page.locator('.assistant-slot').evaluate(el=>el.getBoundingClientRect().width);assert.ok(after>before);
  const box=await separator.boundingBox();await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();await page.mouse.move(box.x-70,box.y+box.height/2,{steps:8});await page.mouse.up();
  const savedWidth=Number(await page.evaluate(()=>localStorage.getItem('scholar.reading-panel-width')));assert.ok(savedWidth>after);
  await page.screenshot({path:'.build/qa/bilingual-linked.png',animations:'disabled'});
  await page.getByRole('button',{name:'关闭译文与总结'}).click();await clickSource(record.sources[0]);await panel.locator('.translation-block.linked-active').waitFor();assert.equal((await requests()).length,1);
  await page.getByRole('button',{name:'关闭译文与总结'}).click();await back();await open('双语联动');await page.getByRole('button',{name:'译文与总结',exact:true}).click();await panel.locator('.translation-block').first().waitFor();assert.equal(await panel.getByText('已核对定位',{exact:true}).count(),0);await panel.getByRole('button',{name:'定位第 1 页原文段落',exact:true}).click();measurements.push(await overlap(record.sources[0],'reopened'));
  assert.deepEqual((await call('document_blocks',{paperId:'bilingual-fixture'})).blocks.map(b=>b.block_id),index.blocks.map(b=>b.block_id));
  assert.equal(Number(await page.evaluate(()=>localStorage.getItem('scholar.reading-panel-width'))),savedWidth);
  const cropped=index.blocks.find(b=>b.page_index===1&&b.confidence==='high');assert.ok(cropped);
  const croppedRecord=await translate('bilingual-fixture',{id:'',page:cropped.page_index,quote:cropped.text,quads:cropped.quads});await page.getByRole('button',{name:'关闭译文与总结'}).click();await page.getByRole('button',{name:'译文与总结',exact:true}).click();await panel.locator('.translation-block').first().waitFor();assert.equal(await panel.getByText('已核对定位',{exact:true}).count(),0);await panel.getByRole('button',{name:'定位第 2 页原文段落',exact:true}).click();measurements.push(await overlap(croppedRecord.sources[0],'cropped rotated PDF page'));await page.getByRole('button',{name:'关闭译文与总结'}).click();await clickSource(croppedRecord.sources[0]);await panel.locator('.translation-block.linked-active').waitFor();
  const low=index.blocks.find(b=>b.confidence==='low');assert.ok(low);
  await translate('bilingual-fixture',{id:'',page:low.page_index,quote:low.text,quads:low.quads});await page.getByRole('button',{name:'关闭译文与总结'}).click();await page.getByRole('button',{name:'译文与总结',exact:true}).click();await panel.getByText('按页定位',{exact:true}).waitFor();await panel.getByRole('button',{name:'定位第 1 页原文段落',exact:true}).click();assert.equal(await page.locator('.evidence-mark').count(),0);assert.match(await page.locator('.mapping-warning').textContent(),/第 1 页/);
  await page.getByRole('button',{name:'关闭译文与总结'}).click();await back();await open('公开论文');await call('parse_paper',{id:'public-fixture'});const publicIndex=await waitIndex('public-fixture');assert.ok(publicIndex.blocks.length>50);
  const publicBlock=publicIndex.blocks.find(b=>b.page_index>=2&&b.confidence==='high'&&b.text.length>150&&b.text.length<2000);assert.ok(publicBlock);
  const publicRecord=await translate('public-fixture',{id:'',page:publicBlock.page_index,quote:publicBlock.text,quads:publicBlock.quads});await page.getByRole('button',{name:'译文与总结',exact:true}).click();await panel.locator('.translation-block').first().waitFor();assert.equal(await panel.getByText('已核对定位',{exact:true}).count(),0);await panel.getByRole('button',{name:`定位第 ${publicBlock.page_index+1} 页原文段落`,exact:true}).click();measurements.push(await overlap(publicRecord.sources[0],'public arXiv paper'));
  await page.screenshot({path:'.build/qa/bilingual-public-paper.png',animations:'disabled'});
  await page.getByRole('button',{name:'关闭译文与总结'}).click();await back();await page.locator('.paper-row').filter({hasText:'扫描页'}).dblclick();await page.locator('canvas').first().waitFor();await page.getByRole('button',{name:'译文与总结',exact:true}).click();const scanned=await waitIndex('scan-fixture');assert.equal(scanned.blocks.length,0);await page.getByText('未提取到段落文字，扫描件需要 OCR',{exact:true}).waitFor();assert.equal((await requests()).length,4);
  const scanHash=createHash('sha256').update(await readFile('.build/fixtures/Bilingual-scan-only.pdf')).digest('hex');assert.equal(scanHash,manifest.scan_sha);
  assert.equal(createHash('sha256').update(await readFile('.build/fixtures/Bilingual-link-fixture.pdf')).digest('hex'),manifest.self_sha);
  assert.equal(createHash('sha256').update(await readFile('.build/fixtures/attention-is-all-you-need.pdf')).digest('hex'),manifest.public_sha);
  await back(); await open('全文翻译');
  await page.getByRole('button',{name:'双语对照',exact:true}).click();
  const bilingual=page.getByRole('complementary',{name:'双语对照',exact:true});
  await waitIndex('document-fixture');
  await bilingual.getByRole('combobox',{name:'全文翻译模型'}).selectOption(providerId);
  await bilingual.getByRole('combobox',{name:'全文翻译并发'}).selectOption('1');
  await writeFile('.build/qa/bilingual-ai-control.json',JSON.stringify({delay:.45}));
  await bilingual.getByRole('button',{name:'翻译全文',exact:true}).click();
  await bilingual.getByText(/已译 4 \/ 18 段/).waitFor();
  await bilingual.getByRole('button',{name:'暂停',exact:true}).click();
  await bilingual.getByRole('button',{name:'继续翻译',exact:true}).waitFor();
  const partial=await call('translation_links',{paperId:'document-fixture',pageIndex:null});
  assert.equal(partial.length,4);
  const resumeStart=(await requests()).length;
  await writeFile('.build/qa/bilingual-ai-control.json','{}');
  await bilingual.getByRole('combobox',{name:'全文翻译并发'}).selectOption('2');
  await bilingual.getByRole('button',{name:'继续翻译',exact:true}).click();
  await bilingual.getByRole('button',{name:'已完成',exact:true}).waitFor();
  const full=await call('translation_links',{paperId:'document-fixture',pageIndex:null});
  assert.equal(full.length,18);
  const resumed=(await requests()).slice(resumeStart).flatMap((request)=>request.selected.blocks);
  assert.equal(resumed.length,14);
  assert.ok(resumed.every((block)=>partial.every((entry)=>entry.source_id!==block.id)));
  await bilingual.getByRole('checkbox',{name:'同步滚动'}).uncheck();
  const cachedRequestCount=(await requests()).length;
  const selectionLatencies=[];
  for (const number of [1,2,3,4,5,6,1,4]) {
    const row=full.find((entry)=>entry.original.startsWith(`Page 1, paragraph ${number}.`));
    assert.ok(row);
    const span=page.locator('.page[data-page-number="1"] .textLayer > span').filter({hasText:row.original});
    const duration=await span.evaluate((element, targetId)=>new Promise((resolve,reject)=>{
      const range=document.createRange();
      range.selectNodeContents(element);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      const start=performance.now();
      element.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));
      const check=()=>{
        const target=document.getElementById(targetId);
        const bounds=target?.getBoundingClientRect();
        const pane=document.querySelector('.bilingual-pages').getBoundingClientRect();
        if (target?.classList.contains('is-current') && bounds.bottom>pane.top && bounds.top<pane.bottom)
          return resolve(performance.now()-start);
        if (performance.now()-start>500) return reject(new Error('Translation did not highlight in the viewport'));
        requestAnimationFrame(check);
      };
      requestAnimationFrame(check);
    }),`bilingual-link-${row.record_id}:${row.source_id}`);
    assert.ok(duration<100,`selection to visible cached translation took ${duration} ms`);
    selectionLatencies.push(duration);
  }
  const draggedRow=full.find((entry)=>entry.original.startsWith('Page 1, paragraph 2.'));
  const draggedSpan=page.locator('.page[data-page-number="1"] .textLayer > span').filter({hasText:draggedRow.original});
  const dragBox=await draggedSpan.boundingBox();
  const y=dragBox.y+dragBox.height/2;
  await page.evaluate((id)=>{
    getSelection().removeAllRanges();
    document.addEventListener('mouseup',()=>{
      const start=performance.now();
      const check=()=>{
        const element=document.getElementById(id);
        const bounds=element.getBoundingClientRect();
        const pane=document.querySelector('.bilingual-pages').getBoundingClientRect();
        if (element.classList.contains('is-current') && bounds.bottom>pane.top && bounds.top<pane.bottom)
          performance.measure('scholar-bilingual-drag',{start,end:performance.now()});
        else if (performance.now()-start<1000) requestAnimationFrame(check);
      };
      requestAnimationFrame(check);
    },{capture:true,once:true});
  },`bilingual-link-${draggedRow.record_id}:${draggedRow.source_id}`);
  await page.mouse.move(dragBox.x+25,y);
  await page.mouse.down();
  await page.mouse.move(dragBox.x+Math.min(156,dragBox.width-2),y,{steps:6});
  await page.mouse.up();
  const dragLatency=await page.waitForFunction(()=>performance.getEntriesByName('scholar-bilingual-drag')[0]?.duration).then((result)=>result.jsonValue());
  assert.ok(dragLatency<100,`mouse drag to visible cached translation took ${dragLatency} ms`);
  const pageThree=bilingual.locator('section[data-page="2"] .bilingual-passage').first();
  await pageThree.click();
  await page.locator('.page[data-page-number="3"] .evidence-mark').first().waitFor();
  const originalScroll=page.locator('.pdf-container');
  const translationScroll=bilingual.locator('.bilingual-pages');
  const pageThreeTop=await originalScroll.evaluate((pane)=>pane.scrollTop);
  assert.ok(pageThreeTop>100);
  await translationScroll.evaluate((pane)=>{pane.scrollTop=0;});
  await translationScroll.evaluate(()=>new Promise((done)=>requestAnimationFrame(()=>requestAnimationFrame(done))));
  assert.equal(await originalScroll.evaluate((pane)=>pane.scrollTop),pageThreeTop);
  await bilingual.getByRole('checkbox',{name:'同步滚动'}).check();
  await page.waitForFunction(()=>document.querySelector('.bilingual-pages').scrollTop>0);
  await translationScroll.evaluate((pane)=>{pane.scrollTop=0;});
  await page.waitForFunction(()=>document.querySelector('.pdf-container').scrollTop<40);
  await originalScroll.evaluate((pane)=>{
    const pdfPage=pane.querySelector('.page[data-page-number="2"]');
    pane.scrollTop+=pdfPage.getBoundingClientRect().top-pane.getBoundingClientRect().top+3;
  });
  await page.waitForFunction(()=>document.querySelector('.bilingual-pages').scrollTop>30);
  assert.equal((await requests()).length,cachedRequestCount);
  await page.screenshot({path:'.build/qa/bilingual-document.png',animations:'disabled'});
  await back(); await open('全文翻译');
  await page.getByRole('button',{name:'双语对照',exact:true}).click();
  await bilingual.getByText(/已译 18 \/ 18 段/).waitFor();
  assert.equal((await requests()).length,cachedRequestCount);
  await writeFile('.build/qa/bilingual-document-result.json',JSON.stringify({
    completed:full.length,cachedBeforeResume:partial.length,resumedWithoutReplaying:resumed.length,
    selectionLatencies,dragLatency,scrollModes:'bidirectional follow and independent',model:'loopback protocol fixture'
  },null,2));
  await page.getByRole('button',{name:'双 PDF',exact:true}).click();
  const dual=page.locator('.dual-pdf-toolbar');
  await dual.getByRole('button',{name:'生成译文 PDF',exact:true}).click();
  await dual.getByText('已替换 18 / 18 个文字块',{exact:true}).waitFor();
  const original=page.locator('.original-pdf-stage .pdf-container');
  const target=page.locator('.translated-pdf-container');
  await target.locator('.textLayer > span').first().waitFor();
  assert.match(await target.locator('.textLayer').first().textContent(),/阅读证据时保留上下文/);
  assert.doesNotMatch(await target.locator('.textLayer').first().textContent(),/distinct cache entry/);
  const divider=page.getByRole('separator',{name:'调整原译大小',exact:true});
  const size=await original.evaluate((el)=>el.clientWidth);
  await divider.focus();await divider.press('ArrowRight');
  assert.ok(await original.evaluate((el)=>el.clientWidth)>size);
  const dividerBox=await divider.boundingBox();
  await page.mouse.move(dividerBox.x+dividerBox.width/2,dividerBox.y+50);
  await page.mouse.down();
  await page.mouse.move(dividerBox.x+dividerBox.width/2+45,dividerBox.y+50,{steps:6});
  await page.mouse.up();
  assert.ok(Number(await divider.getAttribute('aria-valuenow'))>52);
  const gapSlider=dual.getByRole('slider',{name:'原译间距'});
  await gapSlider.focus();await gapSlider.press('End');
  const leftBox=await original.boundingBox(), rightBox=await target.boundingBox();
  assert.ok(Math.abs(rightBox.x-leftBox.x-leftBox.width-120)<2);
  await gapSlider.press('Home');
  for(let index=0;index<14;index++)await gapSlider.press('ArrowRight');
  const settings=await dual.getByRole('combobox',{name:'主阅读侧'}).selectOption('translated');
  assert.deepEqual(settings,['translated']);
  await dual.getByRole('button',{name:'交换位置',exact:true}).click();
  assert.ok((await target.boundingBox()).x < (await original.boundingBox()).x);
  await target.evaluate((pane)=>{
    const second=pane.querySelector('.page[data-page-number="2"]');
    pane.scrollTop+=second.getBoundingClientRect().top-pane.getBoundingClientRect().top+12;
  });
  await page.waitForFunction(()=>document.querySelector('.original-pdf-stage .pdf-container').scrollTop>200);
  await dual.getByRole('checkbox',{name:'同步滚动'}).uncheck();
  await original.evaluate((el)=>{el.scrollTop=0;});
  await target.evaluate((el)=>{el.scrollTop=0;});
  const corresponding=original.locator('.page[data-page-number="1"] .textLayer > span').filter({hasText:'Page 1, paragraph 1.'});
  await corresponding.hover();
  await target.locator('.page[data-page-number="1"] .scholar-target-layer .evidence-mark').first().waitFor();
  await corresponding.click();
  await target.locator('.page[data-page-number="1"] .textLayer > span').first().click();
  await original.locator('.page[data-page-number="1"] .evidence-mark').first().waitFor();
  const selectionTarget=original.locator('.page[data-page-number="1"] .textLayer > span').filter({hasText:'Page 1, paragraph 3.'});
  const dualSelectionLatency=await selectionTarget.evaluate((element)=>new Promise((resolve,reject)=>{
    const range=document.createRange();
    range.selectNodeContents(element);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    const pane=document.querySelector('.translated-pdf-container');
    const start=performance.now();
    element.dispatchEvent(new MouseEvent('mouseup',{bubbles:true,button:0}));
    const check=()=>{
      const mark=pane.querySelector('.scholar-target-layer .evidence-mark')?.getBoundingClientRect();
      const area=pane.getBoundingClientRect();
      if(mark && mark.bottom>area.top && mark.top<area.bottom)resolve(performance.now()-start);
      else if(performance.now()-start<1000)requestAnimationFrame(check);
      else reject(new Error('translation PDF highlight did not enter the viewport'));
    };
    requestAnimationFrame(check);
  }));
  assert.ok(dualSelectionLatency<100,`paired PDF selection took ${dualSelectionLatency} ms`);
  const mode=dual.getByRole('combobox',{name:'PDF 阅读模式'});
  await page.screenshot({path:'.build/qa/dual-pdf.png',animations:'disabled'});
  await mode.selectOption('vertical');
  assert.ok((await target.boundingBox()).y < (await original.boundingBox()).y);
  await mode.selectOption('translated');
  await target.locator('.textLayer > span').first().waitFor();
  assert.equal(await original.isVisible(),false);
  await mode.selectOption('original');
  assert.equal(await target.count(),0);
  assert.equal(await original.isVisible(),true);
  await mode.selectOption('horizontal');
  await target.locator('.textLayer > span').first().waitFor();
  const artifact=await call('translated_pdf',{id:'document-fixture',generate:false});
  assert.equal(artifact.pages,3);
  assert.equal(artifact.anchors.filter((item)=>item.sentences?.length===2).length,18);
  const precision=dual.getByRole('combobox',{name:'联动粒度'});
  const selectText=async(locator,text)=>locator.evaluate((element,text)=>{
    const node=element.firstChild;
    const start=node.textContent.indexOf(text);
    if(start<0)throw new Error('PDF text layer lacks selection');
    const range=document.createRange();
    range.setStart(node,start);
    range.setEnd(node,start+text.length);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    const startTime=performance.now();
    element.dispatchEvent(new MouseEvent('mouseup',{bubbles:true,button:0}));
    return new Promise((resolve)=>requestAnimationFrame(()=>resolve(performance.now()-startTime)));
  },text);
  const sourceSentence=original.locator('.page[data-page-number="1"] .textLayer > span').filter({hasText:'Page 1, paragraph 1.'});
  const targetMark=target.locator('.page[data-page-number="1"] .scholar-target-layer .evidence-mark').first();
  const sourceMark=original.locator('.page[data-page-number="1"] .scholar-evidence-layer .evidence-mark').first();
  await precision.selectOption('sentence');
  const sentenceSelectionLatency=await selectText(sourceSentence,'A distinct cache entry holds this evidence.');
  await targetMark.waitFor();
  assert.ok(sentenceSelectionLatency<100);
  const sentenceWidth=(await targetMark.boundingBox()).width;
  await precision.selectOption('paragraph');
  await selectText(sourceSentence,'A distinct cache entry holds this evidence.');
  await targetMark.waitFor();
  const paragraphWidth=(await targetMark.boundingBox()).width;
  assert.ok(sentenceWidth+8<paragraphWidth, `sentence ${sentenceWidth}, paragraph ${paragraphWidth}`);
  const sourceWidth=(await sourceMark.boundingBox()).width;
  await precision.selectOption('sentence');
  await selectText(sourceSentence,'paragraph 1. A distinct');
  await targetMark.waitFor();
  assert.ok(Math.abs((await targetMark.boundingBox()).width - paragraphWidth) < 2);
  const translatedSentence=target.locator('.page[data-page-number="1"] .textLayer > span').filter({hasText:'这是定位样本。'}).first();
  await selectText(translatedSentence,'这是定位样本。');
  await sourceMark.waitFor();
  assert.ok((await sourceMark.boundingBox()).width + 8 < sourceWidth);
  await page.screenshot({path:'.build/qa/dual-pdf-sentence.png',animations:'disabled'});
  await call('close_document',{token:artifact.token});
  const exportPdf=async(mode)=>{
    const out=process.cwd()+`/.build/qa/dual-${mode}-${crypto.randomUUID()}.pdf`;
    const saved=call('export_translated_pdf',{id:'document-fixture',revision:artifact.revision,
      mode,gap:22,translatedFirst:true}).then(value=>({value}),error=>({error:String(error)}));
    const dialog=spawn('pwsh.exe',['-NoProfile','-Mta','-ExecutionPolicy','Bypass','-File','tests/native-dialog.ps1',
      '-Path',out,'-SessionName','bilingual-review-session.json'],{windowsHide:true});
    let detail='';dialog.stderr.on('data',chunk=>detail+=chunk);
    await new Promise((resolve,reject)=>dialog.on('exit',code=>code===0?resolve():reject(new Error(detail))));
    const result=await saved;assert.equal(result.value,true,result.error);
    assert.equal((await readFile(out)).subarray(0,5).toString(),'%PDF-');
    return out;
  };
  const exports=[await exportPdf('translated'),await exportPdf('vertical')];
  await back();await open('全文翻译');
  await page.getByRole('button',{name:'双 PDF',exact:true}).click();
  await dual.getByText('已替换 18 / 18 个文字块',{exact:true}).waitFor();
  assert.equal(await dual.getByRole('combobox',{name:'主阅读侧'}).inputValue(),'translated');
  assert.equal((await requests()).length,cachedRequestCount);
  assert.equal(createHash('sha256').update(await readFile('.build/fixtures/Bilingual-document-fixture.pdf')).digest('hex'),manifest.document_sha);
  const titleBlock=publicIndex.blocks.find((block)=>block.page_index===0&&block.text.trim()==='Abstract');
  assert.ok(titleBlock);
  await writeFile('.build/qa/bilingual-ai-control.json',JSON.stringify({translation:'摘要'}));
  await translate('public-fixture',{id:'',page:0,quote:titleBlock.text,quads:titleBlock.quads});
  await writeFile('.build/qa/bilingual-ai-control.json','{}');
  const publicArtifact=await call('translated_pdf',{id:'public-fixture',generate:true});
  assert.equal(publicArtifact.pages,15);
  assert.ok(publicArtifact.anchors.some((anchor)=>anchor.id===titleBlock.block_id));
  await call('close_document',{token:publicArtifact.token});
  assert.equal(createHash('sha256').update(await readFile('.build/fixtures/attention-is-all-you-need.pdf')).digest('hex'),manifest.public_sha);
  if (process.env.SCHOLAR_LIVE_DUAL_PDF === '1') {
    const abstract=publicIndex.blocks.find((block)=>block.page_index===0&&block.text.startsWith('The dominant sequence'));
    assert.ok(abstract);
    const model='gpt-6-luna';
    const realProvider=await call('ai_save_provider',{provider:{
      id:'',name:'公开摘要真模验收',transport:'codex',endpoint:'codex://local',
      codex_path:process.env.SCHOLAR_TEST_CODEX_PATH,model,json_mode:false,temperature:null,
    },apiKey:null,clearKey:false});
    const resultPath='.build/qa/dual-pdf-real-model.json';
    try {
      const live=await call('ai_run',{request:{
        id:crypto.randomUUID(),paper_id:'public-fixture',provider_id:realProvider,kind:'translate',
        sources:[{id:'',page:0,quote:abstract.text,quads:abstract.quads}],expected_endpoint:'codex://local',
        expected_model:model,allow_remote:true,force:false,
      }});
      const rendered=await call('translated_pdf',{id:'public-fixture',generate:true});
      const positioned=rendered.anchors.some((anchor)=>anchor.id===abstract.block_id);
      const alignedSentences=rendered.anchors.find((anchor)=>anchor.id===abstract.block_id)?.sentences?.length ?? 0;
      const livePdf=await readFile(`${session.library}/papers/${manifest.public_sha}/translated/${rendered.revision}.pdf`);
      await call('close_document',{token:rendered.token});
      const output='.build/qa/dual-pdf-real-model.pdf';
      await writeFile(output,livePdf);
      await writeFile(resultPath,JSON.stringify({
        requestCount:1,model,source:'https://arxiv.org/abs/1706.03762',positioned,output,
        alignedSentences,modelSentencePairs:live.output.blocks[0].sentences?.length ?? 0,
        warnings:live.warnings,sourceText:abstract.text,translation:live.output.blocks[0].translation,
      },null,2));
    } catch (error) {
      await writeFile(resultPath,JSON.stringify({requestCountUpperBound:1,model,error:String(error)},null,2));
    }
  }
  await writeFile('.build/qa/dual-pdf-result.json',JSON.stringify({
    pages:artifact.pages,matched:artifact.anchors.length,exports,dualSelectionLatency,sentenceSelectionLatency,
    pairedSentences:artifact.anchors.reduce((n,item)=>n+(item.sentences?.length??0),0),
    modes:['original','translated','horizontal','vertical'],model:'loopback protocol fixture',
    publicPaper:{pages:publicArtifact.pages,replaced:publicArtifact.anchors.length}
  },null,2));
  assert.deepEqual(errors,[]);
  await writeFile('.build/qa/bilingual-result.json',JSON.stringify({passed:true,publicSource:'https://arxiv.org/pdf/1706.03762',publicBlocks:publicIndex.blocks.length,modelQualityTested:false,requests:(await requests()).length,measurements,checks:['legacy translation preserved and mapped locally','Chinese to PDF link','PDF to cached Chinese link without request','zoom and four rotations','reopen keeps IDs and coordinates','mouse and keyboard panel resize with persistence','low confidence jumps only to page','cropped rotated page bidirectional link','public scientific PDF coordinates','scanned PDF is not falsely searchable','source hashes unchanged'],errors},null,2));
  const disconnected=new Promise(r=>browser.once('disconnected',r));await page.getByRole('button',{name:'关闭窗口',exact:true}).click();await Promise.race([disconnected,new Promise((_,reject)=>setTimeout(()=>reject(new Error('close timeout')),10000))]);console.log('BILINGUAL INTERACTION PASS');
}catch(error){await page.screenshot({path:'.build/qa/bilingual-failure.png'}).catch(()=>{});throw error;}
finally{await browser.close().catch(()=>{});}
