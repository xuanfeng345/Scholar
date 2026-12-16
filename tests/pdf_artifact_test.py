import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import pymupdf as pdf


ROOT = Path(__file__).resolve().parents[1]


class PdfArtifactTests(unittest.TestCase):
    def test_worker_diagnostics_do_not_contaminate_the_json_response(self):
        script = ROOT / "sidecars/parser/scholar_parser.py"
        command = """
import pathlib
import runpy
import sys
import types

sys.path.insert(0, str(pathlib.Path(sys.argv[1]).parent))
worker = types.ModuleType("translated_pdf")

def render(manifest):
    import pymupdf
    pymupdf.message("font diagnostic")
    return {"pages": 1}

worker.run = render
sys.modules[worker.__name__] = worker
runpy.run_path(sys.argv[1], run_name="__main__")
"""
        request = {"protocol_version": 1, "method": "pdf_artifact", "manifest": "unused.json"}
        result = subprocess.run(
            [sys.executable, "-c", command, str(script)],
            input=json.dumps(request) + "\n", encoding="utf-8", capture_output=True, timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(json.loads(result.stdout), {"type": "artifact", "data": {"pages": 1}})
        self.assertIn("font diagnostic", result.stderr)

    def call(self, directory, request):
        manifest = directory / "request.json"
        manifest.write_text(json.dumps(request, ensure_ascii=False), encoding="utf-8")
        result = subprocess.run(
            [sys.executable, str(ROOT / "sidecars/parser/scholar_parser.py")],
            input=json.dumps({"protocol_version": 1, "method": "pdf_artifact", "manifest": str(manifest)}) + "\n",
            encoding="utf-8", capture_output=True, timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return json.loads(result.stdout)["data"]

    def test_rotated_crop_protected_regions_and_pair_dimensions(self):
        with tempfile.TemporaryDirectory() as path:
            root = Path(path)
            source, translated, paired = (root / name for name in ("source.pdf", "translated.pdf", "paired.pdf"))
            first, second = "This cached paragraph is independently located.", "It is searchable."
            text = first + " " + second
            equation = "E = m c^2"
            with pdf.open() as document:
                page = document.new_page(width=400, height=360)
                page.insert_textbox(pdf.Rect(61, 45, 340, 99), text, fontsize=12)
                page.insert_text((61, 125), equation, fontsize=12)
                page.draw_rect(pdf.Rect(177, 150, 300, 240), color=(.2, .4, .6), width=2)
                page.set_cropbox(pdf.Rect(20, 15, 390, 340))
                inverse = ~page.transformation_matrix
                blocks = [
                    {"id": name, "page": 0, "original": block[4].strip(), "translation": target,
                     "quads": [list(pdf.Rect(block[:4]) * inverse)]}
                    for name, original, target in [("paragraph", text, "这段译文来自缓存。可以检索。"), ("equation", equation, "错误改写")]
                    for block in page.get_text("blocks") if "".join(block[4].split()) == "".join(original.split())
                ]
                blocks[0]["sentences"] = [
                    {"source":first,"translation":"这段译文来自缓存。"},
                    {"source":second,"translation":"可以检索。"},
                ]
                page.set_rotation(90)
                document.save(source)
            sha = hashlib.sha256(source.read_bytes()).hexdigest()
            result = self.call(root, {"method": "translate_pdf", "path": str(source), "sha": sha,
                "pages": 1, "total": 2, "blocks": blocks, "output": str(translated)})
            self.assertEqual([item["id"] for item in result["anchors"]], ["paragraph"])
            sentences = result["anchors"][0]["sentences"]
            self.assertEqual(len(sentences), 2)
            self.assertLess(sentences[0]["target"][0][2], sentences[1]["target"][0][2])
            self.assertEqual(hashlib.sha256(source.read_bytes()).hexdigest(), sha)
            with pdf.open(source) as a, pdf.open(translated) as b:
                self.assertEqual((a[0].rect, a[0].rotation), (b[0].rect, b[0].rotation))
                self.assertIn("这段译文来自缓存。", b[0].get_text())
                self.assertNotIn(text, b[0].get_text())
                self.assertIn(equation, b[0].get_text())
                self.assertEqual(a[0].get_drawings()[0]["rect"], b[0].get_drawings()[0]["rect"])
                width, height = a[0].rect.width, a[0].rect.height
            self.call(root, {"method": "pair", "path": str(source), "translated": str(translated),
                "mode": "vertical", "gap": 22, "translated_first": True, "output": str(paired)})
            with pdf.open(paired) as document:
                self.assertEqual((document[0].rect.width, document[0].rect.height), (width, 2 * height + 22))
                self.assertIn("这段译文来自缓存。", document[0].get_text())
                self.assertIn("".join(text.split()), "".join(document[0].get_text().split()))

    def test_read_only_inspection_allows_mixed_fonts_but_never_rewrites(self):
        with tempfile.TemporaryDirectory() as path:
            root = Path(path)
            source = root / "mixed.pdf"
            with pdf.open() as document:
                page = document.new_page()
                page.insert_text((70, 80), "Method", fontname="hebo")
                page.insert_text((70, 96), "Success 87.5%", fontname="helv")
                boxes = [list(page.search_for(t)[0] * ~page.transformation_matrix)
                         for t in ("Method", "Success 87.5%")]
                document.save(source)
            original = source.read_bytes()
            request = {"method": "revise", "path": str(source), "page": 0,
                       "target": boxes, "read_only": True}
            text = self.call(root, request)["text"]
            self.assertIn("Method", text)
            self.assertIn("87.5%", text)
            self.assertEqual(original, source.read_bytes())
            # Even a read_only flag must never bypass checks when text is supplied.
            with self.assertRaises(AssertionError):
                self.call(root, {**request, "text": "Edit", "output": str(root / "out.pdf")})
            self.assertFalse((root / "out.pdf").exists())

    def test_revision_only_strokes_bold_text_and_uses_a_thin_stroke(self):
        for font, bold in [("helv", False), ("hebo", True)]:
            with self.subTest(font=font), tempfile.TemporaryDirectory() as path:
                root = Path(path)
                source, revised = root / "source.pdf", root / "revised.pdf"
                text = "This text will be revised."
                with pdf.open() as document:
                    page = document.new_page()
                    page.insert_text((75, 80), text, fontname=font, fontsize=12)
                    page.insert_text((75, 145), "Nearby text stays intact.", fontsize=12)
                    box = page.search_for(text)[0]
                    anchor = list(box * ~page.transformation_matrix)
                    document.save(source)
                self.call(root, {"method": "revise", "path": str(source), "page": 0,
                    "target": [anchor], "text": "校订译文", "output": str(revised)})
                with pdf.open(revised) as document:
                    page = document[0]
                    self.assertIn("校订译文", page.get_text())
                    self.assertIn("Nearby text stays intact.", page.get_text())
                    self.assertNotIn(text, page.get_text())
                    strokes = [span["linewidth"] for span in page.get_texttrace() if span["type"] == 1]
                    self.assertEqual(bool(strokes), bold)
                    self.assertTrue(all(width <= 0.25 for width in strokes))


if __name__ == "__main__":
    unittest.main()
