import test from "node:test";
import assert from "node:assert/strict";
import { citedLines } from "../src/questions.ts";

const source = {
  confidence: "high",
  page: 5,
  quote:
    "The experiment shows\nmodel A rises to 87.5%\nwhile model B reaches 75%.\nDiscussion follows.",
  quads: Array.from({ length: 4 }, (_, i) => [
    12,
    80 - i * 10,
    152,
    90 - i * 10,
  ]),
};

test("a citation highlights the matching lines, preserving an immutable source", () => {
  const cited = citedLines(source, "87.5% while model B reaches 75%.");
  assert.deepEqual(cited.quads, source.quads.slice(1, 3));
  assert.equal(cited.page, 5);
  assert.equal(source.quads.length, 4);
  assert.deepEqual(
    citedLines(source, "Discussion follows.").quads,
    source.quads.slice(-1),
  );
});

test("uncertain geometry, partial numbers and repeated matches use the paragraph", () => {
  for (const text of ["model", "8.5%", ""]) {
    assert.equal(citedLines(source, text), source);
  }
  for (const input of [
    { ...source, confidence: "low" },
    { ...source, quads: source.quads.slice(0, 2) },
  ]) {
    assert.equal(citedLines(input, "87.5%"), input);
  }
});
