"""Generate the free-form Scholar ribbon desktop icon."""

from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parents[1] / "src-tauri" / "icons"
SIZE = 768
SCALE = SIZE / 24
FACETS = (
    ((27, 27, 27), ((2.90, 8.70), (14.25, 3.35), (21.30, 6.35),
                    (17.14, 8.35), (14.28, 7.15), (7.12, 10.53))),
    ((223, 223, 223), ((2.90, 8.70), (7.12, 10.53), (21.10, 15.26),
                       (16.75, 17.32), (2.90, 12.72))),
    ((37, 37, 37), ((21.10, 15.26), (21.10, 19.05), (9.78, 22.00),
                    (2.70, 18.94), (6.86, 16.94), (9.73, 18.17), (16.75, 17.32))),
)
PAPER_LINES = (
    "Abstract. Observations were recorded under the same conditions.",
    "Measurements were repeated and compared across the samples.",
    "The analysis followed a consistent procedure for each group.",
    "Methods. Samples were evaluated using a common set of criteria.",
    "Results. Estimates and uncertainty are reported together.",
    "Discussion. The findings are interpreted in light of the assumptions.",
    "The original records are available for independent review.",
    "References. Supporting information accompanies the analysis.",
)


def add_paper_type(art, middle_outline):
    field = Image.new("RGBA", (round(23 * SCALE), round(5.15 * SCALE)))
    draw = ImageDraw.Draw(field)
    regular = ImageFont.truetype("georgia.ttf", 14)
    bold = ImageFont.truetype("georgiab.ttf", 15)
    for column in range(2):
        for row in range(8):
            words = PAPER_LINES[(row + 2 + column * 3) % len(PAPER_LINES)].split()
            headline = row in (0, 4)
            font = bold if headline else regular
            while len(words) > 1 and draw.textlength(" ".join(words), font=font) > 10.4 * SCALE:
                words.pop()
            draw.text(((0.28 + 11.3 * column) * SCALE, (0.13 + 0.59 * row) * SCALE),
                      " ".join(words), font=font, fill=(88, 86, 83, 154 if headline else 130))

    rotated = field.rotate(-19, Image.Resampling.BICUBIC, expand=True)
    texture = Image.new("RGBA", art.size)
    texture.alpha_composite(rotated, (round(12 * SCALE) - rotated.width // 2,
                                     round(12.5 * SCALE) - rotated.height // 2))
    face = Image.new("L", art.size)
    ImageDraw.Draw(face).polygon(middle_outline, fill=255)
    texture.putalpha(Image.composite(texture.getchannel("A"), Image.new("L", art.size), face))
    art.alpha_composite(texture)


def render():
    art = Image.new("RGBA", (SIZE, SIZE))
    draw = ImageDraw.Draw(art)
    for index, (color, outline) in enumerate(FACETS):
        polygon = [(x * SCALE, (y - 0.65) * SCALE) for x, y in outline]
        draw.polygon(polygon, fill=(*color, 255))
        if index == 1:
            add_paper_type(art, polygon)

    # A fine neutral edge follows the ribbon so it also reads on dark wallpaper.
    edge = art.getchannel("A").filter(ImageFilter.MaxFilter(19))
    image = Image.new("RGBA", art.size, (170, 170, 170))
    image.putalpha(edge)
    image.alpha_composite(art)
    return image.resize((256, 256), Image.Resampling.LANCZOS)


if __name__ == "__main__":
    ROOT.mkdir(parents=True, exist_ok=True)
    icon = render()
    icon.save(ROOT / "icon.png")
    sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256]
    icon.save(ROOT / "icon.ico", sizes=[(size, size) for size in sizes])

