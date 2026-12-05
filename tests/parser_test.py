"""Real PDF fixtures generated locally; no private or external papers."""
from pathlib import Path
import json
import subprocess
import sys
import tempfile
import unittest
import pymupdf

ROOT = Path(__file__).resolve().parents[1]

def make_pdf(path):
    with pymupdf.open() as doc:
        page = doc.new_page()
        page.insert_text((60, 75), 'Scholar Local Reading Validation', fontsize=20)
        page.insert_text((60, 120), 'Research methods and local annotations.\nEvidence remains on this computer.', fontsize=12)
        page = doc.new_page()
        page.insert_text((60, 75), '人工智能与科学研究', fontname='china-s', fontsize=18)
        page.insert_text((60, 120), '中文短词检索、本地笔记与原文证据。', fontname='china-s', fontsize=12)
        doc.set_toc([[1, '1 Research methods', 1], [1, '2 中文研究', 2]])
        doc.save(path)

class ParserTests(unittest.TestCase):
    def run_parser(self, path, method='parse'):
        return subprocess.run([sys.executable, '-u', str(ROOT/'sidecars/parser/scholar_parser.py')],
            input=json.dumps({'protocol_version': 1, 'request_id': 'test', 'method': method, 'path': str(path)}),
            text=True, encoding='utf-8', capture_output=True, timeout=20)

    def test_real_bilingual_pdf_preserves_source(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/'中文 sample.pdf'
            make_pdf(path)
            original=path.read_bytes()
            result=self.run_parser(path)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            lines=[json.loads(line) for line in result.stdout.splitlines()]
            self.assertEqual([m['page'] for m in lines if m['type']=='page'],[0,1])
            self.assertIn('Research methods',lines[0]['text'])
            self.assertIn('人工智能',lines[1]['text'])
            self.assertEqual(lines[-1]['type'],'result')
            self.assertEqual(path.read_bytes(),original)

    def test_invalid_method_fails_without_false_success(self):
        result=self.run_parser('unused.pdf',method='upload')
        self.assertNotEqual(result.returncode,0)
        self.assertEqual(json.loads(result.stdout)['type'],'error')

    def test_pdf_coordinates_stay_stable_with_rotation_and_crop(self):
        with tempfile.TemporaryDirectory() as tmp:
            original=Path(tmp)/'original.pdf'
            with pymupdf.open() as doc:
                page=doc.new_page(width=600,height=800)
                page.insert_text((70,120),'Stable paragraph coordinates.',fontsize=12)
                page.insert_text((70,155),'A second independent paragraph.',fontsize=12)
                doc.save(original)
            baseline=[m for m in map(json.loads,self.run_parser(original).stdout.splitlines()) if m['type']=='page'][0]
            for angle in (0,90,180,270):
                variant=Path(tmp)/f'crop-{angle}.pdf'
                with pymupdf.open(original) as doc:
                    page=doc[0];page.set_cropbox(pymupdf.Rect(20,30,580,770));page.set_rotation(angle);doc.save(variant)
                before=variant.read_bytes()
                result=self.run_parser(variant)
                self.assertEqual(result.returncode,0,result.stdout+result.stderr)
                page=[m for m in map(json.loads,result.stdout.splitlines()) if m['type']=='page'][0]
                self.assertEqual(page['blocks_version'], 'pdf-blocks-v2')
                self.assertEqual(page['rotation'],angle)
                for actual,expected in zip(page['blocks'],baseline['blocks']):
                    self.assertEqual(actual['text'],expected['text'])
                    self.assertEqual(actual['confidence'],'high')
                    for a,b in zip(actual['quads'][0],expected['quads'][0]):self.assertAlmostEqual(a,b,places=2)
                self.assertEqual(variant.read_bytes(),before)

if __name__=='__main__':
    if '--fixture' in sys.argv:
        output=ROOT/'.build/fixtures';output.mkdir(parents=True,exist_ok=True)
        make_pdf(output/'Scholar-validation.pdf')
        print(output/'Scholar-validation.pdf')
    else:
        unittest.main()
