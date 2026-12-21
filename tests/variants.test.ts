import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Mistake, PracticeLevel } from "../src/contracts";
import { practiceInput, readVariant } from "../src/core/variants";
import { loadPrompt } from "../src/core/prompts";

const cases = JSON.parse(readFileSync("evals/practice.json", "utf8"));
const [sample] = cases;
const item = Mistake.parse({
  question: sample.question, topic: sample.topic, created: "2026-12-21", id: "demo",
  note: "private notes", source: { doc: "private-source", block: "b1" }, mastered: false,
});
const level = PracticeLevel.parse(sample.level);
const variant = readVariant(sample.example, item, level);

test("practice uses its versioned template and whitelists model input", () => {
  assert.match(loadPrompt("prompts", "practice"), /unavailable/);
  assert.deepEqual(practiceInput({ ...item, variant }, level), { question: item.question, topic: item.topic, level });
});

test("variant fixtures validate, keep the requested level, and reject missing context", () => {
  for (const c of cases) {
    const run = () => readVariant(c.example, { ...item, question: c.question }, PracticeLevel.parse(c.level));
    if (c.example.unavailable) assert.throws(run, /条件不足/);
    else assert.deepEqual(run(), { ...c.example, level: c.level });
  }
});

test("reject a repeated question or a question containing an answer", () => {
  const run = (question: string) => readVariant({ ...sample.example, question }, { ...item, variant }, level);
  assert.throws(() => run("第 3 题：" + item.question), /重复/);
  assert.throws(() => run(variant.question), /重复/);
  assert.throws(() => run("请计算 5 + 7。\n答案：12"), /混入/);
});

test("invalid or oversized outputs never become practice records", () => {
  for (const change of [{ answer: "" }, { explanation: " " }, { question: "x".repeat(4001) }, { url: "link" }])
    assert.throws(() => readVariant({ ...sample.example, ...change }, item, level), /完整/);
  assert.ok(Mistake.safeParse({ ...item, variant }).success);
  assert.ok(Mistake.safeParse(item).success);
});
