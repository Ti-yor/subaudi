import { createPortal } from "react-dom";
import { Thumbnails } from "./Thumbnails";
import { pdfSource } from "./pdfSource";
import { FindBar, type FindRequest } from "./FindBar";
import { pageRotation, pageNumber, fitScale } from "../pdfView";
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import * as pdfjs from "pdfjs-dist";
import type { Block, Doc, AnnotationType, AnchorType } from "../contracts";
import { PdfPage } from "./PdfPage";
import { Icon } from "./icons";
import { Menu, menuAt, type MenuState, errText, toast, toastError, mod } from "./kit";
import { getBookmarks, saveBookmarks, getPosition, setPosition } from "./reading";
import { attachDragSelection } from "./textSelection";

pdfjs.GlobalWorkerOptions.workerSrc = new URL("./pdf.worker.min.mjs", location.href).href;
const api = window.subaudi;
export type ReaderStatus = { text: string; active: boolean; action?: { label: string; run: () => void } } | null;
const ZOOMS = [50, 75, 100, 125, 150, 200, 300];
/** A frame being drawn, in fractions (0–1) of the page box as displayed (rotation included). */
export type Frame = { page: number; x0: number; y0: number; x1: number; y1: number };
const clamp01 = (n: number) => Math.max(0, Math.min(1, n));
/** Display fractions of a rendered page → "page-normalized-unrotated-top-left" rectangle. */
function toPageRect(el: HTMLElement, f: Frame): [number, number, number, number] | null {
  if (!el.dataset.matrix || !el.dataset.view || el.dataset.ready === "false") return null;
  const m = JSON.parse(el.dataset.matrix) as number[],
    v = JSON.parse(el.dataset.view) as number[];
  const det = m[0] * m[3] - m[1] * m[2];
  const point = (fx: number, fy: number) => {
    const x = fx * el.offsetWidth - m[4],
      y = fy * el.offsetHeight - m[5];
    const px = (m[3] * x - m[2] * y) / det,
      py = (-m[1] * x + m[0] * y) / det;
    return [(px - v[0]) / (v[2] - v[0]), (v[3] - py) / (v[3] - v[1])];
  };
  const a = point(f.x0, f.y0),
    b = point(f.x1, f.y1);
  return [clamp01(Math.min(a[0], b[0])), clamp01(Math.min(a[1], b[1])), clamp01(Math.max(a[0], b[0])), clamp01(Math.max(a[1], b[1]))];
}

export function Pdf({
  hasOcr,
  find,
  doc,
  annotations,
  onNote,
  onOverview,
  onDoc,
  onStatus,
  outlineHost,
  onFind,
  framing,
  setFraming,
  regionActive,
  onRegion,
}: {
  hasOcr: boolean;
  find: FindRequest | null;
  doc: Doc;
  annotations: AnnotationType[];
  onNote: (n: AnnotationType) => void;
  onOverview: (block?: string) => void;
  onDoc: (d: Doc) => void;
  onStatus: (s: ReaderStatus) => void;
  outlineHost: HTMLDivElement | null;
  onFind: () => void;
  /** Frame tool on: dragging on a page draws a rectangle instead of selecting text (Alt+drag always does). */
  framing: boolean;
  setFraming: (v: boolean) => void;
  /** The region toolbar is showing for the last frame; when it goes away, so does the frame. */
  regionActive: boolean;
  onRegion: (target: { anchor: AnchorType; parent: null }, box: DOMRect) => void;
}) {
  const surface = useRef<HTMLDivElement>(null),
    pdf = useRef<any>(null);
  const docRef = useRef(doc);
  docRef.current = doc;
  const saved = useRef(getPosition(doc.id)).current;
  const [page, setPage] = useState(Math.max(1, Math.round(saved?.page ?? 1))),
    [pageInput, setPageInput] = useState(String(page));
  // A cross-document jump can arrive while PDF.js is loading. Re-renders
  // (e.g. a sidebar resize) must not overwrite its page with the saved one.
  const requestedPage = useRef(page);
  const [count, setCount] = useState(0),
    [scale, setScale] = useState(saved?.scale && saved.scale > 0 ? saved.scale : 1),
    [fit, setFit] = useState<"width" | "page" | "manual">(
      saved?.fit ?? ((localStorage.getItem("pdf-fit") as any) || "width"),
    ),
    [rotation, setRotation] = useState(0);
  const [mode, setMode] = useState(localStorage.getItem("pdf-mode") || "continuous"),
    [size, setSize] = useState({ width: 0, height: 0 }),
    [base, setBase] = useState([612, 792]);
  const [navigation, setNavigation] = useState<"chapters" | "bookmarks" | "thumbnails">("chapters");
  const [outline, setOutline] = useState<any[]>([]),
    [history, setHistory] = useState<{ page: number; fraction: number; fit: typeof fit; scale: number; left: number }[]>([]);
  const [bookmarks, setBookmarks] = useState<number[]>(() =>
    getBookmarks(doc.id),
  );
  const [menu, setMenu] = useState<MenuState>(null);
  const [transcript, setTranscript] = useState(false),
    [editing, setEditing] = useState<{ page: number; id: string; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const livePages = useRef(new Map<number, Block>());
  const [attempt, setAttempt] = useState(0);
  const [loadError, setLoadError] = useState("");
  const [unlock, setUnlock] = useState<{ submit: (value: string) => void; wrong: boolean } | null>(null);
  const [indexFailed, setIndexFailed] = useState(false);
  const [ocrBusy, setOcrBusy] = useState<number | null>(null);
  const [scanned, setScanned] = useState<Set<number>>(
    () => new Set(doc.blocks.filter((b) => !b.text.trim() && !b.regions).map((b) => b.page!)),
  );
  const [indexing, setIndexing] = useState<{ done: number; total: number } | null>(null);
  const batchStop = useRef(false);
  const [batch, setBatch] = useState<{ done: number; total: number } | null>(null);
  const indexed = useRef(new Set(doc.blocks.map((b) => b.page))),
    enriched = useRef(
      new Set(
        doc.blocks
          .filter((b) => b.readingText !== undefined || b.regions || b.issues.some((i) => i.startsWith("人工修订")))
          .map((b) => b.page),
      ),
    );
  const ensurePage = useRef<(n: number, enrich?: boolean) => Promise<void>>(async () => {});

  useEffect(() => attachDragSelection(surface.current!), []);

  /* framing: draw a rectangle around a figure or formula */
  const [frame, setFrame] = useState<Frame | null>(null);
  const [snapping, setSnapping] = useState(false);
  const framingRef = useRef(framing);
  framingRef.current = framing;
  useEffect(() => {
    surface.current!.dataset.framing = framing ? "1" : "";
  }, [framing]);
  useEffect(() => {
    if (!regionActive && !snapping) setFrame(null);
  }, [regionActive]);
  const finishFrame = async (f: Frame, el: HTMLElement) => {
    const rect = toPageRect(el, f);
    if (!rect) return void (setFrame(null), toast("页面正在重绘，请稍后再框选"));
    if (rect[2] - rect[0] < 0.01 || rect[3] - rect[1] < 0.01) return setFrame(null);
    const p = pdf.current;
    if (!p) return;
    setSnapping(true);
    try {
      const n = f.page;
      await ensurePage.current(n);
      const pg = await p.getPage(n);
      // Render the page again at a resolution where the framed part is ~1400 px wide (capped), then crop it.
      const angle = pageRotation(pg.rotate, rotation);
      const unitView = pg.getViewport({ scale: 1, rotation: angle });
      const fw = Math.abs(f.x1 - f.x0) * unitView.width,
        fh = Math.abs(f.y1 - f.y0) * unitView.height;
      const sc = Math.max(1, Math.min(4, 1400 / Math.max(fw, fh, 1), 4096 / unitView.width, 4096 / unitView.height));
      const view = pg.getViewport({ scale: sc, rotation: angle });
      const full = document.createElement("canvas");
      full.width = Math.floor(view.width);
      full.height = Math.floor(view.height);
      await pg.render({ canvasContext: full.getContext("2d")!, viewport: view }).promise;
      const sx = Math.floor(Math.min(f.x0, f.x1) * full.width),
        sy = Math.floor(Math.min(f.y0, f.y1) * full.height);
      const cw = Math.max(1, Math.ceil(Math.abs(f.x1 - f.x0) * full.width)),
        ch = Math.max(1, Math.ceil(Math.abs(f.y1 - f.y0) * full.height));
      const crop = document.createElement("canvas");
      crop.width = cw;
      crop.height = ch;
      const ctx = crop.getContext("2d")!;
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, cw, ch);
      ctx.drawImage(full, sx, sy, cw, ch, 0, 0, cw, ch);
      full.width = full.height = 0;
      const blob = await new Promise<Blob | null>((r) => crop.toBlob(r, "image/png"));
      if (!blob) throw Error("无法生成框选区域的截图");
      const image = await api.saveRegion(doc.id, new Uint8Array(await blob.arrayBuffer()));
      // Whatever text pdf.js finds inside the frame becomes the quote (searchable, exported); the snapshot is the truth.
      const [x0, y0, x1, y1] = pg.view;
      const inside = (await pg.getTextContent()).items
        .filter((it: any) => typeof it.str === "string" && it.transform)
        .filter((it: any) => {
          const nx = (it.transform[4] + (it.width || 0) / 2 - x0) / (x1 - x0),
            ny = (y1 - (it.transform[5] + (it.height || 0) / 2)) / (y1 - y0);
          return nx >= rect[0] && nx <= rect[2] && ny >= rect[1] && ny <= rect[3];
        })
        .map((it: any) => it.str + (it.hasEOL ? "\n" : ""))
        .join("")
        .replace(/[ \t]+\n/g, "\n")
        .trim();
      const quote = Array.from(inside || `（第 ${n} 页框选区域）`).slice(0, 6000).join("");
      const box = el.querySelector(".frame-box")?.getBoundingClientRect() ?? el.getBoundingClientRect();
      onRegion(
        {
          anchor: { doc: doc.id, block: "p" + n, start: 0, end: Array.from(quote).length, quote, region: { page: n - 1, rect, image } },
          parent: null,
        },
        box,
      );
    } catch (e) {
      setFrame(null);
      toastError(e);
    } finally {
      setSnapping(false);
    }
  };
  useEffect(() => {
    const el = surface.current!;
    let drawing: { el: HTMLElement; page: number; x: number; y: number } | null = null;
    const at = (page: HTMLElement, e: PointerEvent) => {
      const r = page.getBoundingClientRect();
      return [clamp01((e.clientX - r.left) / r.width), clamp01((e.clientY - r.top) / r.height)];
    };
    const move = (e: PointerEvent) => {
      if (!drawing) return;
      const [x, y] = at(drawing.el, e);
      setFrame({ page: drawing.page, x0: drawing.x, y0: drawing.y, x1: x, y1: y });
    };
    const up = (e: PointerEvent) => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      if (!drawing) return;
      const d = drawing;
      drawing = null;
      const [x, y] = at(d.el, e);
      const f = { page: d.page, x0: Math.min(d.x, x), y0: Math.min(d.y, y), x1: Math.max(d.x, x), y1: Math.max(d.y, y) };
      setFrame(f);
      requestAnimationFrame(() => void finishFrame(f, d.el));
    };
    const down = (e: PointerEvent) => {
      if (e.button !== 0 || !(framingRef.current || e.altKey)) return;
      const t = e.target as Element;
      const page = t.closest<HTMLElement>(".pdf-page");
      if (!page || t.closest("a, button, .note-pin, .scan-chip, .native-note, .region-box")) return;
      e.preventDefault();
      e.stopPropagation();
      getSelection()?.removeAllRanges();
      const [x, y] = at(page, e);
      drawing = { el: page, page: Number(page.dataset.pageNumber), x, y };
      setFrame({ page: drawing.page, x0: x, y0: y, x1: x, y1: y });
      addEventListener("pointermove", move);
      addEventListener("pointerup", up);
    };
    el.addEventListener("pointerdown", down, true);
    return () => {
      el.removeEventListener("pointerdown", down, true);
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
    };
  }, [doc.id, rotation]);
  useEffect(() => {
    const observer = new ResizeObserver(([e]) =>
      setSize({ width: e.contentRect.width, height: e.contentRect.height }),
    );
    observer.observe(surface.current!);
    return () => observer.disconnect();
  }, []);
  const actualScale = fitScale(fit, scale, size, base);
  const pendingGo = useRef<{ page: number; fraction: number } | null>(null);
  const scrollAnchor = useRef({ page, fraction: Math.max(0, Math.min(1, saved?.fraction ?? 0)) });
  const restored = useRef(false);
  const pageEl = (n: number) => surface.current?.querySelector<HTMLElement>('[data-page-number="' + n + '"]');
  const scrollToAnchor = (n: number, fraction: number) => {
    const el = pageEl(n);
    if (!el) return false;
    surface.current!.scrollTop = fraction ? el.offsetTop + fraction * el.offsetHeight : el.offsetTop - 24;
    // Scroll into the render window first, then refine against the measured page.
    return !fraction || el.dataset.measured === "true";
  };
  const go = (n: number, remember = false, fraction = 0) => {
    n = Math.max(1, Math.min(count || 1, n));
    if (remember && surface.current) {
      const s = surface.current;
      const el = pageAt(s.scrollTop + 1);
      if (el) {
        const entry = { page: Number(el.dataset.pageNumber), fraction: (s.scrollTop - el.offsetTop) / el.offsetHeight,
          fit, scale, left: s.scrollLeft };
        setHistory((h) => [...h.slice(-29), entry]);
      }
    }
    pendingGo.current = { page: n, fraction };
    scrollAnchor.current = { page: n, fraction };
    setPage(n);
    if (count) setPosition(doc.id, { page: n, fraction: Math.max(0, Math.min(1, fraction)), fit, scale, progress: (n - 1) / count });
    requestAnimationFrame(() => {
      if (pendingGo.current && scrollToAnchor(pendingGo.current.page, pendingGo.current.fraction)) pendingGo.current = null;
    });
  };
  useEffect(() => {
    setPageInput(String(page));
  }, [page, doc.id]);
  useEffect(() => {
    if (!count) return;
    // First load: return to the exact spot inside the page, not just the page.
    if (!restored.current) {
      restored.current = true;
      go(requestedPage.current, false, scrollAnchor.current.fraction);
    } else go(page, false, scrollAnchor.current.fraction);
  }, [count, mode]);
  useEffect(() => {
    const fn = (e: Event) => {
      const d = (e as CustomEvent).detail;
      if (d.doc !== doc.id) return;
      if (!count) {
        requestedPage.current = d.page + 1;
        scrollAnchor.current = { page: d.page + 1, fraction: 0 };
        return;
      }
      go(d.page + 1, true);
      setTimeout(() => {
        const el = pageEl(d.page + 1);
        el?.classList.add("located");
        setTimeout(() => el?.classList.remove("located"), 1600);
      }, 120);
    };
    addEventListener("subaudi-page", fn);
    return () => removeEventListener("subaudi-page", fn);
  }, [count, page, mode, doc.id, fit, scale]);

  /* zoom: keep the point under the cursor (or the view centre) fixed */
  // Focus in layout coordinates: page number + position inside that page (0–1) + where it sat in the viewport.
  const zoomFocus = useRef<{ page: number; fx: number; fy: number; cx: number; cy: number } | null>(null);
  // Scale requested but not yet rendered, so a burst of wheel events compounds correctly.
  const wantScale = useRef<number | null>(null);
  const pageAt = (contentY: number) => {
    const pages = surface.current!.querySelectorAll<HTMLElement>("[data-page-number]");
    let lo = 0,
      hi = pages.length - 1;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (pages[mid].offsetTop <= contentY) lo = mid;
      else hi = mid - 1;
    }
    return pages[lo];
  };
  const currentScale = () => Number(pageEl(page)?.dataset.scale) || actualScale;
  const zoomTo = (value: number, clientX?: number, clientY?: number) => {
    const next = Math.max(0.25, Math.min(5, value));
    const s = surface.current!;
    if (wantScale.current === null && Math.abs(next - currentScale()) < 1e-6) {
      // Nothing will re-layout (already at the limit), so do not leave a focus behind.
      setFit("manual");
      setScale(next);
      return;
    }
    if (!zoomFocus.current) {
      const outer = s.getBoundingClientRect(),
        cx = (clientX ?? outer.left + s.clientWidth / 2) - outer.left,
        cy = (clientY ?? outer.top + s.clientHeight / 2) - outer.top;
      const el = pageAt(s.scrollTop + cy);
      if (el)
        zoomFocus.current = {
          page: Number(el.dataset.pageNumber),
          fx: (s.scrollLeft + cx - el.offsetLeft) / el.offsetWidth,
          fy: (s.scrollTop + cy - el.offsetTop) / el.offsetHeight,
          cx,
          cy,
        };
    }
    wantScale.current = next;
    setFit("manual");
    setScale(next);
  };
  // Runs after React has resized the pages but before the browser paints, so the
  // view never shows an intermediate scroll position (that was the "jump").
  useLayoutEffect(() => {
    const s = surface.current;
    if (!s) return;
    const f = zoomFocus.current;
    zoomFocus.current = null;
    wantScale.current = null;
    if (f) {
      const el = pageEl(f.page);
      if (el) {
        s.scrollTop = el.offsetTop + f.fy * el.offsetHeight - f.cy;
        s.scrollLeft = el.offsetLeft + f.fx * el.offsetWidth - f.cx;
        return;
      }
    }
    const anchor = scrollAnchor.current,
      el = pageEl(anchor.page);
    if (el) s.scrollTop = el.offsetTop + anchor.fraction * el.offsetHeight;
  }, [actualScale, rotation, fit]);
  useEffect(() => {

    localStorage.setItem("pdf-fit", fit);
    if (restored.current) setPosition(doc.id, { fit, scale });
  }, [fit, scale]);
  useEffect(() => {
    const el = surface.current!;
    const wheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        zoomTo((wantScale.current ?? currentScale()) * Math.exp(-e.deltaY * 0.002), e.clientX, e.clientY);
      }
    };
    const key = (e: KeyboardEvent) => {
      // The reader stays mounted (hidden) while the card library is open; keys belong to the cards then.
      if (!count || e.defaultPrevented || !el.isConnected || el.closest("[hidden]") || !el.offsetParent) return;
      const t = e.target as HTMLElement;
      if (t.closest("input,textarea,select,[contenteditable=true],.margin,.scrim,.menu,.find-bar") || document.querySelector(".scrim,.menu"))
        return;
      if ((e.ctrlKey || e.metaKey) && (e.key === "=" || e.key === "+" || e.key === "-" || e.key === "0")) {
        e.preventDefault();
        if (e.key === "0") setFit("width");
        else zoomTo((wantScale.current ?? currentScale()) * (e.key === "-" ? 1 / 1.15 : 1.15));
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        e.preventDefault();
        go(page + (e.key === "ArrowRight" ? 1 : -1));
      } else if (e.key === "Home" || e.key === "End") {
        e.preventDefault();
        go(e.key === "Home" ? 1 : count);
      } else if (["PageDown", "PageUp", " "].includes(e.key) && !t.closest("button")) {
        e.preventDefault();
        const dir = e.key === "PageUp" || (e.key === " " && e.shiftKey) ? -1 : 1;
        if (mode === "single") go(page + dir);
        else el.scrollBy({ top: dir * el.clientHeight * 0.88, behavior: "smooth" });
      }
    };
    el.addEventListener("wheel", wheel, { passive: false });
    addEventListener("keydown", key);
    return () => {
      el.removeEventListener("wheel", wheel);
      removeEventListener("keydown", key);
    };
  }, [actualScale, page, count, mode]);
  const follow = async (dest: any) => {
    const d = typeof dest === "string" ? await pdf.current.getDestination(dest) : dest;
    if (!d) throw Error("链接目标不存在");
    const n = (typeof d[0] === "number" ? d[0] : await pdf.current.getPageIndex(d[0])) + 1;
    const pg = await pdf.current.getPage(n);
    const view = pg.getViewport({ scale: 1, rotation: pageRotation(pg.rotate, rotation) });
    const kind = d[1]?.name;
    const top = kind === "XYZ" ? d[3] : kind === "FitH" || kind === "FitBH" ? d[2] : null;
    const [, y] = view.convertToViewportPoint(kind === "XYZ" ? d[2] ?? pg.view[0] : pg.view[0], top ?? pg.view[3]);
    go(n, true, typeof top === "number" ? Math.max(0, Math.min(1, y / view.height)) : 0);
  };
  const commitPage = () => {
    const n = pageNumber(pageInput, count);
    if (n === null || n === page) return setPageInput(String(page));
    go(n, true);
    setPageInput(String(n));
  };

  /* load + background text extraction */
  useEffect(() => {
    let stopped = false, opened = false;
    let loading: ReturnType<typeof pdfjs.getDocument> | undefined;
    const pending = new Map<number, Promise<void>>();
    (async () => {
      const source = await pdfSource(doc.id, error => {
        if (stopped) return;
        stopped = true;
        setLoadError(errText(error));
        setCount(0);
        setIndexing(null);
        pdf.current = null;
        void loading?.destroy();
      });
      if (stopped) return;
      loading = pdfjs.getDocument({
        ...source,
        cMapUrl: new URL("./cmaps/", location.href).href,
        cMapPacked: true,
        standardFontDataUrl: new URL("./standard_fonts/", location.href).href,
        wasmUrl: new URL("./wasm/", location.href).href,
      });
      loading.onPassword = (submit: (value: string) => void, reason: number) => {
        if (!stopped) setUnlock({ submit, wrong: reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD });
      };
      const p = await loading.promise;
      if (stopped) return;
      pdf.current = p;
      const first = await p.getPage(1);
      if (stopped) return;
      const initial = Math.min(Math.max(requestedPage.current, 1), p.numPages);
      setPage(initial);
      opened = true;
      const viewport = first.getViewport({ scale: 1 });
      setBase([viewport.width, viewport.height]);
      setCount(p.numPages);
      void p.getOutline().then((items: any[]) => !stopped && setOutline(items ?? []), () => {});
      const extract = async (number: number): Promise<Block> => {
        const pg = await p.getPage(number);
        const content = await pg.getTextContent();
        const items = content.items.filter((item: any) => typeof item.str === "string") as any[];
        const text = items.map((item) => item.str).join("");
        return {
          id: "p" + number,
          page: number - 1,
          kind: "paragraph",
          text,
          readingText: items.map((item) => item.str + (item.hasEOL ? "\n" : "")).join(""),
          locator: "第 " + number + " 页",
          issues: text.trim() ? [] : ["扫描页"],
        };
      };
      ensurePage.current = (number, enrich = false) => {
        if (indexed.current.has(number - 1) && (!enrich || enriched.current.has(number - 1))) return Promise.resolve();
        if (pending.has(number)) return pending.get(number)!;
        const task = (async () => {
          const block = await extract(number);
          if (stopped) return;
          await api.index(doc.id, [block], p.numPages);
          livePages.current.set(number - 1, block);
          indexed.current.add(number - 1);
          enriched.current.add(number - 1);
          if (!block.text.trim()) setScanned((s) => new Set(s).add(number - 1));
        })().finally(() => pending.delete(number));
        pending.set(number, task);
        return task;
      };
      await ensurePage.current(initial, true);
      if (stopped) return;
      const missing = p.numPages - indexed.current.size;
      if (missing > 0) setIndexing({ done: indexed.current.size, total: p.numPages });
      let pageBatch: Block[] = [];
      const found: number[] = [];
      for (let i = 1; i <= p.numPages; i++) {
        if (stopped) return;
        if (!indexed.current.has(i - 1)) {
          const b = await extract(i);
          pageBatch.push(b);
          if (!b.text.trim()) found.push(i - 1);
        }
        if (pageBatch.length >= 48 || (i === p.numPages && pageBatch.length)) {
          await api.index(doc.id, pageBatch, p.numPages);
          for (const b of pageBatch) {
            livePages.current.set(b.page!, b);
            indexed.current.add(b.page!);
            enriched.current.add(b.page!);
          }
          pageBatch = [];
          if (!stopped) setIndexing({ done: indexed.current.size, total: p.numPages });
          await new Promise((r) => setTimeout(r, 0));
        }
      }
      if (stopped) return;
      if (found.length) setScanned((s) => new Set([...s, ...found]));
      if (livePages.current.size || doc.pages !== p.numPages) {
        await api.index(doc.id, [], p.numPages);
        const updated = await api.doc(doc.id);
        if (stopped) return;
        onDoc(updated);
      }
      livePages.current.clear();
      setIndexing(null);
    })().catch((e) => {
      if (!stopped) {
        setIndexing(null);
        if (!opened) { pdf.current = null; setLoadError(errText(e)); return; }
        setIndexFailed(true);
        toastError(e);
      }
    });
    return () => {
      stopped = true;
      void loading?.destroy();
      pdf.current = null;
    };
  }, [doc.id, attempt]);

  /* OCR */
  const pendingScans = [...scanned].filter((n) => !doc.blocks.find((b) => b.page === n)?.regions).sort((a, b) => a - b);
  const ocr = async (pageIndex: number, quiet = false) => {
    setOcrBusy(pageIndex);
    try {
      await ensurePage.current(pageIndex + 1);
      const updated = await api.ocr(doc.id, pageIndex);
      setScanned((s) => {
        const n = new Set(s);
        n.delete(pageIndex);
        return n;
      });
      onDoc(updated);
      if (!quiet) toast(`第 ${pageIndex + 1} 页已识别，可以直接选取文字`);
      return true;
    } catch (e) {
      if (!quiet) toastError(e);
      return false;
    } finally {
      setOcrBusy(null);
    }
  };
  const ocrAll = async () => {
    const queue = [...pendingScans];
    batchStop.current = false;
    let done = 0,
      failed = 0;
    setBatch({ done, total: queue.length });
    for (const n of queue) {
      if (batchStop.current) break;
      if (!(await ocr(n, true))) failed++;
      setBatch({ done: ++done, total: queue.length });
    }
    setBatch(null);
    toast(batchStop.current ? `已停止，识别了 ${done} 页` : `已识别 ${done - failed} 页${failed ? `，${failed} 页失败` : ""}`);
  };
  useEffect(() => {
    if (batch)
      onStatus({
        text: `正在识别扫描页 ${batch.done}/${batch.total}`,
        active: true,
        action: {
          label: "停止",
          run: () => {
            batchStop.current = true;
            void api.cancel();
          },
        },
      });
    else if (indexFailed) onStatus({ text: "文字索引未完成，请重新打开资料重试", active: false });
    else if (indexing)
      onStatus({ text: `正在建立文字索引 ${indexing.done}/${indexing.total} 页`, active: true });
    else if (ocrBusy !== null) onStatus({ text: `正在识别第 ${ocrBusy + 1} 页`, active: true });
    else if (pendingScans.length)
      onStatus({
        text: `${pendingScans.length} 页是扫描图像，暂不能选取文字`,
        active: false,
        action: hasOcr ? { label: "全部识别", run: () => void ocrAll() } : undefined,
      });
    else onStatus(count ? { text: `${count} 页 · 文字索引完成`, active: false } : null);
  }, [batch, indexing, indexFailed, ocrBusy, pendingScans.length, count, hasOcr]);
  useEffect(() => () => onStatus(null), []);

  const toggleBookmark = (n = page) => {
    const next = bookmarks.includes(n) ? bookmarks.filter((x) => x !== n) : [...bookmarks, n].sort((a, b) => a - b);
    setBookmarks(next);
    saveBookmarks(doc.id, next);
  };
  const renderOutline = (items: any[], lvl = 0): React.ReactNode =>
    items.map((item, i) => (
      <React.Fragment key={lvl + ":" + i}>
        <button
          className="lvl"
          style={{ ["--lvl" as any]: lvl }}
          onClick={() => void (item.url ? api.external(item.url) : follow(item.dest)).catch((e) => toast(errText(e), { kind: "error" }))}
        >
          {item.title}
        </button>
        {item.items?.length > 0 && lvl < 3 && renderOutline(item.items, lvl + 1)}
      </React.Fragment>
    ));
  const block = doc.blocks.find((b) => b.page === page - 1);
  const zoomPct = Math.round(actualScale * 100);
  return (
    <>
      {find && count > 0 && <FindBar request={find} doc={doc} pages={livePages.current}
        status={indexFailed ? "索引失败" : indexing ? "已索引 " + indexing.done + "/" + indexing.total + " 页" : ""}
        go={n => go(n)} />}
      <div className="reader-bar" inert={!count} role="toolbar" aria-label="PDF 工具">
        <div className="tool-group" role="group" aria-label="页面定位">
          <button
            className="icon-btn"
            title="返回跳转前的位置"
            disabled={!history.length}
            onClick={() => {
              const entry = history[history.length - 1];
              setFit(entry.fit);
              setScale(entry.scale);
              go(entry.page, false, entry.fraction);
              requestAnimationFrame(() => { if (surface.current) surface.current.scrollLeft = entry.left; });
              setHistory((h) => h.slice(0, -1));
            }}
          >
            <Icon name="back" />
          </button>
          <button className="icon-btn" title="上一页（←）" disabled={page <= 1} onClick={() => go(page - 1)}>
            <Icon name="chevronL" />
          </button>
          <input
            className="page-input"
            aria-label="页码"
            type="number"
            min={1}
            max={count || 1}
            value={pageInput}
            onChange={(e) => setPageInput(e.target.value)}
            onBlur={commitPage}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              if (e.key === "Escape") setPageInput(String(page));
            }}
          />
          <span className="label">/ {count || "…"}</span>
          <button className="icon-btn" title="下一页（→）" disabled={page >= count} onClick={() => go(page + 1)}>
            <Icon name="chevronR" />
          </button>
          <button
            className={"icon-btn" + (bookmarks.includes(page) ? " on" : "")}
            title={bookmarks.includes(page) ? "移除本页书签" : "为本页加书签"}
            aria-pressed={bookmarks.includes(page)}
            onClick={() => toggleBookmark()}
          >
            <Icon name="bookmark" />
          </button>
        </div>
        <div className="tool-group" role="group" aria-label="页面显示">
          <button className="icon-btn" title={`缩小（${mod}+−）`} onClick={() => zoomTo(currentScale() / 1.15)}>
            <Icon name="zoomOut" />
          </button>
          <select
            className="zoom-select"
            aria-label="缩放"
            value={fit === "manual" ? String(zoomPct) : fit}
            onChange={(e) => {
              const v = e.target.value;
              if (v === "width" || v === "page") setFit(v);
              else zoomTo(Number(v) / 100);
            }}
          >
            <option value="width">适合宽度</option>
            <option value="page">整页</option>
            {[...new Set([...ZOOMS, ...(fit === "manual" ? [zoomPct] : [])])]
              .sort((a, b) => a - b)
              .map((n) => (
                <option key={n} value={n}>
                  {n}%
                </option>
              ))}
          </select>
          <button className="icon-btn" title={`放大（${mod}+＋）`} onClick={() => zoomTo(currentScale() * 1.15)}>
            <Icon name="zoomIn" />
          </button>
          <button className="btn ghost layout-menu" title="页面显示" aria-haspopup="menu"
            onClick={e => setMenu(menuAt(e.currentTarget, [
              { label: "连续滚动", icon: "layers", checked: mode === "continuous", onClick: () => (setMode("continuous"), localStorage.setItem("pdf-mode", "continuous")) },
              { label: "单页", icon: "file", checked: mode === "single", onClick: () => (setMode("single"), localStorage.setItem("pdf-mode", "single")) },
              { label: "旋转页面", icon: "rotate", onClick: () => (setRotation((r) => (r + 90) % 360), setBase((b) => [b[1], b[0]])) },
            ]))}>
            <Icon name={mode === "continuous" ? "layers" : "file"} size={15} />
            <span>{mode === "continuous" ? "连续" : "单页"}</span>
            <Icon name="chevronD" size={12} />
          </button>
        </div>
        <span className="grow" />
        <div className="tool-group" role="group" aria-label="阅读操作">
          <button className="icon-btn" title={`查找正文（${mod}+F）`} aria-label="查找正文" onClick={onFind}>
            <Icon name="search" />
          </button>
          <button
            className={"icon-btn" + (framing ? " on" : "")}
            title={framing ? "退出框选（Esc）" : "框选图表或公式，拿去解释或批注（也可按住 Alt 拖动）"}
            aria-pressed={framing}
            onClick={() => setFraming(!framing)}
          >
            <Icon name="frame" />
          </button>
          <button className="btn ghost" title="AI 导读：这一部分在讲什么、可能卡在哪" onClick={() => onOverview(block?.id)}>
            <Icon name="guide" />
            导读
          </button>
          <button
            className="icon-btn"
            title="更多"
            aria-haspopup="menu"
            onClick={(e) =>
              setMenu(
                menuAt(
                  e.currentTarget,
                  [
                    { label: "本页文字", icon: "text", onClick: () => setTranscript(true) },
                    {
                      label: !hasOcr ? "文字识别需完整离线版" : block?.regions ? "本页已识别" : block?.text.trim() ? "重新识别本页文字" : "识别本页文字",
                      icon: "scan",
                      disabled: !hasOcr || ocrBusy !== null || !!block?.regions,
                      onClick: () => void ocr(page - 1),
                    },
                    ...(hasOcr && pendingScans.length > 1 ? [{ label: `识别全部 ${pendingScans.length} 个扫描页`, icon: "scan" as const, onClick: () => void ocrAll() }] : []),
                    "sep",
                    {
                      label: "导出带批注的 PDF",
                      icon: "download",
                      onClick: () =>
                        void api.savePdf(doc.id).then((p) => p && toast("已保存到 " + p), toastError),
                    },
                    { label: "用系统程序打开", icon: "external", onClick: () => void api.original(doc.id).catch(toastError) },
                  ],
                  "right",
                ),
              )
            }
          >
            <Icon name="more" />
          </button>
        </div>
      </div>
      <div className="reader-body">
        {outlineHost && createPortal(
          <nav className="outline pdf-nav" aria-label="PDF 导航">
            <div className="segmented" role="group" aria-label="导航方式">
              {([["chapters", "章节"], ["bookmarks", "书签"], ["thumbnails", "缩略图"]] as const).map(([id, label]) =>
                <button key={id} aria-pressed={navigation === id} onClick={() => setNavigation(id)}>{label}</button>
              )}
            </div>
            {!count ? <p className="empty-side">打开 PDF 后即可浏览。</p> : navigation === "thumbnails" ? (
              <Thumbnails pdf={pdf.current} current={page} rotation={rotation} jump={n => go(n, true)} />
            ) : navigation === "chapters" ? (
              <div className="outline-items" key="chapters">
                {outline.length ? renderOutline(outline) : (
                  <p className="empty-side">这份 PDF 没有内置目录。<button className="link" onClick={() => setNavigation("thumbnails")}>浏览缩略图</button></p>
                )}
              </div>
            ) : (
              <div className="outline-items" key="bookmarks">
                {!bookmarks.includes(page) && <button className="add-mark" onClick={() => toggleBookmark()}>
                  <Icon name="plus" size={14} />为第 {page} 页加书签
                </button>}
                {bookmarks.map(n => (
                  <div key={n} className="bookmark-row">
                    <button aria-current={n === page ? "page" : undefined} className={n === page ? "current" : ""} onClick={() => go(n, true)}>
                      第 {n} 页
                    </button>
                    <button className="icon-btn" title={`移除第 ${n} 页书签`} onClick={() => toggleBookmark(n)}>
                      <Icon name="close" size={14} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </nav>, outlineHost
        )}
        <div
          ref={surface}
          className={"scroll pdf-scroll" + (framing ? " framing" : "")}
          aria-label="PDF 页面"
          onScroll={() => {
            if (!restored.current || pendingGo.current) return;
            const el = surface.current!;
            const target = el.scrollTop + Math.min(120, el.clientHeight * 0.25);
            const pages = el.querySelectorAll<HTMLElement>("[data-page-number]");
            let lo = 0,
              hi = pages.length - 1;
            while (lo < hi) {
              const mid = Math.ceil((lo + hi) / 2);
              if (pages[mid].offsetTop <= target) lo = mid;
              else hi = mid - 1;
            }
            if (pages[lo] && !zoomFocus.current) {
              const n = Number(pages[lo].dataset.pageNumber),
                fraction = Math.max(0, Math.min(1, (el.scrollTop - pages[lo].offsetTop) / pages[lo].offsetHeight));
              scrollAnchor.current = { page: n, fraction };
              setPage(n);
              if (restored.current && !pendingGo.current)
                setPosition(doc.id, { page: n, fraction, progress: count ? (n - 1 + fraction) / count : 0 });
            }
          }}
        >
          {pdf.current &&
            Array.from({ length: mode === "continuous" ? count : Math.min(count, 1) }, (_, i) =>
              mode === "continuous" ? i + 1 : page,
            ).map((n) => (
              <PdfPage
                key={n}
                pdf={pdf.current}
                doc={doc}
                number={n}
                scale={scale}
                fit={fit}
                size={size}
                rotation={rotation}
                dimensions={base}
                surface={surface}
                scanned={scanned.has(n - 1)}
                ocrBusy={ocrBusy === n - 1}
                onOcr={hasOcr ? () => void ocr(n - 1) : undefined}
                ensurePage={(x, enrich) => ensurePage.current(x, enrich)}
                onReady={(x) => {
                  const p = pendingGo.current;
                  if (p?.page === x && scrollToAnchor(p.page, p.fraction)) pendingGo.current = null;
                }}
                onError={(e) => {
                  if (pendingGo.current?.page === n) pendingGo.current = null;
                  toast(e, { kind: "error" });
                }}
                onLink={follow}
                annotations={annotations}
                onNote={onNote}
                frame={frame?.page === n ? frame : null}
              />
            ))}
          {!count && (
            <div className="loading-screen" style={{ height: "60vh" }}>
              {unlock ? (
                <form className="pdf-unlock" onSubmit={e => {
                  e.preventDefault();
                  const field = e.currentTarget.elements.namedItem("password") as HTMLInputElement;
                  const value = field.value;
                  field.value = "";
                  setUnlock(null);
                  unlock.submit(value);
                }}>
                  <strong>此 PDF 需要密码</strong>
                  <span>密码仅用于本次打开。解锁后，提取的正文会以明文保存在本机索引和导出的备份中。</span>
                  {unlock.wrong && <span role="alert">密码不正确，请重试。</span>}
                  <input type="password" name="password" aria-label="PDF 密码" autoFocus autoComplete="off" required />
                  <button className="btn primary" type="submit">打开 PDF</button>
                </form>
              ) : loadError ? (
                <div className="pdf-unlock" role="alert">
                  <strong>无法打开 PDF</strong>
                  <span>{loadError}</span>
                  <button className="btn" onClick={() => { setLoadError(""); setAttempt(v => v + 1); }}>重试</button>
                </div>
              ) : <span className="spinner" />}
            </div>
          )}
        </div>
        {transcript && (
          <section className="transcript" aria-label="本页文字">
            <header>
              第 {editing?.page ?? page} 页文字
              <span className="grow" />
              {editing === null ? (
                <button className="btn ghost" disabled={!block} onClick={() => block && setEditing({ page, id: block.id, text: block.text })}>
                  <Icon name="pen" />
                  修正
                </button>
              ) : (
                <>
                  <button className="btn ghost" disabled={saving} onClick={() => setEditing(null)}>
                    取消
                  </button>
                  <button
                    className="btn primary"
                    disabled={saving || !editing.text.trim()}
                    onClick={async () => {
                      try {
                        setSaving(true);
                        onDoc(await api.correct(doc.id, editing.id, editing.text));
                        setEditing(null);
                        toast("第 " + editing.page + " 页文字已更新");
                      } catch (e) {
                        toastError(e);
                      } finally {
                        setSaving(false);
                      }
                    }}
                  >
                    保存
                  </button>
                </>
              )}
              <button className="icon-btn" aria-label="关闭" disabled={saving} onClick={() => (setTranscript(false), setEditing(null))}>
                <Icon name="close" />
              </button>
            </header>
            {editing !== null ? (
              <div className="body">
                <textarea autoFocus disabled={saving} value={editing.text} onChange={(e) => setEditing({ ...editing, text: e.target.value })} aria-label="修正本页文字" />
              </div>
            ) : (
              <div className="body" data-artifact={doc.id} data-block={block?.id}>
                {block?.text || (hasOcr ? "这一页没有可选取的文字。可以在“更多”菜单里识别本页文字。" : "这一页没有可选取的文字。可手动修正，或使用完整离线版识别。")}
              </div>
            )}
          </section>
        )}
      </div>
      <Menu state={menu} close={() => setMenu(null)} />
    </>
  );
}
