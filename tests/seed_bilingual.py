"""Self-authored multi-column, rotated/cropped and scanned PDFs plus a public arXiv reader fixture."""
from pathlib import Path
import hashlib,json,sqlite3,time,sys
import pymupdf
ROOT=Path(__file__).resolve().parents[1]
session_path=Path(sys.argv[1]) if len(sys.argv)>1 else ROOT/'.build/bilingual-review-session.json'
session=json.loads(session_path.read_text(encoding='utf-8-sig'))
library=Path(session['library']);assert any(library.resolve().is_relative_to((ROOT/root).resolve()) for root in ('.build/bilingual-review','.build/questions-review'))
fixtures=ROOT/'.build/fixtures';fixtures.mkdir(exist_ok=True)
def seed(path,item,title):
    binary=path.read_bytes();sha=hashlib.sha256(binary).hexdigest();target=library/'papers'/sha/'original.pdf';target.parent.mkdir(parents=True,exist_ok=True);target.write_bytes(binary)
    with pymupdf.open(path) as pdf:pages=pdf.page_count
    with sqlite3.connect(library/'scholar.sqlite') as c:
        c.execute('INSERT OR IGNORE INTO papers(id,sha,title,size,pages,created,updated) VALUES(?,?,?,?,?,?,?)',(item,sha,title,len(binary),pages,int(time.time()*1000),int(time.time()*1000)))
    return sha
if '--public-qa' in sys.argv:
    seed(fixtures/'attention-is-all-you-need.pdf','public-fixture','Attention Is All You Need')
    seed(fixtures/'adam-1412.6980.pdf','adam-public-fixture','Adam: A Method for Stochastic Optimization')
    sys.exit(0)
source=fixtures/'Bilingual-link-fixture.pdf'
with pymupdf.open() as doc:
    page=doc.new_page()
    page.insert_text((48,65),'Bilingual reading and stable evidence',fontname='hebo',fontsize=18)
    page.insert_textbox((48,110,278,300),'Original text stays connected to its translation. The source paragraph keeps a stable identity, page number and PDF coordinates.\n\nClicking a saved translation should return to the evidence without making another model request.',fontname='tiro',fontsize=12,lineheight=1.4)
    page.insert_textbox((316,110,548,300),'A separate column carries a different argument. Reading order and paragraph identity must remain distinct across columns.\n\nLocal annotations and translation history survive changes to the window layout.',fontname='tiro',fontsize=12,lineheight=1.4)
    page.insert_text((90,640),'Rotated baseline needs manual verification',fontsize=11,rotate=90)
    image=page.get_pixmap(matrix=pymupdf.Matrix(1,1)).tobytes('png')
    block=next(b for b in page.get_text('dict')['blocks'] if b.get('type')==0 and ''.join(s['text'] for s in b['lines'][0]['spans']).startswith('Original text'))
    legacy={'id':'','page':0,'quote':'\n'.join(''.join(s['text'] for s in line['spans']) for line in block['lines']).strip(),'quads':[list(pymupdf.Rect(line['bbox'])*~page.transformation_matrix) for line in block['lines']]}
    page=doc.new_page()
    page.insert_text((70,130),'Crop and rotation preserve source coordinates.',fontsize=12)
    page.insert_text((70,180),'Second page evidence remains local.',fontsize=12)
    page.set_cropbox(pymupdf.Rect(20,30,575,812));page.set_rotation(90)
    page=doc.new_page();page.insert_image(page.rect,stream=image)
    doc.set_toc([[1,'Original bilingual anchors',1],[1,'Cropped and rotated page',2],[1,'Scanned page',3]])
    doc.save(source)
scan=fixtures/'Bilingual-scan-only.pdf'
with pymupdf.open() as doc:
    page=doc.new_page();page.insert_image(page.rect,stream=image);doc.save(scan)
manifest={'legacy_source':legacy,'self_sha':seed(source,'bilingual-fixture','双语联动 · 自制定位样本'),'scan_sha':seed(scan,'scan-fixture','扫描页 · 无文字测试样本')}
document=fixtures/'Bilingual-document-fixture.pdf'
with pymupdf.open() as doc:
    for number in range(3):
        page=doc.new_page()
        for paragraph in range(6):
            page.insert_text((55,90+paragraph*106),
                f'Page {number+1}, paragraph {paragraph+1}. A distinct cache entry holds this evidence.',
                fontsize=12)
    doc.save(document)
manifest['document_sha']=seed(document,'document-fixture','全文翻译 · 续译测试样本')
public=fixtures/'attention-is-all-you-need.pdf'
if public.exists():manifest['public_sha']=seed(public,'public-fixture','公开论文 · Attention Is All You Need')
(ROOT/'.build/qa/bilingual-manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2),encoding='utf-8')
print('Bilingual fixtures prepared in isolated library')
