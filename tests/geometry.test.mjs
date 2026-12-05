import test from "node:test";
import assert from "node:assert/strict";
import { normalizeRect, intersectRect, overlapsSelectedText } from "../src/geometry.ts";
test("rotation reversals normalize without keeping screen dimensions", () => {
  assert.deepEqual(normalizeRect([300, 600], [20, 40]), [20, 40, 300, 600]);
  assert.throws(() => normalizeRect([NaN, 0], [1, 2]));
});

test("reselecting part of a mark excludes neighboring lines and words", () => {
  const mark = [20, 80, 90, 92];
  assert.equal(overlapsSelectedText([35, 81, 50, 91], mark), true);
  assert.equal(overlapsSelectedText([35, 89, 50, 101], mark), false);
  assert.equal(overlapsSelectedText([88, 81, 101, 91], mark), false);
});
test("cross-page selections clip to each page without covering the gap", () => {
  const selection = [10, 90, 190, 230];
  assert.deepEqual(
    intersectRect(selection, [0, 0, 200, 100]),
    [10, 90, 190, 100],
  );
  assert.deepEqual(
    intersectRect(selection, [0, 120, 200, 250]),
    [10, 120, 190, 230],
  );
  assert.equal(intersectRect(selection, [250, 0, 450, 250]), null);
});
