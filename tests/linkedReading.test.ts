import test from "node:test";
import assert from "node:assert/strict";
import { defaultSources, earlier, lookup, type Passage } from "../src/core/linkedReading";

const book = { id: "course", name: "课堂笔记" };
const passage = (id: string, text: string, page?: number): Passage => ({ id, text, page, locator: id });

test("previous paragraphs stop before the selected block, even if the same term recurs", () => {
  const blocks = [passage("a", "前文"), passage("b", "当前"), passage("c", "后文")];
  assert.deepEqual(earlier(blocks, { block: "b" }), [blocks[0]]);
  assert.deepEqual(earlier(blocks, { block: "a" }), []);
  assert.deepEqual(earlier(blocks, { block: "missing" }), []);
});

test("sparse PDF indexing and multi-object slides exclude the entire current page", () => {
  const blocks = [passage("a", "前", 2), passage("b", "标题", 5), passage("c", "备注", 5), passage("d", "后", 8)];
  assert.deepEqual(earlier(blocks, { block: "c" }), [blocks[0]]);
  assert.deepEqual(earlier(blocks, { page: 4 }), [blocks[0]]);
  assert.deepEqual(earlier(blocks, { page: 0 }), []);
});

test("default comparisons include sibling folders and applicable references only", () => {
  const groups = ["math", "slides", "notes", "history"].map((id, order) => ({
    id, name: id, order, parent: ["slides", "notes"].includes(id) ? "math" : null,
  }));
  const entry = (id: string, collections: string[], reference = false) => ({ id, collections, reference, tags: [] });
  const docs = [entry("self", ["slides"], true), entry("sibling", ["notes"]), entry("parent", ["math"], true),
    entry("other", ["history"], true), entry("general", [], true), entry("unfiled", [])];
  assert.deepEqual(defaultSources("self", docs, groups), new Set(["sibling", "parent", "general"]));
  assert.deepEqual(defaultSources("unfiled", docs, groups), new Set(["self", "parent", "other", "general"]));
});

test("highlights the original characters after normalization, line wraps and Unicode expansion", () => {
  const text = "🧭 e\u0301 与 ＶＡＲ\n（x）和 ﬃ";
  for (const [query, expected] of [["é", "e\u0301"], ["var(X)", "ＶＡＲ\n（x）"], ["ffi", "ﬃ"]]) {
    const [hit] = lookup(book, [passage("a", text)], query);
    assert.equal(hit.match, expected);
    assert.equal(text.slice(hit.start, hit.start + hit.match.length), expected);
    assert.equal(hit.exact, true);
  }
});

test("literal definitions outrank mentions and partial matches are clearly marked", () => {
  const blocks = [
    passage("a", "条件与概率"), passage("b", "条件概率"), passage("c", "条件概率的定义"),
    passage("d", "概率论"), passage("e", "无关"),
  ];
  const hits = lookup(book, blocks, "条件概率");
  assert.deepEqual(hits.map(h => [h.block, h.exact]), [["c", true], ["b", true], ["a", false]]);
  assert.equal(hits[2].match, "条件");
  assert.deepEqual(lookup(book, blocks, " \n\u200b"), []);
});

test("one hit per block and a per-book limit, even for a repeated short term", () => {
  const blocks = Array.from({ length: 60 }, (_, i) => passage(String(i), "x x"));
  const hits = lookup(book, blocks, "x");
  assert.equal(hits.length, 20);
  assert.equal(new Set(hits.map(h => h.block)).size, 20);
});
