import { VariantContent, type MistakeType, type PracticeLevelType } from "../contracts";
import { questionKey, splitSolution } from "./practice";

// Build the entire user message here. Never spread the saved record into a model request.
export function practiceInput(item: MistakeType, level: PracticeLevelType) {
  return { question: item.question, topic: item.topic, level };
}

export function readVariant(value: unknown, item: MistakeType, level: PracticeLevelType) {
  if (value && typeof value === "object" && "unavailable" in value && value.unavailable === true)
    throw Error("原题条件不足或不适合出题，请补充题干和考点后再试。");
  const result = VariantContent.safeParse(value);
  if (!result.success) throw Error("AI 未返回完整的题干、答案和解析，请稍后再试。");
  const { question } = result.data;
  const key = questionKey(question);
  if (!key || key === questionKey(item.question) || (item.variant && key === questionKey(item.variant.question)))
    throw Error("AI 重复了已有题目，已舍弃这次结果。");
  if (splitSolution(question).solution || /^(?:答案|解析|解答|参考答案|answer|solution)[:：]/i.test(question))
    throw Error("AI 将答案混入了题干，已舍弃这次结果。");
  return { ...result.data, level };
}
