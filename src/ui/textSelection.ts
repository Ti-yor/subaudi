// Keeps drag-selection on PDF text layers from jumping around.
//
// Text-layer spans are absolutely positioned, so when the pointer crosses a gap
// between spans (line spacing, margins, the space between pages) Chromium snaps
// the selection focus to some far-away node and the highlight "flies" to other
// lines, other pages or even the sidebar.
//
// Two layers of defence:
// 1. `attachDragSelection`: a plain mouse drag on a PDF page is handled here. The
//    focus is always put at the text position nearest to the pointer (same line
//    first, then the closest line, on the closest rendered page), like desktop
//    PDF readers do. Double/triple-click and keyboard selection stay native.
// 2. The pdf.js `.endOfContent` sheet (registerTextLayer), for the native cases.

const layers = new Map<HTMLElement, HTMLElement>();
let listening = false;
let pointerDown = false;
let modernEngine: boolean | undefined;
let prevRange: Range | null = null;
const waiters = new Set<() => void>();

export const isPointerDown = () => pointerDown;

// Listen from start-up so the pointer state is known before the first layer exists.
listen();

/** Resolves once the primary pointer is released (immediately if it is up). */
export function pointerReleased(): Promise<void> {
  if (!pointerDown) return Promise.resolve();
  return new Promise((resolve) => waiters.add(resolve));
}

function reset(end: HTMLElement, layer: HTMLElement) {
  layer.append(end);
  end.style.width = "";
  end.style.height = "";
  end.style.userSelect = "";
  layer.classList.remove("selecting");
}
const resetAll = () => layers.forEach(reset);
const release = () => {
  pointerDown = false;
  resetAll();
  const list = [...waiters];
  waiters.clear();
  list.forEach((fn) => fn());
};

function listen() {
  if (listening) return;
  listening = true;
  document.addEventListener("pointerdown", () => (pointerDown = true), { capture: true });
  document.addEventListener("pointerup", release, { capture: true });
  document.addEventListener("pointercancel", release, { capture: true });
  window.addEventListener("blur", release);
  document.addEventListener("keyup", () => !pointerDown && resetAll());
  document.addEventListener(
    "selectionchange",
    () => {
      const selection = document.getSelection();
      if (!selection || selection.rangeCount === 0) return resetAll();
      const active = new Set<HTMLElement>();
      for (let i = 0; i < selection.rangeCount; i++) {
        const range = selection.getRangeAt(i);
        for (const layer of layers.keys()) if (!active.has(layer) && range.intersectsNode(layer)) active.add(layer);
      }
      for (const [layer, end] of layers) {
        if (active.has(layer)) layer.classList.add("selecting");
        else reset(end, layer);
      }
      if (modernEngine === undefined) {
        const m = /\bChrome\/(\d+)\b/.exec(navigator.userAgent);
        modernEngine = !!m && Number(m[1]) >= 148;
      }
      if (modernEngine) return;
      // Older Chromium: park the sheet right after the selection focus so the
      // focus cannot snap to the end of the layer.
      const range = selection.getRangeAt(0);
      const modifyStart =
        !!prevRange &&
        (range.compareBoundaryPoints(Range.END_TO_END, prevRange) === 0 ||
          range.compareBoundaryPoints(Range.START_TO_END, prevRange) === 0);
      let anchor: Node | null = modifyStart ? range.startContainer : range.endContainer;
      if (anchor?.nodeType === Node.TEXT_NODE) anchor = anchor.parentNode;
      if (!modifyStart && range.endOffset === 0 && anchor) {
        let guard = 0;
        do {
          while (anchor && !anchor.previousSibling && guard++ < 200) anchor = anchor.parentNode;
          anchor = anchor?.previousSibling ?? null;
        } while (anchor && !anchor.childNodes.length && guard++ < 200);
      }
      const el = anchor as HTMLElement | null;
      const layer = el?.parentElement?.closest<HTMLElement>(".textLayer, .ocr-layer");
      const end = layer && layers.get(layer);
      if (end && el?.parentElement && el !== end) {
        end.style.width = layer.style.width;
        end.style.height = layer.style.height;
        end.style.userSelect = "text";
        el.parentElement.insertBefore(end, modifyStart ? el : el.nextSibling);
      }
      prevRange = range.cloneRange();
    },
  );
}

/** Adds the end-of-content sheet to a text layer and tracks it. Returns an unregister function. */
export function registerTextLayer(layer: HTMLElement): () => void {
  const end = document.createElement("div");
  end.className = "endOfContent";
  end.setAttribute("aria-hidden", "true");
  layer.append(end);
  layer.addEventListener("mousedown", () => layer.classList.add("selecting"));
  layers.set(layer, end);
  listen();
  return () => {
    layers.delete(layer);
    if (!layers.size) prevRange = null;
  };
}

/* ───────────── nearest-text drag selection ───────────── */

type Point = { node: Text; offset: number };
const TEXT_SPANS = "span:not(.markedContent)";

function textLayerOf(page: Element) {
  return page.querySelector<HTMLElement>(".textLayer, .ocr-layer");
}
function spansOf(layer: HTMLElement) {
  return [...layer.querySelectorAll<HTMLElement>(TEXT_SPANS)].filter(
    (s) => s.firstChild?.nodeType === Node.TEXT_NODE && (s.firstChild as Text).length > 0,
  );
}
/** Distance from a point to a rectangle, vertical gaps weighted so the same line wins. */
function distance(r: DOMRect, x: number, y: number) {
  const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0,
    dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
  return dx + dy * 4;
}
function pageNear(surface: HTMLElement, x: number, y: number) {
  let best: HTMLElement | null = null,
    bestD = Infinity;
  for (const page of surface.querySelectorAll<HTMLElement>(".pdf-page")) {
    const layer = textLayerOf(page);
    if (!layer || !layer.querySelector(TEXT_SPANS)) continue;
    const r = page.getBoundingClientRect();
    const d = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
    if (d < bestD) {
      bestD = d;
      best = page;
      if (!d) break;
    }
  }
  return best;
}
function charRect(node: Text, i: number) {
  const r = document.createRange();
  r.setStart(node, i);
  r.setEnd(node, i + 1);
  return r.getBoundingClientRect();
}
/** The text position closest to (x, y) on the nearest page that has a text layer. */
export function textPositionNear(surface: HTMLElement, x: number, y: number): Point | null {
  const page = pageNear(surface, x, y);
  const layer = page && textLayerOf(page);
  if (!layer) return null;
  let span: HTMLElement | null = null,
    best = Infinity;
  for (const s of spansOf(layer)) {
    const r = s.getBoundingClientRect();
    if (!r.width && !r.height) continue;
    const d = distance(r, x, y);
    if (d < best) {
      best = d;
      span = s;
      if (!d) break;
    }
  }
  if (!span) return null;
  const node = span.firstChild as Text,
    n = node.length;
  let index = 0;
  best = Infinity;
  for (let i = 0; i < n; i++) {
    const d = distance(charRect(node, i), x, y);
    if (d < best) {
      best = d;
      index = i;
    }
  }
  // Before or after that character, along the reading direction of the span
  // (works for rotated pages too).
  const c = charRect(node, index),
    first = charRect(node, 0),
    last = charRect(node, n - 1);
  let ux = last.left + last.width / 2 - (first.left + first.width / 2),
    uy = last.top + last.height / 2 - (first.top + first.height / 2);
  const len = Math.hypot(ux, uy);
  if (len < 1) [ux, uy] = [1, 0];
  else [ux, uy] = [ux / len, uy / len];
  const along = (x - (c.left + c.width / 2)) * ux + (y - (c.top + c.height / 2)) * uy;
  return { node, offset: along > 0 ? index + 1 : index };
}

/**
 * Takes over plain left-button drags inside `surface` (the PDF scroller).
 * Returns a detach function.
 */
export function attachDragSelection(surface: HTMLElement): () => void {
  let anchor: Point | null = null,
    start = { x: 0, y: 0 },
    last = { x: 0, y: 0 },
    moved = false,
    frame = 0;
  const skip = (t: Element) =>
    !!t.closest("a, button, input, textarea, select, summary, details, .scan-chip, .note-pin, .native-note");
  const apply = () => {
    if (!anchor) return;
    const r = surface.getBoundingClientRect();
    // Clamp into the scroller so a pointer outside the window still maps to the nearest text.
    const x = Math.max(r.left + 1, Math.min(r.right - 1, last.x)),
      y = Math.max(r.top + 1, Math.min(r.bottom - 1, last.y));
    const focus = textPositionNear(surface, x, y);
    if (!focus || !anchor.node.isConnected) return;
    getSelection()?.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset);
  };
  // Auto-scroll while the pointer is held above/below the scroller.
  const tick = () => {
    frame = 0;
    if (!anchor) return;
    const r = surface.getBoundingClientRect(),
      edge = 24;
    const over = last.y < r.top + edge ? last.y - (r.top + edge) : last.y > r.bottom - edge ? last.y - (r.bottom - edge) : 0;
    if (!over) return;
    surface.scrollTop += Math.max(-40, Math.min(40, over * 0.4));
    apply();
    frame = requestAnimationFrame(tick);
  };
  const down = (e: MouseEvent) => {
    // Alt+drag and the frame tool draw a region instead (see Pdf.tsx).
    if (e.button !== 0 || e.detail > 1 || e.altKey || e.ctrlKey || e.metaKey || surface.dataset.framing === "1") return;
    const t = e.target as Element;
    if (!t.closest(".pdf-page") || skip(t)) return;
    const here = textPositionNear(surface, e.clientX, e.clientY);
    if (!here) return; // scanned page without OCR: nothing to select, leave it native
    e.preventDefault();
    (document.activeElement as HTMLElement | null)?.blur?.();
    const selection = getSelection();
    if (e.shiftKey && selection?.rangeCount && selection.anchorNode?.nodeType === Node.TEXT_NODE && surface.contains(selection.anchorNode)) {
      anchor = { node: selection.anchorNode as Text, offset: selection.anchorOffset };
      moved = true;
      last = { x: e.clientX, y: e.clientY };
      apply();
    } else {
      anchor = here;
      moved = false;
      selection?.collapse(here.node, here.offset);
    }
    start = { x: e.clientX, y: e.clientY };
    last = start;
    for (const layer of layers.keys()) layer.classList.add("selecting");
  };
  const move = (e: MouseEvent) => {
    if (!anchor) return;
    if (!(e.buttons & 1)) return void up();
    last = { x: e.clientX, y: e.clientY };
    if (!moved && Math.hypot(last.x - start.x, last.y - start.y) < 3) return;
    moved = true;
    apply();
    if (!frame) frame = requestAnimationFrame(tick);
  };
  const up = () => {
    if (!anchor) return;
    if (moved) apply();
    anchor = null;
    cancelAnimationFrame(frame);
    frame = 0;
  };
  surface.addEventListener("mousedown", down);
  document.addEventListener("mousemove", move, true);
  document.addEventListener("mouseup", up, true);
  window.addEventListener("blur", up);
  return () => {
    surface.removeEventListener("mousedown", down);
    document.removeEventListener("mousemove", move, true);
    document.removeEventListener("mouseup", up, true);
    window.removeEventListener("blur", up);
  };
}
