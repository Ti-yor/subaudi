import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { pageRotation } from "../pdfView";

function Preview({ pdf, number, rotation }: { pdf: PDFDocumentProxy; number: number; rotation: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let stopped = false;
    let task: { cancel(): void } | undefined;
    const target = canvas.current!;
    void pdf.getPage(number).then(async pg => {
      if (stopped) return;
      const angle = pageRotation(pg.rotate, rotation);
      const unit = pg.getViewport({ scale: 1, rotation: angle });
      const scale = Math.min(156 / unit.width, 168 / unit.height);
      const viewport = pg.getViewport({ scale: scale * 1.5, rotation: angle });
      target.width = Math.ceil(viewport.width);
      target.height = Math.ceil(viewport.height);
      target.style.width = viewport.width / 1.5 + "px";
      const render = pg.render({ canvas: target, viewport });
      task = render;
      await render.promise;
    }).catch(() => { if (!stopped) setError(true); });
    return () => {
      stopped = true;
      task?.cancel();
      target.width = target.height = 0;
    };
  }, [pdf, number, rotation]);
  return error ? <span>预览不可用</span> : <canvas aria-hidden="true" ref={canvas} />;
}

export function Thumbnails({ pdf, current, rotation, jump }: {
  pdf: PDFDocumentProxy; current: number; rotation: number; jump: (page: number) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(new Set<number>());
  useLayoutEffect(() => {
    const list = root.current!;
    const selected = list.querySelector<HTMLElement>('[aria-current="page"]');
    if (selected) list.scrollTop = selected.offsetTop - (list.clientHeight - selected.offsetHeight) / 2;
  }, [current]);
  useEffect(() => {
    const list = root.current!;
    const observer = new IntersectionObserver(entries => {
      setNear(previous => {
        const next = new Set(previous);
        for (const entry of entries) {
          const n = Number((entry.target as HTMLElement).dataset.thumb);
          if (entry.isIntersecting) next.add(n);
          else next.delete(n);
        }
        return next;
      });
    }, { root: list, rootMargin: "210px 0px" });
    list.querySelectorAll("button").forEach(el => observer.observe(el));
    return () => observer.disconnect();
  }, [pdf]);
  return <div className="thumbnail-list" ref={root}>
    {Array.from({ length: pdf.numPages }, (_, i) => i + 1).map(n => (
      <button key={n} data-thumb={n} aria-current={current === n ? "page" : undefined} onClick={() => jump(n)}>
        <span className="preview-box">{near.has(n) && <Preview pdf={pdf} number={n} rotation={rotation} />}</span>
        第 {n} 页
      </button>
    ))}
  </div>;
}
