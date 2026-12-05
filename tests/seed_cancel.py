from pathlib import Path
import hashlib
import json
import sqlite3
import time
import pymupdf
root=Path(__file__).resolve().parents[1]
library=Path(json.loads((root/'.build/qa-session.json').read_text(encoding='utf-8-sig'))['library'])
assert library.resolve().is_relative_to((root/'.build').resolve())
source=root/'.build/fixtures/cancel-validation.pdf'
if not source.exists():
    with pymupdf.open() as doc:
        for i in range(1000):
            page=doc.new_page();page.insert_text((50,60),f'Parser cancellation validation page {i+1}. Local evidence only.')
        doc.save(source)
sha=hashlib.sha256(source.read_bytes()).hexdigest();dest=library/'papers'/sha/'original.pdf';dest.parent.mkdir(parents=True,exist_ok=True);dest.write_bytes(source.read_bytes())
with sqlite3.connect(library/'scholar.sqlite') as c:
    c.execute("INSERT OR IGNORE INTO papers(id,sha,title,size,pages,created,updated) VALUES(?,?,?,?,?,?,?)",('qa-cancel',sha,'取消任务验证样本',source.stat().st_size,1000,int(time.time()*1000),int(time.time()*1000)))
print('Cancellation fixture prepared')
