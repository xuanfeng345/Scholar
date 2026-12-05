export function normalizeRect(
  a: readonly number[],
  b: readonly number[],
): [number, number, number, number] {
  if (![...a, ...b].every(Number.isFinite))
    throw new Error("Invalid coordinate");
  return [
    Math.min(a[0], b[0]),
    Math.min(a[1], b[1]),
    Math.max(a[0], b[0]),
    Math.max(a[1], b[1]),
  ];
}
export function intersectRect(
  a: readonly number[],
  b: readonly number[],
): [number, number, number, number] | null {
  const r: [number, number, number, number] = [
    Math.max(a[0], b[0]),
    Math.max(a[1], b[1]),
    Math.min(a[2], b[2]),
    Math.min(a[3], b[3]),
  ];
  return r[2] - r[0] > 0.5 && r[3] - r[1] > 0.5 ? r : null;
}

export function overlapsSelectedText(
  a: readonly number[],
  b: readonly number[],
) {
  const shared = intersectRect(a, b);
  return (
    !!shared &&
    shared[2] - shared[0] >= Math.min(a[2] - a[0], b[2] - b[0]) / 2 &&
    shared[3] - shared[1] >= Math.min(a[3] - a[1], b[3] - b[1]) / 2
  );
}

export function mergeTextRects(rectangles: [number, number, number, number][]) {
  const rows: typeof rectangles = [];
  for (const rect of rectangles) {
    const row = rows.at(-1);
    if (
      row &&
      Math.abs(row[1] - rect[1]) <= 1 &&
      Math.abs(row[3] - rect[3]) <= 1 &&
      rect[0] <= row[2] + 1 &&
      rect[2] >= row[0] - 1
    ) {
      row[0] = Math.min(row[0], rect[0]);
      row[2] = Math.max(row[2], rect[2]);
    } else rows.push([...rect]);
  }
  return rows;
}
