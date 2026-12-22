import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import "./style.css";
import type { API, AnnotationType, CollectionCommand, Doc, DocMeta, Explanation, HitKind, NotesExportOptions, OverviewType, SearchHit, State, Theme } from "../contracts";
import { readSelection } from "./selection";
import { Icon } from "./icons";
import {
  ConfirmHost,
  Menu,
  Scrim,
  Toasts,
  confirmAction,
  errText,
  formatTokens,
  menuAt,
  mod,
  toast,
  toastError,
  type MenuState,
} from "./kit";
import { Pdf, type ReaderStatus } from "./Pdf";
import { TextDoc } from "./TextDoc";
import { Margin, type Failure, type Target } from "./Margin";
import { LinkedReading, type LinkedSelection } from "./LinkedReading";
import { ReadingRecords } from "./ReadingRecords";
import { MistakeBook } from "./MistakeBook";
import { FindBar, type FindRequest } from "./FindBar";
import { Palette, type Command } from "./Palette";
import { SettingsDialog, type ReadingPrefs, type SettingsTab } from "./Settings";
import { AnkiPanel } from "./AnkiPanel";
import { highlightColors } from "./PdfPage";
import { ExportNotesDialog, NameDialog, RegionImage, ShelfDialog, collectionPath, collectionTree } from "./LibraryDialogs";
import { persistReading, forgetPosition, getPosition, initSession, patchSession, positionsVersion, setPosition, subscribePositions } from "./reading";

declare global {
  interface Window {
    subaudi: API;
  }
}
const api = window.subaudi;
const COLORS = ["yellow", "green", "blue", "pink"] as const;
const COLOR_NAME = { yellow: "黄", green: "绿", blue: "蓝", pink: "粉" };
const FONT_STACK = { serif: "var(--serif)", sans: "var(--sans-read)", kai: "var(--kai)" };
const loadPrefs = (): ReadingPrefs => {
  try {
    return { font: "serif", size: 18, width: 40, ...JSON.parse(localStorage.getItem("reading") || "{}") };
  } catch {
    return { font: "serif", size: 18, width: 40 };
  }
};
const fmtLabel = (f: string) => (f === "snapshot" ? "快照" : f.toUpperCase());
const needsSettings = (msg: string) => /API Key|设置|401|402|403|模型|服务地址/.test(msg);

type Sel = { target: Target; x: number; y: number; below: boolean };
/** Which part of the library the sidebar shows. */
type ShelfFilter = { type: "all" } | { type: "collection"; id: string } | { type: "tag"; name: string };
type Dialog =
  | { kind: "name"; title: string; label: string; initial?: string; confirm: string; submit: (name: string) => Promise<void> }
  | { kind: "shelf"; doc: string }
  | { kind: "export"; title: string; docs: string[] }
  | { kind: "typed"; target: Target };
const loadFilter = (): ShelfFilter => {
  try {
    const f = JSON.parse(localStorage.getItem("library-filter") || "null");
    return f && (f.type === "collection" || f.type === "tag" || f.type === "all") ? f : { type: "all" };
  } catch {
    return { type: "all" };
  }
};

function App() {
  const [state, setState] = useState<State | null>(null);
  const [bootError, setBootError] = useState("");
  const [restoreVersion, setRestoreVersion] = useState(0);
  useEffect(() => {
    const reset = () => setRestoreVersion(v => v + 1);
    addEventListener("reading-restored", reset);
    return () => removeEventListener("reading-restored", reset);
  }, []);
  const [docId, setDocId] = useState("");
  const [doc, setDoc] = useState<Doc | null>(null);
  const [expId, setExpId] = useState("");
  const [view, setView] = useState<"read" | "cards">("read");
  const [sidebar, setSidebar] = useState(localStorage.getItem("sidebar") !== "0");
  const [panel, setPanel] = useState(false);
  const [linked, setLinked] = useState<LinkedSelection | null>(null);
  const togglePanel = () => {
    setLinked(null);
    setPanel(!!linked || !panel);
  };
  const [section, setSection] = useState<"library" | "outline" | "records">(
    localStorage.getItem("outline") === "1" ? "outline" : "library",
  );
  const [outlineHost, setOutlineHost] = useState<HTMLDivElement | null>(null);
  const [draft, setDraft] = useState<(Target & { focus?: boolean }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState("");
  const [failure, setFailure] = useState<Failure | null>(null);
  const [overview, setOverview] = useState<OverviewType | null>(null);
  const [sel, setSel] = useState<Sel | null>(null);
  const [note, setNote] = useState<AnnotationType | null>(null);
  const [mistake, setMistake] = useState<React.ComponentProps<typeof MistakeBook>["seed"] | null>(null);
  const [settingsTab, setSettingsTab] = useState<SettingsTab | null>(null);
  const [previousId, setPreviousId] = useState("");
  const previous = state?.docs.find(d => d.id === previousId);
  const previousFind = useRef<FindRequest | null>(null);
  const [find, setFind] = useState<FindRequest | null>(null);
  const activeFind = find && find.doc === doc?.id && view === "read" ? find : null;
  const [palette, setPalette] = useState<{ q: string; kind?: HitKind | "all" } | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [filter, setFilterState] = useState<ShelfFilter>(loadFilter);
  const [framing, setFraming] = useState(false);
  const [dropShelf, setDropShelf] = useState<string | null>(null);
  const [menu, setMenu] = useState<MenuState>(null);
  const [dragging, setDragging] = useState(false);
  const [readerStatus, setReaderStatus] = useState<ReaderStatus>(null);
  const [theme, setThemeState] = useState<Theme>((localStorage.getItem("theme") as Theme) || "light");
  const [prefs, setPrefsState] = useState<ReadingPrefs>(loadPrefs);
  const textScroll = useRef<HTMLDivElement>(null),
    marginScroll = useRef<HTMLDivElement>(null),
    readerRoot = useRef<HTMLDivElement>(null);
  const restoring = useRef<{ doc: string; until: number } | null>(null);
  const [dragDoc, setDragDoc] = useState<{ id: string; over?: string; after?: boolean } | null>(null);
  const generation = useRef(0);
  const initialized = useRef(false);
  const locate = useRef<{ doc: string; block: string; page?: number } | null>(null);

  /* ───── theme & reading prefs ───── */
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("theme", theme);
  }, [theme]);
  const setTheme = (t: Theme) => {
    setThemeState(t);
    void api.theme(t);
  };
  useEffect(() => {
    const s = document.documentElement.style;
    s.setProperty("--read-font", FONT_STACK[prefs.font]);
    s.setProperty("--read-size", prefs.size + "px");
    s.setProperty("--read-width", prefs.width + "em");
    localStorage.setItem("reading", JSON.stringify(prefs));
  }, [prefs]);
  useEffect(() => localStorage.setItem("sidebar", sidebar ? "1" : "0"), [sidebar]);
  useEffect(() => localStorage.setItem("outline", section === "outline" ? "1" : "0"), [section]);

  /* ───── data ───── */
  const refresh = useCallback(async () => {
    const s = await api.state();
    setState(s);
    if (!initialized.current) {
      initialized.current = true;
      const saved = String(s.session.docId ?? "");
      setDocId(s.docs.some((d) => d.id === saved) ? saved : (s.docs[0]?.id ?? ""));
      const savedExp = String(s.session.expId ?? "");
      if (s.explanations.some((e) => e.id === savedExp)) {
        setExpId(savedExp);
        setPanel(true);
      }
      initSession(s.session);
    }
    return s;
  }, []);
  useEffect(() => {
    refresh().catch((e) => setBootError(errText(e)));
    return api.event((s) => {
      setStage(s);
      if (/^部分文件未导入|^部分内容未能读取|^已恢复/.test(s)) toast(s);
    });
  }, []);
  useEffect(() => {
    if (!docId) return setDoc(null);
    let live = true;
    setDoc((d) => (d?.id === docId ? d : null));
    api.doc(docId).then(
      (d) => live && setDoc(d),
      (e) => live && toastError(e),
    );
    return () => {
      live = false;
    };
  }, [docId, restoreVersion]);
  const docMeta = state?.docs.find((d) => d.id === docId);
  const exp = state?.explanations.find((e) => e.id === expId);
  const path = useMemo(() => {
    const out: Explanation[] = [];
    let cur = exp;
    while (cur && out.length < 50) {
      out.unshift(cur);
      cur = state?.explanations.find((e) => e.id === cur!.parent);
    }
    return out;
  }, [exp, state?.explanations]);
  const docNotes = useMemo(() => (state?.annotations ?? []).filter((n) => n.doc === docId), [state?.annotations, docId]);
  const docExps = useMemo(
    () =>
      (state?.explanations ?? [])
        .filter((e) => e.root.doc === docId)
        .sort((a, b) => (a.created < b.created ? 1 : -1)),
    [state?.explanations, docId],
  );
  const canAsk = !!state?.hasKey && !!state?.settings.cloud;

  /* ───── library filter (collections / tags) ───── */
  const setFilter = (f: ShelfFilter) => {
    setNameQuery("");
    setFilterState(f);
    localStorage.setItem("library-filter", JSON.stringify(f));
  };
  const tree = useMemo(() => collectionTree(state?.collections ?? []), [state?.collections]);
  const allTags = useMemo(
    () => [...new Set((state?.docs ?? []).flatMap((d) => d.tags))].sort((a, b) => a.localeCompare(b, "zh")),
    [state?.docs],
  );
  const inCollection = useCallback(
    (d: DocMeta, id: string) => {
      // A document filed under "第一章" also shows up under its course.
      const under = new Set([id]);
      for (const { c } of tree) if (c.parent && under.has(c.parent)) under.add(c.id);
      return d.collections.some((c) => under.has(c));
    },
    [tree],
  );
  const filterValid =
    filter.type === "all" ||
    (filter.type === "collection" && !!state?.collections.some((c) => c.id === filter.id)) ||
    (filter.type === "tag" && allTags.includes(filter.name));
  const shelfDocs = useMemo(() => {
    const docs = state?.docs ?? [];
    if (!filterValid || filter.type === "all") return docs;
    return docs.filter((d) => (filter.type === "collection" ? inCollection(d, filter.id) : d.tags.includes(filter.name)));
  }, [state?.docs, filter, filterValid, inCollection]);
  const [nameQuery, setNameQuery] = useState("");
  const shownDocs = useMemo(() => {
    const q = nameQuery.trim().toLocaleLowerCase();
    return q ? shelfDocs.filter(d => d.name.toLocaleLowerCase().includes(q)) : shelfDocs;
  }, [shelfDocs, nameQuery]);
  const filterLabel =
    filterValid && filter.type === "collection"
      ? collectionPath(filter.id, state?.collections ?? [])
      : filterValid && filter.type === "tag"
        ? "#" + filter.name
        : "";
  const shelfCmd = async (c: CollectionCommand) => {
    try {
      const r = await api.collections(c);
      await refresh();
      return r ?? undefined;
    } catch (e) {
      toastError(e);
      return undefined;
    }
  };
  const newCollection = (parent: string | null = null) =>
    setDialog({
      kind: "name",
      title: parent ? "新建子分组" : "新建分组",
      label: "名称（例如 高等数学、大二上、第一章）",
      confirm: "新建",
      submit: async (name) => {
        const id = await shelfCmd({ op: "create", name, parent });
        if (typeof id === "string") setFilter({ type: "collection", id });
      },
    });
  const exportNotes = async (docs: string[], o: NotesExportOptions) => {
    setDialog(null);
    try {
      const r = await api.exportNotes(docs, o);
      if (!r) return;
      const summary = `已导出 ${r.files} 个文件（${r.notes} 条批注、${r.explanations} 条解释）${r.empty ? `，${r.empty} 份资料没有笔记已跳过` : ""}`;
      toast(r.warnings.length ? summary + " · " + r.warnings.join("；") : summary + " · " + r.path, r.warnings.length ? { kind: "error" } : {});
    } catch (e) {
      toastError(e);
    }
  };
  /* ───── session ───── */
  useEffect(() => {
    if (initialized.current) patchSession({ docId, expId });
  }, [docId, expId]);
  /* Reflowed text: remember the block at the top of the view (survives font and width changes). */
  const recordText = (d: Doc) => {
    const s = textScroll.current;
    if (d.format === "snapshot" && getPosition(d.id)?.page) return;
    if (!s || (restoring.current?.doc === d.id && Date.now() < restoring.current.until)) return;
    restoring.current = null;
    const top = s.getBoundingClientRect().top + 1;
    const blocks = s.querySelectorAll<HTMLElement>("section.block");
    let lo = 0,
      hi = blocks.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (blocks[mid].getBoundingClientRect().bottom <= top) lo = mid + 1;
      else hi = mid;
    }
    const el = blocks[lo];
    const progress = s.scrollTop / Math.max(1, s.scrollHeight - s.clientHeight);
    if (!el) return setPosition(d.id, { top: s.scrollTop, progress });
    const r = el.getBoundingClientRect();
    setPosition(d.id, {
      block: el.id.replace(/^block-/, ""),
      offset: r.height ? Math.max(0, Math.min(1, (top - r.top) / r.height)) : 0,
      top: s.scrollTop,
      progress,
    });
  };
  const restoreText = (d: Doc) => {
    const s = textScroll.current,
      p = getPosition(d.id);
    if (!s) return;
    if (!p) return void (s.scrollTop = 0);
    const el = p.block ? document.getElementById("block-" + p.block) : null;
    if (el)
      s.scrollTop = el.getBoundingClientRect().top - s.getBoundingClientRect().top + s.scrollTop + (p.offset ?? 0) * el.offsetHeight;
    else s.scrollTop = p.top ?? 0;
  };
  // Restore the reading position once a document is rendered, or perform a pending jump.
  useEffect(() => {
    if (!doc || doc.id !== docId) return;
    requestAnimationFrame(() => {
      const target = locate.current;
      if (target && target.doc === doc.id) {
        locate.current = null;
        locateBlock(doc, target.block, target.page);
      } else if (doc.format !== "pdf" && textScroll.current) {
        // Images and fonts keep loading for a moment; hold the spot until the reader takes over.
        restoring.current = { doc: doc.id, until: Date.now() + 4000 };
        restoreText(doc);
      }
    });
    if (doc.format === "pdf") return;
    const column = textScroll.current?.querySelector(".text-column");
    const settle = new ResizeObserver(() => {
      if (restoring.current?.doc === doc.id && Date.now() < restoring.current.until) restoreText(doc);
    });
    if (column) settle.observe(column);
    const takeOver = () => {
      if (restoring.current?.doc === doc.id) restoring.current = null;
    };
    // Any reader action (scrolling, clicking the outline or a search hit, typing) ends the hold.
    const events = ["wheel", "pointerdown", "keydown", "touchstart"] as const;
    events.forEach((e) => addEventListener(e, takeOver, { capture: true, passive: true }));
    return () => {
      settle.disconnect();
      events.forEach((e) => removeEventListener(e, takeOver, { capture: true }));
    };
  }, [doc?.id, docId, restoreVersion]);
  // Font size / column width changes reflow the text: keep the same passage at the top.
  useEffect(() => {
    if (doc && doc.format !== "pdf") requestAnimationFrame(() => restoreText(doc));
  }, [prefs.size, prefs.width, prefs.font]);

  /* ───── navigation ───── */
  const openDoc = (id: string) => {
    if (id === docId) return setView("read");
    generation.current++;
    setBusy(false);
    setPreviousId(docId);
    setFind(previousFind.current?.doc === id && !locate.current ? previousFind.current : null);
    previousFind.current = activeFind;
    setDocId(id);
    setLinked(null);
    setView("read");
    setFraming(false);
    setPanel(false);
    setDraft(null);
    setOverview(null);
    setFailure(null);
    setSel(null);
    if (exp && exp.root.doc !== id) setExpId("");
  };
  const locateBlock = (d: Doc, block: string, fallback?: number) => {
    const b = d.blocks.find((x) => x.id === block);
    if (d.format === "pdf") {
      const page = b?.page ?? fallback;
      if (page !== undefined) dispatchEvent(new CustomEvent("subaudi-page", { detail: { doc: d.id, page } }));
      return;
    }
    const el = document.getElementById("block-" + block);
    if (!el) return toast("没有找到这段原文");
    el.scrollIntoView({ block: "center" });
    el.classList.add("located");
    setTimeout(() => el.classList.remove("located"), 1800);
  };
  const jump = (did: string, block: string, page?: number) => {
    setView("read");
    if (did === docId && doc) return locateBlock(doc, block, page);
    if (!state?.docs.some((d) => d.id === did)) return toast("这份资料已不在资料库中");
    locate.current = { doc: did, block, page };
    openDoc(did);
  };
  const openExp = (id: string) => {
    setLinked(null);
    generation.current++;
    setBusy(false);
    setExpId(id);
    setDraft(null);
    setOverview(null);
    setFailure(null);
    setPanel(true);
    requestAnimationFrame(() => marginScroll.current?.scrollTo(0, 0));
  };

  /* ───── import ───── */
  const importDocs = async (paths: string[] | null, ref = false) => {
    try {
      const docs = paths ? await api.importPaths(paths, ref) : await api.open(ref);
      if (!docs.length) return;
      await refresh();
      setNameQuery("");
      openDoc(docs[docs.length - 1].id);
      toast(docs.length > 1 ? `已导入 ${docs.length} 份资料` : `已打开《${docs[0].name}》`);
    } catch (e) {
      toastError(e);
    }
  };
  const importLatest = useRef(importDocs);
  importLatest.current = importDocs;
  const ready = !!state;
  useEffect(() => {
    if (!ready) return;
    let chain = Promise.resolve();
    const drain = () => {
      chain = chain.then(async () => {
        for (;;) {
          const files = await api.launchFiles();
          if (!files.length) break;
          await importLatest.current(files);
        }
      }).catch(e => { toastError(e); });
    };
    const unsubscribe = api.launchReady(drain);
    drain();
    return unsubscribe;
  }, [ready]);
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes("Files");
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth++;
      setDragging(true);
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      if (--depth <= 0) setDragging(false);
    };
    const over = (e: DragEvent) => hasFiles(e) && e.preventDefault();
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      const paths = [...(e.dataTransfer?.files ?? [])].map((f) => api.pathFor(f)).filter(Boolean);
      if (paths.length) void importDocs(paths);
    };
    addEventListener("dragenter", enter);
    addEventListener("dragleave", leave);
    addEventListener("dragover", over);
    addEventListener("drop", drop);
    return () => {
      removeEventListener("dragenter", enter);
      removeEventListener("dragleave", leave);
      removeEventListener("dragover", over);
      removeEventListener("drop", drop);
    };
  }, []);

  /* ───── selection ───── */
  const openLinked = (anchor?: Target["anchor"]) => {
    if (!doc || doc.id !== docId) return;
    const position = getPosition(doc.id);
    const block = anchor?.block ?? position?.block ?? doc.blocks[0]?.id;
    const page = doc.format === "pdf"
      ? (anchor && /^p\d+$/.test(anchor.block) ? Number(anchor.block.slice(1)) : position?.page ?? 1) - 1
      : doc.blocks.find(b => b.id === block)?.page;
    setLinked({ quote: anchor?.quote.trim() ?? "", point: { block, page } });
    setSel(null);
  };
  const captureSelection = (e: React.MouseEvent<HTMLElement>, container: HTMLElement) => {
    if ((e.target as HTMLElement).closest("button, a, input, textarea, select, summary, .reader-bar")) return;
    const context = e.type === "contextmenu";
    try {
      const found = readSelection(container);
      if (!found) {
        if (!context) setSel(null);
        return;
      }
      if (context) e.preventDefault();
      if (linked && !context && container === readerRoot.current && !found.parent) openLinked(found.anchor);
      const range = getSelection()!.getRangeAt(0);
      const rects = [...range.getClientRects()].filter((r) => r.width > 0);
      const first = rects[0] ?? range.getBoundingClientRect();
      const x = context ? e.clientX : (first.left + (rects.at(-1)?.right ?? first.right)) / 2;
      const top = context ? e.clientY : first.top;
      const below = top < 110;
      setSel({ target: found, x, y: below ? (rects.at(-1)?.bottom ?? first.bottom) + 10 : top - 10, below });
    } catch (err) {
      toast(errText(err));
    }
  };
  useEffect(() => {
    if (!sel) return;
    // A framed region has no text selection behind it; only a new frame, Esc or scrolling dismisses it.
    const change = () => {
      if (!sel.target.anchor.region && getSelection()?.isCollapsed) setSel(null);
    };
    const hide = () => setSel(null);
    document.addEventListener("selectionchange", change);
    addEventListener("resize", hide);
    const scrollers = document.querySelectorAll(".scroll, .margin-body");
    scrollers.forEach((s) => s.addEventListener("scroll", hide, { passive: true }));
    return () => {
      document.removeEventListener("selectionchange", change);
      removeEventListener("resize", hide);
      scrollers.forEach((s) => s.removeEventListener("scroll", hide));
    };
  }, [sel]);

  /* ───── explain ───── */
  const run = async (target: Target, opts: { question?: string; complex?: boolean; query?: string } = {}) => {
    setLinked(null);
    setSel(null);
    setPanel(true);
    setOverview(null);
    if (!canAsk) {
      setDraft({ ...target });
      setFailure({ text: state?.hasKey ? "AI 解释已关闭。在设置中启用后即可解释。" : "还没有配置 AI 服务。粘贴一个 API Key 即可开始解释。", settings: true });
      return;
    }
    const token = ++generation.current;
    setDraft({ ...target });
    setBusy(true);
    setFailure(null);
    setStage("正在准备…");
    try {
      const e = await api.explain({
        anchor: target.anchor,
        parent: target.parent,
        complex: !!opts.complex,
        query: opts.query?.trim() ?? "",
        question: opts.question?.trim() || undefined,
        mode: "teach",
      });
      await refresh();
      if (generation.current === token) {
        getSelection()?.removeAllRanges();
        setDraft(null);
        openExp(e.id);
      }
    } catch (err) {
      if (generation.current !== token) return;
      const text = errText(err);
      const local = /仅本地/.test(text);
      setFailure({
        text,
        settings: needsSettings(text) && !local,
        retry: local
          ? async () => {
              await api.cloud(target.anchor.doc, true);
              await refresh();
              void run(target, opts);
            }
          : () => void run(target, opts),
      });
    } finally {
      if (generation.current === token) setBusy(false);
    }
  };
  const cancel = () => {
    generation.current++;
    setBusy(false);
    void api.cancel();
  };
  const showOverview = async (block?: string) => {
    if (!doc) return;
    const id = block ?? doc.blocks.find((b) => b.text.trim())?.id;
    if (!id) return toast("这份资料还没有可读取的文字");
    setLinked(null);
    setPanel(true);
    setDraft(null);
    setFailure(null);
    if (!canAsk) return setFailure({ text: "导读需要 AI 服务。配置 API Key 后即可使用。", settings: true });
    const token = ++generation.current;
    setBusy(true);
    setStage("正在生成导读…");
    try {
      const o = await api.overview(doc.id, id);
      if (generation.current === token) setOverview(o);
    } catch (e) {
      if (generation.current === token) setFailure({ text: errText(e), settings: needsSettings(errText(e)), retry: () => void showOverview(block) });
    } finally {
      if (generation.current === token) setBusy(false);
    }
  };
  const explainBlock = (blockId: string, question: string) => {
    if (!doc) return;
    const el = document.querySelector<HTMLElement>(`[data-artifact="${doc.id}"][data-block="${blockId}"]`);
    const raw = doc.format === "pdf" || !el ? doc.blocks.find((b) => b.id === blockId)?.text : el.textContent;
    if (!raw?.trim()) return toast("这段原文暂不可用");
    const quote = Array.from(raw).slice(0, 1500).join("");
    void run(
      { anchor: { doc: doc.id, block: blockId, start: 0, end: Array.from(quote).length, quote }, parent: null },
      { question },
    );
  };

  /* ───── annotations ───── */
  const annotate = async (target: Target, color: AnnotationType["color"], edit: boolean) => {
    setSel(null);
    if (target.parent) return toast("解释内的文字不能高亮");
    const value: AnnotationType = {
      id: crypto.randomUUID(),
      doc: target.anchor.doc,
      anchor: target.anchor,
      note: "",
      color,
      created: new Date().toISOString(),
    };
    if (edit) return setNote(value);
    try {
      await api.annotate(value);
      getSelection()?.removeAllRanges();
      await refresh();
    } catch (e) {
      toastError(e);
    }
  };
  const removeItem = async (kind: "docs" | "explanations" | "annotations", id: string) => {
    try {
      await api.remove(kind, id);
      if (kind === "docs" && id === docId) {
        const next = state?.docs.find((d) => d.id !== id);
        openDoc(next?.id ?? "");
        setExpId("");
      }
      if (kind === "explanations" && (id === expId || path.some((p) => p.id === id))) setExpId("");
      if (kind === "docs") forgetPosition(id);
      await refresh();
    } catch (e) {
      toastError(e);
    }
  };

  /* ───── library order ───── */
  /** Moves a document to position `to` of the list currently shown (which may be filtered). */
  const moveDoc = async (id: string, to: number) => {
    if (!state) return;
    const ids = state.docs.map((d) => d.id),
      shown = shownDocs.map((d) => d.id).filter((x) => x !== id);
    if (!ids.includes(id)) return;
    ids.splice(ids.indexOf(id), 1);
    to = Math.max(0, Math.min(shown.length, to));
    if (to < shown.length) ids.splice(ids.indexOf(shown[to]), 0, id);
    else if (shown.length) ids.splice(ids.indexOf(shown[shown.length - 1]) + 1, 0, id);
    else ids.push(id);
    if (ids.every((x, i) => x === state.docs[i].id)) return;
    const byId = new Map(state.docs.map((d) => [d.id, d]));
    setState({ ...state, docs: ids.map((x) => byId.get(x)!) });
    try {
      await api.reorder(ids);
    } catch (e) {
      toastError(e);
      await refresh();
    }
  };
  const dropDoc = (overId: string, after: boolean) => {
    const id = dragDoc?.id;
    setDragDoc(null);
    if (!id || !state || id === overId) return;
    const rest = shownDocs.map((d) => d.id).filter((x) => x !== id);
    void moveDoc(id, rest.indexOf(overId) + (after ? 1 : 0));
  };

  /* ───── hotkeys ───── */
  const openFind = () => {
    if (!doc) return;
    const selection = getSelection();
    const seed = readerRoot.current?.contains(selection?.anchorNode ?? null)
      ? selection?.toString().trim().slice(0, 250) ?? "" : "";
    setSel(null);
    setFind({ doc: doc.id, seed, close: () => setFind(null) });
  };
  const commands: Command[] = [
    { id: "open", label: "打开资料…", icon: "plus", keys: mod + "+O", run: () => void importDocs(null) },
    { id: "ref", label: "添加参考资料…", icon: "book", run: () => void importDocs(null, true) },
    ...(state?.components.anki ? [{ id: "cards", label: view === "cards" ? "回到阅读" : "打开卡片库", icon: "cards" as const, run: () => setView(view === "cards" ? "read" : "cards") }] : []),
    ...(doc && view === "read" ? [{ id: "find", label: "查找当前正文", icon: "search" as const, keys: mod + "+F",
      run: openFind }, { id: "linked", label: "联动阅读 · 查出处", icon: "book" as const, run: () => openLinked() }] : []),
    { id: "side", label: sidebar ? "隐藏侧栏" : "显示侧栏", icon: "sidebar", keys: mod + "+\\", run: () => setSidebar(!sidebar) },
    { id: "margin", label: panel && !linked ? "隐藏解释栏" : "显示解释栏", icon: "panel", keys: mod + "+J", run: togglePanel },
    ...(doc ? [{ id: "guide", label: "AI 导读当前部分", icon: "guide" as const, run: () => void showOverview() }] : []),
    { id: "theme-light", label: "主题：明亮", icon: "sun", run: () => setTheme("light") },
    { id: "theme-sepia", label: "主题：护眼", icon: "sun", run: () => setTheme("sepia") },
    { id: "theme-dark", label: "主题：夜间", icon: "sun", run: () => setTheme("dark") },
    { id: "settings", label: "设置", icon: "settings", keys: mod + "+,", run: () => setSettingsTab("ai") },
    { id: "usage", label: "查看用量", icon: "layers", run: () => setSettingsTab("usage") },
    ...(doc ? [{ id: "notes-md", label: "导出本资料的笔记（Markdown）…", icon: "download" as const, run: () => setDialog({ kind: "export", title: `《${doc.name.replace(/\.[^.]+$/, "")}》`, docs: [doc.id] }) }] : []),
    {
      id: "notes-md-all",
      label: filterLabel ? `导出“${filterLabel}”的笔记（Markdown）…` : "导出全部笔记（Markdown）…",
      icon: "download",
      run: () => setDialog({ kind: "export", title: filterLabel ? `“${filterLabel}”中的 ${shelfDocs.length} 份资料` : `全部 ${state?.docs.length ?? 0} 份资料`, docs: shelfDocs.map((d) => d.id) }),
    },
    { id: "mistakes", label: "打开错题集 · 找同类题", icon: "book", run: () => setMistake({ question: "" }) },
    { id: "browse-notes", label: "浏览批注…", icon: "pen", run: () => setPalette({ q: "", kind: "note" }) },
    { id: "browse-exps", label: "浏览解释…", icon: "spark", run: () => setPalette({ q: "", kind: "explanation" }) },
    { id: "new-shelf", label: "新建分组…", icon: "folder", run: () => newCollection() },
    ...(doc?.format === "pdf" ? [{ id: "frame", label: framing ? "退出框选" : "框选图表或公式", icon: "frame" as const, run: () => setFraming(!framing) }] : []),
    { id: "export", label: "导出备份…", icon: "download", run: () => void persistReading().then(() => api.export()).then((p) => p && toast("已导出到 " + p), toastError) },
  ];
  const hot = useRef<(e: KeyboardEvent) => void>(() => {});
  hot.current = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.isComposing || document.querySelector(".scrim,.menu")) return;
    const m = e.ctrlKey || e.metaKey;
    if (e.key === "Escape" && activeFind) return activeFind.close();
    if (e.key === "Escape" && sel) return setSel(null);
    if (e.key === "Escape" && framing) return setFraming(false);
    if (e.key === "Escape" && linked && view === "read") return setLinked(null);
    if (!m) return;
    const k = e.key.toLowerCase();
    if (k === "tab" && previous && view === "read") {
      e.preventDefault();
      if (!e.repeat) openDoc(previous.id);
    } else if (k === "k" || (k === "f" && !e.shiftKey)) {
      e.preventDefault();
      if (k === "f" && doc && view === "read") {
        openFind();
      } else {
        setFind(null);
        setPalette({ q: "" });
      }
    } else if (k === "o") {
      e.preventDefault();
      void importDocs(null);
    } else if (k === ",") {
      e.preventDefault();
      setSettingsTab("ai");
    } else if (k === "\\") {
      e.preventDefault();
      setSidebar((v) => !v);
    } else if (k === "j") {
      e.preventDefault();
      togglePanel();
    } else if (k === "e" && sel) {
      e.preventDefault();
      void run(sel.target);
    }
  };
  useEffect(() => {
    const fn = (e: KeyboardEvent) => hot.current(e);
    addEventListener("keydown", fn);
    return () => removeEventListener("keydown", fn);
  }, []);

  if (!state)
    return (
      <div className="loading-screen" role={bootError ? "alert" : "status"}>
        {bootError || <span className="spinner" />}
      </div>
    );

  const usage = state.usage;
  const usagePct = usage.budget ? usage.spent / usage.budget : 0;
  const showWelcome = !state.docs.length;
  const canLink = sel && !sel.target.parent && !sel.target.anchor.region;
  const toolbarWidth = canLink ? 416 : 340;
  return (
    <>
      <header className="titlebar">
        <div className="left">
          <button disabled={view === "read" && showWelcome && !tree.length} className="icon-btn" title={`侧栏（${mod}+\\）`} aria-pressed={sidebar} onClick={() => setSidebar(!sidebar)}>
            <Icon name="sidebar" />
          </button>
          <div className="brand">
            <span className="brand-mark" aria-hidden="true" />
            Subaudi
          </div>
        </div>
        <div className="doc-title" title={docMeta?.name}>
          {view === "cards" ? "卡片库" : (docMeta?.name ?? "")}
        </div>
        <div className="right">
          {previous && view === "read" && (
            <button className="icon-btn" title={`切换到《${previous.name}》（${mod}+Tab）`} onClick={() => openDoc(previous.id)}>
              <Icon name="switchDocs" />
            </button>
          )}
          <button title="搜索正文、批注、解释或运行命令" className="search-trigger" onClick={() => { setFind(null); setPalette({ q: "" }); }}>
            <Icon name="search" size={14} />
            <span>搜索与命令</span>
            <kbd>{mod}+K</kbd>
          </button>
          <button className="btn ghost" title="打开错题集" onClick={() => setMistake({ question: "" })}>错题集</button>
          {state.components.anki && <div className="tab-switch" role="group" aria-label="视图">
            <button aria-pressed={view === "read"} onClick={() => setView("read")}>
              <Icon name="book" size={15} />
              阅读
            </button>
            <button aria-pressed={view === "cards"} onClick={() => setView("cards")}>
              <Icon name="cards" size={15} />
              卡片
            </button>
          </div>}
          {view === "read" && !showWelcome && (
            <button className="icon-btn" title={`解释栏（${mod}+J）`} aria-pressed={panel && !linked} onClick={togglePanel}>
              <Icon name="panel" />
            </button>
          )}
          <button className="icon-btn" title={`设置（${mod}+,）`} onClick={() => setSettingsTab("ai")}>
            <Icon name="settings" />
          </button>
        </div>
      </header>

      {state.components.anki && <AnkiPanel doc={doc ?? undefined} active={view === "cards"} navigation={sidebar} close={() => setView("read")} canAsk={canAsk} openSettings={() => setSettingsTab("ai")} />}

      <div className="shell" hidden={view !== "read"}>
        {sidebar && (!showWelcome || tree.length > 0) && (
          <aside className="sidebar" aria-label="阅读侧栏">
            {!showWelcome && <nav className="reader-sections" aria-label="侧栏内容">
              {([["library", "资料库", "book"], ["outline", "导航", "compass"], ["records", "记录", "pen"]] as const).map(([id, title, icon]) =>
                <button key={id} aria-pressed={section === id} onClick={() => setSection(id)}>
                  <Icon name={icon} size={15} />{title}
                </button>)}
            </nav>}
            {!showWelcome && section !== "library" && (
              <div className="side-scope" title={docMeta?.name}>{docMeta?.name.replace(/\.[^.]+$/, "")}</div>
            )}
            {!showWelcome && section === "outline" && <div className="outline-host" ref={setOutlineHost} />}
            {(section === "library" || showWelcome) && <>
            <div className="side-head">
              <span title={filterLabel || "全部资料"}>{filterLabel || (showWelcome ? "资料库" : "全部资料")} · {shownDocs.length}</span>
              <button
                className="icon-btn"
                title="添加资料"
                onClick={(e) =>
                  setMenu(
                    menuAt(e.currentTarget, [
                      { label: "打开资料…", icon: "plus", onClick: () => void importDocs(null) },
                      { label: "添加参考资料…", icon: "book", onClick: () => void importDocs(null, true) },
                      "sep",
                      { label: "新建分组…", icon: "folder", onClick: () => newCollection() },
                    ], "right"),
                  )
                }
              >
                <Icon name="plus" />
              </button>
            </div>
            {(tree.length > 0 || allTags.length > 0) && (
              <nav className="shelves" aria-label="分组与标签">
                <button className="shelf-row" aria-current={!filterValid || filter.type === "all"} onClick={() => setFilter({ type: "all" })}>
                  <Icon name="layers" size={14} />
                  <span className="name">全部资料</span>
                  <small>{state.docs.length}</small>
                </button>
                {tree.map(({ c, depth }) => (
                  <button
                    key={c.id}
                    className={"shelf-row" + (dropShelf === c.id ? " drop-into" : "")}
                    style={{ ["--depth" as any]: depth }}
                    aria-current={filterValid && filter.type === "collection" && filter.id === c.id}
                    title={dragDoc ? "松开即可把资料放进这个分组" : collectionPath(c.id, state.collections)}
                    onClick={() => setFilter({ type: "collection", id: c.id })}
                    onDragOver={(e) => {
                      if (!e.dataTransfer.types.includes(DOC_MIME)) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "link";
                      if (dropShelf !== c.id) setDropShelf(c.id);
                    }}
                    onDragLeave={() => dropShelf === c.id && setDropShelf(null)}
                    onDrop={(e) => {
                      if (!e.dataTransfer.types.includes(DOC_MIME)) return;
                      e.preventDefault();
                      const id = e.dataTransfer.getData(DOC_MIME);
                      setDropShelf(null);
                      setDragDoc(null);
                      const d = state.docs.find((x) => x.id === id);
                      if (!d) return;
                      if (d.collections.includes(c.id)) return toast(`《${d.name}》已在“${c.name}”中`);
                      void shelfCmd({ op: "assign", docs: [id], collection: c.id, add: true }).then(() => toast(`已把《${d.name}》放进“${c.name}”`));
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      const siblings = state.collections.filter((x) => x.parent === c.parent);
                      const i = siblings.findIndex((x) => x.id === c.id);
                      const members = state.docs.filter((d) => inCollection(d, c.id)).map((d) => d.id);
                      setMenu({
                        x: e.clientX,
                        y: e.clientY,
                        items: [
                          { label: "新建子分组…", icon: "folder", onClick: () => newCollection(c.id) },
                          {
                            label: "重命名…",
                            icon: "pen",
                            onClick: () =>
                              setDialog({ kind: "name", title: "重命名分组", label: "名称", initial: c.name, confirm: "保存", submit: async (name) => void (await shelfCmd({ op: "rename", id: c.id, name })) }),
                          },
                          { label: "上移", icon: "chevronU", disabled: i <= 0, onClick: () => void shelfCmd({ op: "move", id: c.id, delta: -1 }) },
                          { label: "下移", icon: "chevronD", disabled: i >= siblings.length - 1, onClick: () => void shelfCmd({ op: "move", id: c.id, delta: 1 }) },
                          "sep",
                          { label: "导出这个分组的笔记…", icon: "download", disabled: !members.length, onClick: () => setDialog({ kind: "export", title: `“${collectionPath(c.id, state.collections)}”中的 ${members.length} 份资料`, docs: members }) },
                          "sep",
                          {
                            label: "删除分组",
                            icon: "trash",
                            danger: true,
                            onClick: async () => {
                              if (
                                await confirmAction({
                                  title: `删除分组“${c.name}”？`,
                                  body: "只删除分组本身和它的子分组，里面的资料、批注和解释都保留在资料库中。",
                                  confirm: "删除分组",
                                  danger: true,
                                })
                              ) {
                                await shelfCmd({ op: "delete", id: c.id });
                                if (filter.type === "collection") setFilter({ type: "all" });
                              }
                            },
                          },
                        ],
                      });
                    }}
                  >
                    <Icon name="folder" size={14} />
                    <span className="name">{c.name}</span>
                    <small>{state.docs.filter((d) => inCollection(d, c.id)).length || ""}</small>
                  </button>
                ))}
                {allTags.length > 0 && (
                  <div className="shelf-tags">
                    {allTags.map((t) => (
                      <button key={t} aria-pressed={filterValid && filter.type === "tag" && filter.name === t} onClick={() => setFilter(filter.type === "tag" && filter.name === t ? { type: "all" } : { type: "tag", name: t })}>
                        #{t}
                      </button>
                    ))}
                  </div>
                )}
              </nav>
            )}
            {!showWelcome && <div className="side-query">
              <Icon name="search" size={14} />
              <input type="search" aria-label="按文件名查找" placeholder={filterLabel ? "在当前范围搜文件名" : "搜文件名"} value={nameQuery} onChange={e => setNameQuery(e.target.value)} />
            </div>}
            <div className="library">
              {!!shelfDocs.length && !shownDocs.length && <p className="empty-side">没有匹配的文件。<button className="link" onClick={() => setNameQuery("")}>清除搜索</button></p>}
              {shownDocs.map((d, index) => (
                <DocRow
                  key={d.id}
                  d={d}
                  active={d.id === docId}
                  open={() => openDoc(d.id)}
                  drag={{
                    dragging: dragDoc?.id === d.id,
                    marker: dragDoc && dragDoc.id !== d.id && dragDoc.over === d.id ? (dragDoc.after ? "after" : "before") : undefined,
                    start: () => setDragDoc({ id: d.id }),
                    over: (after) => dragDoc && (dragDoc.over !== d.id || dragDoc.after !== after) && setDragDoc({ ...dragDoc, over: d.id, after }),
                    drop: (after) => dropDoc(d.id, after),
                    end: () => {
                      setDragDoc(null);
                      setDropShelf(null);
                    },
                    move: (delta) => void moveDoc(d.id, index + delta),
                  }}
                  menu={(el) =>
                    setMenu(
                      menuAt(el, [
                        ...(shownDocs.length > 1
                          ? [
                              { label: "上移", icon: "chevronU" as const, disabled: index === 0, onClick: () => void moveDoc(d.id, index - 1) },
                              { label: "下移", icon: "chevronD" as const, disabled: index === shownDocs.length - 1, onClick: () => void moveDoc(d.id, index + 1) },
                              { label: "移到最前", disabled: index === 0, onClick: () => void moveDoc(d.id, 0) },
                              { label: "移到最后", disabled: index === shelfDocs.length - 1, onClick: () => void moveDoc(d.id, shownDocs.length) },
                              "sep" as const,
                            ]
                          : []),
                        { label: "分组与标签…", icon: "folder", onClick: () => setDialog({ kind: "shelf", doc: d.id }) },
                        ...(filterValid && filter.type === "collection" && d.collections.includes(filter.id)
                          ? [{ label: "移出当前分组", icon: "close" as const, onClick: () => void shelfCmd({ op: "assign", docs: [d.id], collection: filter.id, add: false }) }]
                          : []),
                        { label: "导出笔记（Markdown）…", icon: "download", onClick: () => setDialog({ kind: "export", title: `《${d.name.replace(/\.[^.]+$/, "")}》`, docs: [d.id] }) },
                        "sep",
                        { label: "用系统程序打开", icon: "external", onClick: () => void api.original(d.id).catch(toastError) },
                        {
                          label: "允许 AI 读取这份资料",
                          icon: "spark",
                          checked: d.cloud,
                          onClick: async () => {
                            await api.cloud(d.id, !d.cloud);
                            await refresh();
                            toast(d.cloud ? "已设为仅本地：不会发送给 AI" : "已允许 AI 读取这份资料");
                          },
                        },
                        "sep",
                        {
                          label: "从资料库移除",
                          icon: "trash",
                          danger: true,
                          onClick: async () => {
                            if (
                              await confirmAction({
                                title: `移除《${d.name}》？`,
                                body: "相关的批注和解释也会一并删除。已存入错题集的题干和订正会保留。你电脑上的原文件不受影响。",
                                confirm: "移除",
                                danger: true,
                              })
                            )
                              void removeItem("docs", d.id);
                          },
                        },
                      ]),
                    )
                  }
                />
              ))}
              {!state.docs.length && <p className="empty-side">还没有资料。把文件拖进窗口，或点右上角的 ＋。</p>}
              {state.docs.length > 0 && !shelfDocs.length && (
                <p className="empty-side">
                  {filter.type === "tag" ? "没有带这个标签的资料。" : "这个分组还是空的。把资料拖到左侧分组名上，或在资料的 … 菜单里选“分组与标签”。"}
                </p>
              )}
            </div>
            </>}
            {section === "records" && doc && doc.id === docId && docMeta && (
              <ReadingRecords key={doc.id} doc={doc} notes={docNotes} explanations={docExps} active={panel ? expId : ""}
                locate={(block, page) => jump(doc.id, block, page)}
                explain={openExp} edit={setNote} menu={setMenu}
                remove={(kind, id) => void removeItem(kind, id)}
                exportNotes={() => setDialog({ kind: "export", title: "《" + docMeta.name.replace(/\.[^.]+$/, "") + "》", docs: [doc.id] })}
              />
            )}
          </aside>
        )}

        <main className="reader" ref={readerRoot} onMouseUp={(e) => captureSelection(e, readerRoot.current!)} onContextMenu={(e) => captureSelection(e, readerRoot.current!)}>
          {activeFind && doc && doc.format !== "pdf" && <FindBar request={activeFind} doc={doc} />}
          {showWelcome ? (
            <Welcome open={() => void importDocs(null)} />
          ) : !doc ? (
            <div className="loading-screen">
              <span className="spinner" />
            </div>
          ) : doc.format === "pdf" ? (
            <Pdf
              key={doc.id + restoreVersion}
              find={activeFind}
              hasOcr={state.components.ocr}
              doc={doc}
              annotations={docNotes}
              onNote={setNote}
              onOverview={(b) => void showOverview(b)}
              onDoc={(d) => {
                setDoc((current) => current?.id === d.id ? d : current);
                void refresh();
              }}
              onStatus={setReaderStatus}
              outlineHost={outlineHost}
              onFind={openFind}
              framing={framing}
              setFraming={setFraming}
              regionActive={!!sel?.target.anchor.region}
              onRegion={(target, box) => {
                getSelection()?.removeAllRanges();
                const below = box.top < 110;
                setSel({ target, x: (box.left + box.right) / 2, y: below ? box.bottom + 10 : box.top - 10, below });
              }}
            />
          ) : (
            <TextDoc
              key={doc.id}
              doc={doc}
              size={docMeta?.size ?? 0}
              annotations={docNotes}
              explanations={docExps}
              scrollRef={textScroll}
              outlineHost={outlineHost}
              onFind={openFind}
              prefs={prefs}
              setPrefs={setPrefsState}
              onOverview={(b) => void showOverview(b)}
              onOpenExp={openExp}
              onScroll={() => recordText(doc)}
            />
          )}
        </main>

        {linked && doc && doc.id === docId && (
          <LinkedReading key={doc.id} doc={doc} state={state} seed={linked} close={() => setLinked(null)} jump={jump} />
        )}
        {panel && !showWelcome && (
          <Margin
            exp={exp}
            path={path}
            draft={draft}
            busy={busy}
            stage={stage}
            failure={failure}
            overview={overview}
            canAsk={canAsk}
            hasSearch={!!state.settings.searx}
            scrollRef={marginScroll}
            onRun={(o) => draft && void run(draft, o)}
            onCancel={cancel}
            onSelect={(e) => captureSelection(e, marginScroll.current!)}
            onJump={jump}
            onOpen={openExp}
            onFlag={async () => {
              if (!exp) return;
              await api.flag(exp.id);
              await refresh();
              toast("已标记有误，相关追问也不会再被复用");
            }}
            onDelete={async () => {
              if (exp && (await confirmAction({ title: "删除这条解释？", body: "从它继续追问的解释也会一并删除。", confirm: "删除", danger: true })))
                void removeItem("explanations", exp.id);
            }}
            onClose={() => setPanel(false)}
            onSettings={() => setSettingsTab("ai")}
            onDismissDraft={() => {
              setDraft(null);
              setFailure(null);
            }}
            onExplainObstacle={explainBlock}
            onDismissOverview={() => setOverview(null)}
          />
        )}
      </div>

      <footer className="statusbar">
        {readerStatus?.active || (busy && view === "read") ? <span className="pulse" /> : null}
        <span className="grow">{view === "read" ? (busy ? stage : (readerStatus?.text ?? "")) : ""}</span>
        {view === "read" && readerStatus?.action && (
          <button className="link" onClick={readerStatus.action.run}>
            {readerStatus.action.label}
          </button>
        )}
        {canAsk ? (
          <button title="本月 AI 用量" onClick={() => setSettingsTab("usage")}>
            {usage.budget > 0 && (
              <span className={"meter" + (usagePct > 0.9 ? " hot" : "")}>
                <i style={{ width: Math.min(100, usagePct * 100) + "%" }} />
              </span>
            )}
            本月 {formatTokens(usage.spent)}
            {usage.budget > 0 ? " / " + formatTokens(usage.budget) : ""} tokens
          </button>
        ) : (
          <button className="link" onClick={() => setSettingsTab("ai")}>
            <Icon name="spark" size={12} />
            设置 AI 服务
          </button>
        )}
      </footer>

      {sel && view === "read" && (
        <div
          className="selbar"
          ref={bar => {
            if (bar) bar.style.left = Math.max(8, Math.min(sel.x - bar.offsetWidth / 2, innerWidth - bar.offsetWidth - 8)) + "px";
          }}
          role="toolbar"
          aria-label="选区操作"
          style={{ left: Math.max(8, Math.min(sel.x - toolbarWidth / 2, innerWidth - toolbarWidth - 8)), top: sel.below ? sel.y : undefined, bottom: sel.below ? undefined : innerHeight - sel.y }}
          onMouseDown={(e) => e.preventDefault()}
        >
          <button className="main" title={`解释（${mod}+E）`} onClick={() => void run(sel.target)}>
            <Icon name="spark" size={15} />
            解释
          </button>
          <button
            onClick={() => {
              setSel(null);
              setOverview(null);
              setFailure(null);
              setDraft({ ...sel.target, focus: true });
              setLinked(null);
              setPanel(true);
            }}
          >
            <Icon name="ask" size={15} />
            提问
          </button>
          {canLink && <button onClick={() => openLinked(sel.target.anchor)}><Icon name="book" size={15} />查出处</button>}
          {!sel.target.parent && (
            <>
              <span className="div" />
              {COLORS.map((c) => (
                <button key={c} className="swatch" title={`${COLOR_NAME[c]}色高亮`} style={{ ["--c" as any]: highlightColors[c] }} onClick={() => void annotate(sel.target, c, false)}>
                  <i />
                </button>
              ))}
              <button title="添加批注" onClick={() => void annotate(sel.target, "yellow", true)}>
                <Icon name="pen" size={15} />
              </button>
              {!sel.target.anchor.region && <button title="把选中的题目加入错题集" onClick={() => {
                const { doc: id, block, quote, segments } = sel.target.anchor;
                if (quote.trim().length > 6000) return toast("题干超过 6000 字，请缩小选区");
                setMistake({ question: quote.trim(), source: { doc: id, block,
                  page: segments?.[0]?.pageIndex ?? doc?.blocks.find(b => b.id === block)?.page } });
                setSel(null);
                getSelection()?.removeAllRanges();
              }}>记错题</button>}
            </>
          )}
          {sel.target.anchor.region && (
            <button title="手动录入框内的文字或公式（LaTeX），用文字解释，不发送截图" onClick={() => (setSel(null), setDialog({ kind: "typed", target: sel.target }))}>
              <Icon name="text" size={15} />
              录入
            </button>
          )}
          <span className="div" />
          <button
            title="复制"
            onClick={() => {
              void navigator.clipboard.writeText(sel.target.anchor.quote);
              setSel(null);
              toast("已复制");
            }}
          >
            <Icon name="copy" size={15} />
          </button>
        </div>
      )}

      {note && (
        <NoteEditor
          note={note}
          exists={state.annotations.some((n) => n.id === note.id)}
          close={() => setNote(null)}
          save={async (n) => {
            try {
              await api.annotate(n);
              setNote(null);
              getSelection()?.removeAllRanges();
              await refresh();
            } catch (e) {
              toastError(e);
            }
          }}
          remove={async () => {
            await removeItem("annotations", note.id);
            setNote(null);
          }}
        />
      )}
      {palette !== null && (
        <Palette
          initial={palette.q}
          initialKind={palette.kind}
          close={() => setPalette(null)}
          commands={commands}
          docId={doc?.id}
          docName={doc?.name}
          shelf={filterLabel ? { label: filterLabel, docs: shelfDocs.map((d) => d.id) } : undefined}
          onHit={(h: SearchHit) => {
            if (h.kind === "explanation" && h.id) {
              if (h.doc !== docId) jump(h.doc, h.block);
              openExp(h.id);
            } else jump(h.doc, h.block, h.page);
          }}
        />
      )}
      {dialog?.kind === "name" && (
        <NameDialog
          title={dialog.title}
          label={dialog.label}
          initial={dialog.initial}
          confirm={dialog.confirm}
          close={() => setDialog(null)}
          submit={async (name) => {
            setDialog(null);
            await dialog.submit(name);
          }}
        />
      )}
      {dialog?.kind === "shelf" && state.docs.some((d) => d.id === dialog.doc) && (
        <ShelfDialog
          doc={state.docs.find((d) => d.id === dialog.doc)!}
          collections={state.collections}
          allTags={allTags}
          close={() => setDialog(null)}
          create={async (name) => {
            const id = await shelfCmd({ op: "create", name, parent: null });
            return typeof id === "string" ? id : undefined;
          }}
          save={async (collections, tags) => {
            setDialog(null);
            await shelfCmd({ op: "shelve", doc: dialog.doc, collections, tags });
          }}
        />
      )}
      {dialog?.kind === "export" && (
        <ExportNotesDialog title={dialog.title} count={dialog.docs.length} close={() => setDialog(null)} run={(o) => void exportNotes(dialog.docs, o)} />
      )}
      {dialog?.kind === "typed" && (
        <TypedRegion
          target={dialog.target}
          close={() => setDialog(null)}
          explain={(t) => {
            setDialog(null);
            void run(t);
          }}
          annotate={(t) => {
            setDialog(null);
            void annotate(t, "yellow", true);
          }}
        />
      )}
      {mistake && <MistakeBook seed={mistake} state={state} close={() => setMistake(null)}
        refresh={refresh} jump={jump} configure={() => setSettingsTab("ai")} />}
      {settingsTab && (
        <SettingsDialog
          state={state}
          initialTab={settingsTab}
          close={() => setSettingsTab(null)}
          refresh={async () => {
            await refresh();
            setFailure((f) => (f?.settings ? null : f));
          }}
          theme={theme}
          setTheme={setTheme}
          prefs={prefs}
          setPrefs={setPrefsState}
        />
      )}
      <Menu state={menu} close={() => setMenu(null)} />
      {dragging && <div className="dropzone">松开即可导入</div>}
      <ConfirmHost />
      <Toasts />
    </>
  );
}

type RowDrag = {
  dragging: boolean;
  marker?: "before" | "after";
  start: () => void;
  over: (after: boolean) => void;
  drop: (after: boolean) => void;
  end: () => void;
  move: (delta: number) => void;
};
const DOC_MIME = "application/x-subaudi-doc";
function readingNote(d: DocMeta) {
  const p = getPosition(d.id);
  if (!p) return "";
  if (d.format === "pdf" && p.page && d.pages) return p.page > 1 || (p.fraction ?? 0) > 0.05 ? `读到 ${Math.min(p.page, d.pages)}/${d.pages} 页` : "";
  const pct = Math.round((p.progress ?? 0) * 100);
  return pct >= 1 ? `读到 ${Math.min(pct, 100)}%` : "";
}
function DocRow({ d, active, open, menu, drag }: { d: DocMeta; active: boolean; open: () => void; menu: (el: Element) => void; drag: RowDrag }) {
  const half = (e: React.DragEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return e.clientY > r.top + r.height / 2;
  };
  useSyncExternalStore(subscribePositions, positionsVersion);
  const reading = readingNote(d);
  const details = [
    reading || (d.pages ? d.pages + " 页" : ""),
    d.reference ? "参考资料" : "",
    !d.cloud ? "仅本地" : "",
    d.tags.length ? d.tags.slice(0, 3).map((t) => "#" + t).join(" ") : "",
  ].filter(Boolean);
  return (
    <div
      className={"doc-row" + (active ? " active" : "") + (drag.dragging ? " dragging" : "") + (drag.marker ? " drop-" + drag.marker : "")}
      role="button"
      tabIndex={0}
      title="拖动可调整顺序（也可按 Alt+↑/↓）"
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(DOC_MIME, d.id);
        e.dataTransfer.effectAllowed = "move";
        drag.start();
      }}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes(DOC_MIME)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        drag.over(half(e));
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes(DOC_MIME)) return;
        e.preventDefault();
        drag.drop(half(e));
      }}
      onDragEnd={drag.end}
      onClick={open}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter") open();
        else if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
          e.preventDefault();
          drag.move(e.key === "ArrowUp" ? -1 : 1);
          const el = e.currentTarget;
          requestAnimationFrame(() => el.focus());
        }
      }}
      onContextMenu={(e) => (e.preventDefault(), menu(e.currentTarget))}
    >
      <span className={"fmt " + d.format}>{fmtLabel(d.format)}</span>
      <span className="name" title={d.name}>
        {d.name.replace(/\.[^.]+$/, "")}
        {details.length > 0 && <small>{details.join("，")}</small>}
      </span>
      <button
        className="icon-btn row-menu"
        aria-label="资料操作"
        draggable={false}
        onClick={(e) => {
          e.stopPropagation();
          menu(e.currentTarget);
        }}
      >
        <Icon name="more" size={14} />
      </button>
    </div>
  );
}

function NoteEditor({
  note,
  exists,
  close,
  save,
  remove,
}: {
  note: AnnotationType;
  exists: boolean;
  close: () => void;
  save: (n: AnnotationType) => void;
  remove: () => void;
}) {
  const [value, setValue] = useState(note);
  return (
    <Scrim onClose={close} label="批注">
      <div className="dialog">
        <h2>{exists ? "编辑批注" : "添加批注"}</h2>
        {note.anchor.region && <RegionImage id={note.anchor.region.image} alt={`第 ${note.anchor.region.page + 1} 页框选区域`} />}
        {!(note.anchor.region && /^（第 \d+ 页框选区域/.test(note.anchor.quote)) && (
          <blockquote style={{ ["--hl" as any]: highlightColors[value.color] }}>{note.anchor.quote}</blockquote>
        )}
        <div className="color-pick" role="group" aria-label="高亮颜色">
          {COLORS.map((c) => (
            <button key={c} aria-label={COLOR_NAME[c] + "色"} aria-pressed={value.color === c} style={{ ["--c" as any]: highlightColors[c] }} onClick={() => setValue({ ...value, color: c })} />
          ))}
        </div>
        <label className="field">
          <textarea
            autoFocus
            aria-label="批注内容"
            placeholder="写下你的想法…"
            value={value.note}
            onChange={(e) => setValue({ ...value, note: e.target.value })}
            onKeyDown={(e) => e.key === "Enter" && (e.ctrlKey || e.metaKey) && save(value)}
            style={{ minHeight: 110 }}
          />
        </label>
        <div className="actions">
          {exists && (
            <button className="btn ghost danger" style={{ marginRight: "auto" }} onClick={remove}>
              删除
            </button>
          )}
          <button className="btn" onClick={close}>
            取消
          </button>
          <button className="btn primary" onClick={() => save(value)}>
            保存
          </button>
        </div>
      </div>
    </Scrim>
  );
}

/** The reader types what is inside a framed region (text or LaTeX) so it can be explained as text. */
function TypedRegion({ target, close, explain, annotate }: { target: Target; close: () => void; explain: (t: Target) => void; annotate: (t: Target) => void }) {
  const region = target.anchor.region!;
  const [text, setText] = useState(/^（第 \d+ 页框选区域/.test(target.anchor.quote) ? "" : target.anchor.quote);
  const typed = (): Target => {
    const quote = Array.from(text.trim()).slice(0, 6000).join("");
    return { ...target, anchor: { ...target.anchor, quote, start: 0, end: Array.from(quote).length, region: { ...region, typed: true } } };
  };
  return (
    <Scrim onClose={close} label="录入框选内容">
      <div className="dialog">
        <h2>录入框选内容</h2>
        <RegionImage id={region.image} alt={`第 ${region.page + 1} 页框选区域`} />
        <label className="field">
          <span>框内的文字或公式</span>
          <textarea
            autoFocus
            value={text}
            placeholder={"例如：\\int_a^b f(x)\\,dx = F(b) - F(a)"}
            onChange={(e) => setText(e.target.value)}
            style={{ minHeight: 110, fontFamily: "var(--mono, monospace)" }}
          />
          <small>公式可以用 LaTeX 写。解释时只发送你录入的文字和这一页的原文，不发送截图。</small>
        </label>
        <div className="actions">
          <button className="btn" onClick={close}>
            取消
          </button>
          <button className="btn" disabled={!text.trim()} onClick={() => annotate(typed())}>
            存为批注
          </button>
          <button className="btn primary" disabled={!text.trim()} onClick={() => explain(typed())}>
            解释
          </button>
        </div>
      </div>
    </Scrim>
  );
}

function Welcome({ open }: { open: () => void }) {
  return (
    <div className="welcome">
      <div className="welcome-inner">
        <h1>打开一份资料，开始阅读</h1>
        <p className="lede">
          资料和阅读进度保存在这台电脑上。打开文件时会将副本加入资料库，原文件保持不变。
        </p>
        <button className="drop-target" onClick={open}>
          <Icon name="plus" size={28} />
          <span>
            <b>打开资料，或把文件拖到这里</b>
            <small>PDF、Word、PowerPoint、Markdown、TXT，可一次选多份</small>
          </span>
        </button>
        <ul className="steps">
          <li>
            <b>找原文</b>从左侧“导航”跳到章节，或按 {mod}+F 查找关键词。
          </li>
          <li>
            <b>读到难处</b>选中一句话写批注。配置 AI 后，还能在页边提问。
          </li>
          <li>
            <b>回顾重点</b>打开左侧“记录”，按原文顺序回看高亮、批注和解释。
          </li>
        </ul>
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
