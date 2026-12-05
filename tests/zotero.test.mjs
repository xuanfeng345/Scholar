import test from "node:test";
import assert from "node:assert/strict";
import { collectionPath, inCollection } from "../src/zotero.ts";
test("Zotero collection ancestry includes descendants without looping on corrupt cycles", () => {
  const collections = [
    { key: "root", name: "Root", parent: null },
    { key: "child", name: "Child", parent: "root" },
  ];
  assert.equal(collectionPath(collections[1], collections), "Root / Child");
  assert.equal(
    inCollection({ collections: ["child"] }, "root", collections),
    true,
  );
  assert.equal(
    inCollection({ collections: ["root"] }, "child", collections),
    false,
  );
  const cycle = [
    { key: "a", name: "A", parent: "b" },
    { key: "b", name: "B", parent: "a" },
  ];
  assert.equal(inCollection({ collections: ["a"] }, "missing", cycle), false);
  assert.ok(collectionPath(cycle[0], cycle).length < 20);
});
