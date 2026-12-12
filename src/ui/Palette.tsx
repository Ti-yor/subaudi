import React, { useEffect, useMemo, useRef, useState } from "react";
import type { AnnotationType, HitKind, SearchHit } from "../contracts";
import { Icon, type IconName } from "./icons";
import { Scrim } from "./kit";
import { highlightColors } from "./PdfPage";

export type Command = { id: string; label: string; icon: IconName; keys?: string; run: () => void };
type Color = AnnotationType["color"];
const KINDS: [HitKind | "all", string][] = [
  ["all", "全部"],
  ["text", "原文"],
  ["note", "批注"],
  ["explanation", "解释"],
];
const GROUP: Record<HitKind, { label: string; icon: IconName }> = {
  text: { label: "原文", icon: "text" },
  note: { label: "批注", icon: "pen" },
  explanation: { label: "解释", icon: "spark" },
};
const COLORS: [Color, string][] = [
  ["yellow", "黄"],
  ["green", "绿"],
  ["blue", "蓝"],
  ["pink", "粉"],
];

export function Palette({
  close,
  commands,
  docId,
  docName,
  shelf,
  onHit,
  initial = "",
  initialKind = "all",
}: {
  close: () => void;
  commands: Command[];
  docId?: string;
  docName?: string;
  /** The library filter in effect (a collection or a tag): offered as a third search scope. */
  shelf?: { label: string; docs: string[] };
  onHit: (hit: SearchHit, query: string) => void;
  initial?: string;
  initialKind?: HitKind | "all";
}) {
  const [q, setQ] = useState(initial);
  const [scope, setScope] = useState<"doc" | "shelf" | "all">(docId ? "doc" : "all");
  const [kind, setKind] = useState<HitKind | "all">(initialKind);
  const [colors, setColors] = useState<Color[]>([]);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const query = q.trim();
  // Without a query, a kind or colour filter lists notes (e.g. every green highlight in this book).
  const browsing = !query && (kind === "note" || kind === "explanation" || colors.length > 0);
  const scopes: ("doc" | "shelf" | "all")[] = [...(docId ? ["doc" as const] : []), ...(shelf ? ["shelf" as const] : []), "all"];
  useEffect(() => {
    setFailed(false);
    setHits([]);
    if (!query && !browsing) {
      setLoading(false);
      return;
    }
    setLoading(true);
    let live = true;
    const t = setTimeout(() => {
      window.subaudi
        .find(query, {
          docs: scope === "doc" && docId ? [docId] : scope === "shelf" && shelf ? shelf.docs : undefined,
          kinds: kind === "all" ? (colors.length ? ["note"] : undefined) : [kind],
          colors: colors.length ? colors : undefined,
        })
        .then(
          (h) => live && setHits(h),
          () => live && setFailed(true),
        )
        .finally(() => live && setLoading(false));
    }, 140);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q, scope, docId, kind, colors.join(), shelf?.docs.join()]);
  const cmds = useMemo(() => {
    if (browsing || kind !== "all" || colors.length) return [];
    const k = query.toLowerCase();
    return (k ? commands.filter((c) => c.label.toLowerCase().includes(k)) : commands).slice(0, k ? 4 : 12);
  }, [q, commands, browsing, kind, colors.length]);
  // Grouped in a fixed order so the keyboard order matches what is on screen.
  const grouped = useMemo(
    () => (["note", "explanation", "text"] as HitKind[]).flatMap((k) => hits.filter((h) => h.kind === k)),
    [hits],
  );
  const items: ({ kind: "cmd"; c: Command } | { kind: "hit"; h: SearchHit })[] = [
    ...cmds.map((c) => ({ kind: "cmd" as const, c })),
    ...grouped.map((h) => ({ kind: "hit" as const, h })),
  ];
  useEffect(() => setActive(0), [q, scope, hits, kind]);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [active]);
  const choose = (i: number) => {
    const it = items[i];
    if (!it) return;
    close();
    if (it.kind === "cmd") it.c.run();
    else onHit(it.h, query);
  };
  const mark = (h: SearchHit) => {
    let chars = Array.from(h.snippet),
      at = h.at;
    if (at < 0) return <>{h.snippet}</>;
    const n = Array.from(query).length;
    const lead = /^#{1,6}\s+/.exec(h.snippet)?.[0].length ?? 0;
    if (lead && at >= lead) {
      chars = chars.slice(lead);
      at -= lead;
    }
    return (
      <>
        {chars.slice(0, at).join("")}
        <mark>{chars.slice(at, at + n).join("")}</mark>
        {chars.slice(at + n).join("")}
      </>
    );
  };
  const scopeLabel = (s: "doc" | "shelf" | "all") =>
    s === "doc" ? (docName && docName.length > 16 ? docName.slice(0, 16) + "…" : docName || "当前资料") : s === "shelf" ? shelf!.label : "全部资料";
  const cycleScope = () => setScope((s) => scopes[(scopes.indexOf(s) + 1) % scopes.length]);
  const counts = (k: HitKind) => hits.filter((h) => h.kind === k).length;
  return (
    <Scrim top onClose={close} label="搜索与命令">
      <div className="palette">
        <div className="palette-input">
          <Icon name="search" size={18} />
          <input
            autoFocus
            value={q}
            placeholder={kind === "note" ? "搜索批注，留空列出全部…" : kind === "explanation" ? "搜索解释，留空列出全部…" : "搜索原文、批注和解释，或输入命令…"}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                setActive((a) => (a + (e.key === "ArrowDown" ? 1 : -1) + items.length) % Math.max(1, items.length));
              } else if (e.key === "Enter") {
                e.preventDefault();
                choose(active);
              } else if (e.key === "Tab" && scopes.length > 1) {
                e.preventDefault();
                cycleScope();
              }
            }}
          />
          {loading && <span className="spinner" />}
        </div>
        <div className="palette-filters">
          <div className="segmented" role="group" aria-label="搜索内容">
            {KINDS.map(([k, label]) => (
              <button key={k} aria-pressed={kind === k} onClick={() => setKind(k)}>
                {label}
              </button>
            ))}
          </div>
          {kind !== "text" && kind !== "explanation" && (
            <div className="color-filter" role="group" aria-label="按高亮颜色筛选">
              {COLORS.map(([c, name]) => (
                <button
                  key={c}
                  title={`只看${name}色批注`}
                  aria-label={`${name}色`}
                  aria-pressed={colors.includes(c)}
                  style={{ ["--c" as any]: highlightColors[c] }}
                  onClick={() => setColors((v) => (v.includes(c) ? v.filter((x) => x !== c) : [...v, c]))}
                />
              ))}
            </div>
          )}
          <span className="grow" />
          {scopes.length > 1 && (
            <div className="segmented" role="group" aria-label="搜索范围">
              {scopes.map((s) => (
                <button key={s} aria-pressed={scope === s} onClick={() => setScope(s)}>
                  {scopeLabel(s)}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="palette-list" ref={list} role="listbox">
          {cmds.length > 0 && <div className="palette-group">命令</div>}
          {items.map((it, i) =>
            it.kind === "cmd" ? (
              <button
                key={"c" + it.c.id}
                role="option"
                aria-selected={i === active}
                className="palette-item"
                onMouseMove={() => setActive(i)}
                onClick={() => choose(i)}
              >
                <Icon name={it.c.icon} />
                <span className="main">
                  <div>{it.c.label}</div>
                </span>
                {it.c.keys && <kbd>{it.c.keys}</kbd>}
              </button>
            ) : (
              <React.Fragment key={"h" + it.h.kind + (it.h.id ?? it.h.doc + it.h.block)}>
                {(i === cmds.length || (items[i - 1] as any)?.h?.kind !== it.h.kind) && (
                  <div className="palette-group">
                    {GROUP[it.h.kind].label} · {counts(it.h.kind)} 处
                  </div>
                )}
                <button
                  role="option"
                  aria-selected={i === active}
                  className={"palette-item hit-" + it.h.kind}
                  style={it.h.color ? { ["--hl" as any]: highlightColors[it.h.color] } : undefined}
                  onMouseMove={() => setActive(i)}
                  onClick={() => choose(i)}
                >
                  {it.h.kind === "note" ? <i className="hit-swatch" aria-hidden="true" /> : <Icon name={GROUP[it.h.kind].icon} />}
                  <span className="main">
                    {it.h.title && <div className="hit-title">{it.h.title}</div>}
                    <div className="snip">{mark(it.h)}</div>
                    <small>
                      {scope !== "doc" ? it.h.name.replace(/\.[^.]+$/, "") + "，" : ""}
                      {it.h.locator}
                    </small>
                  </span>
                </button>
              </React.Fragment>
            ),
          )}
          {(query || browsing) && !loading && !hits.length && (
            <div className="palette-empty">
              {failed ? "搜索失败，请重试。" : query ? `没有找到“${query}”。` : "这里还没有记录。"}
              {!failed && scope !== "all" ? "按 Tab 换一个范围。" : ""}
            </div>
          )}
        </div>
        <div className="palette-foot">
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> 选择
          </span>
          <span>
            <kbd>Enter</kbd> 打开
          </span>
          {scopes.length > 1 && (
            <span>
              <kbd>Tab</kbd> 切换范围
            </span>
          )}
          <span>
            <kbd>Esc</kbd> 关闭
          </span>
        </div>
      </div>
    </Scrim>
  );
}
