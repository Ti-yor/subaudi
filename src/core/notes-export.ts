// Annotations and explanations of one document as a Markdown note that opens cleanly in Obsidian
// (front matter = Properties) and any other Markdown editor. Pure: the caller does the file I/O.
import type { AnnotationType, Doc, Explanation, NotesExportOptions } from "../contracts";

export type NotesInput = {
  doc: Pick<Doc, "id" | "name" | "format" | "pages" | "blocks">;
  collections: string[];
  tags: string[];
  annotations: unknown[];
  explanations: unknown[];
  options: NotesExportOptions;
  /** Relative link for a region snapshot, or null when it could not be written. */
  image: (id: string) => string | null;
  now?: Date;
};
export type NotesOutput = { markdown: string; notes: number; explanations: number; skipped: number };

const COLOR = { yellow: "黄色", green: "绿色", blue: "蓝色", pink: "粉色" } as const;
const day = (iso: string) => (/^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : "");
const yaml = (v: string) => JSON.stringify(v);
/** Every line of `text` as a Markdown blockquote. */
export const quoteBlock = (text: string) =>
  text
    .replace(/\r\n?/g, "\n")
    .trim()
    .split("\n")
    .map((l) => ("> " + l).trimEnd())
    .join("\n");
/** Obsidian tags may not contain spaces or most punctuation. */
const tagName = (t: string) => t.trim().replace(/[\s,#]+/g, "-").replace(/^-+|-+$/g, "");

/** Very small structural checks: a record that fails them is skipped and counted, never fatal. */
function asNote(v: unknown): AnnotationType | null {
  const n = v as AnnotationType;
  return n && typeof n.id === "string" && n.anchor && typeof n.anchor.quote === "string" && typeof n.anchor.block === "string"
    ? n
    : null;
}
function asExplanation(v: unknown): Explanation | null {
  const e = v as Explanation;
  return e &&
    typeof e.id === "string" &&
    e.root &&
    typeof e.root.block === "string" &&
    e.anchor &&
    typeof e.anchor.quote === "string" &&
    e.draft &&
    typeof e.draft.title === "string" &&
    typeof e.draft.brief === "string" &&
    Array.isArray(e.draft.sections)
    ? e
    : null;
}

export function notesMarkdown(input: NotesInput): NotesOutput {
  const { doc, options } = input;
  const order = new Map(doc.blocks.map((b, i) => [b.id, i]));
  const locator = (block: string, page?: number) =>
    doc.blocks.find((b) => b.id === block)?.locator ?? (page !== undefined ? `第 ${page + 1} 页` : block);
  let skipped = 0;
  const notes: AnnotationType[] = [];
  if (options.annotations)
    for (const v of input.annotations) {
      const n = asNote(v);
      if (n) notes.push(n);
      else skipped++;
    }
  const all: Explanation[] = [];
  if (options.explanations)
    for (const v of input.explanations) {
      const e = asExplanation(v);
      if (e) all.push(e);
      else skipped++;
    }
  const byParent = new Map<string | null, Explanation[]>();
  const ids = new Set(all.map((e) => e.id));
  for (const e of all) {
    // A follow-up whose parent is gone is shown as a top-level entry rather than dropped.
    const key = e.parent && ids.has(e.parent) ? e.parent : null;
    byParent.set(key, [...(byParent.get(key) ?? []), e]);
  }
  for (const list of byParent.values()) list.sort((a, b) => (a.created < b.created ? -1 : 1));

  type Item = { block: string; pos: number; created: string; render: () => string };
  const items: Item[] = [];
  const position = (a: { block: string; start: number; region?: { rect: number[] } }) =>
    a.region ? a.region.rect[1] * 1e6 : a.start;
  const imageLine = (region: { image: string; page: number } | undefined, label: string) => {
    if (!region) return "";
    const link = input.image(region.image);
    return link ? `![${label}](${link})\n\n` : `*（${label}的截图未能导出）*\n\n`;
  };
  const regionQuote = (a: AnnotationType["anchor"]) =>
    a.region && !a.region.typed && /^（第 \d+ 页框选区域/.test(a.quote) ? "" : quoteBlock(a.quote) + "\n\n";

  for (const n of notes)
    items.push({
      block: n.anchor.block,
      pos: position(n.anchor),
      created: n.created ?? "",
      render: () => {
        const kind = n.anchor.region ? "框选" : "高亮";
        let out = imageLine(n.anchor.region, `第 ${n.anchor.region ? n.anchor.region.page + 1 : ""} 页框选区域`);
        out += regionQuote(n.anchor);
        if (n.note?.trim()) out += n.note.trim() + "\n\n";
        out += `*${COLOR[n.color] ?? ""}${kind}${day(n.created) ? " · " + day(n.created) : ""}*\n`;
        return out;
      },
    });

  const explanation = (e: Explanation, level: number): string => {
    const h = "#".repeat(Math.min(6, level));
    const d = e.draft;
    let out = `${h} ${e.parent ? "追问" : "解释"}：${d.title.trim() || "（无标题）"}${e.stale ? "（已标记有误）" : ""}\n\n`;
    if (e.parent) out += quoteBlock("选中：" + e.anchor.quote) + "\n\n";
    else out += imageLine(e.anchor.region, "框选区域") + regionQuote(e.anchor);
    if (d.brief.trim()) out += d.brief.trim() + "\n\n";
    if (options.detail === "full") {
      for (const s of d.sections) {
        if (!s || typeof s.body_markdown !== "string") continue;
        out += `**${(s.title ?? "").trim()}**\n\n${s.body_markdown.trim()}\n\n`;
      }
      if (d.return_to_source?.trim()) out += `**回到原句**\n\n${d.return_to_source.trim()}\n\n`;
      const sources = (e.evidence ?? []).filter((s) => s && s.source_id);
      if (sources.length)
        out +=
          "**依据**\n\n" +
          sources
            .map((s) => `- [${s.source_id}] ${s.url ? `[${s.title}](${s.url})` : s.title}`)
            .join("\n") +
          "\n\n";
    }
    out += `*${day(e.created)}*\n\n`;
    for (const child of byParent.get(e.id) ?? []) out += explanation(child, level + 1);
    return out;
  };
  for (const e of byParent.get(null) ?? [])
    items.push({
      block: e.root.block,
      pos: position(e.root),
      created: e.created ?? "",
      render: () => explanation(e, 3),
    });

  items.sort(
    (a, b) =>
      (order.get(a.block) ?? Infinity) - (order.get(b.block) ?? Infinity) ||
      a.pos - b.pos ||
      (a.created < b.created ? -1 : 1),
  );

  const title = doc.name.replace(/\.[^.]+$/, "");
  const tags = [...new Set(input.tags.map(tagName).filter(Boolean))];
  const front = [
    "---",
    `title: ${yaml(title)}`,
    `source: ${yaml(doc.name)}`,
    `format: ${yaml(doc.format)}`,
    ...(doc.pages ? [`pages: ${doc.pages}`] : []),
    ...(input.collections.length ? [`collections: [${input.collections.map(yaml).join(", ")}]`] : []),
    ...(tags.length ? [`tags: [${tags.map(yaml).join(", ")}]`] : []),
    `exported: ${yaml((input.now ?? new Date()).toISOString())}`,
    `subaudi-doc: ${yaml(doc.id)}`,
    "---",
    "",
  ].join("\n");
  let body = `# ${title}\n\n`;
  body += `*${[notes.length && `${notes.length} 条高亮与批注`, all.length && `${all.length} 条解释`].filter(Boolean).join("，") || "没有笔记"} · 由 Subaudi 导出*\n\n`;
  let current = "";
  for (const item of items) {
    let text: string;
    try {
      text = item.render();
    } catch {
      skipped++;
      continue;
    }
    const where = locator(item.block);
    if (where !== current) {
      body += `## ${where}\n\n`;
      current = where;
    }
    body += text.trimEnd() + "\n\n";
  }
  return {
    markdown: front + body.trimEnd() + "\n",
    notes: notes.length,
    explanations: all.length,
    skipped,
  };
}

/** A file name Windows, macOS and Obsidian all accept. */
export function safeFileName(name: string) {
  const base = name
    .replace(/\.[^.]+$/, "")
    .replace(/[\\/:*?"<>|#^[\]\u0000-\u001f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "")
    .slice(0, 120);
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(base) || !base ? "资料-" + (base || "未命名") : base;
}
