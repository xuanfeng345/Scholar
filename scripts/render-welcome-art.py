"""Render the first-run illustration from a two-source wave field.

Run with Python and Pillow. The drawing is decorative and uses a dimensionless
scalar field, so it has no measurement labels or experimental units.
"""

import math
from pathlib import Path

from PIL import Image, ImageDraw

WIDTH, HEIGHT = 1440, 880
ROOT = Path(__file__).resolve().parents[1]


def field(x, y):
    def wave(center_x, center_y):
        distance = math.sqrt((x - center_x) ** 2 + (y - center_y) ** 2 + 0.035)
        return math.cos(12.0 * distance) * math.exp(-0.75 * distance)

    fade = max(0, 1 - (x / 5.5) ** 8) * max(0, 1 - (y / 3.2) ** 8)
    return fade * (wave(-0.94, 0.13) + wave(0.94, -0.13))


def project(x, y, height=0):
    return (
        720 + 99 * x - 58 * y,
        423 + 17 * x + 46 * y - 100 * height,
    )


def render():
    image = Image.new("RGBA", (WIDTH, HEIGHT))
    draw = ImageDraw.Draw(image)
    back, front, left, right = -2.92, 2.92, -4.78, 4.78
    steps = 188
    coordinates = [left + (right - left) * column / steps for column in range(steps + 1)]
    for row in range(86):
        y = back + (front - back) * row / 85
        points = [project(x, y, field(x, y)) for x in coordinates]
        # Fill the thin strip below each line to let the near crests occlude
        # distant ones. Engraved line weight comes from the field's own slope.
        draw.polygon([*points, project(right, y, -1.1), project(left, y, -1.1)],
                     fill=(0, 0, 0, 0))
        for index in range(steps):
            x = coordinates[index]
            amplitude = field(x, y)
            slope = (field(x, y + 0.045) - amplitude) / 0.045
            intensity = min(1, 0.17 + abs(amplitude) * 0.29 + max(0, slope) * 0.057)
            draw.line([points[index], points[index + 1]], fill=(255, 255, 255, round(90 + 155 * intensity)),
                      width=3 if intensity > 0.55 else 2)

    output = ROOT / "src" / "assets" / "welcome-wave-field.webp"
    output.parent.mkdir(parents=True, exist_ok=True)
    image.save(output, "WEBP", lossless=True, method=6)
    print(output)


if __name__ == "__main__":
    render()

