import React, { useMemo, useState } from "react";
import type { CollectionType, DocMeta, NotesExportOptions } from "../contracts";
import { Scrim } from "./kit";

/** Collections in tree order with their depth. */
export function collectionTree(all: CollectionType[]) {
  const out: { c: CollectionType; depth: number }[] = [];
  const ids = new Set(all.map((c) => c.id));
  const walk = (parent: string | null, depth: number) => {
    for (const c of all.filter((x) => (x.parent && ids.has(x.parent) ? x.parent : null) === parent)) {
      if (out.some((o) => o.c.id === c.id)) continue; // guards against a damaged parent loop
      out.push({ c, depth });
      if (depth < 8) walk(c.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}
/** "高等数学 / 第一章" */
export function collectionPath(id: string, all: CollectionType[]) {
  const names: string[] = [];
  let c = all.find((x) => x.id === id);
  for (let i = 0; c && i < 10; i++) {
    names.unshift(c.name);
    c = c.parent ? all.find((x) => x.id === c!.parent) : undefined;
  }
  return names.join(" / ");
}

export function NameDialog({
  title,
  label,
  initial = "",
  confirm,
  close,
  submit,
}: {
  title: string;
  label: string;
  initial?: string;
  confirm: string;
  close: () => void;
  submit: (name: string) => void;
}) {
  const [value, setValue] = useState(initial);
  const ok = value.trim().length > 0 && value.trim().length <= 80;
  return (
    <Scrim onClose={close} label={title}>
      <form
        className="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          if (ok) submit(value.trim());
        }}
      >
        <h2>{title}</h2>
        <label className="field">
          <span>{label}</span>
          <input autoFocus maxLength={80} value={value} onChange={(e) => setValue(e.target.value)} />
        </label>
        <div className="actions">
          <button type="button" className="btn" onClick={close}>
            取消
          </button>
          <button type="submit" className="btn primary" disabled={!ok}>
            {confirm}
          </button>
        </div>
      </form>
    </Scrim>
  );
}

export function ShelfDialog({
  doc,
  collections,
  allTags,
  close,
  save,
  create,
}: {
  doc: DocMeta;
  collections: CollectionType[];
  allTags: string[];
  close: () => void;
  save: (collections: string[], tags: string[]) => void;
  create: (name: string) => Promise<string | undefined>;
}) {
  const [chosen, setChosen] = useState<string[]>(doc.collections);
  const [tags, setTags] = useState<string[]>(doc.tags);
  const [tagInput, setTagInput] = useState("");
  const [newName, setNewName] = useState("");
  const tree = useMemo(() => collectionTree(collections), [collections]);
  const addTag = (raw: string) => {
    const parts = raw
      .split(/[,，、\s]+/)
      .map((t) => t.replace(/^#+/, "").trim())
      .filter(Boolean);
    if (parts.length) setTags((v) => [...new Set([...v, ...parts])].slice(0, 30));
    setTagInput("");
  };
  const suggestions = allTags.filter((t) => !tags.includes(t)).slice(0, 12);
  return (
    <Scrim onClose={close} label="分组与标签">
      <div className="dialog shelf-dialog">
        <h2>分组与标签</h2>
        <p className="hint">《{doc.name.replace(/\.[^.]+$/, "")}》可以同时放在几个分组里。参考资料放进某门课后，只在解释这门课的资料时使用。</p>
        <div className="field">
          <span>分组</span>
          <div className="shelf-tree">
            {tree.map(({ c, depth }) => (
              <label key={c.id} className="check" style={{ paddingLeft: depth * 18 }}>
                <input
                  type="checkbox"
                  checked={chosen.includes(c.id)}
                  onChange={(e) => setChosen((v) => (e.target.checked ? [...v, c.id] : v.filter((x) => x !== c.id)))}
                />
                <span>{c.name}</span>
              </label>
            ))}
            {!tree.length && <p className="empty-side">还没有分组。在下面输入名字新建一个，例如“高等数学”或“大二上”。</p>}
          </div>
          <div className="key-row">
            <input
              className="input"
              placeholder="新建分组…"
              maxLength={80}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={async (e) => {
                if (e.key !== "Enter" || !newName.trim()) return;
                e.preventDefault();
                const id = await create(newName.trim());
                if (id) {
                  setChosen((v) => [...v, id]);
                  setNewName("");
                }
              }}
            />
            <button
              className="btn"
              disabled={!newName.trim()}
              onClick={async () => {
                const id = await create(newName.trim());
                if (id) {
                  setChosen((v) => [...v, id]);
                  setNewName("");
                }
              }}
            >
              新建
            </button>
          </div>
        </div>
        <div className="field">
          <span>标签</span>
          <div className="tag-box">
            {tags.map((t) => (
              <span key={t} className="tag-chip">
                #{t}
                <button aria-label={"移除标签 " + t} onClick={() => setTags((v) => v.filter((x) => x !== t))}>
                  ×
                </button>
              </span>
            ))}
            <input
              placeholder={tags.length ? "" : "输入后按回车，例如 期中、待复习"}
              value={tagInput}
              onChange={(e) => {
                const v = e.target.value;
                if (/[,，、]$/.test(v)) addTag(v);
                else setTagInput(v);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addTag(tagInput);
                } else if (e.key === "Backspace" && !tagInput && tags.length) setTags((v) => v.slice(0, -1));
              }}
              onBlur={() => tagInput.trim() && addTag(tagInput)}
            />
          </div>
          {suggestions.length > 0 && (
            <div className="tag-suggest">
              {suggestions.map((t) => (
                <button key={t} onClick={() => setTags((v) => [...v, t])}>
                  #{t}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="actions">
          <button className="btn" onClick={close}>
            取消
          </button>
          <button
            className="btn primary"
            onClick={() => save(chosen, tagInput.trim() ? [...tags, ...tagInput.split(/[,，、\s]+/).filter(Boolean)] : tags)}
          >
            保存
          </button>
        </div>
      </div>
    </Scrim>
  );
}

export function ExportNotesDialog({
  title,
  count,
  close,
  run,
}: {
  title: string;
  /** Number of documents; more than one exports into a folder. */
  count: number;
  close: () => void;
  run: (o: NotesExportOptions) => void;
}) {
  const [o, setO] = useState<NotesExportOptions>(() => {
    try {
      return { annotations: true, explanations: true, detail: "full", ...JSON.parse(localStorage.getItem("export-notes") || "{}") };
    } catch {
      return { annotations: true, explanations: true, detail: "full" };
    }
  });
  const go = () => {
    localStorage.setItem("export-notes", JSON.stringify(o));
    run(o);
  };
  return (
    <Scrim onClose={close} label="导出笔记">
      <div className="dialog">
        <h2>导出笔记（Markdown）</h2>
        <p className="hint">
          {title}
          {count > 1 ? `：每份资料一个 .md 文件，写入你选择的文件夹（可以直接选 Obsidian 仓库里的文件夹）。没有笔记的资料会跳过。` : "：保存为一个 .md 文件。"}
          同名文件不会被覆盖。
        </p>
        <label className="check">
          <input type="checkbox" checked={o.annotations} onChange={(e) => setO({ ...o, annotations: e.target.checked })} />
          <span>
            高亮与批注
            <small>原文引文、你的批注、颜色和日期；框选的图表会一并导出截图。</small>
          </span>
        </label>
        <label className="check">
          <input type="checkbox" checked={o.explanations} onChange={(e) => setO({ ...o, explanations: e.target.checked })} />
          <span>
            AI 解释
            <small>追问排在它所属的解释下面。</small>
          </span>
        </label>
        <div className="field">
          <span>解释的详细程度</span>
          <div className="segmented">
            <button aria-pressed={o.detail === "brief"} disabled={!o.explanations} onClick={() => setO({ ...o, detail: "brief" })}>
              标题与要点
            </button>
            <button aria-pressed={o.detail === "full"} disabled={!o.explanations} onClick={() => setO({ ...o, detail: "full" })}>
              全文与依据
            </button>
          </div>
        </div>
        <div className="actions">
          <button className="btn" onClick={close}>
            取消
          </button>
          <button className="btn primary" disabled={!o.annotations && !o.explanations} onClick={go}>
            {count > 1 ? "选择文件夹…" : "保存…"}
          </button>
        </div>
      </div>
    </Scrim>
  );
}

/** Opens a stored snapshot of a framed region. */
export function RegionImage({ id, alt }: { id: string; alt: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [lost, setLost] = useState(false);
  React.useEffect(() => {
    let live = true;
    setSrc(null);
    setLost(false);
    window.subaudi.regionImage(id).then(
      (s) => live && setSrc(s),
      () => live && setLost(true),
    );
    return () => {
      live = false;
    };
  }, [id]);
  if (lost) return <p className="hint">（框选区域的截图已不在本机，可能来自备份恢复）</p>;
  return src ? <img className="region-shot" src={src} alt={alt} /> : <div className="region-shot loading" />;
}
