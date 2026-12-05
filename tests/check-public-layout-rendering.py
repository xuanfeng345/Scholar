"""Render source and output pages, and compare figure, table and formula pixels."""
import json
from pathlib import Path

import pymupdf


FOLDER = Path("output/pdf/public-layout-qa")
with (FOLDER / "results.json").open(encoding="utf-8") as reader:
    cases = json.load(reader)

for item in cases:
    with pymupdf.open(item["source"]) as original, pymupdf.open(item["output"]) as translated:
        assert len(original) == len(translated)
        assert [(p.rect, p.rotation) for p in original] == [(p.rect, p.rotation) for p in translated]
        render_pages = [5, 12] if item["title"] == "Transformer" else [5]
        for number in render_pages:
            for name, document in (("source", original), ("translated", translated)):
                document[number].get_pixmap(matrix=pymupdf.Matrix(1.35, 1.35), annots=False).save(
                    FOLDER / f"{item['title']}-{number+1}-{name}.png"
                )
        if item["title"] != "Transformer":
            continue
        for label, number, bounds in [
            ("attention diagram", 12, (108, 105, 506, 296)),
            ("table body", 5, (119, 110, 493, 187)),
            ("display equations", 5, (222, 330, 389, 369)),
        ]:
            a, b = [doc[number].get_pixmap(clip=pymupdf.Rect(bounds), annots=False).samples
                    for doc in (original, translated)]
            difference = sum(a_value != b_value for a_value, b_value in zip(a, b)) / len(a)
            print(label, round(difference * 100, 4), "% changed color channels")
            assert difference < .001, f"Unexpected visual change in {label}"
