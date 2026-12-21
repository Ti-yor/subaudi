import { useEffect, useMemo, useState } from "react";
import type { MistakeType, State } from "../contracts";
import { VariantPanel } from "./VariantPanel";
import { bestExercises, findExercises, questionKey, splitSolution, type Exercise } from "../core/practice";
import { confirmAction, errText, Scrim, toast } from "./kit";
import { Icon } from "./icons";
import "./mistakes.css";

type Seed = Pick<MistakeType, "source" | "question" | "generated">;
type Source = NonNullable<Seed["source"]>;
type Props = {
  seed: Seed;
  state: State;
  close: () => void;
  refresh: () => Promise<unknown>;
  configure: () => void;
  jump: (doc: string, block: string, page?: number) => void;
};

function createItem(seed: Seed): MistakeType {
  const { question, solution } = splitSolution(seed.question);
  return { question, source: seed.source, generated: seed.generated, id: crypto.randomUUID(), created: new Date().toISOString(), topic: "", note: solution, mastered: false };
}

export function MistakeBook({ seed, state, close, refresh, jump, configure }: Props) {
  const items = useMemo(() => [...state.mistakes].sort((a,b) => b.created.localeCompare(a.created)), [state.mistakes]);
  const seedKey = questionKey(splitSolution(seed.question).question);
  const existing = seedKey ? items.find(i => questionKey(i.question) === seedKey) : undefined;
  const [selected, select] = useState(existing?.id ?? items[0]?.id);
  const [draft, edit] = useState<MistakeType | null>(() =>
    !existing && (seed.question || !items.length) ? createItem(seed) : null);
  const [filter, setFilter] = useState("全部");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [practice, setPractice] = useState<(Seed & { id?: string; solution?: string }) | null>(null);
  const [answer, setAnswer] = useState("");
  const [revealed, reveal] = useState(false);
  const labels = useMemo(() => new Map(state.docs.map(d => [d.id, d.name])), [state.docs]);
  const visible = items.filter(i => (filter === "全部" || i.mastered === (filter === "已掌握")) &&
    [i.question, i.topic, i.note].some(s => s.toLowerCase().includes(query.trim().toLowerCase())));
  const current = visible.find(i => i.id === selected) ?? visible[0];
  const originalPractice = practice?.id && practice.id === current?.id;
  const original = draft && items.find(i => i.id === draft.id);
  const dirty = draft ? original ? JSON.stringify(draft) !== JSON.stringify(original)
    : !!(draft.question.trim() || draft.note.trim() || draft.topic.trim()) : false;
  const discard = async () => !busy && (!(dirty || answer.trim()) || await confirmAction({
    title: "放弃未保存的内容？", body: "临时作答和未保存的修改会丢失。", confirm: "放弃",
  }));
  const exit = async () => { if (await discard()) close(); };
  const begin = async (value: MistakeType | null, id?: string) => {
    if (!await discard()) return;
    setError("");
    edit(value);
    if (id) select(id);
  };
  const go = async (source: Source) => {
    if (!await discard()) return;
    close();
    jump(source.doc, source.block, source.page);
  };
  const save = async (item: MistakeType) => {
    if (busy) return;
    const key = questionKey(item.question);
    if (!key) return setError("请填写题干。");
    if (items.some(i => i.id !== item.id && questionKey(i.question) === key))
      return setError("这道题已在错题集里，请直接打开原记录。");
    setBusy(true);
    try {
      await window.subaudi.saveMistake(item);
      await refresh();
      setQuery("");
      setFilter("全部");
      select(item.id);
      edit(null);
      setError("");
    } catch (e) { setError(errText(e)); }
    finally { setBusy(false); }
  };
  const remove = async (item: MistakeType) => {
    if (!await confirmAction({ title: "删除这道错题？", body: "题干和订正笔记会一起移除，原资料不受影响。", confirm: "删除", danger: true })) return;
    setBusy(true);
    try {
      await window.subaudi.removeMistake(item.id);
      await refresh();
      setError("");
    } catch (e) { setError(errText(e)); }
    finally { setBusy(false); }
  };
  const sourceButton = (source?: Source) => source && (labels.has(source.doc)
    ? <button className="btn ghost mb-source" onClick={() => void go(source)} title={labels.get(source.doc)}>
        <Icon name="book" size={14} />{labels.get(source.doc)}{source.page !== undefined && " · 第 " + (source.page + 1) + " 页"} ↗
      </button> : <small>原资料已移除</small>);
  const finish = () => { setPractice(null); setAnswer(""); reveal(false); };
  const leavePractice = async () => { if (await discard()) finish(); };
  const pending = items.filter(i => !i.mastered).length;
  return (
    <Scrim label="错题集" onClose={() => void (practice ? leavePractice() : exit())}>
      <div className="mb-window">
        <header><Icon name="book" /><strong>错题集</strong>
          <span>{pending} 道待复习 · {items.length - pending} 道已掌握</span>
          <button className="icon-btn" title="关闭错题集" onClick={() => void exit()}><Icon name="close" /></button>
        </header>
        {practice ? <div className="mb-practice">
          <button className="btn ghost" onClick={() => void leavePractice()}>← 返回错题集</button>
          <h2>{originalPractice ? "重做原题" : "同类题练习"}</h2>
          {practice.generated && <small>AI 生成 · 题目和参考解答可能有误，请自行核实。</small>}
          <div className="mb-stem">{practice.question}</div>
          <textarea autoFocus value={answer} onChange={e => setAnswer(e.target.value)} aria-label="我的作答"
            placeholder="写下解题步骤或答案，也可以在纸上作答。此处内容仅本次可见。" />
          {revealed ? <>
            <h3>{practice.generated ? "AI 参考解答" : "对照后自行判断"}</h3>
            <div className="mb-stem">{practice.solution || (originalPractice && current.note) ||
              "未找到紧随题干的答案，请对照原资料或自己的解题步骤核查。"}</div>
            {sourceButton(practice.source)}
            <div className="mb-actions">
              {originalPractice ? <>
                <button className="btn" onClick={() => { finish(); void save({ ...current, mastered: false }); }}>还需复习</button>
                <button className="btn primary" onClick={() => { finish(); void save({ ...current, mastered: true }); }}>已掌握</button>
              </> : <>
                <button className="btn" onClick={finish}>完成练习</button>
                <button className="btn primary" onClick={() => {
                  const found = items.find(i => questionKey(i.question) === questionKey(practice.question));
                  finish();
                  if (found) { setQuery(""); setFilter("全部"); select(found.id); toast("已打开这道错题"); }
                  else edit({ ...createItem(practice), note: practice.solution ?? "" });
                }}>也记为错题</button>
              </>}
            </div>
          </> : <button className="btn primary" onClick={() => reveal(true)}>完成作答，开始核对</button>}
        </div> : <div className="mb-columns">
          <aside>
            <button className="btn primary" disabled={busy} onClick={() => void begin(createItem({ question: "" }))}>
              <Icon name="plus" size={15} />手动录入
            </button>
            <input type="search" aria-label="搜索错题" placeholder="搜题干、考点或错因" value={query} disabled={!!draft || busy}
              onChange={e => setQuery(e.target.value)} />
            <div className="mb-tabs">{["全部", "待复习", "已掌握"].map(f =>
              <button key={f} disabled={!!draft || busy} aria-pressed={filter === f} onClick={() => setFilter(f)}>{f}</button>)}</div>
            <div className="mb-list">
              {!visible.length && <p>{items.length ? "没有符合条件的错题。" : "在正文选中题干，点「记错题」，也可以直接粘贴题目。"}</p>}
              {visible.map(i => <button key={i.id} disabled={busy} aria-current={!draft && i === current}
                onClick={() => void begin(null, i.id)}>
                <small>{i.mastered ? "✓ 已掌握" : "待复习"}{i.generated && " · AI 生成"}{i.topic && " · " + i.topic}</small><span>{i.question}</span>
              </button>)}
            </div>
          </aside>
          <div className="mb-content" key={draft?.id ?? current?.id}>
            {error && <p role="alert">{error}</p>}
            {draft ? <>
              <h2>{original ? "编辑错题" : "记录错题"}</h2>
              {draft.generated && <small>AI 生成 · 保存前请核对题目与答案。</small>}
              {original?.variant && <p>修改题干或考点后，原来的 AI 练习会清除。</p>}
              <label>题干<textarea autoFocus={!draft.question} aria-label="题干" value={draft.question} maxLength={6000}
                placeholder="粘贴题目，尽量保留已知条件和所求内容。" onChange={e => edit({ ...draft, question: e.target.value })}
                onPaste={e => {
                  if (draft.question || draft.note) return;
                  const { question, solution } = splitSolution(e.clipboardData.getData("text/plain"));
                  if (!solution || question.length > 6000 || solution.length > 10000) return;
                  e.preventDefault();
                  edit({ ...draft, question, note: solution });
                }} /></label>
              {draft.source && <small>来自 {labels.get(draft.source.doc) ?? "已移除的资料"}</small>}
              <label>考点（可选）<input maxLength={80} placeholder="例如 分部积分、链表。用于优先匹配同类题。" value={draft.topic}
                onChange={e => edit({ ...draft, topic: e.target.value })} /></label>
              <label>错因与订正（可选）<textarea autoFocus={!!draft.question} maxLength={10000} value={draft.note}
                placeholder="错在哪一步？正确的解法是什么？重做时会先隐藏这段内容。"
                onChange={e => edit({ ...draft, note: e.target.value })} /></label>
              <p>错题独立保存在本机，随阅读备份导出。移除原资料后仍保留题干和订正。</p>
              <div className="mb-actions">
                <button className="btn" onClick={() => void begin(null)}>取消</button>
                <button className="btn primary" disabled={busy || !draft.question.trim()} onClick={() => void save(draft)}>保存并找同类题</button>
              </div>
            </> : current ? <>
              <div className="mb-row"><strong>{current.mastered ? "✓ 已掌握" : "待复习"}{current.generated && " · AI 生成"}</strong>
                <button className="btn ghost" disabled={busy} onClick={() => edit(current)}>编辑</button>
                <button className="btn ghost" disabled={busy} onClick={() => void remove(current)}>删除</button>
              </div>
              <div className="mb-stem">{current.question}</div>
              {sourceButton(current.source)}
              {current.topic && <p>考点 · {current.topic}</p>}
              {current.note && <details><summary>查看错因与订正</summary><div className="mb-stem">{current.note}</div></details>}
              <div className="mb-actions">
                <button className="btn" disabled={busy} onClick={() => void save({ ...current, mastered: !current.mastered })}>
                  {current.mastered ? "设为待复习" : "标为已掌握"}
                </button>
                <button className="btn primary" disabled={busy} onClick={() => setPractice(current)}>重做原题</button>
              </div>
              <Recommendations item={current} docs={state.docs} labels={labels} go={go} practice={setPractice}>
                <VariantPanel item={current} state={state} refresh={refresh} configure={configure} practice={setPractice} />
              </Recommendations>
            </> : <p>可以切换筛选条件，或点「手动录入」新增一道错题。</p>}
          </div>
        </div>}
      </div>
    </Scrim>
  );
}

function Recommendations({ item, docs, labels, go, practice, children }: {
  children: React.ReactNode;
  item: MistakeType; docs: State["docs"]; labels: Map<string, string>;
  go: (source: Source) => void; practice: (value: Seed) => void;
}) {
  const [hits, setHits] = useState<Exercise[]>([]);
  const [status, setStatus] = useState("");
  const [searching, setSearching] = useState(true);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let live = true;
    setSearching(true);
    setHits([]);
    setStatus("");
    void (async () => {
      let best: Exercise[] = [], failed = 0;
      for (const doc of docs) {
        try {
          const blocks = await window.subaudi.practiceBlocks(doc.id);
          if (!live) return;
          best = bestExercises([...best, ...findExercises(doc.id, blocks, item)]);
        } catch {
          if (!live) return;
          failed++;
        }
      }
      if (!live) return;
      setHits(best);
      setStatus(failed ? failed + " 份资料读取失败，请重试。" : "");
      setSearching(false);
    })();
    return () => { live = false; };
  }, [docs, item, retry]);
  return <section className="mb-recs">
    <div className="mb-row"><h2>同类题推荐</h2><button className="btn ghost" disabled={searching} onClick={() => setRetry(retry + 1)}>重新查找</button></div>
    <p>本地检索 {docs.length} 份资料 · 按题干、考点与结构匹配，解法可能不同。</p>
    {status && <p role="alert">{status}</p>}
    {searching ? <p>正在找练习题…</p> : !hits.length && <p>本地暂未找到同类题。可让 AI 出题，也可补充考点或导入更多练习。</p>}
    {children}
    {hits.map(h => <article key={questionKey(h.question)}>
          <small>{h.reasons.join(" · ")}</small>
          <div className="mb-stem">{h.question}</div>
          <div className="mb-row">
            <button className="btn ghost mb-source" title="定位原文" onClick={() => go(h.source)}>
              {labels.get(h.source.doc)} · {h.locator.replace(/^OOXML block (\d+)$/, "第 $1 段")} ↗
            </button>
            <button className="btn" onClick={() => practice(h)}>练这题</button>
          </div>
        </article>)}
  </section>;
}
