"""Loopback-only protocol fixture. Deterministic test strings, NOT a model."""
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from pathlib import Path
import json, time, threading, os
ROOT = Path(__file__).resolve().parents[1]
PREFIX = os.environ.get('SCHOLAR_FIXTURE_PREFIX','ai-fixture')
assert PREFIX.replace('-','').isalnum()
LOG = ROOT / f'.build/qa/{PREFIX}-requests.json'
CONTROL = ROOT / f'.build/qa/{PREFIX}-control.json'
lock = threading.Lock()
requests = []

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_): pass
    def do_POST(self):
        payload = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        if self.path == '/translate':
            control = json.loads(CONTROL.read_text(encoding='utf-8')) if CONTROL.exists() else {}
            assert payload['source'] == 'auto' and payload['target'] == 'zh' and isinstance(payload['q'], list)
            with lock:
                requests.append({'path': self.path, 'paragraphs': len(payload['q'])})
                LOG.write_text(json.dumps(requests, ensure_ascii=False, indent=2), encoding='utf-8')
            translations = ['这是一段本地机器翻译协议测试译文。' for _ in payload['q']]
            if control.get('drop_batch_translation') and len(translations) > 1:
                translations.pop()
            data = json.dumps({'translatedText': translations}).encode()
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        # Only generated test data is recorded; never log Authorization.
        content = payload['messages'][1]['content']
        discovery = '书目元数据检索改写' in payload['messages'][0]['content']
        selected = {'question':content} if discovery else json.loads(content)
        with lock:
            requests.append({'path':self.path,'model':payload['model'],'selected':selected})
            LOG.write_text(json.dumps(requests,ensure_ascii=False,indent=2),encoding='utf-8')
        control = json.loads(CONTROL.read_text(encoding='utf-8')) if CONTROL.exists() else {}
        time.sleep(control.get('delay',0))
        blocks = selected.get('blocks', [])
        if discovery:
            result = {'queries': ['deep residual learning for image recognition image classification skip connections very deep neural network training']}
        elif 'evidence' in selected:
            source = selected['evidence'][0]
            result = {'status': 'supported', 'sections': [{'title': '原文依据', 'text': '这是本地协议样本，用于验证问答、引用和记录保存，不代表真实模型的论文理解质量。', 'basis': 'source', 'evidence': [{'block_id': source['id'], 'quote': source['text'][:120]}]}]}
            keys = {'formula':['symbols','derivation','meaning','method'],'report':['metadata','problem','contributions','architecture','formulas','experiments','results','ablations','limitations','improvements','reproduction']}.get(selected.get('task'),[])
            if keys:
                import copy
                template=result['sections'][0]
                result['sections']=[dict(copy.deepcopy(template),key=key,title=key,basis='inference' if key=='improvements' else 'source') for key in keys]
                if control.get('analysis_missing'): result['sections'].pop()
                if control.get('analysis_wrong_basis') and selected.get('task')=='report': result['sections'][9]['basis']='source'
            if control.get('qa_wrong_id'): result['sections'][0]['evidence'][0]['block_id'] = 'unknown-block'
            if control.get('qa_bad_quote'): result['sections'][0]['evidence'][0]['quote'] = 'This invented evidence does not appear in the selected paper.'
            if control.get('qa_number'): result['sections'][0]['text'] = '本文准确率为 999999.99%。'
            if control.get('qa_insufficient'): result = {'status': 'insufficient', 'sections': [{'title': '证据不足', 'text': '当前原文没有提供这项信息，无法从论文证据中可靠判断。', 'basis': 'uncertain', 'evidence': []}]}
            if control.get('qa_insufficient') and keys:
                result['sections']=[{'key':key,'title':key,'text':'当前证据无法可靠识别，请核对原文。','basis':'uncertain','evidence':[]} for key in keys]
        elif '仅总结这些选段' in payload['messages'][0]['content']:
            result = {'points':[{'text':'此选段强调阅读时保留证据与上下文。','evidence':[{'block_id':blocks[0]['id'],'quote':blocks[0]['quote'][:120]}]}]}
            if control.get('bad_evidence'): result['points'][0]['evidence'][0]['quote']='This invented statement does not occur in the selected passage.'
        else:
            result={'blocks':[{'id':b['id'],'translation':control.get('translation','阅读证据时保留上下文。'),'uncertain_terms':[]} for b in blocks]}
            for source, block in zip(blocks, result['blocks']):
                if source['quote'].startswith('Page ') and '. A distinct cache' in source['quote']:
                    lead, text = source['quote'].split('. ', 1)
                    block['sentences'] = [
                        {'source':lead + '.', 'translation':'这是定位样本。'},
                        {'source':text, 'translation':block['translation']},
                    ]
                    block['translation'] = '这是定位样本。' + block['translation']
            if control.get('wrong_id'): result['blocks'][0]['id']='unknown-block'
            if control.get('changed_number'): result['blocks'][0]['translation'] += ' 准确率为 99%。'
        if selected.get('task') == 'ask' and control.get('followups'):
            result['followups'] = control['followups']
        data=json.dumps({'choices':[{'finish_reason':'stop','message':{'content':json.dumps(result,ensure_ascii=False)}}]},ensure_ascii=False).encode('utf-8')
        status=control.get('status',200)
        self.send_response(status);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(data)));self.end_headers()
        try:self.wfile.write(data)
        except (BrokenPipeError,ConnectionResetError,ConnectionAbortedError):pass

if __name__=='__main__':
    LOG.parent.mkdir(exist_ok=True,parents=True)
    CONTROL.write_text('{}',encoding='utf-8');LOG.write_text('[]',encoding='utf-8')
    ThreadingHTTPServer(('127.0.0.1',int(os.environ.get('SCHOLAR_FIXTURE_PORT','9340'))),Handler).serve_forever()
