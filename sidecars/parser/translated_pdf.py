"""Conservative layout writer for original PDFs with a native text layer."""
import json
from pathlib import Path
import re
from hashlib import file_digest
from collections import Counter
from difflib import SequenceMatcher
import unicodedata
from statistics import median

import pymupdf as pdf
from layout_blocks import figure_regions, horizontal, line_text, math_line, text_groups


def compact(text):
    return "".join(c for c in text if not c.isspace() and c not in "\u00ad\u0002")


def box_of(rects):
    result = pdf.Rect(rects[0])
    for rect in rects[1:]:
        result |= rect
    return result


def visible_text_blocks(page, figures):
    return [lines for lines, _ in text_groups(page, figures=figures)]


def overlaps(a, b):
    return (a & b).get_area() > 0.25


FLOW_TOKENS = re.compile(r"WMT +\d{4}|\d+(?:\.\d+)? +BLEU|[a-zA-Z0-9]+(?:[.\-+/][a-zA-Z0-9]+)*| +|.")
CLOSING_PUNCTUATION = "，。！？；：、）》」』】,.!?;:%)]"


def wrap_text(text, font, size, width):
    words = []
    for token in FLOW_TOKENS.findall(text):
        if token in CLOSING_PUNCTUATION and words and not words[-1].endswith(" "):
            words[-1] += token
        else:
            words.append(token)
    lines = []
    line = ""
    used = 0
    for word in words:
        length = font.text_length(word, fontsize=size)
        if line and used + length > width:
            lines.append(line.rstrip())
            line = ""
            used = 0
        if line or not word.isspace():
            line += word
            used += length
    if line:
        lines.append(line.rstrip())
    return "\n".join(lines)


def sentence_boxes(page, parts, clip=None):
    glyphs = []
    for block in page.get_text("rawdict", flags=pdf.TEXTFLAGS_TEXT, clip=clip)["blocks"]:
        for line in block.get("lines", []):
            marker = object()
            for span in line["spans"]:
                for char in span["chars"]:
                    glyphs.extend((value, marker, char["bbox"]) for value in compact(char["c"]))
    chunks = [compact(part) for part in parts]
    if "".join(chunks) != "".join(glyph[0] for glyph in glyphs):
        return None
    start = 0
    result = []
    for chunk in chunks:
        lines = {}
        for _, marker, rect in glyphs[start:start + len(chunk)]:
            if marker not in lines:
                lines[marker] = pdf.Rect(rect)
            else:
                lines[marker] |= pdf.Rect(rect)
        if not lines:
            return None
        result.append(list(lines.values()))
        start += len(chunk)
    return result


def put_translation(page, scratch, item, source, protected, font, font_data):
    matrix = page.transformation_matrix
    rects = [pdf.Rect(q) * matrix for q in item["quads"]]
    area = box_of(rects)
    candidates = [lines for lines in source if compact("\n".join(
        line_text(line) for line in lines
    )) == compact(item["original"]) and overlaps(area, box_of([line["bbox"] for line in lines]))]
    if len(candidates) != 1:
        return None
    lines = candidates[0]
    spans = [span for line in lines for span in line["spans"] if span["text"].strip()]
    if not spans or any(math_line(line) or not horizontal(line) for line in lines):
        return None
    occupied = protected + [pdf.Rect(line["bbox"]) for other in source if other is not lines for line in other]
    if any(overlaps(area, region) for region in occupied):
        return None
    size = min(max(span["size"] for span in spans), 72)
    color = pdf.sRGB_to_pdf(spans[0]["color"])
    fitting_text = " ".join(item["translation"].split())
    if not fitting_text or any(not font.has_glyph(char) for char in set(map(ord, fitting_text))):
        return None
    centered = (len(lines) == 1 and area.width < page.rect.width * .45
                and abs((area.x0 + area.x1 - page.rect.width) / 2) < 5)
    if len(lines) == 1 and not centered and font.text_length(fitting_text, fontsize=size) > area.width:
        edge = min(page.rect.x1 - max(20, page.rect.width * .1), area.x1 + size * 7)
        midpoint = (page.rect.x0 + page.rect.x1) / 2
        if area.x1 < midpoint:
            edge = min(edge, midpoint - 4)
        wider = pdf.Rect(area.x0, area.y0, max(area.x1, edge), area.y1)
        if page.rect.contains(wider) and not any(overlaps(wider, region) for region in occupied):
            area = wider
    # CJK fonts can need more descent space than the original Latin glyph box.
    # Use nearby whitespace for that metric difference without moving other content.
    for above, below in ((0, .7), (0, .4), (.65, 0)):
        taller = area + (0, -size * above, 0, size * below)
        if page.rect.contains(taller) and not any(overlaps(taller, region) for region in occupied):
            area = taller
            break
    # The output is fitted and measured in a scratch page before removing source text.
    tmp = scratch.new_page(width=page.rect.width, height=page.rect.height)
    tmp.insert_font(fontname="ScholarCJK", fontbuffer=font_data)
    floor = min(size, max(6.5, size * .74))
    for step in range(9):
        trial = size + (floor - size) * step / 8
        shape = tmp.new_shape()
        wrapped = wrap_text(fitting_text, font, trial, area.width - .4)
        if shape.insert_textbox(area, wrapped, fontname="ScholarCJK", fontsize=trial,
                                color=color, lineheight=1.12,
                                align=pdf.TEXT_ALIGN_CENTER if centered else pdf.TEXT_ALIGN_LEFT) < 0:
            continue
        shape.commit()
        translated = tmp.get_text("dict", flags=pdf.TEXTFLAGS_TEXT)["blocks"]
        output = [pdf.Rect(line["bbox"]) for block in translated for line in block.get("lines", [])]
        if not output or any(not (area + (-1, -2, 1, 2)).contains(quad) for quad in output):
            return None
        return area, rects, output
    return None


def render(request):
    source_path = Path(request["path"])
    with source_path.open("rb") as stream:
        if file_digest(stream, "sha256").hexdigest() != request["sha"]:
            raise ValueError("PDF 内容已变化，请重新导入或刷新附件")
    by_page = {}
    for item in request["blocks"]:
        by_page.setdefault(item["page"], []).append(item)
    anchors = []
    font = pdf.Font("cjk")
    font_data = font.buffer
    with pdf.open(source_path) as document:
        if document.needs_pass:
            raise ValueError("加密 PDF 暂无法生成译文")
        if document.page_count != request["pages"]:
            raise ValueError("PDF 页数已变化")
        dimensions = [(page.rect, page.rotation) for page in document]
        for number, items in by_page.items():
            page = document[number]
            rotation = page.rotation
            page.set_rotation(0)
            inverse = ~page.transformation_matrix
            drawings = page.get_drawings()
            figures = figure_regions(page, drawings)
            source = visible_text_blocks(page, figures)
            protected = figures + [drawing["rect"] for drawing in drawings
                          if 0 < drawing["rect"].get_area() < page.rect.get_area() * .85]
            with pdf.open() as scratch:
                fits = []
                for item in items:
                    before = len(scratch)
                    result = put_translation(page, scratch, item, source, protected, font, font_data)
                    if result is None:
                        continue
                    area, rects, translated = result
                    fits.append((before, area))
                    for rect in rects:
                        page.add_redact_annot(rect, fill=False, cross_out=False)
                    anchor = {
                        "id": item["id"], "page": number,
                        "source": [list(rect * inverse) for rect in rects],
                        "target": [list(rect * inverse) for rect in translated],
                    }
                    pairs = item.get("sentences", [])
                    if pairs:
                        text_area = box_of(rects) + (-.2, -.2, .2, .2)
                        sources = sentence_boxes(page, [pair["source"] for pair in pairs], text_area)
                        targets = sentence_boxes(scratch[before], [pair["translation"] for pair in pairs])
                        if sources and targets:
                            anchor["sentences"] = [
                                {"source": [list(rect * inverse) for rect in original],
                                 "target": [list(rect * inverse) for rect in translation],
                                 "source_text": pair["source"], "target_text": pair["translation"]}
                                for original, translation, pair in zip(sources, targets, pairs, strict=True)
                            ]
                    anchors.append(anchor)
                if fits:
                    page.apply_redactions(images=0, graphics=0, text=0)
                    for scratch_page, area in fits:
                        page.show_pdf_page(area, scratch, scratch_page, clip=area)
            page.set_rotation(rotation)
        if not anchors:
            raise ValueError("没有能够安全替换的已译段落，原文可以照常阅读")
        document.subset_fonts()
        document.save(request["output"], garbage=3, deflate=True)
    with pdf.open(request["output"]) as result:
        if [(page.rect, page.rotation) for page in result] != dimensions:
            raise ValueError("译文 PDF 的页面尺寸或旋转校验失败")
    return {"pages": len(dimensions), "total": request["total"], "anchors": anchors}


def revision_glyphs(page, regions):
    selected, other, lines = [], [], []
    for block in page.get_text("rawdict", flags=pdf.TEXTFLAGS_TEXT)["blocks"]:
        for line in block.get("lines", []):
            chars = []
            for span in line["spans"]:
                for glyph in span["chars"]:
                    rect = pdf.Rect(glyph["bbox"])
                    center = (rect.tl + rect.br) / 2
                    key = (glyph["c"], tuple(round(value, 2) for value in rect))
                    if any(region.contains(center) for region in regions):
                        chars.append(glyph)
                        if glyph["c"].strip():
                            selected.append((rect, span, line["dir"]))
                    elif glyph["c"].strip():
                        other.append((key, rect))
            if any(glyph["c"].strip() for glyph in chars):
                lines.append(chars)
    return selected, other, lines


def revision_unicode(text):
    return re.sub(r"[\uf900-\ufaff\U0002f800-\U0002fa1f]",
                  lambda match: unicodedata.normalize("NFKC", match[0]), text)


def revision_font(directory, name):
    if not name or Path(name).name != name or Path(name).suffix.lower() not in (".ttf", ".otf"):
        return None
    try:
        return pdf.Font(fontfile=str(Path(directory) / name))
    except (RuntimeError, OSError):
        return None


def preserve_revision(page, scratch, lines, selected, request, text, color):
    directory = request.get("font_directory")
    formats = request.get("target_format") or []
    replacements = text.splitlines()
    if not directory or len(lines) != len(replacements):
        return False

    names = {span["font"] for _, span, _ in selected}
    if len(names) != 1:
        return False
    span_name = next(iter(names))
    if formats:
        fonts = {run["font"] for line in formats for run in line}
        if len(formats) != len(lines) or len(fonts) != 1 or any(len(line) != 1 for line in formats):
            return False
        name = next(iter(fonts))
    else:
        name = next((resource for _, _, _, base, resource, *_ in page.get_fonts()
                     if re.sub(r"^[A-Z]{6}\+", "", base).startswith(span_name)), None)
    font = revision_font(directory, name)
    if not font or not font.name.startswith(span_name):
        return False

    runs = []
    for index, (glyphs, replacement) in enumerate(zip(lines, replacements)):
        start = next(i for i, glyph in enumerate(glyphs) if glyph["c"].strip())
        end = len(glyphs) - next(i for i, glyph in enumerate(reversed(glyphs)) if glyph["c"].strip())
        glyphs = glyphs[start:end]
        x, y = glyphs[0]["origin"]
        size = next((span["size"] for _, span, _ in selected if abs(span["origin"][1] - y) < .05), None)
        if size is None:
            return False
        if formats:
            style = formats[index][0]
            sx, sy = pdf.Point(style["origin"]) * page.transformation_matrix
            if abs(sx - x) > .5 or abs(sy - y) > .5 or abs(style["size"] - size) > .01:
                return False
        original = "".join(glyph["c"] for glyph in glyphs)
        changes = SequenceMatcher(None, revision_unicode(original), replacement, autojunk=False)
        for tag, i, j, a, b in changes.get_opcodes():
            if tag == "equal":
                runs.extend((glyph["origin"], char, size) for glyph, char in zip(glyphs[i:j], original[i:j]) if char.strip())
            elif tag == "insert":
                return False
            elif tag == "replace":
                x, y = glyphs[i]["origin"]
                right = glyphs[j]["origin"][0] if j < len(glyphs) else glyphs[j - 1]["bbox"][2]
                chunk = replacement[a:b]
                if font.text_length(chunk, fontsize=size) > right - x + .2:
                    return False
                runs.append(((x, y), chunk, size))
    if any(not font.has_glyph(ord(char), fallback=False) for _, chunk, _ in runs for char in chunk if char.strip()):
        return False
    trial = scratch.new_page(width=page.rect.width, height=page.rect.height)
    trial.insert_font(fontname="ScholarRevision", fontbuffer=font.buffer)
    shape = trial.new_shape()
    for origin, chunk, size in runs:
        shape.insert_text(origin, chunk, fontname="ScholarRevision", fontsize=size, color=color)
    shape.commit()
    return True


def revision_bounds(page, area, expected):
    bounds = [pdf.Rect(line["bbox"]) for block in page.get_text("dict", flags=pdf.TEXTFLAGS_TEXT)["blocks"]
              for line in block.get("lines", [])]
    if (bounds and all((area + (-.2, -.7, .2, .7)).contains(box) for box in bounds)
            and compact(unicodedata.normalize("NFKC", page.get_text())) == compact(unicodedata.normalize("NFKC", expected))):
        return bounds
    return None


def revise(request):
    with pdf.open(request["path"]) as document:
        page = document[request["page"]]
        rotation = page.rotation
        page.set_rotation(0)
        matrix = page.transformation_matrix
        regions = [pdf.Rect(quad) * matrix for quad in request["target"]]
        selected, other, lines = revision_glyphs(page, regions)
        current = revision_unicode("\n".join("".join(glyph["c"] for glyph in line).strip() for line in lines))
        if not selected or not current.strip():
            raise ValueError("无法可靠读取这一段译文")
        # Older alignment caches only have coordinates. Reading these glyphs
        # does not require the uniform font checks needed for PDF replacement.
        if request.get("read_only") is True and "text" not in request:
            return {"text": current}
        flags = {span["flags"] & 18 for _, span, _ in selected}
        colors = {span["color"] for _, span, _ in selected}
        sizes = [span["size"] for _, span, _ in selected]
        if len(flags) != 1 or 2 in flags or 18 in flags or len(colors) != 1 or any(
            abs(direction[0] - 1) > .02 or abs(direction[1]) > .02
            or re.search(r"math|cmmi|cmsy|symbol", span["font"], re.IGNORECASE)
            for _, span, direction in selected
        ) or max(sizes) > min(sizes) * 1.25:
            raise ValueError("这一段包含公式或混合样式，暂时保留原排版")
        area = box_of([rect for rect, _, _ in selected])
        if not page.rect.contains(area) or any(overlaps(area, rect) for _, rect in other):
            raise ValueError("这一段和周边文字相交，无法安全替换")
        if "text" not in request:
            return {"text": current}
        text = request["text"].strip()
        if compact(text) == compact(current):
            raise ValueError("译文没有变化")
        fitted_text = "\n".join(" ".join(line.split()) for line in text.splitlines())
        font = pdf.Font("cjk")
        size = max(sizes)
        color = pdf.sRGB_to_pdf(next(iter(colors)))
        baselines = sorted({round(span["origin"][1], 2) for _, span, _ in selected})
        spacing = [b - a for a, b in zip(baselines, baselines[1:]) if b - a > size * .65]
        lineheight = min(1.55, max(1.18, median(spacing) / size)) if spacing else 1.18
        bold = flags == {16}
        with pdf.open() as scratch:
            bounds = None
            if preserve_revision(page, scratch, lines, selected, request, text, color):
                bounds = revision_bounds(scratch[0], area, fitted_text)
                if not bounds:
                    scratch.delete_page(0)
            preserved = bounds is not None
            if not preserved and any(not font.has_glyph(ord(char)) for char in text if not char.isspace()):
                raise ValueError("译文字体缺少所需字符")
            for step in range(9) if not preserved else ():
                trial = scratch.new_page(width=page.rect.width, height=page.rect.height)
                trial.insert_font(fontname="ScholarCJK", fontbuffer=font.buffer)
                scaled = size * (1 - .26 * step / 8)
                shape = trial.new_shape()
                wrapped = "\n".join(wrap_text(line, font, scaled, area.width - .4) for line in fitted_text.splitlines())
                if shape.insert_textbox(
                    area, wrapped, fontname="ScholarCJK", fontsize=scaled, color=color,
                    lineheight=lineheight, render_mode=2 if bold else 0,
                    fill=color, border_width=.02 if bold else 0,
                ) < 0:
                    scratch.delete_page(0)
                    continue
                shape.commit()
                bounds = revision_bounds(trial, area, fitted_text)
                if not bounds:
                    scratch.delete_page(0)
                    continue
                break
            if not bounds:
                raise ValueError("译文放不进原段区域，请缩短后再试")
            for rect, _, _ in selected:
                center = (rect.tl + rect.br) / 2
                dot = min(.1, rect.width / 5, rect.height / 5)
                if dot > 0:
                    page.add_redact_annot(pdf.Rect(center.x - dot, center.y - dot, center.x + dot, center.y + dot),
                                          fill=False, cross_out=False)
            page.apply_redactions(images=0, graphics=0, text=0)
            _, remaining, _ = revision_glyphs(page, [])
            if Counter(key for key, _ in remaining) != Counter(key for key, _ in other):
                raise ValueError("无法保留这一段周围的文字，未生成预览")
            # Map the scratch page back to exactly the same PDF coordinates.
            scratch.subset_fonts()
            page.show_pdf_page(area, scratch, 0, clip=area)
            inverse = ~matrix
            quads = [list(rect * inverse) for rect in bounds]
        page.set_rotation(rotation)
        document.save(request["output"], garbage=3, deflate=True)
        return {"target": quads, "preserved": preserved}


def place_paired_page(canvas, rect, document, number):
    page = document[number]
    if not page.get_contents():
        return
    # Work in the unrotated CropBox. Applying rotation at placement avoids
    # clipping rotated source pages to the swapped width and height.
    rotation = page.rotation
    page.set_rotation(0)
    try:
        canvas.show_pdf_page(rect, document, number, rotate=-rotation)
    finally:
        page.set_rotation(rotation)


def pair(request):
    gap = request["gap"]
    if not 0 <= gap <= 120:
        raise ValueError("对照页间距超出范围")
    with pdf.open(request["path"]) as original, pdf.open(request["translated"]) as translated, pdf.open() as output:
        if len(original) != len(translated):
            raise ValueError("原译页数不一致")
        first, second = (translated, original) if request["translated_first"] else (original, translated)
        for number, page in enumerate(first):
            w, h = page.rect.width, page.rect.height
            if page.rect != second[number].rect:
                raise ValueError("原译页面尺寸不一致")
            if request["mode"] == "vertical":
                canvas = output.new_page(width=w, height=h * 2 + gap)
                other = (0, h + gap, w, h * 2 + gap)
            else:
                canvas = output.new_page(width=w * 2 + gap, height=h)
                other = (w + gap, 0, w * 2 + gap, h)
            place_paired_page(canvas, pdf.Rect(0, 0, w, h), first, number)
            place_paired_page(canvas, pdf.Rect(other), second, number)
        output.save(request["output"], garbage=3, deflate=True)
    return {}


def run(manifest):
    request = json.loads(Path(manifest).read_text(encoding="utf-8"))
    method = request["method"]
    if method == "translate_pdf":
        return render(request)
    if method == "pair":
        return pair(request)
    if method == "revise":
        return revise(request)
    if method == "revision_source":
        with pdf.open(request["path"]) as source:
            page = source[request["page"]]
            page.set_rotation(0)
            regions = [pdf.Rect(quad) * page.transformation_matrix for quad in request["source"]]
            _, _, lines = revision_glyphs(page, regions)
            text = "\n".join("".join(glyph["c"] for glyph in line).strip() for line in lines)
            passages = []
            if request["context"]:
                for context_page in source:
                    passages.extend([context_page.number + 1, block[4]] for block in context_page.get_text("blocks")
                                    if block[6] == 0 and len(block[4].strip()) >= 50)
            return {"text": text, "passages": passages}
    if method == "validate_advanced_pdf":
        language = request.get("target_lang", "zh-Hans")
        scripts = {
            "zh-Hans": r"[\u3400-\u9fff]", "zh-Hant": r"[\u3400-\u9fff]",
            "ja": r"[\u3040-\u30ff]", "ko": r"[\uac00-\ud7af]", "ru": r"[\u0400-\u04ff]",
        }
        script = re.compile(scripts[language]) if language in scripts else None
        with pdf.open(request["path"]) as source, pdf.open(request["translated"]) as target:
            if (
                not target.is_pdf or target.needs_pass or target.is_repaired
                or len(source) != len(target) or len(target) != request["pages"]
            ):
                raise ValueError("高级排版返回的 PDF 无法正常打开，或页数与原文不一致")
            if any(a.rect != b.rect or a.rotation != b.rotation for a, b in zip(source, target)):
                raise ValueError("高级排版返回的 PDF 页面尺寸或旋转与原文不一致")
            def changed(a, b):
                original, translated = a.get_text(), b.get_text()
                if script:
                    return len(script.findall(translated)) > len(script.findall(original))
                words = re.compile(r"[^\W\d_]{2,}")
                return bool(set(words.findall(translated.casefold())) - set(words.findall(original.casefold())))

            if not any(changed(a, b) for a, b in zip(source, target)):
                raise ValueError("高级排版返回的 PDF 中未检测到所选语言的译文")
            return {"pages": len(target), "total": 0, "anchors": [], "advanced": True}
    raise ValueError("不支持的 PDF 排版请求")
