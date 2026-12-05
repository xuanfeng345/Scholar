from pathlib import Path
import sys
import hashlib
import json
import sqlite3
import time
import pymupdf
root=Path(__file__).resolve().parents[1]
session=root/(sys.argv[1] if len(sys.argv)>1 else '.build/ui-review-session.json')
assert session.resolve().is_relative_to((root/'.build').resolve())
library=Path(json.loads(session.read_text(encoding='utf-8-sig'))['library'])
assert library.resolve().is_relative_to((root/'.build').resolve())
source=root/'.build/fixtures/Scholar-ui-sample.pdf';source.parent.mkdir(parents=True,exist_ok=True)
if not source.exists():
    with pymupdf.open() as doc:
        page=doc.new_page()
        page.insert_textbox((48,48,550,112),'Reading evidence without losing context',fontname='hebo',fontsize=21,color=(.10,.13,.17))
        page.insert_text((49,125),'Scholar  /  Original interface validation document  /  November 2026',fontsize=8,color=(.42,.45,.48))
        page.draw_line((48,140),(548,140),color=(.78,.79,.80),width=.5)
        page.insert_text((49,165),'ABSTRACT',fontname='hebo',fontsize=9)
        page.insert_textbox((49,179,548,239),'This document is generated locally to validate PDF rendering, selection and annotation. It is not a published paper. All text and figures in this sample are original test material; no private research data is included.',fontname='tiro',fontsize=10.5,lineheight=1.35)
        page.insert_text((49,270),'1. A local reading workflow',fontname='hebo',fontsize=11)
        para='A research reading session moves between the source document and the reader\'s own interpretation. The interface should keep this transition short: a passage can be selected, highlighted and connected to a note without obscuring the surrounding evidence.\n\nThe original PDF remains the reference. An annotation records its page and position, while the notebook stores a separate observation. This separation makes it possible to revisit the exact passage after a new session.\n\nA local library brings documents, reading progress and notes together. Searching returns the original page, rather than an isolated fragment with no visible context.'
        page.insert_textbox((49,286,283,650),para,fontname='tiro',fontsize=10.5,lineheight=1.38)
        page.insert_text((314,270),'2. Paragraph anchors',fontname='hebo',fontsize=11)
        page.insert_textbox((314,286,548,650),'A useful reading workspace lets the document take most of the screen. The outline remains close at hand; notes appear when they are needed. Navigation should not compete with the paper for attention.\n\nText selection must continue to follow the PDF after zooming or rotating. The application therefore stores positions in document coordinates and converts them when rendering the page.\n\nParagraph translation belongs to the next development stage. This preview displays the original PDF and supports local notes; it does not display generated translations or model responses.',fontname='tiro',fontsize=10.5,lineheight=1.38)
        page.draw_line((49,706),(548,706),color=(.78,.79,.80),width=.5)
        page.insert_text((49,727),'Generated test content. Not a published research paper.',fontsize=8,color=(.45,.47,.50))
        page.insert_text((540,790),'1',fontsize=9)
        page=doc.new_page();page.insert_text((50,65),'中文阅读与批注',fontname='china-s',fontsize=20)
        page.insert_textbox((50,110,545,400),'这是一份由 Scholar 在本地生成的界面验证文档，不是已发表论文。\n\n当前预览支持原版 PDF 阅读、目录导航、文字高亮与本地笔记。英中逐段翻译计划在下一阶段接入。\n\n批注与论文原件分开存储，保存笔记不会修改原版 PDF。',fontname='china-s',fontsize=12,lineheight=1.6)
        doc.set_toc([[1,'1. A local reading workflow',1],[1,'2. Paragraph anchors',1],[1,'3. 中文阅读与批注',2]])
        doc.save(source)
sha=hashlib.sha256(source.read_bytes()).hexdigest();dest=library/'papers'/sha/'original.pdf';dest.parent.mkdir(parents=True,exist_ok=True);dest.write_bytes(source.read_bytes())
with sqlite3.connect(library/'scholar.sqlite') as c:
    c.execute("INSERT OR IGNORE INTO papers(id,sha,title,authors,year,collection,tags,status,size,pages,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",('ui-sample',sha,'演示样本 · Reading evidence without losing context','Scholar · 自制测试文档','2026','界面验证','阅读 批注','未读',source.stat().st_size,2,int(time.time()*1000),int(time.time()*1000)))
print('UI sample prepared in isolated preview library')
