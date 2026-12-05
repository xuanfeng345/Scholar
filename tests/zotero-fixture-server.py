"""Official Local API-shaped deterministic fixture. Not the Zotero application.
Only self-authored PDFs are used; all responses stay on loopback.
"""
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import urlparse, parse_qs
import json, threading, time, pymupdf

ROOT = Path(__file__).resolve().parents[1]
QA = ROOT / '.build/qa'
QA.mkdir(parents=True, exist_ok=True)
CONTROL = QA / 'zotero-fixture-control.json'
LOG = QA / 'zotero-fixture-requests.json'
PDF = ROOT / '.build/fixtures/Zotero-original-fixture.pdf'
PDF.parent.mkdir(parents=True, exist_ok=True)
if not PDF.exists():
    with pymupdf.open() as doc:
        page = doc.new_page()
        page.insert_text((48, 70), 'Original Zotero integration fixture', fontname='hebo', fontsize=19)
        page.insert_textbox((48, 115, 540, 310), 'This PDF is authored locally for Scholar integration tests. It is not a published paper.\n\nThe reader preserves the original evidence. Translation and annotations are stored separately. PDF navigation must continue offline.\n\nA second item may refer to this same PDF without making another managed copy.', fontname='tiro', fontsize=12, lineheight=1.5)
        page = doc.new_page()
        page.insert_text((48, 70), '本地附件与离线阅读验证', fontname='china-s', fontsize=19)
        page.insert_textbox((48, 110, 540, 370), '这是本地生成的测试文件，不是用户论文。\n\nZotero 负责文献管理，Scholar 保存阅读进度、译文与批注。\n\n解除关联或删除 Scholar 记录不得删除 Zotero 原件。', fontname='china-s', fontsize=12, lineheight=1.6)
        doc.set_toc([[1, 'Original evidence', 1], [1, '本地附件', 2]])
        doc.save(PDF)

requests = []
lock = threading.Lock()

def parent(key, title, collection, version=1):
    return {'key': key, 'version': version, 'library': {'type': 'user', 'id': 42}, 'data': {
        'key': key, 'version': version, 'itemType': 'journalArticle', 'title': title,
        'creators': [{'creatorType': 'author', 'firstName': 'Fixture', 'lastName': 'Author'}],
        'date': '2026-11-11', 'DOI': '10.0000/local-test-only', 'abstractNote': 'Self-authored local integration material.',
        'tags': [{'tag': '自制样本'}], 'collections': [collection]}}

def attachment(key, item):
    return {'key': key, 'version': 1, 'library': {'type': 'user', 'id': 42}, 'data': {
        'key': key, 'version': 1, 'itemType': 'attachment', 'parentItem': item,
        'title': '测试原始 PDF', 'contentType': 'application/pdf', 'linkMode': 'imported_file',
        'path': 'storage:Zotero-original-fixture.pdf'}}

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_): pass
    def do_GET(self):
        control = json.loads(CONTROL.read_text(encoding='utf-8-sig')) if CONTROL.exists() else {}
        if control.get('mode') == 'offline':
            self.close_connection = True
            return
        time.sleep(control.get('delay', 0))
        server = control.get('server', 'fixture-A')
        with lock:
            requests.append({'method': 'GET', 'path': self.path, 'server': server, 'pin': self.headers.get('Zotero-Server-ID')})
            LOG.write_text(json.dumps(requests, ensure_ascii=False, indent=2), encoding='utf-8')
        status = 200
        if control.get('mode') == 'disabled': status = 403
        if self.headers.get('Zotero-Server-ID') and self.headers['Zotero-Server-ID'] != server: status = 412
        parsed = urlparse(self.path)
        query = parse_qs(parsed.query)
        revision = control.get('revision', 1)
        title = 'Zotero 原位阅读样本' if server == 'fixture-A' else '另一个数据库中的同名键'
        if revision > 1: title += ' · 元数据已更新'
        objects = [parent('PAPER001', title, 'COLL0002', revision), attachment('ATTACH01', 'PAPER001'),
                   parent('PAPER002', '相同 PDF 的另一个关联条目', 'COLL0001'), attachment('ATTACH02', 'PAPER002')]
        if control.get('deleted'): objects = [o for o in objects if o['key'] not in ('PAPER001', 'ATTACH01')]
        collections = [
            {'key': 'COLL0001', 'version': 1, 'data': {'key': 'COLL0001', 'name': '研究方法', 'parentCollection': False}},
            {'key': 'COLL0002', 'version': 1, 'data': {'key': 'COLL0002', 'name': '子集合', 'parentCollection': 'COLL0001'}}]
        if parsed.path == '/api/': body = b'Local API fixture is running'
        elif parsed.path.endswith('/file/view/url'):
            body = control.get('file_url', PDF.resolve().as_uri()).encode('utf-8')
        else:
            source = collections if '/collections' in parsed.path else objects
            if query.get('format') == ['versions']: value = {o['key']: o['version'] for o in source}
            elif '/collections/' in parsed.path: value = next(o for o in source if o['key'] == parsed.path.split('/')[-1])
            else:
                keys = query.get('itemKey', [''])[0].split(',')
                value = [o for o in source if o['key'] in keys]
            body = json.dumps(value, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.send_header('Zotero-API-Version', control.get('api', '3'))
        self.send_header('Zotero-Schema-Version', '999')
        if control.get('mode') != 'legacy': self.send_header('Zotero-Server-ID', server)
        self.send_header('Content-Type', 'text/plain' if parsed.path.endswith('/file/view/url') else 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        try: self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError): pass

if __name__ == '__main__':
    # Refuse to start if the real Zotero application already occupies its port.
    ThreadingHTTPServer(('127.0.0.1', 23119), Handler).serve_forever()
