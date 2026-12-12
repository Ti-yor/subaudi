import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { hash } from "../src/core/primitives";
import { inspectFile, restoreAttachment } from "../src/core/attachments";
import { mergeReading } from "../src/core/readingBackup";
import { pageRotation, pageNumber, fitScale } from "../src/pdfView";

test("merge progress and bookmarks independently, ignoring unknown or corrupt entries", () => {
  const a = { page: 37, at: 20, fraction: 0.45, fit: "manual", scale: 1.8 };
  const incoming = { positions: { a, b: { at: 42, page: 1.5 }, c: a }, bookmarks: { a: { at: 4, pages: [37] } } };
  const ids = new Set(["a", "b"]);
  assert.deepEqual(mergeReading({}, incoming, ids), { positions: { a }, bookmarks: incoming.bookmarks });
  const local = { positions: { a: { at: 21, page: 5 } }, bookmarks: { a: { at: 3, pages: [] } }, docId: "b" };
  assert.deepEqual(mergeReading(local, incoming, ids), { ...local, bookmarks: incoming.bookmarks });
  assert.deepEqual(mergeReading(local, undefined, ids), local);
});

test("streamed IDs match legacy Buffers and restore rejects corrupt or duplicate attachments", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "subaudi-test-"));
  try {
    const file = path.join(dir, "source"), target = path.join(dir, "target");
    for (const n of [0, 1, 65536, 135000]) {
      const data = randomBytes(n);
      await writeFile(file, data);
      assert.equal((await inspectFile(file, n)).id, hash(data));
    }
    const data = await readFile(file);
    await assert.rejects(restoreAttachment(file, target, "wrong", data.length));
    await assert.rejects(restoreAttachment(file, target, hash(data), 10));
    await restoreAttachment(file, target, hash(data), data.length);
    await assert.rejects(restoreAttachment(file, target, hash(data), data.length));
    assert.deepEqual(await readFile(target), data);
  } finally { await rm(dir, { recursive: true }); }
});

test("mixed orientation, width fitting and integer navigation", () => {
  assert.deepEqual([0, 90, 270].map(r => pageRotation(r, 90)), [90, 180, 0]);
  for (const dims of [[600, 800], [800, 600]]) {
    assert.equal(fitScale("width", 1, { width: 848, height: 600 }, dims) * dims[0], 800);
  }
  for (const s of ["1.5", "1e1", "", "0", "-3", "11"]) assert.equal(pageNumber(s, 10), null);
  assert.equal(pageNumber(" 10 ", 10), 10);
});

import { findText } from "../src/core/findText";

test("find visits every occurrence in both directions and keeps DOM offsets", () => {
  const pages = Array.from({ length: 100 }, (_, page) => ({ page, id: "p" + page, text: "😀 Test test" }));
  const result = findText(pages, "test");
  assert.equal(result.count, 200);
  for (let i = 0; i < 200; i++) {
    const hit = result.at(i)!;
    assert.equal(hit.page, Math.floor(i / 2));
    assert.equal(hit.start, i % 2 ? 8 : 3);
    assert.deepEqual(result.at(i - 200), hit);
    assert.equal(result.indexOf(hit.id, hit.start), i);
  }
  assert.equal(result.at(200)?.index, 0);
  assert.equal(findText(pages, "").at(0), null);
  assert.equal(findText([{ id: "a", text: "x.*[x.*[" }], ".*[").count, 2);
});

import { launchFiles } from "../src/core/launch";
import { readPdfChunk, PDF_CHUNK_LIMIT } from "../src/core/pdfRead";
test("launch arguments filter switches, URLs and duplicate paths", () => {
  assert.deepEqual(launchFiles(["--profile=a.pdf", "test 1.PDF", "test 1.PDF", "https://site/a.pdf", "app.exe", "中文.md"], "D:/docs"),
    ["D:\\docs\\test 1.PDF", "D:\\docs\\中文.md"]);
});

test("PDF chunks preserve byte offsets and reject invalid and oversized reads", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "subaudi-pdf-"));
  try {
    const file = path.join(dir, "sample.pdf");
    const data = randomBytes(32768);
    await writeFile(file, data);
    const part = await readPdfChunk(file, 32500, 1024);
    assert.equal(part.size, data.length);
    assert.deepEqual(Buffer.from(part.data), data.subarray(32500));
    for (const [start, length] of [[-1, 1], [0.5, 1], [0, 0], [0, PDF_CHUNK_LIMIT + 1], [data.length, 1]])
      await assert.rejects(readPdfChunk(file, start, length));
  } finally { await rm(dir, { recursive: true }); }
});
