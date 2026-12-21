import type { MistakeType, PracticeBlock } from "../contracts";

type Prompt = Pick<MistakeType, "question" | "topic">;
export type Exercise = {
  question: string;
  solution?: string;
  source: NonNullable<MistakeType["source"]>;
  locator: string;
  score: number;
  reasons: string[];
};

const number = /^(?:(?:例题?|练习题?|习题|问题|第)\s*\d+\s*题?\s*[.、:)]?|[(]?\d+[).、:](?!\d))\s*/u;
const instruction = /[?？]|_{2,}|[（(]\s*[）)]|求(?:解|出|证|值|导)?|试问|问[:：]|计算|证明|推导|判断|选择|填空|写出|编写|设计.*算法|下列|哪一|多少|为何|为什么|如何|说明理由|分析.*复杂度|\b(?:find|solve|calculate|prove|evaluate|determine|compute|write|which|what|how)\b/i;
const answer = /(?:^|(?<=[\s。！？?!；;]))(?:【?(?:参考答案|答案|解析|详解|解答|题解|解|证明)】?[:：]|【(?:答案|解析|解答)】|(?:answer|solution)\s*:)/i;
const clean = (s: string) => s.trim().replace(/^(?:#{1,6}|[-*])\s+/, "").replace(/\*\*/g, "");
const normalize = (s: string) => clean(s).normalize("NFKC").toLowerCase().replace(number, "");
export const questionKey = (s: string) => normalize(s).replace(/\s/g, "").replace(/[。?;:、]+$/, "");

export function splitSolution(raw: string) {
  const start = raw.search(answer);
  return start <= 0 ? { question: raw.trim(), solution: "" }
    : { question: raw.slice(0, start).trim(), solution: raw.slice(start).trim() };
}

// A PDF page may contain several numbered exercises. Preserve continuation lines
// and choices, but stop at a marked solution so it cannot spoil the practice prompt.
export function* questions(text: string) {
  for (const part of text.split(/\r?\n(?=[ \t]*(?:#{1,6}[ \t]+|[-*][ \t]+)?(?:\*{2})?(?:[（(]?\d+[）).、:：](?!\d)|(?:例题?|练习题?|习题|问题|第)\s*\d+|已知|求[出证解导]|计算|证明|判断|编写|试问|下列))/u)) {
    const raw = clean(part);
    if (raw.search(answer) === 0) continue;
    const { question: q, solution } = splitSolution(raw);
    if (q.length < 4 || q.length > 2000 || /^(?:答案|例题解析|考点|知识点|提示|解法|解析|解题思路|解题方法|公式|定义|定理)[:：]/.test(q)) continue;
    const body = normalize(q);
    if (/^(?:要求|需求|请求|追求|计算机|证明了|说明了|求导法则)/.test(body) && !/[?？]/.test(q)) continue;
    if (!instruction.test(body.replace(/要求|需求|请求|追求|计算机|求解过程|证明了|求导时|求导法则|计算方法|求导公式/g, ""))) continue;
    yield { question: q, solution: solution.slice(0, 2000) };
  }
}

// Small, transparent aliases supplement lexical overlap. They are clues, not a
// guarantee that two exercises share a solution.
const skills: [string, RegExp][] = [
  ["求导", /求导|导数|微分系数|切线斜率|differentiat|derivative/i],
  ["积分", /积分|∫|\\int\b|integrat/i],
  ["极限", /极限|\blim\b|limit\b/i],
  ["方差", /方差|\bvar(?:iance)?\b/i],
  ["期望", /期望|均值|expectation|\be\s*\(/i],
  ["条件概率", /条件概率|p\s*\([^)]*\|/i],
  ["概率", /概率|几率|可能性|probability/i],
  ["方程", /解方程|方程.*解|方程.*根|solve.*=/i],
  ["循环", /循环|\b(?:for|while)\s*\(/i],
  ["递归", /递归|递推|recursi/i],
  ["复杂度", /复杂度|大\s*o\s*表|complexity/i],
  ["程序输出", /(?:程序|代码|循环).*(?:输出|结果)|输出.*(?:结果|内容)|what.*print/i],
  ["排序", /排序|sort\b/i],
  ["指针", /指针|pointer/i],
  ["数组", /数组|array/i],
  ["链表", /链表|linked list/i],
];
const tasks = /证明|求证|计算|判断|编写|写出|求解|填空|选择|求|prove|find|calculate|determine/i;

function features(question: string) {
  const text = normalize(question);
  const words = new Set<string>();
  const stripped = text.replace(/已知|下列|以下|请问|分别|其中|一个|如何|什么|多少|结果|选项|正确|错误|关于|对于|函数|变量|求出|计算|判断|证明|编写|写出|程序|的是|输出|则有|随机|给定|求解/g, " ");
  for (const [word] of stripped.matchAll(/[\u3400-\u9fff]{2,}|[a-z]{3,}/g)) {
    if (/^[a-z]/.test(word)) {
      if (!/^(?:the|and|for|what|which|find|calculate|given|with|this|that|solve|are|from)$/.test(word)) words.add(word);
    } else {
      for (let i = 1; i < word.length; i++) words.add(word.slice(i - 1, i + 1));
    }
  }
  const shape = questionKey(question).replace(/\d+(?:\.\d+)?/g, "#").replace(/\b[a-z]\b/g, "@");
  return { words, shape, skills: skills.filter(([, re]) => re.test(text)).map(([name]) => name),
    task: text.match(tasks)?.[0].replace(/^求证$/, "证明") };
}

export function matcher(item: Prompt) {
  const seed = features(item.question);
  const original = questionKey(item.question);
  const hints = item.topic.normalize("NFKC").toLowerCase().split(/[\s,、;]+/).filter(Boolean);
  return (question: string) => {
    const key = questionKey(question);
    if (!key || key === original) return;
    const candidate = features(question);
    const common = seed.skills.filter(s => candidate.skills.includes(s));
    const words = [...seed.words].filter(w => candidate.words.has(w));
    const hint = hints.find(w => key.includes(w));
    const sameShape = seed.shape === candidate.shape && /[=+*/^<>#×÷-]/.test(seed.shape) && seed.shape.length >= 4;
    if (!sameShape && Math.min(key.length, original.length) >= 8 && (key.includes(original) || original.includes(key))) return;
    const sameTask = seed.task && seed.task === candidate.task;
    // Generic instructions alone ("计算", "下列") are never a match.
    if (!hint && !sameShape && !common.length && words.length < 2 && !(words.length && sameTask)) return;
    const reasons: string[] = [];
    if (sameShape) reasons.push("题干结构相同");
    if (hint) reasons.push("考点 · " + hint);
    if (common.length) reasons.push("共同考点 · " + common.slice(0, 2).join("、"));
    else if (words.length) reasons.push("共同词 · " + words.slice(0, 2).join("、"));
    if (sameTask && seed.task !== "求") reasons.push("题型 · " + seed.task);
    const overlap = words.length / Math.max(1, seed.words.size + candidate.words.size - words.length);
    const score = (hint ? 5 : 0) + (sameShape ? 6 : 0) + common.length * 3 + overlap * 3 + (sameTask ? 1 : 0);
    return { score, reasons };
  };
}

export function findExercises(doc: string, blocks: PracticeBlock[], item: Prompt & Pick<MistakeType, "source">) {
  const match = matcher(item);
  const hits: Exercise[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    let text = b.text;
    // The Markdown importer puts a fenced program in its own block.
    const next = blocks[i + 1];
    if (b.page === undefined && next && /^(?:`{3,}|~{3,})/.test(next.text) &&
        /代码|程序|循环|program|code/i.test(text) && instruction.test(text)) {
      text += "\n" + next.text.split("\n").slice(1, -1).join("\n");
      i++;
    }
    for (const { question, solution } of questions(text)) {
      if (item.source?.doc === doc && item.source.block === b.id &&
          normalize(question).includes(normalize(item.question))) continue;
      const result = match(question);
      if (result) hits.push({ ...result, question, solution, locator: b.locator,
        source: { doc, block: b.id, page: b.page } });
    }
  }
  return bestExercises(hits);
}

export function bestExercises(hits: Exercise[], limit = 8) {
  const seen = new Set<string>();
  const out: Exercise[] = [];
  for (const hit of [...hits].sort((a, b) => b.score - a.score)) {
    const key = questionKey(hit.question);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(hit);
    if (out.length >= limit) break;
  }
  return out;
}
