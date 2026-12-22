import test from "node:test";
import assert from "node:assert/strict";
import { bestExercises, findExercises, matcher, questionKey, questions } from "../src/core/practice";
import { Mistake } from "../src/contracts";

const item = { question: "已知函数 f(x) = (2x + 1)^3，求导数 f'(x)。", topic: "" };
const block = (text: string, id = "b1") => ({ id, text, locator: id });

test("identifies multiple exercises on one page and keeps answers separate", () => {
  const exercises = [...questions("1. 求 y = x² 的导数。\n答案：2x\n2. 求 y = sin(x) 的导数。\n解析：cos(x)")];
  assert.equal(exercises.length, 2);
  assert.equal(exercises[0].question, "1. 求 y = x² 的导数。");
  assert.equal(exercises[1].solution, "解析：cos(x)");
  assert.equal([...questions("求这个函数的导数？【答案】42")][0].solution, "【答案】42");
});

test("suppresses duplicates despite formatting, repeated imports and different numbering", () => {
  const alt = "求函数 y = x² 的导数。";
  const items = [block("例题 5：" + item.question), block("１．" + alt), block("2. " + alt)];
  const unique = findExercises("a", items, item);
  assert.equal(unique.length, 1);
  assert.equal(bestExercises([...unique, ...findExercises("b", items, item)]).length, 1);
  assert.equal(questionKey("**第3题：** " + alt), questionKey(alt));
});

test("shared question structure ranks first even when the constants change", () => {
  const hits = findExercises("a", [
    block("请计算函数 y=sin(4x) 的导数。"), block("已知函数 f(x) = (3x + 2)^5，求导数 f'(x)。"),
    block("求函数的定积分。"), block("已知变量 X 与 Y，求它们的方差。"),
  ], item);
  assert.equal(hits.length, 2);
  assert.ok(hits[0].reasons.includes("题干结构相同"));
});

test("shared instructions, headings, answers and declarative notes are not exercises", () => {
  const notes = ["答案：求函数的导数。", "导数可以衡量变化率。", "复合函数求导时要注意内层。", "导数的计算方法如下。", "计算机需要内存。"];
  assert.deepEqual(notes.flatMap(text => [...questions(text)]), []);
  assert.equal(matcher({question: "已知 x，求导数", topic: ""})("已知 x，求方差"), undefined);
});

test("manual topic can recover a different wording without a shared formula", () => {
  const q = "判断下列哪种写法用到了链式法则？";
  assert.equal(matcher(item)(q), undefined);
  assert.ok(matcher({ ...item, topic: "求导、链式法则" })(q)?.reasons.includes("考点 · 链式法则"));
});

test("code exercises retain continuation lines and hide a labelled answer", () => {
  const q = "阅读 C 语言程序，判断循环结束后的输出。\nint s=1;\nfor (int i=1;i<5;i++) s*=i;\n答案：24";
  const [hit] = findExercises("a", [block(q)], {question:"写出以下循环的输出结果。", topic:""});
  assert.match(hit.question, /s\*=i/);
  assert.doesNotMatch(hit.question, /24/);
  assert.equal(hit.solution, "答案：24");
});

test("Markdown programming prompts include the adjacent fenced code", () => {
  const blocks = [block("请写出以下循环程序的输出结果。"), block("```c\nfor(int i=0;i<4;i++) puts(\"A\");\n```", "b2")];
  const [hit] = findExercises("md", blocks, { question: "阅读代码，写出以下循环的输出。", topic: "" });
  assert.match(hit.question, /puts/);
  assert.equal(hit.source.block, "b1");
});

test("same-page siblings are kept with their original locator, excluding the seed itself", () => {
  const page = { ...block("1. 求函数 x² 的导数。\n2. 求函数 x³ 的导数。", "p8"), page: 7 };
  const hits = findExercises("pdf", [page], {question:"求函数 x² 的导数", topic:"", source:{doc:"pdf",block:"p8"}});
  assert.equal(hits.length, 1);
  assert.deepEqual(hits[0].source, { doc: "pdf", block: "p8", page: 7 });
});

test("practice results are bounded and English prompts can match", () => {
  const blocks = Array.from({length: 40}, (_, i) => block("Find the derivative of x^" + (i + 2)));
  assert.equal(findExercises("a", blocks, { question:"Calculate the derivative of sin(x)", topic:"" }).length, 8);
});

test("mistake schema accepts manual entries and rejects missing, oversized or malformed records", () => {
  const saved = { ...item, id:"m", created:"2026-01-01", note:"检查内层导数", mastered:false };
  assert.ok(Mistake.safeParse(saved).success);
  assert.equal(Mistake.safeParse({ ...saved, question:"   " }).success, false);
  assert.equal(Mistake.safeParse({ ...saved, note:"x".repeat(10001) }).success, false);
  assert.equal(Mistake.safeParse({ ...saved, source:{ doc:"a", block:"b1", page:-1 } }).success, false);
});
