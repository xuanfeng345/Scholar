"""Build local page anchors from BabelDOC stage captures."""

import json
import math
import re
import sys
from pathlib import Path

import orjson
from pyzstd import open as open_zstd


def paragraph_lines(parts, formats=None, rendered=None):
    """Coalesce the engine's glyph boxes into one hit region per rendered line."""
    lines = []
    for part in parts:
        line = part.get("pdf_line") or part.get("pdf_same_style_characters")
        glyphs = line.get("pdf_character", []) if line else [part.get("pdf_character")]
        for glyph in glyphs:
            if rendered is not None and glyph and not glyph.get("vertical"):
                # Typesetting's paragraph.unicode still has <b1> placeholders.
                # Collect the actual printed characters, including formula runs.
                rendered.append(glyph.get("char_unicode") or "")
            if not glyph or glyph.get("vertical") or not (glyph.get("char_unicode") or "").strip():
                continue
            box = glyph.get("box") or {}
            values = [box.get(key) for key in ("x", "y", "x2", "y2")]
            if not all(isinstance(value, (float, int)) and math.isfinite(value) for value in values):
                continue
            x, y, x2, y2 = values
            if x2 <= x or y2 <= y:
                continue
            previous = lines[-1] if lines else None
            if previous and abs(y - previous[1]) <= max(1, (y2 - y) * .35) and x >= previous[0] - 1:
                previous[0] = min(previous[0], x)
                previous[1] = min(previous[1], y)
                previous[2] = max(previous[2], x2)
                previous[3] = max(previous[3], y2)
            else:
                lines.append(values)
                if formats is not None:
                    formats.append([])
            if formats is not None:
                style = glyph.get("pdf_style") or {}
                font, size = style.get("font_id"), style.get("font_size")
                if not isinstance(font, str) or not isinstance(size, (int, float)) or not math.isfinite(size) or size <= 0:
                    continue
                paint = (style.get("graphic_state") or {}).get("passthrough_per_char_instruction") or ""
                runs = formats[-1]
                if runs and (font, round(size, 3), paint) == (runs[-1]["font"], runs[-1]["size"], runs[-1]["paint"]):
                    continue
                runs.append({"font": font, "size": round(size, 3), "paint": paint,
                             "origin": [round(x, 3), round(y, 3)]})
    return lines


PAGE_END = re.compile(rb"\n {6}\}(,\n {6}\{|\n {4}\])")
PAGE_NUMBER = re.compile(rb'\n {8}"page_number": (\d+)[,\n]')
PARAGRAPHS = b'\n        "pdf_paragraph": ['


def captured_pages(path):
    # BabelDOC 0.7.1 writes these snapshots as pretty-printed JSON. Read one page at
    # a time and decode only its paragraph array. The other fields contain large
    # copies of glyph and PDF drawing data that the alignment never uses.
    with open_zstd(path, "rb") as stream:
        header = b"".join(stream.readline(256) for _ in range(3))
        if header == b'{\n  "document": {\n    "page": []\n':
            return
        if header != b'{\n  "document": {\n    "page": [\n':
            raise ValueError("Unexpected BabelDOC stage capture format")
        buffer = bytearray()
        offset = 0
        while chunk := stream.read(512 * 1024):
            buffer.extend(chunk)
            while end := PAGE_END.search(buffer, offset):
                entry = memoryview(buffer)[:end.start()]
                number = PAGE_NUMBER.search(entry)
                if number is None:
                    raise ValueError("BabelDOC capture page number is missing")
                page = int(number.group(1))
                del number
                start = buffer.find(PARAGRAPHS, 0, end.start())
                paragraphs = []
                if start >= 0:
                    start += len(PARAGRAPHS) - 1
                    if buffer[start + 1] == ord("]"):
                        stop = start + 2
                    else:
                        stop = buffer.find(b"\n        ]", start, end.start())
                        if stop < 0:
                            raise ValueError("Unterminated BabelDOC paragraph array")
                        stop += len(b"\n        ]")
                    paragraphs = orjson.loads(entry[start:stop])
                del entry
                last = end.group(1).endswith(b"]")
                consumed = end.end()
                del end
                del buffer[:consumed]
                yield page, paragraphs
                if last:
                    return
                offset = 0
            offset = max(0, len(buffer) - 32)
        raise ValueError("Incomplete BabelDOC stage capture")


def captured_paragraphs(paragraphs):
    result = {}
    ambiguous = set()
    for paragraph in paragraphs:
        paragraph_id = paragraph.get("debug_id")
        if not paragraph_id or paragraph.get("vertical"):
            continue
        if paragraph_id in result:
            ambiguous.add(paragraph_id)
            continue
        result[paragraph_id] = paragraph
    return {key: item for key, item in result.items() if key not in ambiguous}


def write_alignment(capture, destination, language="zh-Hans"):
    scripts = {
        "zh-Hans": r"[\u3400-\u9fff]", "zh-Hant": r"[\u3400-\u9fff]",
        "ja": r"[\u3040-\u30ff\u3400-\u9fff]",
        "ko": r"[\uac00-\ud7af]",
        "ru": r"[\u0400-\u04ff]",
    }
    alphabet = re.compile(scripts.get(language, r"[^\W\d_]"))
    pages = {}
    matched = False
    for file in sorted(capture.glob("*/part-*/paragraph.json.zst")):
        rendered = file.with_name("typesetting.json.zst")
        if not rendered.is_file():
            continue
        matched = True
        for (page, original), (target_page, translated) in zip(
            captured_pages(file), captured_pages(rendered), strict=True
        ):
            if page != target_page:
                raise ValueError("BabelDOC stage capture pages do not match")
            before = captured_paragraphs(original)
            after = captured_paragraphs(translated)
            for paragraph_id, paragraph in before.items():
                counterpart = after.get(paragraph_id)
                if counterpart is None:
                    continue
                text = counterpart.get("unicode") or ""
                if (paragraph.get("unicode") or "").strip() == text.strip() or not alphabet.search(text):
                    continue
                source = paragraph_lines(paragraph.get("pdf_paragraph_composition", []))
                formats, glyphs = [], []
                target = paragraph_lines(counterpart.get("pdf_paragraph_composition", []), formats, glyphs)
                if source and target:
                    pages.setdefault(page, []).append({
                        "id": f"babel:{page}:{paragraph_id}", "page": page,
                        "source": source, "target": target, "target_format": formats,
                        "source_text": (paragraph.get("unicode") or "").strip(),
                        "target_text": "".join(glyphs).strip(),
                    })
    if not matched:
        raise ValueError("No complete BabelDOC stage captures")
    for page, anchors in pages.items():
        (destination / f"{page}.json").write_text(
            json.dumps(anchors, separators=(",", ":")), encoding="utf-8"
        )


if __name__ == "__main__":
    write_alignment(Path(sys.argv[1]), Path(sys.argv[2]), *sys.argv[3:])
