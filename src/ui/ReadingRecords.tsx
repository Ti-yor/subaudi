import React, { useMemo, useState } from "react";
import type { AnnotationType, Doc, Explanation } from "../contracts";
import { Icon } from "./icons";
import { highlightColors } from "./PdfPage";
import { menuAt, type MenuState, type MenuItem } from "./kit";

type Filter = "all" | "notes" | "exps";

export function ReadingRecords({ doc, notes, explanations, active, locate, explain, edit, remove, menu, exportNotes }: {
  doc: Doc;
  notes: AnnotationType[];
  explanations: Explanation[];
  active: string;
  locate: (id: string, page?: number) => void;
  explain: (id: string) => void;
  edit: (note: AnnotationType) => void;
  remove: (kind: "annotations" | "explanations", id: string) => void;
  menu: (m: MenuState) => void;
  exportNotes: () => void;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [order, setOrder] = useState("source");
  const rows = useMemo(() => {
    const blocks = new Map(doc.blocks.map((block, index) => [block.id, { block, index }]));
    const keyword = query.trim().toLocaleLowerCase();
    const items = [
      ...notes.map(note => ({ note, exp: null, anchor: note.anchor, created: note.created })),
      ...explanations.map(exp => ({ note: null, exp, anchor: exp.root, created: exp.created })),
    ];
    return items.flatMap(row => {
      const { note, exp, anchor } = row;
      if ((filter === "notes" && !note) || (filter === "exps" && !exp)) return [];
      const info = blocks.get(anchor.block);
      const page = anchor.region?.page ?? info?.block.page;
      const label = doc.format === "pdf" && page !== undefined ? "第 " + (page + 1) + " 页" : info?.block.locator;
      const text = note ? note.note : exp.draft.title;
      const quote = anchor.region && anchor.quote.startsWith("（第") ? "框选图片" : anchor.quote;
      if (keyword && ![label, quote, text, exp?.draft.brief, exp?.anchor.quote].some(t => t?.toLocaleLowerCase().includes(keyword))) return [];
      const position = (doc.format === "pdf" ? page : info?.index) ?? Number.MAX_SAFE_INTEGER;
      return [{ ...row, position, label, quote, text }];
    }).sort((a, b) => (order === "source" && (a.position - b.position || a.anchor.start - b.anchor.start))
      || b.created.localeCompare(a.created));
  }, [doc, notes, explanations, filter, query, order]);
  const total = notes.length + explanations.length;
  if (!total) return <p className="empty-side">这份资料还没有记录。选中正文后，可以标出重点、写批注，或请 AI 解释。以后都能在这里找到。</p>;
  return <>
    <div className="side-tabs" role="group" aria-label="记录类型">
      {([["all", "全部", total], ["notes", "高亮与批注", notes.length], ["exps", "解释", explanations.length]] as const).map(([key,label,count]) =>
        <button key={key} aria-pressed={filter === key} onClick={() => setFilter(key)}>{label}<small>{count}</small></button>)}
    </div>
    <div className="side-query">
      <Icon name="search" size={14} />
      <input type="search" value={query} onChange={e => setQuery(e.target.value)} aria-label="搜索本资料的记录" placeholder="搜原句、批注或解释标题" />
    </div>
    <div className="record-tools">
      <select aria-label="记录排序" value={order} onChange={e => setOrder(e.target.value)}>
        <option value="source">按原文顺序</option><option value="recent">最近添加</option>
      </select>
      <button className="btn ghost" title="导出本资料的全部笔记（Markdown）" onClick={exportNotes}><Icon name="download" size={13} />导出全部</button>
    </div>
    <div className="side-list" key={filter + order + query}>
      {!rows.length && <p className="empty-side">{query ? "没有匹配的记录，试试其他关键词或切换到“全部”。" : "这类记录还没有内容。"}</p>}
      {rows.map(({ note, exp, anchor, label, quote, text }) => {
        const id = note?.id ?? exp!.id;
        const kind = note ? (note.note ? "批注" : "高亮") : exp!.parent ? "追问" : "解释";
        const go = () => locate(anchor.block, anchor.region?.page);
        const actions: MenuItem[] = [
          { label: "回到原文", icon: "book", onClick: go },
          ...(note ? [{ label: "编辑批注", icon: "pen" as const, onClick: () => edit(note) }] : []),
          "sep",
          { label: "删除" + kind, icon: "trash", danger: true, onClick: () => remove(note ? "annotations" : "explanations", id) },
        ];
        return <div key={(note ? "n" : "e") + id} className="record-entry"
          onContextMenu={e => { e.preventDefault(); menu({ x: e.clientX, y: e.clientY, items: actions }); }}>
          <button className={"note-row" + (exp?.stale ? " stale" : "")}
            aria-current={!!exp && active === id} title={exp ? "对照原文查看解释" : "回到原文"}
            style={{ "--hl": note ? highlightColors[note.color] : "var(--cinnabar)" } as React.CSSProperties}
            onClick={() => { go(); if (exp) explain(id); }} onDoubleClick={() => note && edit(note)}>
            <small>{[label, kind, exp?.stale && "已标记有误"].filter(Boolean).join(" · ")}</small>
            {text && <p>{text}</p>}
            <q>{quote}</q>
          </button>
          <button className="icon-btn" title={kind + "操作"} onClick={e => menu(menuAt(e.currentTarget, actions, "right"))}><Icon name="more" size={15} /></button>
        </div>;
      })}
    </div>
  </>;
}
