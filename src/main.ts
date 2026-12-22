import {
  app,
  BrowserWindow,
  Menu,
  ipcMain,
  dialog,
  safeStorage,
  shell,
  nativeTheme,
} from "electron";
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  copyFileSync,
  statSync,
  unlinkSync,
  readdirSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import { copyFile, mkdir, rename, writeFile } from "node:fs/promises";
import { mergeReading } from "./core/readingBackup";
import { practiceInput, readVariant } from "./core/variants";
import { inspectFile, restoreAttachment } from "./core/attachments";
import { readPdfChunk } from "./core/pdfRead";
import { Store } from "./storage/store";
import { hash, verifyAnchor, Flights, estimateTokens } from "./core/primitives";
import { markdownText, splitMarkdownBlocks } from "./core/markdown";
import { teachingPackage, NOT_CACHED } from "./core/teaching";
import { recoverDraft, salvage, trySalvage } from "./core/salvage";
import { LineWorker, type WorkerCommand } from "./core/worker";
import {
  Settings,
  Request,
  Anchor,
  Overview,
  Draft,
  Diagnosis,
  Annotation,
  Mistake,
  PracticeLevel,
  type MistakeType,
  Collection,
  type AnnotationType,
  type CollectionType,
  type NotesExportOptions,
  type NotesExportResult,
  type SearchHit,
  type Shelf,
  type SettingsType,
  type Doc,
  type DocMeta,
  type Block,
  type Explanation,
  type Evidence,
  type RequestType,
  type UsageSummary,
  type Theme,
} from "./contracts";
import { loadPrompt, taskInput } from "./core/prompts";
import { ADAPTER_VERSION } from "./providers/capabilities";
import { SearXNG } from "./providers/search";
import { DeepSeek } from "./providers/deepseek";
import { ModelJsonError } from "./providers/model-json";
import { annotatedPdf } from "./core/pdf-export";
import { notesMarkdown, safeFileName } from "./core/notes-export";
import { cleanTags, referenceScope, subtree, wouldCycle } from "./core/library";
import { AnkiRequest } from "./anki-contracts";
import {
  cardBatches,
  cardPrompt,
  groundedCards,
  planPrompt,
  validatePlan,
  requireCoverage,
  type AnkiCard,
  type KnowledgePoint,
} from "./core/flashcards";

import { FORMATS, launchFiles } from "./core/launch";
const MAX_IMPORT = 1024 * 1024 * 1024;
let win: BrowserWindow, store: Store, root: string;
let generatingCards = false;
const controllers = new Set<AbortController>(),
  flights = new Flights();
const defaults: SettingsType = {
  baseUrl: "https://api.deepseek.com",
  protocol: "openai",
  jsonMode: true,
  model: "deepseek-flash",
  reader: "",
  budget: 2_000_000,
  searx: "",
  cloud: false,
  vision: false,
};
const THEMES: Record<Theme, { bg: string; fg: string }> = {
  light: { bg: "#f6f5f2", fg: "#2b2a27" },
  sepia: { bg: "#efe6d4", fg: "#3b3226" },
  dark: { bg: "#1b1b1d", fg: "#e7e5e0" },
};

/* ───────────── sidecars ───────────── */
/** First existing bundled executable wins; development falls back to the Python script. */
const sidecar =
  (candidates: string[][], script: string, extra: string[] = []) =>
  (): WorkerCommand => {
    for (const parts of candidates) {
      const exe = path.join(process.resourcesPath, ...parts);
      if (existsSync(exe)) return { exe, args: extra };
    }
    if (app.isPackaged) {
      if (script.includes("ocr") || script.includes("anki"))
        throw Error("此安装未包含" + (script.includes("ocr") ? "文字识别" : "Anki") + "组件，请使用完整离线包。");
      throw Error("组件缺失：" + candidates[0].join("/"));
    }
    return { exe: "python", args: [path.join(app.getAppPath(), script), ...extra] };
  };
let parser: LineWorker, ocrWorker: LineWorker, anki: LineWorker;

/* ───────────── helpers ───────────── */
const settings = (): SettingsType => {
  const saved = store.get<SettingsType>("config", "settings");
  const parsed = Settings.safeParse({ ...defaults, ...saved });
  return parsed.success ? parsed.data : defaults;
};
const theme = (): Theme => store.get<Theme>("config", "theme") ?? "light";
const stage = (s: string) => win?.webContents.send("stage", s);
const getDoc = (id: string) => {
  const d = store.get<Doc>("docs", id);
  if (!d) throw Error("文档不存在");
  return d;
};
const getExp = (id: string) => {
  const e = store.get<Explanation>("explanations", id);
  if (!e) throw Error("解释不存在");
  return e;
};
const objectPath = (d: Pick<Doc, "id" | "format">) =>
  path.join(root, "objects", d.id + "." + d.format);
const month = () => new Date().toISOString().slice(0, 7);

function usageSummary(cfg = settings()): UsageSummary {
  const current = month();
  const rows = store
    .all<any>("usage")
    .filter((u) => typeof u.at === "string" && u.at.startsWith(current))
    .sort((a, b) => (a.at < b.at ? 1 : -1));
  return {
    month: current,
    spent: rows.reduce((n, u) => n + (u.reserved ?? 0), 0),
    budget: cfg.budget,
    calls: rows.length,
    recent: rows.slice(0, 30).map((u) => ({
      stage: u.stage,
      tokens: u.reserved ?? 0,
      at: u.at,
      model: u.model,
      exact: !!u.usage,
    })),
  };
}
/** Records a reservation and returns a function that settles it with real usage. */
function reserve(stageName: string, system: string, payload: unknown, cfg: SettingsType, images = 0) {
  // Providers bill an image by its pixel size; ~1,600 tokens covers a 1,400 px snapshot on the common ones.
  const estimated = estimateTokens(system + JSON.stringify(payload)) + 2048 + images * 1600;
  if (cfg.budget > 0) {
    const { spent } = usageSummary(cfg);
    if (spent + estimated > cfg.budget)
      throw Error(
        `本月 token 上限已用 ${spent.toLocaleString()} / ${cfg.budget.toLocaleString()}。可在 设置 → 用量 中调高或设为 0（不限）。`,
      );
  }
  const id = hash({ stageName, t: Date.now(), r: Math.random() });
  const row = { id, stage: stageName, reserved: estimated, usage: null as unknown, model: cfg.model, at: new Date().toISOString() };
  store.put("usage", id, row);
  return (usage: unknown) =>
    store.put("usage", id, {
      ...row,
      reserved: (usage as any)?.total_tokens ?? estimated,
      usage,
    });
}
function invalidate(initial: string[]) {
  const all = store.all<Explanation>("explanations");
  const queue = [...initial],
    seen = new Set<string>();
  while (queue.length) {
    const id = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const e = all.find((x) => x.id === id);
    if (!e) continue;
    store.put("explanations", id, { ...e, stale: true });
    queue.push(...all.filter((x) => x.parent === id).map((x) => x.id));
  }
}
function credentialFile(cfg = settings()) {
  const base = cfg.baseUrl.replace(/\/+$/, "");
  return path.join(
    root,
    base === "https://api.deepseek.com" && cfg.protocol === "openai"
      ? "credential.bin"
      : "credential-" + hash({ base, protocol: cfg.protocol }) + ".bin",
  );
}
function key(cfg = settings()) {
  const f = credentialFile(cfg);
  if (!existsSync(f)) return "";
  if (!safeStorage.isEncryptionAvailable()) throw Error("系统密钥保护不可用");
  return safeStorage.decryptString(readFileSync(f));
}
function validKey(value: string) {
  const v = value.trim();
  if (v.length < 10 || v.length > 500 || /\s/.test(v))
    throw Error("API Key 格式不正确：应为一段不含空格的字符串");
  return v;
}
function storeKey(cfg: SettingsType, value: string) {
  if (!safeStorage.isEncryptionAvailable()) throw Error("系统密钥保护不可用");
  writeFileSync(credentialFile(cfg), safeStorage.encryptString(validKey(value)));
}
// Templates are hashed into the explanation and overview cache keys, so their bytes must not depend on
// how git checked them out. Every template through 0.2.0 was authored with CRLF; normalising to CRLF
// keeps both the model input and every existing cache key identical on LF and CRLF checkouts.
function prompt(name: string) {
  return loadPrompt(path.join(__dirname, "prompts"), name).replace(/\r?\n/g, "\r\n");
}
function requireCloud(cfg: SettingsType, d?: Pick<Doc, "cloud">) {
  if (!key(cfg)) throw Error("尚未配置 API Key。打开 设置 → AI 服务 粘贴 Key 即可开始。");
  if (!cfg.cloud) throw Error("AI 解释已在设置中关闭。打开 设置 → AI 服务 重新启用。");
  if (d && !d.cloud) throw Error("此文档已设为“仅本地”。在文档菜单中允许 AI 解释后重试。");
}
const shelfOf = (id: string): Shelf => {
  const s = store.get<Shelf>("shelf", id);
  return { collections: s?.collections ?? [], tags: s?.tags ?? [] };
};
const meta = (d: Doc): DocMeta => {
  const { blocks, ...rest } = d;
  let size = 0;
  try {
    size = statSync(objectPath(d)).size;
  } catch {}
  return { ...rest, size, ...shelfOf(d.id) };
};

/* ───────────── collections ───────────── */
const collections = () =>
  store.all<CollectionType>("collections").sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, "zh"));

/* ───────────── framed regions ───────────── */
const regionDir = () => path.join(root, "objects", "regions");
const regionPath = (id: string) => {
  if (!/^[a-f0-9]{64}$/.test(id)) throw Error("截图编号无效");
  return path.join(regionDir(), id + ".png");
};
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** Snapshots nobody refers to any more (dismissed frames, deleted notes) are removed at start-up. */
function regionIds(notes = store.all<AnnotationType>("annotations"), explanations = store.all<Explanation>("explanations")) {
  const used = new Set<string>();
  for (const n of notes) if (n.anchor?.region) used.add(n.anchor.region.image);
  for (const e of explanations) {
    if (e.anchor?.region) used.add(e.anchor.region.image);
    if (e.root?.region) used.add(e.root.region.image);
  }
  return used;
}
function collectRegions() {
  let files: string[] = [];
  try {
    files = readdirSync(regionDir());
  } catch {
    return;
  }
  const used = regionIds();
  const hour = Date.now() - 3600_000;
  for (const f of files) {
    const id = f.replace(/\.png$/, "");
    if (used.has(id)) continue;
    try {
      if (statSync(path.join(regionDir(), f)).mtimeMs < hour) unlinkSync(path.join(regionDir(), f));
    } catch {}
  }
}
/** A framed region must sit on a real page of this PDF and point at a stored snapshot. */
function checkRegion(d: Doc, a: { block: string; region?: { page: number; rect: number[]; image: string } }) {
  const r = a.region!;
  if (d.format !== "pdf") throw Error("只有 PDF 支持框选区域");
  if (d.pages !== undefined && r.page >= d.pages) throw Error("框选区域所在页不存在");
  if (a.block !== "p" + (r.page + 1)) throw Error("框选区域与页码不匹配");
  const [l, t, right, b] = r.rect;
  if (right - l < 0.005 || b - t < 0.005) throw Error("框选区域太小");
  if (!existsSync(regionPath(r.image))) throw Error("框选区域的截图已丢失，请重新框选");
}

/* ───────────── Markdown export ───────────── */
/** Never overwrite something the reader already has: "名字.md" → "名字 (2).md". */
function freePath(dir: string, base: string, ext: string, taken: Set<string>) {
  for (let i = 1; ; i++) {
    const name = base + (i > 1 ? ` (${i})` : "") + ext;
    const full = path.join(dir, name);
    if (!taken.has(full.toLowerCase()) && !existsSync(full)) {
      taken.add(full.toLowerCase());
      return full;
    }
  }
}
async function exportNotes(docs: Doc[], opts: NotesExportOptions): Promise<NotesExportResult | null> {
  const single = docs.length === 1;
  let dir: string, target: string | undefined;
  if (single) {
    const r = await dialog.showSaveDialog(win, {
      defaultPath: safeFileName(docs[0].name) + "（笔记）.md",
      filters: [{ name: "Markdown", extensions: ["md"] }],
    });
    if (r.canceled || !r.filePath) return null;
    target = r.filePath;
    dir = path.dirname(target);
  } else {
    const r = await dialog.showOpenDialog(win, {
      title: "选择导出文件夹（可以是 Obsidian 仓库里的文件夹）",
      properties: ["openDirectory", "createDirectory"],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    dir = r.filePaths[0];
  }
  const allNotes = store.all<AnnotationType>("annotations"),
    allExps = store.all<Explanation>("explanations"),
    names = new Map(collections().map((c) => [c.id, c.name]));
  const taken = new Set<string>();
  const result: NotesExportResult = { path: target ?? dir, files: 0, notes: 0, explanations: 0, empty: 0, warnings: [] };
  let skipped = 0,
    lostImages = 0;
  for (const d of docs) {
    const notes = opts.annotations ? allNotes.filter((n) => n?.doc === d.id) : [];
    const exps = opts.explanations ? allExps.filter((e) => e?.root?.doc === d.id) : [];
    if (!notes.length && !exps.length && !single) {
      result.empty++;
      continue;
    }
    const base = safeFileName(d.name);
    // Region snapshots go next to the note in "<name>.assets/" so Obsidian shows them inline.
    const assets = base + ".assets";
    const image = (id: string) => {
      try {
        mkdirSync(path.join(dir, assets), { recursive: true });
        copyFileSync(regionPath(id), path.join(dir, assets, id.slice(0, 16) + ".png"));
        return encodeURI(assets + "/" + id.slice(0, 16) + ".png");
      } catch {
        lostImages++;
        return null;
      }
    };
    try {
      const shelf = shelfOf(d.id);
      const out = notesMarkdown({
        doc: d,
        collections: shelf.collections.map((c) => names.get(c)).filter((n): n is string => !!n),
        tags: shelf.tags,
        annotations: notes,
        explanations: exps,
        options: opts,
        image,
      });
      const file = target ?? freePath(dir, base, ".md", taken);
      writeFileSync(file, out.markdown, "utf8");
      result.files++;
      result.notes += out.notes;
      result.explanations += out.explanations;
      skipped += out.skipped;
    } catch (e) {
      // One document failing (disk full, a name the file system refuses) does not stop the others.
      result.warnings.push(`《${d.name}》未能导出：${e instanceof Error ? e.message : e}`);
    }
  }
  if (skipped) result.warnings.push(`${skipped} 条记录已损坏，已跳过`);
  if (lostImages) result.warnings.push(`${lostImages} 张框选截图已丢失，笔记中保留了文字`);
  return result;
}

/* ───────────── import ───────────── */
function decodeText(data: Buffer) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    // Most legacy Chinese .txt files are GBK/GB18030.
    return new TextDecoder("gb18030").decode(data);
  }
}

async function importFile(file: string, ref: boolean): Promise<Doc> {
  const format = path.extname(file).slice(1).toLowerCase();
  if (!FORMATS.includes(format))
    throw Error(`不支持 .${format} 文件（支持 ${FORMATS.join(" / ")}）`);
  if (statSync(file).size > MAX_IMPORT) throw Error("文件超过 1 GB");
  const text = format === "md" || format === "txt";
  const data = text ? readFileSync(file) : null;
  const { id, header } = data ? { id: hash(data), header: data } : await inspectFile(file, MAX_IMPORT);
  const existing = store.get<Doc>("docs", id);
  if (existing) {
    if (existing.format === "snapshot") {
      await copyFile(file, path.join(root, "objects", id + "." + format));
      existing.format = format;
      existing.issues = existing.issues.filter((x) => !x.startsWith("从导出恢复"));
    }
    if (ref) existing.reference = true;
    store.put("docs", id, existing);
    return existing;
  }
  let blocks: Block[] = [],
    issues: string[] = [];
  if (format === "pdf") {
    if (header.subarray(0, 1024).indexOf("%PDF-") < 0) throw Error("不是有效的 PDF 文件");
  } else if (format === "docx" || format === "pptx" || format === "ppt") {
    stage("正在解析 " + path.basename(file));
    ({ blocks, issues } = await parser.call(
      { id: "parse", path: file },
      { timeout: 10 * 60_000 },
    ));
  } else {
    const content = decodeText(data!).replace(/\r\n?/g, "\n");
    blocks = (format === "md" ? splitMarkdownBlocks(content) : content.split(/\n\s*\n/))
      .filter((t) => t.trim())
      .map((text, i) => ({
        id: "b" + i,
        text,
        kind: /^#{1,6} /.test(text) ? "heading" : "paragraph",
        locator: "第 " + (i + 1) + " 段",
        issues: [],
      }));
  }
  const doc: Doc = {
    id,
    name: path.basename(file),
    format,
    blocks,
    issues,
    reference: ref,
    cloud: true,
  };
  await copyFile(file, objectPath(doc));
  store.put("docs", id, doc);
  return doc;
}
const isDamage = (issue: string) => /损坏|无法读取/.test(issue);

/* ───────────── library order ───────────── */
// The reader's own arrangement of the library. Ids missing from the list (older data,
// fresh imports before the list existed) keep their stored order after the listed ones;
// a re-imported document inherits the place of the one it supersedes.
function visibleDocs() {
  const docs = store.all<Doc>("docs");
  const superseded = new Set(docs.map((d) => d.supersedes).filter(Boolean));
  const order = store.get<string[]>("config", "library-order") ?? [];
  const at = new Map(order.map((id, i) => [id, i]));
  const rank = (d: Doc) => at.get(d.id) ?? (d.supersedes ? at.get(d.supersedes) : undefined) ?? Infinity;
  return docs
    .filter((d) => !superseded.has(d.id))
    .map((d, i) => ({ d, i, r: rank(d) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.d);
}
function appendToOrder(ids: string[]) {
  const known = new Set(store.get<string[]>("config", "library-order") ?? []);
  const current = visibleDocs().map((d) => d.id);
  // Newly added documents go to the end, in the order they were imported; ones already placed stay put.
  const fresh = ids.filter((id, i) => !known.has(id) && current.includes(id) && ids.indexOf(id) === i);
  store.put("config", "library-order", [...current.filter((id) => !fresh.includes(id)), ...fresh]);
}
async function importMany(files: string[], ref: boolean) {
  const out: Doc[] = [],
    failed: string[] = [];
  for (const f of files)
    try {
      out.push(await importFile(f, ref));
    } catch (e) {
      failed.push(path.basename(f) + "：" + (e instanceof Error ? e.message : e));
    }
  if (out.length) appendToOrder(out.map((d) => d.id));
  if (failed.length && !out.length) throw Error(failed.join("\n"));
  if (failed.length) stage("部分文件未导入 · " + failed.join("；"));
  else {
    // Imported, but some slides/pages were damaged and skipped: say so instead of staying silent.
    const damaged = out.flatMap((d) => d.issues.filter(isDamage).map((i) => `${d.name}：${i}`));
    if (damaged.length) stage("部分内容未能读取 · " + damaged.slice(0, 5).join("；") + (damaged.length > 5 ? ` 等 ${damaged.length} 处` : ""));
  }
  return out;
}

/* ───────────── explain ───────────── */
function explanationBlocks(e: Explanation): Block[] {
  return [
    { id: "brief", text: e.draft.brief },
    { id: "return_to_source", text: e.draft.return_to_source },
    ...e.draft.sections.map((s) => ({ id: s.local_id, text: s.body_markdown })),
  ].map((b) => ({ ...b, kind: "paragraph", locator: b.id, issues: [] }));
}
async function explain(req: RequestType): Promise<Explanation> {
  const cfg = settings();
  const parent = req.parent ? getExp(req.parent) : null;
  const doc = getDoc(parent?.root.doc ?? req.anchor.doc);
  if (parent?.stale) throw Error("上层解释已标记为有误，请回到原文重新选取");
  if (parent && req.anchor.doc !== parent.id) throw Error("选区与上层解释不匹配");
  const blocks = parent ? explanationBlocks(parent) : doc.blocks;
  const visible = (b: Block) => (parent || doc.format === "md" ? markdownText(b.text) : b.text);
  const region = req.anchor.region;
  if (region) {
    // A framed figure has no character offsets to verify; check the page and the snapshot instead.
    if (parent) throw Error("解释内不能框选区域");
    checkRegion(doc, req.anchor);
  } else
    for (const segment of req.anchor.segments ?? [req.anchor]) {
      const block = blocks.find((b) => b.id === segment.block);
      if (!block) throw Error("选区所在段落不存在，请重新选取");
      verifyAnchor(visible(block), segment);
    }
  const content = blocks.find((b) => b.id === req.anchor.block)?.text ?? "";
  // The snapshot goes to the model only when it can read images and the reader did not type the content.
  const sendImage = !!region && !region.typed;

  const rootAnchor = parent?.root ?? req.anchor;
  const rootBlock = doc.blocks.find((b) => b.id === rootAnchor.block);
  if (!rootBlock) throw Error("原文段落不存在");
  const rootBlocks = (rootAnchor.segments ?? [{ block: rootAnchor.block }])
    .map((s) => doc.blocks.find((b) => b.id === s.block))
    .filter((b): b is Block => !!b);
  const evidence: Evidence[] = [
    {
      source_id: "S1",
      excerpt: rootBlocks.map((b) => b.readingText ?? b.text).join("\n"),
      doc: doc.id,
      block: rootBlock.id,
      title: doc.name + " · " + rootBlock.locator,
      verification: "source_only",
    },
  ];
  const allDocs = store.all<Doc>("docs");
  // Reference material follows the document's collections (see referenceScope).
  const scoped = new Set(
    referenceScope(
      doc.id,
      allDocs.filter((d) => d.id !== doc.id && d.reference && d.cloud).map((d) => d.id),
      shelfOf,
      collections(),
    ),
  );
  const library = allDocs.filter((d) => d.id === doc.id || scoped.has(d.id));
  for (const hit of store.search(req.anchor.quote, library.map((d) => d.id), 8)) {
    if (evidence.length >= 5) break;
    const d = library.find((x) => x.id === hit.doc),
      b = d?.blocks.find((b) => b.id === hit.block);
    if (!d || !b || (b.id === rootBlock.id && d.id === doc.id) || b.text.length > 6000) continue;
    evidence.push({
      source_id: "S" + (evidence.length + 1),
      excerpt: b.readingText ?? b.text,
      doc: d.id,
      block: b.id,
      title: d.name + " · " + b.locator,
      verification: "source_only",
    });
  }
  const signature = hash({
    req,
    cfg: {
      model: cfg.model,
      baseUrl: cfg.baseUrl,
      protocol: cfg.protocol,
      jsonMode: cfg.jsonMode,
      reader: cfg.reader,
      searx: cfg.searx,
    },
    evidence,
    pipeline: hash(["common", "teach", "child", "diagnose", "review", "repair"].map(prompt)),
    schema: 1,
    adapter: ADAPTER_VERSION,
    selectionRenderer: "react-markdown-static-v1",
    taskSerialization: "stage-specific-v2",
  });
  const cached = store
    .all<Explanation>("explanations")
    .find((e) => e.signature === signature && !e.stale && !e.review.includes("未复审") && !e.review.includes(NOT_CACHED));
  if (cached && (!req.query || Date.now() - Date.parse(cached.created) < 86400000)) {
    stage("已从本地缓存打开 · 未调用 API");
    return cached;
  }
  return flights.run(signature, async () => {
    requireCloud(cfg, doc); // a "local only" document never sends its text, nor a snapshot of it
    if (sendImage && !cfg.vision)
      throw Error(
        "当前 AI 服务未开启图片输入，无法直接解释框选的图表或公式。可在 设置 → AI 服务 → 高级 中开启“模型支持图片输入”（需所用模型支持），或者手动录入框内的文字或 LaTeX 后再解释。",
      );
    const secret = key(cfg);
    const abort = new AbortController();
    controllers.add(abort);
    const job = hash(signature + Date.now());
    store.put("jobs", job, { id: job, state: "generating", created: new Date().toISOString() });
    let calls = 0,
      jsonRepairUsed = false;
    const maxCalls = req.complex ? 5 : 3;
    const model = new DeepSeek(secret, cfg.model, cfg);
    const image = sendImage ? readFileSync(regionPath(region!.image)).toString("base64") : null;
    const input: any = {
      task: "teach",
      language: "zh-CN",
      reader_profile: {
        declared_background: cfg.reader,
        goal: "读回原文并完成小型迁移",
        relevant_knowledge: [],
      },
      selection: {
        anchor_id: req.anchor.block,
        text: req.anchor.quote,
        ...(region
          ? {
              kind: "framed_region",
              page: region.page + 1,
              note: region.typed
                ? "读者在 PDF 上框选了一块图表或公式区域，并手动录入了其中的内容（text 字段，可能含 LaTeX）。"
                : "读者在 PDF 上框选了一块图表或公式区域，随附的图片就是该区域的截图；text 字段只是区域内可提取的文字，可能不完整。请以图片为准。",
            }
          : {}),
      },
      explicit_question: req.question?.trim() || null,
      context: {
        root_selection: rootAnchor.quote,
        parent_excerpt: parent ? content : null,
        path_summary: parent?.draft.title ?? null,
        nearby_blocks: doc.blocks
          .slice(Math.max(0, doc.blocks.indexOf(rootBlock) - 1), doc.blocks.indexOf(rootBlock) + 2)
          .map((b) => ({ id: b.id, text: b.readingText ?? b.text })),
        coverage: "当前选区及相邻块",
        extraction_issues: rootBlocks.flatMap((b) => b.issues),
      },
      evidence,
      capabilities: { web_search: false, vision: !!image },
      limits: { max_sections: 8, max_checks: 1, max_followups: 3 },
    };
    const labels: Record<string, string> = {
      diagnose: "正在分析选区",
      teach: "正在生成解释",
      review: "正在审查解释",
      repair: "正在修订解释",
    };
    const invoke = async (name: string, payload: unknown, fixingJson = false): Promise<unknown> => {
      if (abort.signal.aborted) throw Error("已取消");
      if (++calls > maxCalls) throw Error("本次解释的调用次数已达上限，请重试");
      const system =
        prompt("common") + "\n" + prompt(name) + (name === "teach" && parent ? "\n" + prompt("child") : "");
      const serialized = taskInput(name, payload);
      const images = image ? [{ mime: "image/png", data: image }] : [];
      const settle = reserve(name, system, serialized, cfg, images.length);
      stage(fixingJson ? "正在修复响应格式" : (labels[name] ?? name));
      try {
        return await model.call(system, serialized, abort.signal, settle, images);
      } catch (error) {
        if (images.length && error instanceof Error && / 400：/.test(error.message))
          throw Error(error.message + "。这次请求带有框选区域的截图，当前模型可能不支持图片输入，可在设置中关闭“模型支持图片输入”，或手动录入框内内容后再解释。");
        if (!(error instanceof ModelJsonError) || fixingJson || jsonRepairUsed || calls >= maxCalls)
          throw error instanceof ModelJsonError
            ? Error("模型返回的格式无法解析，请重试。")
            : error;
        jsonRepairUsed = true;
        return invoke(
          name,
          {
            ...serialized,
            invalid_output: error.output,
            format_repair:
              "上次响应不是合法 JSON。保留原意，严格返回当前任务要求的一个完整 JSON 对象；属性名使用双引号，不使用代码围栏或尾逗号。",
          },
          true,
        );
      }
    };
    try {
      if (req.query) {
        stage("正在联网检索");
        try {
          const web = await new SearXNG(cfg.searx).search(req.query, abort.signal);
          for (const e of web) evidence.push({ ...e, source_id: "S" + (evidence.length + 1) });
          input.capabilities.web_search = true;
        } catch (e) {
          input.context.extraction_issues.push("未联网核实：" + (e instanceof Error ? e.message : "搜索失败"));
          stage("检索不可用，仅基于本地材料");
        }
      }
      input.output_schema = JSON.parse(
        readFileSync(path.join(__dirname, "prompts", "explanation.schema.json"), "utf8"),
      );
      if (req.complex) {
        // The diagnosis only guides the teaching step; a bad one is dropped, not fatal.
        const diagnosis = trySalvage(Diagnosis, await invoke("diagnose", input));
        if (diagnosis) input.diagnosis = diagnosis.data;
        else input.context.extraction_issues.push("诊断步骤的响应无法解析，已直接讲解");
      }
      const { draft, review } = await teachingPackage(input, evidence, req.complex, invoke);
      if (abort.signal.aborted) throw Error("已取消");
      const out: Explanation = {
        id: hash(job + "revision"),
        signature,
        anchor: req.anchor,
        root: rootAnchor,
        parent: req.parent,
        draft,
        evidence,
        created: new Date().toISOString(),
        stale: false,
        review,
      };
      store.put("explanations", out.id, out);
      store.put("jobs", job, { id: job, state: "ready" });
      stage("解释已保存");
      return out;
    } catch (e) {
      store.put("jobs", job, {
        id: job,
        state: abort.signal.aborted ? "cancelled" : "failed",
        reason: e instanceof Error ? e.message : "失败",
      });
      throw e;
    } finally {
      controllers.delete(abort);
    }
  });
}

/* ───────────── OCR / correction (in place) ───────────── */
async function ocrPage(id: unknown, pageValue: unknown): Promise<Doc> {
  const d = getDoc(z.string().parse(id));
  const page = z.number().int().min(0).max(100000).parse(pageValue);
  const started = Date.now();
  const report = (stageName: string, message: string) =>
    win.webContents.send("local-progress", {
      doc: d.id,
      page,
      stage: stageName,
      message,
      started,
      updated: Date.now(),
    });
  if (d.format !== "pdf") throw Error("仅 PDF 支持文字识别");
  const block = d.blocks.find((b) => b.page === page);
  if (!block) throw Error("页面尚未索引，请稍候再试");
  if (block.regions) {
    report("cached", "本页已识别");
    return d;
  }
  const abort = new AbortController();
  controllers.add(abort);
  report("running", "正在识别第 " + (page + 1) + " 页");
  try {
    const result = await ocrWorker.call(
      { path: objectPath(d), page },
      { timeout: 180_000, signal: abort.signal },
    );
    // Detection boxes may overhang the page edge by a pixel; clamp instead of failing the page,
    // and drop only the individual regions that are unusable.
    const clamp = (n: number) => Math.min(1, Math.max(0, n));
    const Region = z.object({
      text: z.string(),
      confidence: z.number().catch(0),
      rect: z.array(z.number().finite().transform(clamp)).length(4),
    });
    const regions = z
      .array(z.unknown())
      .parse(result.regions)
      .flatMap((r) => {
        const parsed = Region.safeParse(r);
        return parsed.success ? [parsed.data] : [];
      });
    const latest = getDoc(d.id);
    const text = regions.map((r) => r.text).join("\n");
    latest.blocks = latest.blocks.map((b) =>
      b.id === block.id
        ? {
            ...b,
            text,
            readingText: text,
            regions,
            issues: ["本地 OCR 识别，公式与符号可能有误"],
          }
        : b,
    );
    store.put("docs", latest.id, latest);
    if (block.text.trim())
      invalidate(
        store
          .all<Explanation>("explanations")
          .filter((e) => e.evidence.some((x) => x.doc === d.id && x.block === block.id))
          .map((e) => e.id),
      );
    report("ready", `已识别 ${regions.length} 行`);
    return latest;
  } catch (error) {
    report("failed", error instanceof Error ? error.message : "识别失败");
    throw error;
  } finally {
    controllers.delete(abort);
  }
}

/* ───────────── flashcards ───────────── */
/** Content problems in one model response skip that item and are reported; anything else (network,
 *  credentials, budget, cancellation, Anki) still stops the job. */
const skippable = (e: unknown) => e instanceof ModelJsonError || e instanceof z.ZodError;

async function generateCards(docId: string, deck: string) {
  if (generatingCards) throw Error("已有制卡任务正在进行");
  const cfg = settings();
  let d = getDoc(docId);
  requireCloud(cfg, d);
  generatingCards = true;
  const control = new AbortController();
  controllers.add(control);
  let added = 0,
    covered = 0,
    planned = 0;
  const skipped = { ocr: 0, plans: 0, groups: 0, malformed: 0, missing: 0, unverified: 0 };
  const planNotes = new Map<string, number>();
  try {
    await anki.call({ op: "status", protocol: 1 });
    if (d.format === "pdf") {
      const indexed = new Set(d.blocks.map((b) => b.page)).size;
      if (!d.pages || indexed < d.pages)
        throw Error(`PDF 文字仍在后台提取（${indexed}/${d.pages ?? "?"} 页），完成后即可制卡`);
      for (const b of d.blocks.filter((b) => !b.text.trim() && b.page !== undefined && !b.regions)) {
        if (control.signal.aborted) throw Error("制卡已取消");
        stage(`制卡准备：识别第 ${b.page! + 1} 页`);
        try {
          d = await ocrPage(d.id, b.page);
        } catch (e) {
          if (control.signal.aborted) throw Error("制卡已取消");
          skipped.ocr++; // that page simply contributes no text
        }
      }
    }
    const batches = cardBatches(d);
    if (!batches.length) throw Error("材料没有可读取的正文，无法生成卡片");
    const secret = key(cfg);
    const callOnce = (system: string, payload: unknown) => {
      if (control.signal.aborted) throw Error("制卡已取消");
      const settle = reserve("flashcards", system, payload, cfg);
      return new DeepSeek(secret, cfg.model, cfg).call(system, payload, control.signal, settle);
    };
    /** Same single format-repair retry the explanation pipeline uses. */
    const callModel = async (system: string, payload: Record<string, unknown>) => {
      try {
        return await callOnce(system, payload);
      } catch (error) {
        if (!(error instanceof ModelJsonError)) throw error;
        stage("正在修复响应格式");
        return callOnce(system, {
          ...payload,
          invalid_output: error.output,
          format_repair:
            "上次响应不是合法 JSON。保留原意，严格返回当前任务要求的一个完整 JSON 对象；属性名使用双引号，不使用代码围栏或尾逗号。",
        });
      }
    };
    for (let i = 0; i < batches.length; i++) {
      if (control.signal.aborted) throw Error("已取消，已完成的卡片已保留");
      const batch = batches[i],
        sig = hash({ template: cardPrompt, doc: d.id, batch, model: cfg.model, baseUrl: cfg.baseUrl });
      const planId = hash({ sig, planPrompt });
      stage(`分析知识点 · 第 ${i + 1}/${batches.length} 批`);
      let points = store.get<KnowledgePoint[]>("card-plans", planId);
      if (!points) {
        try {
          const plan = validatePlan(await callModel(planPrompt, { blocks: batch }), batch);
          for (const w of plan.warnings) planNotes.set(w, (planNotes.get(w) ?? 0) + 1);
          points = plan.points;
          store.put("card-plans", planId, points);
        } catch (e) {
          if (!skippable(e)) throw e;
          skipped.plans++; // not cached, so the next run retries this batch
          stage(`第 ${i + 1} 批的知识点分析无法使用，已跳过`);
          continue;
        }
      }
      planned += points.length;
      for (let p = 0; p < points.length; p += 5) {
        const group = points.slice(p, p + 5),
          groupId = hash({ planId, group, cardPrompt });
        stage(`制卡 · 第 ${i + 1}/${batches.length} 批 · 已新增 ${added} 张`);
        let cards = store.get<AnkiCard[]>("card-drafts", groupId);
        let missing = 0;
        if (!cards) {
          try {
            const first = requireCoverage(await callModel(cardPrompt, { blocks: batch, points: group }), group);
            let found = first.cards;
            skipped.malformed += first.malformed;
            missing = first.missing.length;
            if (missing) {
              // One focused retry for exactly the points the model skipped.
              stage(`补制遗漏的 ${missing} 个知识点`);
              try {
                const again = requireCoverage(
                  await callModel(cardPrompt, { blocks: batch, points: first.missing }),
                  first.missing,
                );
                found = [...found, ...again.cards];
                skipped.malformed += again.malformed;
                missing = again.missing.length;
              } catch (e) {
                if (!skippable(e)) throw e;
              }
            }
            cards = groundedCards(found, d, batch, group).cards;
            // Cached even when incomplete: regenerating would add near-duplicate cards to Anki.
            store.put("card-drafts", groupId, cards);
          } catch (e) {
            if (!skippable(e)) throw e;
            skipped.groups++;
            stage("一组卡片的响应无法使用，已跳过");
            continue;
          }
        }
        skipped.missing += missing;
        skipped.unverified += cards.filter((c) => c.review).length;
        if (control.signal.aborted) throw Error("已取消；已完成部分已保存");
        const result = await anki.call({ op: "add", deck, cards, protocol: 1 });
        added += result.added;
        covered += group.length - missing;
      }
    }
    const warnings = [
      skipped.unverified && `${skipped.unverified} 张卡片的引文未能在原文中逐字找到，已加“待核对”标签保存`,
      skipped.missing && `${skipped.missing} 个知识点补制后仍未生成卡片`,
      skipped.malformed && `${skipped.malformed} 张卡片格式不完整，已跳过`,
      skipped.groups && `${skipped.groups} 组卡片的响应无法解析，已跳过，重新制卡会重试`,
      skipped.plans && `${skipped.plans} 批原文的知识点分析无法解析，已跳过，重新制卡会重试`,
      skipped.ocr && `${skipped.ocr} 页扫描页识别失败，未参与制卡`,
      ...[...planNotes].map(([w, n]) => (n > 1 ? `${w}（${n} 批）` : w)),
    ].filter((w): w is string => Boolean(w));
    stage(`制卡完成 · 新增 ${added} 张${warnings.length ? ` · ${warnings.length} 条提示` : ""}`);
    return { added, batches: batches.length, covered, planned, issues: d.issues, warnings };
  } finally {
    controllers.delete(control);
    generatingCards = false;
  }
}

/* ───────────── app ───────────── */
const RestoreDoc = z
  .object({
    id: z.string().regex(/^[a-f0-9]{64}$/),
    name: z.string().max(500),
    format: z.string().regex(/^[a-z]+$/),
    supersedes: z.string().optional(),
    pages: z.number().optional(),
    blocks: z
      .array(
        z
          .object({
            id: z.string().max(100),
            // Same caps as the index and correct handlers, so any library the app wrote can be restored.
            text: z.string().max(200000),
            readingText: z.string().max(240000).optional(),
            kind: z.string(),
            locator: z.string(),
            page: z.number().optional(),
            issues: z.array(z.string()),
            asset: z.string().startsWith("data:image/").optional(),
            regions: z
              .array(z.object({ text: z.string(), confidence: z.number(), rect: z.array(z.number()) }))
              .optional(),
          }),
        // Not .strict(): a field added by a newer Subaudi is dropped, not a reason to refuse the backup.
      )
      .max(100000),
    issues: z.array(z.string()),
    reference: z.boolean(),
    cloud: z.boolean(),
  });

const RestoreExplanation = z.object({
  id: z.string(),
  signature: z.string(),
  anchor: Anchor,
  root: Anchor,
  parent: z.string().nullable(),
  draft: Draft,
  evidence: z.array(
    z.object({
      source_id: z.string(),
      excerpt: z.string(),
      doc: z.string().optional(),
      block: z.string().optional(),
      url: z.string().optional(),
      title: z.string(),
      verification: z.string(),
    }),
  ),
  created: z.string(),
  stale: z.boolean(),
  review: z.string(),
});

// Keep launch requests until the renderer has initialized its session and subscribed.
const pendingFiles = launchFiles(process.argv.slice(app.isPackaged ? 1 : 2), process.cwd());
const primary = app.requestSingleInstanceLock({ files: pendingFiles });
if (!primary) app.quit();
else app.on("second-instance", (_event, _args, cwd, data) => {
  const files = (data as { files?: unknown })?.files;
  if (Array.isArray(files)) pendingFiles.push(...launchFiles(files, cwd));
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  if (pendingFiles.length) win.webContents.send("launch-ready");
});

if (primary) app.whenReady().then(async () => {
  root = app.getPath("userData");
  mkdirSync(path.join(root, "objects"), { recursive: true });
  store = new Store(path.join(root, "subaudi.sqlite"));
  await store.init();
  parser = new LineWorker("文档解析", sidecar(
      [
        ["parser", "subaudi-parser", "subaudi-parser.exe"],
        ["parser", "subaudi-parser.exe"],
      ],
      "services/parser/main.py",
    ));
  ocrWorker = new LineWorker("文字识别", sidecar([["parser", "ocr", "subaudi-ocr.exe"]], "services/parser/ocr.py"));
  const ankiHome = path.join(root, "anki");
  anki = new LineWorker(
    "卡片库内核",
    sidecar([["anki", "subaudi-anki.exe"]], "services/anki/main.py", [ankiHome]),
  );
  app.on("before-quit", () => [parser, ocrWorker, anki].forEach((w) => w.stop()));
  try {
    collectRegions();
  } catch {}
  for (const j of store.all<any>("jobs"))
    if (j.state === "generating") store.put("jobs", j.id, { ...j, state: "interrupted" });
  Menu.setApplicationMenu(null);
  const t = THEMES[theme()];
  nativeTheme.themeSource = theme() === "dark" ? "dark" : "light";
  win = new BrowserWindow({
    width: 1440,
    height: 940,
    minWidth: 960,
    minHeight: 600,
    show: false,
    titleBarStyle: "hidden",
    titleBarOverlay: { color: t.bg, symbolColor: t.fg, height: 44 },
    backgroundColor: t.bg,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  win.once("ready-to-show", () => win.show());
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.webContents.session.setPermissionRequestHandler((_w, p, cb) => cb(p === "clipboard-sanitized-write"));

  const on = (channel: string, fn: (...args: any[]) => unknown) =>
    ipcMain.handle(channel, (event, ...args) => {
      if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame)
        throw Error("IPC 来源被拒绝");
      return fn(...args);
    });

  on("anki", async (input: unknown) => {
    const req = AnkiRequest.parse(input);
    const call = (c: Record<string, unknown>, timeout?: number) =>
      anki.call({ ...c, protocol: 1 }, { timeout });
    switch (req.op) {
      case "folder":
        await shell.openPath(ankiHome);
        return true;
      case "backup": {
        const r = await dialog.showSaveDialog(win, {
          defaultPath: `Subaudi-${new Date().toISOString().slice(0, 10)}.colpkg`,
          filters: [{ name: "完整卡片库", extensions: ["colpkg"] }],
        });
        return r.canceled || !r.filePath ? null : call({ op: "backup", path: r.filePath }, 10 * 60_000);
      }
      case "import": {
        const picked = await dialog.showOpenDialog(win, {
          filters: [{ name: "Anki 文件", extensions: ["apkg", "colpkg", "anki2"] }],
          properties: ["openFile"],
        });
        return picked.canceled ? null : call({ ...req, path: picked.filePaths[0] }, 30 * 60_000);
      }
      case "export": {
        const picked = await dialog.showSaveDialog(win, {
          defaultPath: "Subaudi.apkg",
          filters: [{ name: "Anki 牌组", extensions: ["apkg"] }],
        });
        return picked.canceled || !picked.filePath ? null : call({ ...req, path: picked.filePath }, 10 * 60_000);
      }
      case "generate":
        return generateCards(req.doc, req.deck);
    }
    const command: Record<string, unknown> = { ...req };
    if ("id" in req) {
      command.cardId = req.id;
      delete command.id;
    }
    return call(command);
  });
  const components = {
    ocr: !app.isPackaged || existsSync(path.join(process.resourcesPath, "parser", "ocr", "subaudi-ocr.exe")),
    anki: !app.isPackaged || existsSync(path.join(process.resourcesPath, "anki", "subaudi-anki.exe")),
  };
  on("state", () => {
    return {
      mistakes: store.all("mistakes"),
      components,
      annotations: store.all("annotations"),
      collections: collections(),
      docs: visibleDocs().map(meta),
      explanations: store.all("explanations"),
      settings: settings(),
      hasKey: existsSync(credentialFile()),
      usage: usageSummary(),
      session: store.get("session", "current") ?? {},
    };
  });
  on("launch-files", () => pendingFiles.splice(0, 200));
  on("doc", (id: unknown) => getDoc(z.string().parse(id)));
  // Only text and navigation metadata cross IPC, never embedded slide images.
  on("linked-blocks", (id: unknown) => {
    const doc = getDoc(z.string().min(1).max(200).parse(id));
    return doc.blocks.filter(b => b.kind !== "image").map(b => ({
      id: b.id, page: b.page, locator: b.locator,
      text: doc.format === "md" && /[#*_`\[<&~]/.test(b.text) ? markdownText(b.text) : b.readingText ?? b.text,
    }));
  });
  on("find", (q: unknown, raw: unknown) => {
    const query = z.string().max(200).parse(q).trim();
    const opts = z
      .object({
        docs: z.array(z.string().max(200)).max(20000).optional(),
        kinds: z.array(z.enum(["text", "note", "explanation"])).max(3).optional(),
        colors: z.array(z.enum(["yellow", "green", "blue", "pink"])).max(4).optional(),
      })
      .strict()
      .parse(raw ?? {});
    const kinds: ("text" | "note" | "explanation")[] = opts.kinds?.length ? opts.kinds : ["text", "note", "explanation"];
    // An empty query only makes sense as a browse of notes (e.g. "every green highlight").
    if (!query && (kinds.includes("text") || !opts.kinds?.length) && !opts.colors?.length) return [];
    const docs = opts.docs
      ? [...new Set(opts.docs)].map(id => store.get<Doc>("docs", id)).filter((d): d is Doc => !!d)
      : store.all<Doc>("docs");
    const byId = new Map(docs.map((d) => [d.id, d]));
    const scope = opts.docs ?? docs.map((d) => d.id);
    const window = (body: string, at: number) => {
      const chars = Array.from(body),
        i = at > 0 ? Array.from(body.slice(0, at - 1)).length : 0;
      return { snippet: chars.slice(Math.max(0, i - 40), i + 120).join(""), at: at > 0 ? Math.min(i, 40) : -1 };
    };
    const out: SearchHit[] = [];
    if (query && kinds.includes("text"))
      for (const hit of store.find(query, scope, 80)) {
        const d = byId.get(hit.doc);
        if (!d) continue;
        const b = d.blocks.find((x) => x.id === hit.block);
        out.push({ kind: "text", doc: d.id, name: d.name, block: hit.block, locator: b?.locator ?? "", page: b?.page, ...window(hit.body, hit.at) });
      }
    const noteKinds = (kinds as readonly string[]).filter((k): k is "note" | "explanation" => k !== "text");
    for (const row of store.findNotes(query, { docs: scope, kinds: noteKinds, colors: opts.colors }, 60)) {
      const d = byId.get(row.doc);
      if (!d) continue;
      if (row.kind === "note") {
        const n = store.get<AnnotationType>("annotations", row.id);
        if (!n) continue;
        const b = d.blocks.find((x) => x.id === n.anchor.block);
        out.push({
          kind: "note",
          id: n.id,
          color: n.color,
          doc: d.id,
          name: d.name,
          block: n.anchor.block,
          locator: b?.locator ?? (n.anchor.region ? `第 ${n.anchor.region.page + 1} 页` : ""),
          page: b?.page ?? n.anchor.region?.page,
          ...window(row.body, row.at),
        });
      } else {
        const e = store.get<Explanation>("explanations", row.id);
        if (!e) continue;
        const b = d.blocks.find((x) => x.id === e.root.block);
        out.push({
          kind: "explanation",
          id: e.id,
          title: e.draft.title,
          doc: d.id,
          name: d.name,
          block: e.root.block,
          locator: b?.locator ?? "",
          page: b?.page,
          ...window(row.body, row.at),
        });
      }
    }
    return out;
  });
  on("collections", (raw: unknown) => {
    const name = Collection.shape.name;
    const cmd = z
      .discriminatedUnion("op", [
        z.object({ op: z.literal("create"), name, parent: z.string().nullable().optional() }).strict(),
        z.object({ op: z.literal("rename"), id: z.string(), name }).strict(),
        z.object({ op: z.literal("delete"), id: z.string() }).strict(),
        z.object({ op: z.literal("move"), id: z.string(), delta: z.union([z.literal(-1), z.literal(1)]) }).strict(),
        z.object({ op: z.literal("assign"), docs: z.array(z.string()).max(5000), collection: z.string(), add: z.boolean() }).strict(),
        z
          .object({
            op: z.literal("shelve"),
            doc: z.string(),
            collections: z.array(z.string()).max(200),
            tags: z.array(z.string().max(200)).max(100),
          })
          .strict(),
      ])
      .parse(raw);
    const all = collections();
    const get = (id: string) => {
      const c = all.find((x) => x.id === id);
      if (!c) throw Error("分组不存在");
      return c;
    };
    const putShelf = (doc: string, next: Shelf) => {
      if (!next.collections.length && !next.tags.length) store.remove("shelf", doc);
      else store.put("shelf", doc, next);
    };
    switch (cmd.op) {
      case "create": {
        const parent = cmd.parent ? get(cmd.parent).id : null;
        if (all.some((c) => c.parent === parent && c.name === cmd.name)) throw Error(`已有名为“${cmd.name}”的分组`);
        const id = randomUUID();
        store.put("collections", id, { id, name: cmd.name, parent, order: Math.max(0, ...all.map((c) => c.order)) + 1 });
        return id;
      }
      case "rename": {
        const c = get(cmd.id);
        if (all.some((x) => x.id !== c.id && x.parent === c.parent && x.name === cmd.name)) throw Error(`已有名为“${cmd.name}”的分组`);
        store.put("collections", c.id, { ...c, name: cmd.name });
        return;
      }
      case "delete": {
        // The collection and its sub-collections go; the documents in them stay in the library.
        const gone = subtree(get(cmd.id).id, all);
        store.db.exec("BEGIN IMMEDIATE");
        try {
          for (const id of gone) store.remove("collections", id);
          for (const d of store.all<Doc>("docs")) {
            const s = shelfOf(d.id);
            if (s.collections.some((c) => gone.has(c))) putShelf(d.id, { ...s, collections: s.collections.filter((c) => !gone.has(c)) });
          }
          store.db.exec("COMMIT");
        } catch (e) {
          store.db.exec("ROLLBACK");
          throw e;
        }
        return;
      }
      case "move": {
        const c = get(cmd.id);
        const siblings = all.filter((x) => x.parent === c.parent);
        const i = siblings.findIndex((x) => x.id === c.id),
          j = i + cmd.delta;
        if (j < 0 || j >= siblings.length) return;
        [siblings[i], siblings[j]] = [siblings[j], siblings[i]];
        siblings.forEach((x, k) => x.order !== k && store.put("collections", x.id, { ...x, order: k }));
        return;
      }
      case "assign": {
        const c = get(cmd.collection);
        for (const id of cmd.docs) {
          getDoc(id);
          const s = shelfOf(id);
          const has = s.collections.includes(c.id);
          if (cmd.add === has) continue;
          putShelf(id, { ...s, collections: cmd.add ? [...s.collections, c.id] : s.collections.filter((x) => x !== c.id) });
        }
        return;
      }
      case "shelve": {
        getDoc(cmd.doc);
        const known = new Set(all.map((c) => c.id));
        putShelf(cmd.doc, { collections: [...new Set(cmd.collections.filter((c) => known.has(c)))], tags: cleanTags(cmd.tags) });
        return;
      }
    }
  });
  on("export-notes", async (rawDocs: unknown, rawOpts: unknown) => {
    const ids = z.array(z.string()).min(1).max(5000).parse(rawDocs);
    const opts: NotesExportOptions = z
      .object({ annotations: z.boolean(), explanations: z.boolean(), detail: z.enum(["brief", "full"]) })
      .strict()
      .parse(rawOpts);
    if (!opts.annotations && !opts.explanations) throw Error("请至少选择批注或解释中的一项");
    return exportNotes(ids.map(getDoc), opts);
  });
  on("save-region", (did: unknown, raw: unknown) => {
    const d = getDoc(z.string().parse(did));
    if (d.format !== "pdf") throw Error("只有 PDF 支持框选区域");
    const bytes = Buffer.from(z.instanceof(Uint8Array).parse(raw));
    if (bytes.length < 64 || bytes.length > 12 * 1024 * 1024 || !bytes.subarray(0, 8).equals(PNG))
      throw Error("框选区域的截图无效");
    const id = hash(bytes);
    mkdirSync(regionDir(), { recursive: true });
    if (!existsSync(regionPath(id))) writeFileSync(regionPath(id), bytes);
    return id;
  });
  on("region-image", (id: unknown) => {
    const file = regionPath(z.string().parse(id));
    if (!existsSync(file)) throw Error("截图已丢失");
    return "data:image/png;base64," + readFileSync(file).toString("base64");
  });
  on("save-mistake", (value: unknown) => {
    const item = Mistake.parse(value);
    const previous = store.get<MistakeType>("mistakes", item.id);
    // Only a completed model call can attach a variant. Ordinary edits preserve
    // the latest one unless the underlying question or topic changed.
    item.variant = previous?.question === item.question && previous.topic === item.topic ? previous.variant : undefined;
    store.put("mistakes", item.id, item);
  });
  let practiceJob: { request: string; controller: AbortController } | undefined;
  on("cancel-practice", (value: unknown) => {
    if (practiceJob && practiceJob.request === z.string().uuid().parse(value)) practiceJob.controller.abort();
  });
  on("generate-practice", async (rawId: unknown, rawLevel: unknown, token: unknown) => {
    const id = Mistake.shape.id.parse(rawId);
    const level = PracticeLevel.parse(rawLevel);
    const request = z.string().uuid().parse(token);
    if (practiceJob) throw Error("上一道练习还在生成中，请稍候。");
    const item = store.get<MistakeType>("mistakes", id);
    if (!item) throw Error("错题已移除。");
    const cfg = settings();
    requireCloud(cfg, item.source ? getDoc(item.source.doc) : undefined);
    const input = practiceInput(item, level);
    const system = prompt("practice");
    const model = new DeepSeek(key(cfg), cfg.model, cfg);
    const settle = reserve("practice", system, input, cfg);
    const controller = new AbortController();
    practiceJob = { request, controller };
    controllers.add(controller);
    try {
      const result = await model.call(system, input, controller.signal, settle);
      if (controller.signal.aborted) throw Error("已停止出题，费用可能已产生。");
      const variant = readVariant(result, item, level);
      const latest = store.get<MistakeType>("mistakes", id);
      if (!latest || latest.question !== item.question || latest.topic !== item.topic)
        throw Error("原题已更改或移除，本次练习未保存。");
      store.put("mistakes", id, { ...latest, variant });
    } finally {
      controllers.delete(controller);
      practiceJob = undefined;
    }
  });
  on("remove-mistake", (value: unknown) => {
    store.remove("mistakes", Mistake.shape.id.parse(value));
  });
  // Omit image payloads. The renderer inspects one local document at a time.
  on("practice-blocks", (value: unknown) => {
    const d = getDoc(z.string().min(1).max(100).parse(value));
    return d.blocks.filter(b => b.kind !== "image" && b.kind !== "heading").map(b => ({
      id: b.id, page: b.page, locator: b.locator, text: b.readingText || b.text,
    }));
  });
  on("annotate", (value: unknown) => {
    const note = Annotation.parse(value),
      d = getDoc(note.doc);
    if (note.anchor.doc !== d.id) throw Error("批注来源不匹配");
    if (note.anchor.region) checkRegion(d, note.anchor);
    else
      for (const segment of note.anchor.segments ?? [note.anchor]) {
        const b = d.blocks.find((b) => b.id === segment.block);
        if (!b) throw Error("批注原文不存在");
        verifyAnchor(d.format === "md" ? markdownText(b.text) : b.text, segment);
      }
    const existing = store.get<AnnotationType>("annotations", note.id);
    if (existing && existing.doc !== note.doc) throw Error("不能移动其他文档的批注");
    store.put("annotations", note.id, note);
  });
  on("remove", (kind: unknown, value: unknown) => {
    const k = z.enum(["docs", "explanations", "annotations"]).parse(kind),
      id = z.string().parse(value);
    if (k === "docs" && (controllers.size || parser.busy))
      throw Error("后台任务进行中，完成后再移除教材");
    const exps = store.all<Explanation>("explanations");
    const remove = new Set(
      k === "docs" ? exps.filter((e) => e.root.doc === id).map((e) => e.id) : k === "explanations" ? [id] : [],
    );
    let changed = true;
    while (changed) {
      changed = false;
      for (const e of exps)
        if (e.parent && remove.has(e.parent) && !remove.has(e.id)) {
          remove.add(e.id);
          changed = true;
        }
    }
    const doc = k === "docs" ? store.get<Doc>("docs", id) : undefined;
    store.db.exec("BEGIN IMMEDIATE");
    try {
      for (const eid of remove) store.remove("explanations", eid);
      if (k === "docs") {
        for (const n of store.all<AnnotationType>("annotations"))
          if (n.doc === id) store.remove("annotations", n.id);
        store.remove("shelf", id);
      }
      store.remove(k, id);
      store.db.exec("COMMIT");
    } catch (e) {
      store.db.exec("ROLLBACK");
      throw e;
    }
    // Free the private copy of the file (the user's original is untouched).
    if (doc)
      try {
        unlinkSync(objectPath(doc));
      } catch {}
  });
  on("reorder", (value: unknown) => {
    const wanted = z.array(z.string().max(200)).max(20000).parse(value);
    const ids = new Set(visibleDocs().map((d) => d.id));
    const order = wanted.filter((id, i) => ids.has(id) && wanted.indexOf(id) === i);
    // Anything the renderer did not mention keeps its place at the end rather than vanishing.
    for (const id of ids) if (!order.includes(id)) order.push(id);
    store.put("config", "library-order", order);
  });
  on("save-pdf", async (value: unknown) => {
    const d = getDoc(z.string().parse(value));
    if (d.format !== "pdf") throw Error("此文件不是 PDF");
    const r = await dialog.showSaveDialog(win, {
      defaultPath: d.name.replace(/\.pdf$/i, "") + "（批注）.pdf",
      filters: [{ name: "PDF", extensions: ["pdf"] }],
    });
    if (r.canceled || !r.filePath) return null;
    writeFileSync(
      r.filePath,
      await annotatedPdf(
        readFileSync(objectPath(d)),
        store.all<AnnotationType>("annotations").filter((n) => n.doc === d.id),
      ),
    );
    return r.filePath;
  });
  on("open", async (reference: unknown) => {
    const ref = z.boolean().parse(reference);
    const chosen = await dialog.showOpenDialog(win, {
      filters: [{ name: "教材", extensions: FORMATS }],
      properties: ["openFile", "multiSelections"],
    });
    return chosen.canceled ? [] : importMany(chosen.filePaths, ref);
  });
  on("import-paths", (paths: unknown, reference: unknown) =>
    importMany(z.array(z.string().min(1)).max(200).parse(paths), z.boolean().parse(reference)),
  );
  on("pdf", (raw: unknown, start: number, length: number) => {
    const id = z.string().regex(/^[a-f0-9]{64}$/).parse(raw);
    if (!store.db.prepare("SELECT 1 FROM records WHERE kind='docs' AND id=?").get(id))
      throw Error("文档不存在");
    return readPdfChunk(objectPath({ id, format: "pdf" }), start, length);
  });
  on("index", (id: unknown, raw: unknown, pages: unknown) => {
    const d = getDoc(z.string().parse(id));
    if (d.format !== "pdf") throw Error("格式错误");
    const blocks = z
      .array(
        z
          .object({
            id: z.string().max(100),
            text: z.string().max(200000),
            readingText: z.string().max(240000).optional(),
            kind: z.string(),
            page: z.number().int().nonnegative(),
            locator: z.string(),
            issues: z.array(z.string()),
          })
          .strict(),
      )
      .max(100000)
      .parse(raw);
    const count = z.number().int().positive().optional().parse(pages);
    const existing = new Map(d.blocks.map((b) => [b.id, b]));
    let changed = count !== undefined && count !== d.pages;
    for (const b of blocks) {
      if (b.id !== "p" + (b.page + 1)) throw Error("PDF 页码与块不匹配");
      const previous = existing.get(b.id);
      if (!previous) {
        existing.set(b.id, b);
        changed = true;
      } else if (!previous.regions && previous.text === b.text && !previous.readingText) {
        existing.set(b.id, { ...previous, readingText: b.readingText });
        changed = true;
      }
    }
    if (!changed) return;
    d.blocks = [...existing.values()].sort((a, b) => (a.page ?? 0) - (b.page ?? 0));
    if (count) d.pages = count;
    store.put("docs", d.id, d);
  });
  on("overview", async (did: unknown, bid: unknown) => {
    const d = getDoc(z.string().parse(did));
    const index = d.blocks.findIndex((b) => b.id === z.string().parse(bid));
    if (index < 0) throw Error("当前段落不存在");
    const blocks = d.blocks
      .slice(index, index + 6)
      .filter((b) => b.text.trim() && b.text.length < 8000)
      .map(({ id, text, locator }) => ({ id, text, locator }));
    if (!blocks.length) throw Error("这一部分没有可读取的文字");
    const cfg = settings(),
      sig = hash({ doc: d.id, blocks, reader: cfg.reader, model: cfg.model, template: prompt("overview") });
    const cached = store.get("overviews", sig);
    if (cached) {
      stage("已从本地缓存打开 · 未调用 API");
      return cached;
    }
    return flights.run(sig, async () => {
      requireCloud(cfg, d);
      const control = new AbortController();
      const payload = {
        blocks,
        coverage: `从「${blocks[0].locator}」起的 ${blocks.length} 段`,
        reader_profile: cfg.reader,
        limits: { max_prerequisites: 3, max_obstacles: 3 },
      };
      const system = prompt("common") + "\n" + prompt("overview");
      const settle = reserve("overview", system, payload, cfg);
      controllers.add(control);
      try {
        stage("正在生成导读");
        const model = new DeepSeek(key(cfg), cfg.model, cfg);
        let raw: unknown;
        try {
          raw = await model.call(system, payload, control.signal, settle);
        } catch (error) {
          if (!(error instanceof ModelJsonError)) throw error;
          stage("正在修复响应格式");
          const retry = {
            ...payload,
            invalid_output: error.output,
            format_repair: "上次响应不是合法 JSON。保留原意，严格返回一个完整 JSON 对象；属性名使用双引号，不使用代码围栏或尾逗号。",
          };
          raw = await model.call(system, retry, control.signal, reserve("overview", system, retry, cfg));
        }
        // Extra items or one malformed entry are trimmed; only a structurally unusable overview fails.
        let result: z.infer<typeof Overview>;
        try {
          result = salvage(Overview, raw).data;
        } catch {
          throw Error("导读的响应格式无法使用，请重试");
        }
        const known = new Set(blocks.map((b) => b.id));
        result.route = result.route
          .map((r) => ({ ...r, block_ids: r.block_ids.filter((b) => known.has(b)) }))
          .filter((r) => r.block_ids.length);
        result.likely_obstacles = result.likely_obstacles.filter((o) => known.has(o.block_id));
        result.scope = payload.coverage;
        store.put("overviews", sig, result);
        return result;
      } finally {
        controllers.delete(control);
      }
    });
  });
  on("ocr", ocrPage);
  on("explain", (r) => explain(Request.parse(r)));
  on("cancel", () => {
    for (const c of controllers) c.abort();
  });
  on("settings", (v: unknown, secret: unknown) => {
    const parsed = Settings.safeParse(v);
    if (!parsed.success) {
      const names: Record<string, string> = {
        baseUrl: "服务地址",
        model: "模型 ID",
        budget: "每月 token 上限",
        searx: "检索服务地址",
      };
      throw Error(
        "请检查：" +
          [...new Set(parsed.error.issues.map((i) => names[String(i.path[0])] ?? String(i.path[0])))].join("、"),
      );
    }
    const next = parsed.data;
    if (typeof secret === "string" && secret.trim()) {
      storeKey(next, secret);
      next.cloud = true; // Pasting a key is the consent to use it.
    }
    store.put("config", "settings", next);
  });
  on("clear-key", () => {
    const f = credentialFile();
    if (existsSync(f)) unlinkSync(f);
  });
  on("test-model", async (v: unknown, secret: unknown) => {
    const cfg = Settings.parse(v);
    const k = typeof secret === "string" && secret.trim() ? validKey(secret) : key(cfg);
    if (!k) throw Error("请先填写 API Key");
    const startedAt = Date.now();
    const control = new AbortController();
    const timer = setTimeout(() => control.abort(), 30_000);
    try {
      await new DeepSeek(k, cfg.model, cfg).call(
        '只返回 JSON：{"ok":true}',
        { ping: true },
        control.signal,
        () => {},
      );
    } finally {
      clearTimeout(timer);
    }
    return { model: cfg.model, ms: Date.now() - startedAt };
  });
  on("theme", (value: unknown) => {
    const t = z.enum(["light", "sepia", "dark"]).parse(value);
    store.put("config", "theme", t);
    nativeTheme.themeSource = t === "dark" ? "dark" : "light";
    win.setBackgroundColor(THEMES[t].bg);
    try {
      win.setTitleBarOverlay({ color: THEMES[t].bg, symbolColor: THEMES[t].fg, height: 44 });
    } catch {}
  });
  on("data-folder", () => shell.openPath(root));
  on("session", (v) => {
    const value = z.record(z.unknown()).parse(v);
    if (JSON.stringify(value).length > 8000000) throw Error("会话过大");
    store.put("session", "current", value);
  });
  on("flag", (id: unknown) => invalidate([z.string().parse(id)]));
  on("correct", (did: unknown, bid: unknown, value: unknown) => {
    const d = getDoc(z.string().parse(did)),
      b = z.string().parse(bid),
      text = z.string().min(1).max(200000).parse(value);
    d.blocks = d.blocks.map((x) =>
      x.id === b ? { ...x, text, readingText: text, regions: undefined, issues: ["人工修订"] } : x,
    );
    store.put("docs", d.id, d);
    invalidate(
      store
        .all<Explanation>("explanations")
        .filter((e) => e.evidence.some((x) => x.doc === d.id && x.block === b))
        .map((e) => e.id),
    );
    return d;
  });
  on("cloud", (id: unknown, allow: unknown) => {
    const d = getDoc(z.string().parse(id));
    store.put("docs", d.id, { ...d, cloud: z.boolean().parse(allow) });
  });
  on("external", async (value: unknown) => {
    const url = new URL(z.string().max(8192).parse(value));
    if (!["https:", "http:", "mailto:"].includes(url.protocol)) throw Error("此链接类型不受支持");
    await shell.openExternal(url.href);
  });
  on("original", async (id: unknown) => {
    const d = getDoc(z.string().parse(id));
    const file = objectPath(d);
    if (!existsSync(file)) throw Error("此记录来自备份恢复，不含原文件；重新导入即可");
    const error = await shell.openPath(file);
    if (error) throw Error("系统无法打开此文件");
  });
  on("restore", async () => {
    const chosen = await dialog.showOpenDialog(win, {
      filters: [{ name: "Subaudi 备份", extensions: ["json"] }],
      properties: ["openFile"],
    });
    if (chosen.canceled) return;
    // The envelope must be a Subaudi v1 backup; every record inside is checked on its own, so one
    // damaged or newer-format record is skipped and reported instead of blocking the whole restore.
    const exported = z
      .object({
        schema: z.literal(1),
        session: z.unknown().optional(),
        attachments: z.boolean().optional(),
        documents: z.array(z.unknown()).max(5000),
        explanations: z.array(z.unknown()).max(100000).default([]),
        annotations: z.array(z.unknown()).max(1000000).optional(),
        mistakes: z.array(z.unknown()).max(100000).optional(),
        collections: z.array(z.unknown()).max(10000).optional(),
        shelves: z.array(z.unknown()).max(20000).optional(),
      })
      .parse(JSON.parse(readFileSync(chosen.filePaths[0], "utf8")));
    const each = <T,>(items: unknown[], check: (v: unknown) => T) => {
      const ok: T[] = [];
      let bad = 0;
      for (const item of items)
        try {
          ok.push(check(item));
        } catch {
          bad++;
        }
      return [ok, bad] as const;
    };
    const [documents, badDocs] = each(exported.documents, (v) => RestoreDoc.parse(v));
    const [explanations, badExplanations] = each(exported.explanations, (v) => {
      // Draft is loose here: an explanation saved under older citation rules is tidied, not skipped.
      const e = RestoreExplanation.extend({ draft: z.unknown() }).parse(v);
      const recovered = recoverDraft(e.draft, e.evidence);
      if (!recovered) throw Error("解释无法恢复");
      return { ...e, draft: recovered.draft };
    });
    const [annotations, badNotes] = each(exported.annotations ?? [], (v) => Annotation.parse(v));
    const [mistakes, badMistakes] = each(exported.mistakes ?? [], v => Mistake.parse(v));
    const [groups] = each(exported.collections ?? [], (v) => Collection.parse(v));
    const [shelves] = each(exported.shelves ?? [], (v) =>
      z.object({ doc: z.string(), collections: z.array(z.string()).max(200), tags: z.array(z.string()).max(100) }).parse(v),
    );
    const missing: string[] = [];
    if (exported.attachments) {
      const folder = chosen.filePaths[0] + ".files";
      await mkdir(regionDir(), { recursive: true });
      const recover = async (file: string, id: string, limit: number) => {
        if (existsSync(file)) return;
        try { await restoreAttachment(path.join(folder, path.basename(file)), file, id, limit); }
        catch { missing.push(path.basename(file)); }
      };
      for (const d of documents)
        if (FORMATS.includes(d.format)) await recover(objectPath(d), d.id, MAX_IMPORT);
      for (const id of regionIds(annotations, explanations as Explanation[]))
        if (/^[a-f0-9]{64}$/.test(id)) await recover(regionPath(id), id, 12 * 1024 * 1024);
    }
    for (const d of documents) {
      const old = store.get<Doc>("docs", d.id);
      if (old) {
        if (old.format === "snapshot" && FORMATS.includes(d.format) && existsSync(objectPath(d)))
          store.put("docs", d.id, { ...old, format: d.format, issues: old.issues.filter(x => !x.startsWith("从导出恢复")) });
        continue;
      }
      const has = existsSync(objectPath(d));
      store.put("docs", d.id, {
        ...d,
        format: has ? d.format : "snapshot",
        issues: has ? d.issues : [...d.issues, "从导出恢复的文字快照；重新导入原文件可恢复原版式。"],
      });
    }
    for (const e of explanations)
      if (!store.get("explanations", e.id)) store.put("explanations", e.id, e);
    for (const item of mistakes)
      if (!store.get("mistakes", item.id)) store.put("mistakes", item.id, item);
    for (const note of annotations)
      if (!store.get("annotations", note.id) && store.get("docs", note.doc))
        store.put("annotations", note.id, note);
    // Collections merge by id; a parent that did not come along makes the collection top-level.
    for (const c of groups) if (!store.get("collections", c.id)) store.put("collections", c.id, c);
    const known = collections();
    for (const c of known)
      if (c.parent && (!known.some((x) => x.id === c.parent) || wouldCycle(c.id, c.parent, known.filter((x) => x.id !== c.id))))
        store.put("collections", c.id, { ...c, parent: null });
    const ids = new Set(collections().map((c) => c.id));
    for (const sh of shelves) {
      if (!store.get("docs", sh.doc)) continue;
      const mine = shelfOf(sh.doc);
      store.put("shelf", sh.doc, {
        collections: [...new Set([...mine.collections, ...sh.collections.filter((c) => ids.has(c))])],
        tags: cleanTags([...mine.tags, ...sh.tags]),
      });
    }
    const session = mergeReading(store.get("session", "current") ?? {}, exported.session, new Set(documents.map(d => d.id)));
    store.put("session", "current", session);
    if (missing.length) await dialog.showMessageBox(win, { type: "warning", message: "附件缺失或校验失败", detail: missing.join("\n") });
    const skipped = [
      badDocs && `${badDocs} 份资料`,
      badExplanations && `${badExplanations} 条解释`,
      badNotes && `${badNotes} 条批注`,
      badMistakes && `${badMistakes} 道错题`,
    ].filter(Boolean);
    stage(
      `已恢复 ${documents.length} 份资料与 ${explanations.length} 条解释` +
        (skipped.length ? ` · 跳过 ${skipped.join("、")}（记录损坏或格式不符）` : ""),
    );
    return session;
  });
  on("export", async (attachments = false) => {
    const r = await dialog.showSaveDialog(win, {
      defaultPath: `Subaudi-${attachments === true ? "迁移" : "备份"}-${new Date().toISOString().slice(0, 19).replaceAll(":", "-")}.json`,
      filters: [{ name: "Subaudi 备份", extensions: ["json"] }],
    });
    if (r.canceled || !r.filePath) return null;
    const documents = store.all<Doc>("docs");
    const annotations = store.all<AnnotationType>("annotations");
    const explanations = store.all<Explanation>("explanations");
    const session = store.get("session", "current");
    const missing: string[] = [];
    if (attachments === true) {
      const folder = r.filePath + ".files";
      if (existsSync(folder)) throw Error("同名附件目录已存在，请换一个新文件名，避免混入旧备份。");
      await mkdir(folder);
      const save = async (file: string) => {
        if (!existsSync(file)) { missing.push(path.basename(file)); return; }
        await copyFile(file, path.join(folder, path.basename(file)));
      };
      for (const d of documents) await save(objectPath(d));
      for (const id of regionIds(annotations, explanations)) await save(regionPath(id));
    }
    const tmp = r.filePath + "." + randomUUID() + ".tmp";
    await writeFile(
      tmp,
      JSON.stringify({
        schema: 1,
        attachments: attachments === true,
        missing,
        adapter: ADAPTER_VERSION,
        selectionRenderer: "react-markdown-static-v1",
        documents,
        explanations,
        usage: store.all("usage"),
        annotations,
        mistakes: store.all("mistakes"),
        collections: store.all("collections"),
        shelves: store.db
          .prepare("SELECT id,value FROM records WHERE kind='shelf'")
          .all()
          .map((r) => ({ doc: String(r.id), ...JSON.parse(String(r.value)) })),
        session,
      }),
    );
    await rename(tmp, r.filePath);
    if (missing.length) await dialog.showMessageBox(win, { type: "warning", message: "已保存记录，部分附件缺失", detail: missing.join("\n") });
    return r.filePath;
  });
  await win.loadFile(path.join(__dirname, "index.html"));
});
app.on("window-all-closed", () => {
  for (const c of controllers) c.abort();
  [parser, ocrWorker, anki].forEach((w) => w?.stop());
  app.quit();
});
