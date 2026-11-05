// Gap research P0: Markdown export, searchable notes, collections/tags, framed regions.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PDFDocument, PDFName } from "pdf-lib";
import { Store } from "../src/storage/store";
import { notesMarkdown, quoteBlock, safeFileName } from "../src/core/notes-export";
import { cleanTags, referenceScope, subtree, withAncestors, wouldCycle } from "../src/core/library";
import { annotatedPdf } from "../src/core/pdf-export";
import { Anchor, Settings, type AnnotationType, type CollectionType, type Explanation, type Shelf } from "../src/contracts";

const doc = {
  id: "d1",
  name: "概率论讲义.pdf",
  format: "pdf",
  pages: 3,
  blocks: [
    { id: "p1", text: "", kind: "paragraph", locator: "第 1 页", issues: [], page: 0 },
    { id: "p2", text: "", kind: "paragraph", locator: "第 2 页", issues: [], page: 1 },
  ],
};
const note = (id: string, block: string, start: number, quote: string, extra: Partial<AnnotationType> = {}): AnnotationType => ({
  id,
  doc: "d1",
  anchor: { doc: "d1", block, start, end: start + quote.length, quote },
  note: "",
  color: "yellow",
  created: "2026-11-01T10:00:00.000Z",
  ...extra,
});
const explanation = (id: string, parent: string | null, title: string): Explanation => ({
  id,
  signature: id,
  anchor: { doc: parent ?? "d1", block: "p2", start: 0, end: 2, quote: "期望" },
  root: { doc: "d1", block: "p2", start: 0, end: 2, quote: "期望" },
  parent,
  draft: {
    status: "complete",
    title,
    brief: "期望是按概率加权的平均值。",
    sections: [{ local_id: "s1", kind: "meaning", title: "含义", body_markdown: "加权平均 [S1]", evidence_ids: ["S1"] }],
    return_to_source: "回到原句再读一遍。",
    claims: [],
    followups: [],
    micro_check: null,
    unresolved: [],
    clarification: null,
  },
  evidence: [{ source_id: "S1", excerpt: "x", title: "概率论讲义.pdf · 第 2 页", verification: "source_only" }],
  created: "2026-11-02T10:00:00.000Z",
  stale: false,
  review: "",
});

test("Markdown 导出：front matter、按原文顺序、追问嵌套、坏记录跳过", () => {
  const out = notesMarkdown({
    doc,
    collections: ["高等数学"],
    tags: ["期中 复习", "#重点"],
    annotations: [
      note("n2", "p2", 5, "第二页后面"),
      note("n1", "p2", 0, "第二页开头", { note: "我的想法\n第二行", color: "green" }),
      note("n0", "p1", 3, "第一页"),
      { broken: true },
    ],
    explanations: [explanation("e1", null, "期望的含义"), explanation("e2", "e1", "加权是什么意思"), "garbage"],
    options: { annotations: true, explanations: true, detail: "full" },
    image: () => null,
    now: new Date("2026-11-05T00:00:00.000Z"),
  });
  const md = out.markdown;
  assert.equal(out.skipped, 2);
  assert.equal(out.notes, 3);
  assert.equal(out.explanations, 2);
  assert.match(md, /^---\ntitle: "概率论讲义"\n/);
  assert.match(md, /collections: \["高等数学"\]/);
  assert.match(md, /tags: \["期中-复习", "重点"\]/);
  // Page order, then position within the page.
  const order = ["> 第一页", "> 第二页开头", "> 第二页后面"].map((s) => md.indexOf(s));
  assert.ok(order.every((v, i) => v > 0 && (i === 0 || v > order[i - 1])), md);
  assert.match(md, /> 第二页开头\n\n我的想法\n第二行\n\n\*绿色高亮 · 2026-11-01\*/);
  assert.match(md, /### 解释：期望的含义[\s\S]*#### 追问：加权是什么意思/);
  assert.match(md, /\*\*回到原句\*\*/);
  assert.match(md, /- \[S1\] 概率论讲义.pdf · 第 2 页/);

  const brief = notesMarkdown({
    doc,
    collections: [],
    tags: [],
    annotations: [],
    explanations: [explanation("e1", null, "期望的含义")],
    options: { annotations: true, explanations: true, detail: "brief" },
    image: () => null,
  }).markdown;
  assert.doesNotMatch(brief, /回到原句|\*\*含义\*\*/);
  assert.doesNotMatch(brief, /^tags:/m);
});

test("Markdown 导出：框选区域带截图链接，截图丢失时保留文字提示", () => {
  const region = note("r1", "p1", 0, "（第 1 页框选区域）", {
    anchor: { doc: "d1", block: "p1", start: 0, end: 10, quote: "（第 1 页框选区域）", region: { page: 0, rect: [0.1, 0.2, 0.5, 0.6], image: "a".repeat(64) } },
    note: "这张图看不懂",
  });
  const ok = notesMarkdown({ doc, collections: [], tags: [], annotations: [region], explanations: [], options: { annotations: true, explanations: false, detail: "brief" }, image: () => "x.assets/aaa.png" }).markdown;
  assert.match(ok, /!\[第 1 页框选区域\]\(x\.assets\/aaa\.png\)/);
  assert.doesNotMatch(ok, /> （第 1 页框选区域）/);
  assert.match(ok, /黄色框选/);
  const lost = notesMarkdown({ doc, collections: [], tags: [], annotations: [region], explanations: [], options: { annotations: true, explanations: false, detail: "brief" }, image: () => null }).markdown;
  assert.match(lost, /截图未能导出/);
});

test("文件名与引用块", () => {
  assert.equal(safeFileName('a/b:c*?"<>|.pdf'), "a b c");
  assert.equal(safeFileName("CON.pdf"), "资料-CON");
  assert.equal(safeFileName("...pdf"), "资料-未命名");
  assert.equal(quoteBlock("a\r\n\r\nb"), "> a\n>\n> b");
});

test("批注和解释可检索：中文字面匹配、颜色筛选、删除与重建索引", async () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "sa-notes-")), "db");
  const db = new Store(file);
  await db.init();
  db.put("annotations", "n1", note("n1", "p1", 0, "协方差的定义", { note: "和相关系数对比", color: "green" }));
  db.put("annotations", "n2", note("n2", "p1", 0, "方差", { color: "pink" }));
  db.put("explanations", "e1", explanation("e1", null, "协方差为什么能衡量线性关系"));
  const kinds = ["note", "explanation"] as ("note" | "explanation")[];
  assert.deepEqual(db.findNotes("协方差", { kinds }).map((r) => r.id).sort(), ["e1", "n1"]);
  assert.deepEqual(db.findNotes("相关系数", { kinds }).map((r) => r.id), ["n1"]);
  assert.deepEqual(db.findNotes("加权平均", { kinds: ["explanation"] }).map((r) => r.id), ["e1"]);
  // Colour narrows annotations; explanations have none and are kept unless excluded by kind.
  assert.deepEqual(db.findNotes("", { kinds: ["note"], colors: ["pink"] }).map((r) => r.id), ["n2"]);
  assert.deepEqual(db.findNotes("方差", { kinds: ["note"], docs: ["other"] }), []);
  const hit = db.findNotes("相关系数", { kinds })[0];
  assert.ok(hit.at > 1);
  db.remove("annotations", "n1");
  assert.deepEqual(db.findNotes("相关系数", { kinds }), []);
  // The index is rebuilt when it drifted from the records (e.g. a database from before 0.3.0).
  db.db.exec("DELETE FROM note_search");
  db.close();
  const again = new Store(file);
  await again.init();
  assert.deepEqual(again.findNotes("协方差", { kinds }).map((r) => r.id), ["e1"]);
  again.close();
});

test("分组：子树、祖先、防环、参考资料按课程生效", () => {
  const c = (id: string, parent: string | null): CollectionType => ({ id, name: id, parent, order: 0 });
  const all = [c("math", null), c("ch1", "math"), c("ch1a", "ch1"), c("phys", null)];
  assert.deepEqual([...subtree("math", all)].sort(), ["ch1", "ch1a", "math"]);
  assert.deepEqual([...withAncestors(["ch1a"], all)].sort(), ["ch1", "ch1a", "math"]);
  assert.ok(wouldCycle("math", "ch1a", all));
  assert.ok(!wouldCycle("ch1a", "phys", all));
  const shelves: Record<string, Shelf> = {
    doc: { collections: ["ch1"], tags: [] },
    refMath: { collections: ["math"], tags: [] },
    refPhys: { collections: ["phys"], tags: [] },
    refFree: { collections: [], tags: [] },
    refGone: { collections: ["deleted"], tags: [] },
    loose: { collections: [], tags: [] },
  };
  const shelf = (id: string) => shelves[id] ?? { collections: [], tags: [] };
  const refs = ["refMath", "refPhys", "refFree", "refGone"];
  assert.deepEqual(referenceScope("doc", refs, shelf, all), ["refMath", "refFree", "refGone"]);
  // An unfiled document keeps the old behaviour: every reference.
  assert.deepEqual(referenceScope("loose", refs, shelf, all), refs);
  assert.deepEqual(cleanTags([" #期中 ", "期中", "", "a  b"]), ["期中", "a b"]);
});

test("框选区域：契约校验与导出为 PDF 方框注释", async () => {
  const region = { page: 0, rect: [0.1, 0.2, 0.5, 0.6] as [number, number, number, number], image: "b".repeat(64) };
  assert.ok(Anchor.safeParse({ doc: "d", block: "p1", start: 0, end: 1, quote: "图", region }).success);
  assert.ok(!Anchor.safeParse({ doc: "d", block: "p1", start: 0, end: 1, quote: "图", region: { ...region, rect: [0, 0, 2, 1] } }).success);
  assert.ok(!Anchor.safeParse({ doc: "d", block: "p1", start: 0, end: 1, quote: "图", region: { ...region, image: "../x" } }).success);
  // Settings saved by 0.2.0 have no `vision` field and must still load.
  const old = Settings.parse({ baseUrl: "https://api.deepseek.com", protocol: "openai", jsonMode: true, model: "m", reader: "", budget: 0, searx: "", cloud: true });
  assert.equal(old.vision, false);

  const src = await PDFDocument.create();
  src.addPage([600, 800]);
  const bytes = await annotatedPdf(await src.save(), [
    note("r", "p1", 0, "图", { anchor: { doc: "d1", block: "p1", start: 0, end: 1, quote: "图", region }, note: "看不懂" }),
    note("bad", "p9", 0, "x", { anchor: { doc: "d1", block: "p9", start: 0, end: 1, quote: "x", region: { ...region, page: 7 } } }),
  ]);
  const out = await PDFDocument.load(bytes);
  const annots = out.getPage(0).node.Annots()!;
  assert.equal(annots.size(), 1);
  const a = out.context.lookup(annots.get(0)) as any;
  assert.equal(String(a.get(PDFName.of("Subtype"))), "/Square");
  const rect = a.get(PDFName.of("Rect")).asArray().map((n: any) => n.asNumber());
  assert.deepEqual(rect.map((n: number) => Math.round(n)), [60, 320, 300, 640]);
});
