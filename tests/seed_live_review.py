"""Explicit live review only: public PDFs and encrypted model settings, never private papers."""
from pathlib import Path
import hashlib,json,os,sqlite3,time,uuid
import pymupdf
assert os.environ.get('SCHOLAR_LIVE_REVIEW')=='1'
root=Path(__file__).resolve().parents[1]
session=json.loads((root/'.build/live-review-session.json').read_text(encoding='utf-8-sig'))
library=Path(session['library']).resolve()
assert library.is_relative_to((root/'.build/live-review').resolve())
source=root/'releases/Scholar-0.1.0-preview/Library/scholar.sqlite'
with sqlite3.connect(source.as_uri()+'?mode=ro',uri=True) as original:
    row=original.execute("SELECT value FROM settings WHERE key='ai.providers'").fetchone()
    profiles=json.loads(row[0]) if row else []
    # Prefer the user's existing official DeepSeek connection; do not guess a new route or model.
    from urllib.parse import urlsplit
    profiles=[p for p in profiles if urlsplit(p.get('endpoint','')).hostname=='api.deepseek.com'][:1]
    assert profiles, 'No configured official DeepSeek connection'
    with sqlite3.connect(library/'scholar.sqlite') as target:
        target.execute("INSERT OR REPLACE INTO settings VALUES('ai.providers',?)",(json.dumps(profiles),))
        for provider in profiles:
            setting='ai.secret.'+provider['id']
            encrypted=original.execute('SELECT value FROM settings WHERE key=?',(setting,)).fetchone()
            if encrypted: target.execute('INSERT OR REPLACE INTO settings VALUES(?,?)',(setting,encrypted[0]))
manifest={'provider_id':profiles[0]['id'],'papers':[]}
for filename,title,authors,year in [('attention-is-all-you-need.pdf','Attention Is All You Need','Ashish Vaswani et al.','2017'),('adam-1412.6980.pdf','Adam: A Method for Stochastic Optimization','Diederik P. Kingma; Jimmy Ba','2015')]:
    path=root/'.build/fixtures'/filename
    if not path.exists(): continue
    binary=path.read_bytes();sha=hashlib.sha256(binary).hexdigest()
    folder=library/'papers'/sha;folder.mkdir(parents=True,exist_ok=True)
    (folder/'original.pdf').write_bytes(binary)
    with pymupdf.open(path) as document: pages=document.page_count
    item=str(uuid.uuid4());now=int(time.time()*1000)
    with sqlite3.connect(library/'scholar.sqlite') as target:
        existing=target.execute('SELECT id FROM papers WHERE sha=?',(sha,)).fetchone()
        if existing:item=existing[0]
        else:target.execute('INSERT INTO papers(id,sha,title,authors,year,size,pages,created,updated) VALUES(?,?,?,?,?,?,?,?,?)',(item,sha,title,authors,year,len(binary),pages,now,now))
    manifest['papers'].append({'id':item,'sha':sha,'title':title,'filename':filename,'pages':pages})
(root/'.build/qa/live-manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2),encoding='utf-8')
print('Public PDF review library ready; encrypted credentials copied without disclosure.')
