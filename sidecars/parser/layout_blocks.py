"""Classify PDF text runs before translation and reuse them for PDF write-back."""

import re

import pymupdf as pdf


MATH_FONT = re.compile(r"math|symbol|cmsy|cmmi|cmex|stix|msam|msbm", re.I)
MATH_SIGNS = re.compile(r"∫|∑|∏|√|≠|≤|≥|≈|∞|±|[=^]")
SPECIAL_TOKEN = re.compile(r"</?(?:pad|eos|bos|unk|s)>", re.I)


def line_text(line):
    return "".join(span["text"] for span in line.get("spans", []))


def math_line(line):
    return any(
        MATH_SIGNS.search(span["text"]) or MATH_FONT.search(span["font"])
        for span in line.get("spans", [])
        if span["text"].strip()
    )


def horizontal(line):
    x, y = line.get("dir", (1, 0))
    return abs(x - 1) < .001 and abs(y) < .001


def table_block(lines):
    # At least three baselines with separate horizontal text cells in a single
    # native block. Section numbers and headings can share one baseline.
    rows = []
    for line in lines:
        if not horizontal(line):
            continue
        rect = pdf.Rect(line["bbox"])
        center = (rect.y0 + rect.y1) / 2
        for y, cells in rows:
            if abs(y - center) < 2:
                cells.append(rect)
                break
        else:
            rows.append((center, [rect]))
    return sum(
        len(cells) >= 2
        and any(a.x1 + 5 < b.x0 for a in cells for b in cells)
        for _, cells in rows
    ) >= 3


def figure_regions(page, drawings=None):
    if drawings is None:
        drawings = page.get_drawings()
    area = page.rect.get_area()
    clusters = page.cluster_drawings(drawings=drawings, x_tolerance=4, y_tolerance=6) if drawings else []
    return [pdf.Rect(image["bbox"]) for image in page.get_image_info()] + [
        rect for rect in clusters
        if rect.width > 40 and rect.height > 24 and area * .015 < rect.get_area() < area * .65
    ]


def text_groups(page, sort=False, figures=None):
    if figures is None:
        figures = figure_regions(page)
    for block in page.get_text("dict", sort=sort, flags=pdf.TEXTFLAGS_TEXT)["blocks"]:
        lines = [line for line in block.get("lines", []) if line_text(line).strip()]
        if not lines:
            continue
        if table_block(lines):
            yield lines, False
            continue
        # Single inline formula lines keep their original glyphs. Prose before
        # and after can still be laid out, keeping original line geometry.
        current = []
        for line in lines:
            text = line_text(line).strip()
            rect = pdf.Rect(line["bbox"])
            in_image = any((rect & figure).get_area() > rect.get_area() * .8 for figure in figures)
            footer_number = text.isnumeric() and (
                rect.y0 > page.rect.height * .92 or rect.y1 < page.rect.height * .07
            )
            eligible = (horizontal(line) and not math_line(line) and not in_image
                        and not footer_number and not SPECIAL_TOKEN.fullmatch(text)
                        and any(character.isalpha() for character in text))
            if eligible:
                current.append(line)
            else:
                if current:
                    yield current, True
                    current = []
                yield [line], False
        if current:
            yield current, True
