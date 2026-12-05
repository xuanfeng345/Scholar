"""Seed only the isolated QA library with an original, generated PDF."""
from pathlib import Path
import hashlib
import json
import shutil
import sqlite3
import time
from parser_test import make_pdf
root=Path(__file__).resolve().parents[1]
library=Path(json.loads((root/'.build/qa-session.json').read_text(encoding='utf-8-sig'))['library'])
assert library.resolve().is_relative_to((root/'.build').resolve())
source=root/'.build/fixtures/Scholar-validation.pdf'
source.parent.mkdir(parents=True,exist_ok=True)
if not source.exists(): make_pdf(source)
sha=hashlib.sha256(source.read_bytes()).hexdigest()
dest=library/'papers'/sha/'original.pdf';dest.parent.mkdir(parents=True,exist_ok=True)
shutil.copyfile(source,dest)
with sqlite3.connect(library/'scholar.sqlite') as c:
    c.execute("DELETE FROM annotations WHERE paper_id='qa-validation'")
    c.execute("DELETE FROM reading WHERE paper_id='qa-validation'")
    c.execute("DELETE FROM search WHERE paper_id='qa-validation'")
    c.execute("DELETE FROM pages WHERE paper_id='qa-validation'")
    c.execute("UPDATE papers SET indexed=0,status='未读' WHERE id='qa-validation'")
    c.execute("INSERT OR IGNORE INTO papers(id,sha,title,authors,year,collection,tags,status,size,pages,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",('qa-validation',sha,'验证样本 · 自制英中科研阅读 PDF','Scholar 本地测试','2026','验证样本','本地 英中','未读',source.stat().st_size,2,int(time.time()*1000),int(time.time()*1000)))
print('Seeded generated fixture in isolated QA library')
