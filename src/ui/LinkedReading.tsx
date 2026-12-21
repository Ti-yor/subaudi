import { useEffect, useMemo, useRef, useState } from "react";
import type { Doc, State } from "../contracts";
import { defaultSources, earlier, lookup, rankLinks, type LinkHit, type Passage, type ReadingPoint } from "../core/linkedReading";
import { Icon } from "./icons";
import { mod } from "./kit";

export type LinkedSelection = { quote: string; point: ReadingPoint };
type Jump = (doc: string, block: string, page?: number) => void;
const label = (locator: string) => locator.replace(/^OOXML block (\d+)$/, "第 $1 段");

export function LinkedReading({ doc, state, seed, close, jump }: {
  doc: Doc; state: State; seed: LinkedSelection; close: () => void; jump: Jump;
}) {
  const [sources, setSources] = useState(() => defaultSources(doc.id, state.docs, state.collections));
  const [input, setInput] = useState(seed.quote);
  const [search, setSearch] = useState(seed);
  const picker = useRef<HTMLDetailsElement>(null);
  const others = useMemo(() => state.docs.filter(d => d.id !== doc.id), [state.docs, doc.id]);
  const chosen = useMemo(() => others.filter(d => sources.has(d.id)), [others, sources]);
  const { point } = search;
  const block = doc.blocks.find(b => b.id === point.block);
  const location = point.page !== undefined ? "第 " + (point.page + 1) + " 页" : label(block?.locator ?? "");
  useEffect(() => {
    if (search === seed) return;
    setInput(seed.quote);
    setSearch(seed);
    if (picker.current) picker.current.open = false;
  }, [seed]);

  return (
    <aside className="margin linked-panel" aria-label="联动阅读">
      <div className="margin-head">
        <Icon name="book" /><strong>联动阅读</strong>
        <span>本地检索</span>
        <button className="icon-btn" title="关闭联动阅读" onClick={close}><Icon name="close" /></button>
      </div>
      <form onSubmit={e => {
        e.preventDefault();
        if (picker.current) picker.current.open = false;
        setSearch({ ...seed, quote: input.trim() });
      }}>
        <input aria-label="查出处" autoFocus={!seed.quote} placeholder="划选正文，或输入关键词"
          value={input} onChange={e => setInput(e.target.value)} />
        <button type="submit" className="btn primary" disabled={!input.trim()}>查出处</button>
      </form>
      <details className="linked-sources" ref={picker}>
        <summary>对照资料 · 已选 {chosen.length} 份</summary>
        <div>
          {others.length === 0 && <p>用 {mod}+O 导入教材或笔记，再回到当前资料。</p>}
          {others.map(d => (
            <label key={d.id}>
              <input type="checkbox" checked={sources.has(d.id)} onChange={() => {
                const next = new Set(sources);
                if (next.has(d.id)) next.delete(d.id);
                else next.add(d.id);
                setSources(next);
              }} />
              {d.name}
            </label>
          ))}
        </div>
      </details>
      <div className="linked-body">
        {search.quote ? (
          <Results current={doc.id} location={location} search={search}
            books={chosen} jump={jump} />
        ) : <p>选中正文里的概念，试试同时查找前文和教材。点开结果，就能留在当前页读上下文。</p>}
      </div>
      <footer>仅检索已提取的文字。扫描页需先识别，PDF 索引完成后可重新查找。</footer>
    </aside>
  );
}

type Matches = { prior: LinkHit[]; related: LinkHit[]; failed: string[] };
type Book = Pick<Doc, "id" | "name">;

function Results({ current, location, search, books, jump }: {
  current: string; location: string; search: LinkedSelection; books: Book[]; jump: Jump;
}) {
  const [matches, setMatches] = useState<Matches | null>(null);
  const [preview, setPreview] = useState<LinkHit | null>(null);
  const top = useRef<HTMLDivElement>(null);
  // Read one book at a time and discard late responses after a new selection.
  useEffect(() => {
    let live = true;
    setMatches(null);
    setPreview(null);
    if (top.current?.parentElement) top.current.parentElement.scrollTop = 0;
    const run = async () => {
      const result: Matches = { prior: [], related: [], failed: [] };
      for (const book of [{ id: current, name: "当前资料" }, ...books]) {
        try {
          const blocks = await window.subaudi.linkedBlocks(book.id);
          if (!live) return;
          if (book.id === current) result.prior = lookup(book, earlier(blocks, search.point), search.quote);
          else result.related.push(...lookup(book, blocks, search.quote));
        } catch {
          if (!live) return;
          result.failed.push(book.name);
        }
      }
      result.related.sort(rankLinks);
      if (live) setMatches(result);
    };
    void run();
    return () => { live = false; };
  }, [current, books, search]);

  if (preview) return <Preview hit={preview} limit={preview.doc === current ? search.point : undefined}
    back={() => setPreview(null)} jump={jump} />;
  return (
    <div ref={top} aria-live="polite">
      {!matches ? <p>正在查找原文…</p> : <>
        {matches.failed.length > 0 && <p role="alert">无法读取 {matches.failed.join("、")}，请重新查找。</p>}
        <HitList title="前面怎么讲的" hint={location ? location + " 之前" : "仅查前文"}
          hits={matches.prior} open={setPreview} empty="前文里没有找到，试试更短的关键词。" />
        <HitList title="教材与笔记" hint={books.length + " 份资料"} hits={matches.related} open={setPreview}
          empty={books.length ? "所选资料里没有找到，试试换一个词。" : "展开上方「对照资料」，勾选已导入的教材或笔记。"} />
      </>}
    </div>
  );
}

function HitList({ title, hint, hits, open, empty }: {
  title: string; hint: string; hits: LinkHit[]; open: (hit: LinkHit) => void; empty: string;
}) {
  const [count, setCount] = useState(3);
  return <section>
    <h3>{title}<small>{hint}</small></h3>
    {!hits.length && <p>{empty}</p>}
    {hits.slice(0, count).map(h => (
      <button className="linked-hit" key={h.doc + "/" + h.block} onClick={() => open(h)} title="在侧栏阅读上下文">
        <span><b>{h.name} · {label(h.locator)}</b><small>{h.exact ? "原词" : "部分匹配"}</small></span>
        {h.start > h.before.length && "…"}{h.before}<mark>{h.match}</mark>{h.after}
      </button>
    ))}
    {hits.length > count && <button className="btn ghost" onClick={() => setCount(count + 5)}>更多结果</button>}
  </section>;
}

// Read only the opened source again, keeping large books out of the results state.
function Preview({ hit, limit, back, jump }: { hit: LinkHit; limit?: ReadingPoint; back: () => void; jump: Jump }) {
  const [blocks, setBlocks] = useState<Passage[]>([]);
  const [index, setIndex] = useState(0);
  const [failed, setFailed] = useState(false);
  const text = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    window.subaudi.linkedBlocks(hit.doc).then(all => {
      if (!live) return;
      const list = limit ? earlier(all, limit) : all;
      const at = list.findIndex(b => b.id === hit.block);
      if (at < 0 || !list[at].text.startsWith(hit.match, hit.start)) return setFailed(true);
      setIndex(at);
      setBlocks(list);
    }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [hit, limit]);
  const block = blocks[index];
  useEffect(() => {
    if (!text.current) return;
    text.current.scrollTop = 0;
    text.current.querySelector("mark")?.scrollIntoView({ block: "center" });
  }, [block]);
  return <div className="linked-preview">
    <button className="btn ghost" onClick={back}>← 返回结果</button>
    <h3>{hit.name}</h3>
    {!block ? <p>{failed ? "原文已变化或无法读取，请重新查找。" : "正在读取…"}</p> : <>
      <small>{label(block.locator)}</small>
      <div ref={text} className="linked-text">
        {block.id === hit.block ? <>{block.text.slice(0, hit.start)}<mark>{hit.match}</mark>{block.text.slice(hit.start + hit.match.length)}</> : block.text}
      </div>
      <div className="linked-nav">
        <button className="btn" disabled={!index} onClick={() => setIndex(index - 1)}>上一段</button>
        <button className="btn ghost" onClick={() => setIndex(blocks.findIndex(b => b.id === hit.block))}>回到匹配处</button>
        <button className="btn" disabled={index + 1 === blocks.length} onClick={() => setIndex(index + 1)}>下一段</button>
      </div>
      <button className="btn primary" onClick={() => jump(hit.doc, block.id, block.page)}>定位原文</button>
      {!limit && <p>打开资料后可用 {mod}+Tab 切回。</p>}
    </>}
  </div>;
}
