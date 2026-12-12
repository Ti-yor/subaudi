import { pageRotation, fitScale } from "../pdfView";
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import * as pdfjs from "pdfjs-dist";
import type { Doc, AnnotationType } from "../contracts";
import { pointerReleased, registerTextLayer } from "./textSelection";
export const highlightColors = {
  yellow: "#ffd23f",
  green: "#6fd08a",
  blue: "#6fb2f2",
  pink: "#f58fb3",
};
export function PdfPage({
  pdf,
  doc,
  number,
  scale: manualScale, fit, size,
  rotation,
  dimensions,
  surface,
  ensurePage,
  scanned,
  ocrBusy,
  onOcr,
  onReady,
  onError,
  onLink,
  annotations,
  onNote,
  frame,
}: {
  pdf: any;
  doc: Doc;
  number: number;
  scale: number;
  fit: string;
  size: { width: number; height: number };
  rotation: number;
  dimensions: number[];
  surface: React.RefObject<HTMLDivElement | null>;
  ensurePage: (n: number, enrich?: boolean) => Promise<void>;
  scanned: boolean;
  ocrBusy: boolean;
  onOcr?: () => void;
  onReady: (n: number) => void;
  onError: (e: string) => void;
  onLink: (dest: any) => Promise<void>;
  annotations: AnnotationType[];
  onNote: (note: AnnotationType) => void;
  /** A frame being drawn on this page (fractions of the displayed page). */
  frame?: { x0: number; y0: number; x1: number; y1: number } | null;
}) {
  const host = useRef<HTMLDivElement>(null),
    [visible, setVisible] = useState(false),
    // Viewport at scale 1; the live one is this times `scale` (pdf.js viewports scale linearly),
    // so highlights follow a zoom immediately instead of waiting for the re-render.
    [unit, setUnit] = useState<{ transform: number[]; view: number[]; rotation: number } | null>(null);
  const [base, setBase] = useState(dimensions);
  // A placeholder uses the first page's dimensions until this page has been measured.
  useLayoutEffect(() => {
    if (base !== dimensions) onReady(number);
  }, [base, dimensions, number]);
  const scale = fitScale(fit, manualScale, size, base);
  const pageBlock = doc.blocks.find((b) => b.page === number - 1);
  // Re-render the text layer only when what it shows changes (OCR result / manual correction).
  // Background indexing also updates `doc`, but must not rebuild a layer the reader is selecting in.
  const manual = !!pageBlock?.issues.some((i) => i.startsWith("人工修订"));
  const textSig = pageBlock?.regions
    ? `ocr:${pageBlock.regions.length}:${pageBlock.text.length}`
    : manual
      ? "manual"
      : "pdf";
  const rendered = useRef<{ scale: number; rotation: number; width: number; height: number } | null>(null);
  const unregister = useRef<(() => void) | null>(null);
  const viewport =
    unit && unit.rotation === rotation ? { transform: unit.transform.map((x) => x * scale), view: unit.view } : null;
  // While a new rendering is prepared, stretch the old one to the new size (like a
  // browser image zoom) so the page never blanks out or shows text at the wrong size.
  useLayoutEffect(() => {
    const el = host.current!,
      content = el.querySelector<HTMLElement>(".page-content")!,
      r = rendered.current;
    if (!r || !content.childElementCount) return;
    if (r.rotation !== rotation) {
      el.dataset.ready = "false";
      return;
    }
    const k = scale / r.scale;
    if (Math.abs(k - 1) < 1e-6) {
      Object.assign(content.style, { transform: "", width: "", height: "" });
      return;
    }
    Object.assign(content.style, {
      width: r.width + "px",
      height: r.height + "px",
      transform: `scale(${k})`,
      transformOrigin: "0 0",
    });
    if (unit) el.dataset.matrix = JSON.stringify(unit.transform.map((x) => x * scale));
  }, [scale, rotation]);
  useEffect(() => setBase(dimensions), [dimensions, rotation]);
  // Pages start with the first page's size; when this one turns out different and sits
  // above the view, shift the scroll by the difference so the text being read stays put.
  const height = base[1] * scale,
    lastHeight = useRef(height),
    lastScale = useRef(manualScale);
  useLayoutEffect(() => {
    const before = lastHeight.current,
      sameScale = lastScale.current === manualScale;
    lastHeight.current = height;
    lastScale.current = manualScale;
    const s = surface.current,
      el = host.current;
    if (!s || !el || !sameScale || before === height) return;
    if (el.offsetTop + before <= s.scrollTop) s.scrollTop += height - before;
  }, [height, manualScale]);
  useEffect(() => {
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setVisible(true);
        else if (
          !host.current?.contains(window.getSelection()?.anchorNode ?? null) &&
          !host.current?.contains(window.getSelection()?.focusNode ?? null)
        )
          setVisible(false);
      },
      { root: surface.current, rootMargin: "1200px 0px" },
    );
    observer.observe(host.current!);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!visible || !pdf) return;
    let cancelled = false,
      task: any,
      layer: any;
    const el = host.current!,
      content = el.querySelector<HTMLElement>(".page-content")!;
    if (!content.childElementCount) el.dataset.ready = "false";
    (async () => {
      // During a continuous zoom the stretched old rendering stands in; only redraw once it settles.
      if (rendered.current && rendered.current.scale !== scale) {
        await new Promise((r) => setTimeout(r, 140));
        if (cancelled) return;
      }
      const pg = await pdf.getPage(number);
      if (cancelled) return;
      const angle = pageRotation(pg.rotate, rotation);
      const unitView = pg.getViewport({ scale: 1, rotation: angle });
      setBase([unitView.width, unitView.height]);
      const view = pg.getViewport({ scale, rotation: angle });
      // Build off-DOM so a scale change does not expose a half-built selectable layer.
      const fragment = document.createElement("div");
      const canvas = document.createElement("canvas"),
        ratio = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(view.width * ratio);
      canvas.height = Math.floor(view.height * ratio);
      canvas.style.width = view.width + "px";
      canvas.style.height = view.height + "px";
      fragment.append(canvas);
      task = pg.render({
        canvasContext: canvas.getContext("2d")!,
        viewport: view,
        transform: [ratio, 0, 0, ratio, 0, 0],
      });
      await task.promise;
      await ensurePage(number, true);
      if (cancelled) return;
      const text = document.createElement("div");
      text.className = "textLayer";
      text.dataset.block = "p" + number;
      text.dataset.page = String(number - 1);
      text.dataset.artifact = doc.id;
      fragment.append(text);
      const block = pageBlock;
      if (block?.regions) {
        text.className = "ocr-layer";
        block.regions.forEach((region, i) => {
          const rect = project(region.rect, view.transform, pg.view),
            span = document.createElement("span");
          span.textContent = region.text;
          Object.assign(span.style, {
            ...rect,
            fontSize: Math.max(6, parseFloat(rect.height) * 0.85) + "px",
          });
          if (i) text.append(document.createTextNode("\n"));
          text.append(span);
        });
      } else if (!manual) {
        layer = new pdfjs.TextLayer({
          textContentSource: await pg.getTextContent(),
          container: text,
          viewport: view,
        });
        await layer.render();
      }
      if (cancelled) return;
      const links = document.createElement("div");
      links.className = "pdf-links";
      for (const a of await pg.getAnnotations({ intent: "display" })) {
        const comment = a.contentsObj?.str || a.contents;
        if (a.subtype !== "Link" && comment && a.rect) {
          const [x0, y0, x1, y1] = pg.view,
            r = a.rect;
          const position = project(
            [
              (r[0] - x0) / (x1 - x0),
              (y1 - r[3]) / (y1 - y0),
              (r[2] - x0) / (x1 - x0),
              (y1 - r[1]) / (y1 - y0),
            ],
            view.transform,
            pg.view,
          );
          const detail = document.createElement("details");
          detail.className = "native-note";
          Object.assign(detail.style, {
            left: position.left,
            top: position.top,
          });
          const summary = document.createElement("summary");
          summary.textContent = "";
          summary.setAttribute("aria-label", "查看 PDF 批注");
          const body = document.createElement("p");
          body.textContent = comment;
          detail.append(summary, body);
          links.append(detail);
          continue;
        }
        if (a.subtype !== "Link" || (!a.url && !a.dest)) continue;
        const link = document.createElement("a");
        link.href = a.url || "#page";
        link.title = a.url || "跳转到引用页";
        link.setAttribute("aria-label", link.title);
        const [x0, y0, x1, y1] = pg.view,
          r = a.rect;
        Object.assign(
          link.style,
          project(
            [
              (r[0] - x0) / (x1 - x0),
              (y1 - r[3]) / (y1 - y0),
              (r[2] - x0) / (x1 - x0),
              (y1 - r[1]) / (y1 - y0),
            ],
            view.transform,
            pg.view,
          ),
        );
        link.onclick = (e) => {
          e.preventDefault();
          if (!window.getSelection()?.isCollapsed) return;
          void (a.url ? window.subaudi.external(a.url) : onLink(a.dest)).catch(
            (e) => onError(String(e)),
          );
        };
        links.append(link);
      }
      fragment.append(links);
      if (cancelled) return;
      // Never swap the layer out from under a drag-selection on this page: wait for the mouse to come up.
      const current = window.getSelection(),
        previous = content.querySelector("[data-block]");
      if (previous && current && !current.isCollapsed && current.rangeCount && current.getRangeAt(0).intersectsNode(previous)) {
        await pointerReleased();
        if (cancelled) return;
      }
      const selection = window.getSelection();
      let saved: { start: number; end: number } | undefined;
      const old = content.querySelector("[data-block]");
      if (
        old &&
        selection?.rangeCount &&
        old.contains(selection.anchorNode) &&
        old.contains(selection.focusNode)
      ) {
        const range = selection.getRangeAt(0),
          before = document.createRange();
        before.selectNodeContents(old);
        before.setEnd(range.startContainer, range.startOffset);
        saved = {
          start: before.toString().length,
          end: before.toString().length + range.toString().length,
        };
      }
      el.dataset.matrix = JSON.stringify(view.transform);
      el.dataset.view = JSON.stringify(pg.view);
      el.style.setProperty("--scale-factor", String(scale));
      el.style.setProperty("--total-scale-factor", String(scale * pg.userUnit));
      el.style.setProperty("--scale-round-x", "1px");
      el.style.setProperty("--scale-round-y", "1px");
      setUnit({ transform: unitView.transform, view: pg.view, rotation });
      unregister.current?.();
      Object.assign(content.style, { transform: "", width: "", height: "" });
      content.replaceChildren(...fragment.childNodes);
      unregister.current = registerTextLayer(text);
      rendered.current = { scale, rotation, width: view.width, height: view.height };
      if (saved) {
        const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT),
          range = document.createRange();
        let n: Node | null,
          offset = 0,
          started = false;
        while ((n = walker.nextNode())) {
          const len = n.textContent?.length ?? 0;
          if (!started && saved.start <= offset + len) {
            range.setStart(n, saved.start - offset);
            started = true;
          }
          if (started && saved.end <= offset + len) {
            range.setEnd(n, saved.end - offset);
            selection?.removeAllRanges();
            selection?.addRange(range);
            break;
          }
          offset += len;
        }
      }
      el.dataset.ready = "true";
      onReady(number);
    })().catch((e) => {
      if (!cancelled) onError(String(e));
    });
    return () => {
      cancelled = true;
      task?.cancel();
      layer?.cancel();
    };
  }, [visible, pdf, number, scale, rotation, doc.id, textSig]);
  useEffect(() => {
    if (visible) return;
    unregister.current?.();
    unregister.current = null;
    rendered.current = null;
    const content = host.current?.querySelector<HTMLElement>(".page-content");
    if (content) {
      Object.assign(content.style, { transform: "", width: "", height: "" });
      content.replaceChildren();
    }
    if (host.current) host.current.dataset.ready = "false";
  }, [visible]);
  useEffect(() => () => unregister.current?.(), []);
  return (
    <div
      ref={host}
      className="pdf-page"
      data-page-number={number}
      data-scale={scale}
      data-measured={base !== dimensions}
      style={{ width: base[0] * scale, height: base[1] * scale }}
    >
      <div className="page-content" />
      {!visible && <span className="page-num">{number}</span>}
      {visible && scanned && !pageBlock?.regions && (
        <div className="scan-chip">
          这一页是图片，暂不能选取文字
          {onOcr && <button disabled={ocrBusy} onClick={onOcr}>
            {ocrBusy ? "识别中…" : "识别文字"}
          </button>}
        </div>
      )}
      {frame && (
        <div
          className="frame-box"
          style={{
            left: Math.min(frame.x0, frame.x1) * 100 + "%",
            top: Math.min(frame.y0, frame.y1) * 100 + "%",
            width: Math.abs(frame.x1 - frame.x0) * 100 + "%",
            height: Math.abs(frame.y1 - frame.y0) * 100 + "%",
          }}
        />
      )}
      {viewport && (
        <div className="highlight-layer">
          {annotations
            .filter((note) => note.anchor.region?.page === number - 1)
            .map((note) => (
              <button
                key={"region-" + note.id}
                className="region-box"
                title={note.note || "框选区域 · 点击编辑批注"}
                aria-label={"框选区域批注" + (note.note ? "：" + note.note : "")}
                onClick={() => onNote(note)}
                style={{ ...project(note.anchor.region!.rect, viewport.transform, viewport.view), ["--hl" as any]: highlightColors[note.color] }}
              />
            ))}
          {annotations
            .filter(
              (note) =>
                note.note &&
                note.anchor.segments?.some((s) => s.pageIndex === number - 1),
            )
            .map((note) => {
              const rect = note.anchor.segments!.find(
                (s) => s.pageIndex === number - 1,
              )?.rects?.[0];
              if (!rect) return null;
              const style = project(rect, viewport.transform, viewport.view);
              return (
                <button
                  key={"note-" + note.id}
                  className="note-pin"
                  aria-label={"编辑批注：" + note.note}
                  title={note.note}
                  onClick={() => onNote(note)}
                  style={{ left: style.left, top: style.top }}
                >
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><path d="M5 7h14M5 12h14M5 17h9" /></svg>
                </button>
              );
            })}
          {annotations.flatMap((note) =>
            (note.anchor.segments ?? [])
              .filter((s) => s.pageIndex === number - 1)
              .flatMap((s) =>
                (s.rects ?? []).map((r, i) => (
                  <i
                    key={note.id + ":" + i}
                    className="hl"
                    style={{
                      ...project(r, viewport.transform, viewport.view),
                      background: highlightColors[note.color],
                    }}
                  />
                )),
              ),
          )}
        </div>
      )}
    </div>
  );
}
function project(rect: number[], m: number[], v: number[]) {
  const [l, t, r, b] = rect,
    [x0, y0, x1, y1] = v;
  const points = [
    [x0 + l * (x1 - x0), y1 - t * (y1 - y0)],
    [x0 + r * (x1 - x0), y1 - b * (y1 - y0)],
  ].map(([x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]);
  return {
    left: Math.min(points[0][0], points[1][0]) + "px",
    top: Math.min(points[0][1], points[1][1]) + "px",
    width: Math.abs(points[1][0] - points[0][0]) + "px",
    height: Math.abs(points[1][1] - points[0][1]) + "px",
  };
}
