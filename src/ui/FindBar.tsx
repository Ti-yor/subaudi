import React, { useEffect, useMemo, useRef, useState } from "react";
import type { Doc, Block } from "../contracts";
import { findText } from "../core/findText";
import { Icon } from "./icons";

type Cursor = { id: string; start: number };
export type FindRequest = {
  doc: string;
  seed: string;
  close: () => void;
  saved?: { value: string; cursor: Cursor | null };
};

function rangeAt(el: Element, start: number, length: number) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let offset = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const end = offset + (node.nodeValue?.length ?? 0);
    if (offset <= start && start < end) range.setStart(node, start - offset);
    if (start + length <= end) {
      range.setEnd(node, start + length - offset);
      return range;
    }
    offset = end;
  }
}

export function FindBar({ request, doc, pages, status, go }: {
  request: FindRequest;
  doc: Doc;
  pages?: Map<number, Block>;
  status?: string;
  go?: (page: number) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const initial = request.saved?.value ?? request.seed;
  const [value, setValue] = useState(initial);
  const [query, setQuery] = useState(initial);
  const [cursor, setCursor] = useState<Cursor | null>(request.saved?.cursor ?? null);
  const resume = useRef(!!request.saved);
  const [rendered, setRendered] = useState<{ id: string; text: string }[]>([]);
  useEffect(() => {
    if (!pages) setRendered(Array.from(document.querySelectorAll<HTMLElement>(".reader section.block [data-block]"),
      el => ({ id: el.dataset.block!, text: el.textContent ?? "" })));
  }, [doc, pages]);
  const [unmapped, setUnmapped] = useState(false);
  useEffect(() => {
    if (!request.saved && request.seed) setValue(request.seed);
    input.current?.select();
  }, [request]);
  useEffect(() => { request.saved = { value, cursor }; }, [request, value, cursor]);
  useEffect(() => {
    if (query === value) return;
    const timer = setTimeout(() => { setQuery(value); setCursor(null); }, 90);
    return () => clearTimeout(timer);
  }, [value, query]);
  const passages = useMemo(() => {
    if (pages) {
      const merged = new Map(pages);
      for (const b of doc.blocks) if (b.page !== undefined) merged.set(b.page, b);
      return [...merged.values()].sort((a,b) => a.page! - b.page!);
    }
    return rendered;
  }, [doc, pages, status, rendered]);
  const results = useMemo(() => findText(passages, query), [passages, query]);
  const hit = query === value ? results.at(cursor ? results.indexOf(cursor.id, cursor.start) : 0) : null;
  const move = (step: number) => {
    if (!hit) return;
    setCursor(results.at(hit.index + step));
    input.current?.focus();
  };
  const page = hit?.page, id = hit?.id, start = hit?.start;
  useEffect(() => {
    setUnmapped(false);
    if (!id || start === undefined) return;
    const root = document.querySelector(".reader")!;
    const layer = () => page === undefined
      ? document.getElementById("block-" + id)?.querySelector("[data-block]")
      : root.querySelector('[data-page-number="' + (page + 1) + '"] [data-block]');
    let centered = resume.current;
    resume.current = false;
    let frame = 0;
    const paint = () => {
      const el = layer();
      if (!el) return;
      const range = rangeAt(el, start, query.length);
      if (!range || range.toString().toLowerCase() !== query.toLowerCase()) {
        setUnmapped(true);
        return;
      }
      setUnmapped(false);
      CSS.highlights.set("reader-find", new Highlight(range));
      const scroll = el.closest(".scroll");
      if (scroll && !centered) {
        const box = range.getBoundingClientRect(), outer = scroll.getBoundingClientRect();
        if (!box.height) return;
        centered = true;
        scroll.scrollTop += box.top - outer.top + (box.height - scroll.clientHeight) / 2;
        if (box.left < outer.left || box.right > outer.right)
          scroll.scrollLeft += box.left - outer.left + (box.width - scroll.clientWidth) / 2;
      }
    };
    if (!centered && page !== undefined && !layer()) go?.(page + 1);
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(paint); };
    const observer = new MutationObserver(schedule);
    observer.observe(root.querySelector(".pdf-scroll") ?? root, { childList: true, subtree: true });
    schedule();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      CSS.highlights.delete("reader-find");
    };
  }, [id, page, start, query]);
  return (
    <div className="find-bar" role="search" aria-label="当前资料查找">
      <Icon name="search" />
      <input ref={input} aria-label="查找正文" placeholder="在当前资料中查找" value={value}
        onChange={e => { resume.current = false; setValue(e.target.value); }}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing || e.key !== "Enter") return;
          e.preventDefault();
          if (query !== value) { setQuery(value); setCursor(null); }
          else move(e.shiftKey ? -1 : 1);
        }} />
      <span role="status">{query !== value ? "查找中…" : hit ? (hit.index + 1) + " / " + results.count :
        query ? (status ? "已索引部分无匹配" : "无匹配") : ""}
        {status && "  " + status}{unmapped && " · 仅定位到页"}</span>
      <button className="icon-btn" disabled={!hit} title="上一处（Shift+Enter）" onClick={() => move(-1)}><Icon name="chevronU" /></button>
      <button className="icon-btn" disabled={!hit} title="下一处（Enter）" onClick={() => move(1)}><Icon name="chevronD" /></button>
      <button className="icon-btn" title="关闭查找（Esc）" onClick={request.close}><Icon name="close" /></button>
    </div>
  );
}
