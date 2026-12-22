import { useEffect, useRef, useState } from "react";
import type { MistakeType, PracticeLevelType, State } from "../contracts";
import { confirmAction, errText } from "./kit";
import { Icon } from "./icons";

type Props = {
  item: MistakeType;
  state: State;
  refresh: () => Promise<unknown>;
  configure: () => void;
  practice: (exercise: { generated: true; question: string; solution: string }) => void;
};

export function VariantPanel({ item, state, refresh, configure, practice }: Props) {
  const { variant } = item;
  const [level, setLevel] = useState<PracticeLevelType>(variant?.level ?? "同等难度");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<string | null>(null);
  const source = state.docs.find(d => d.id === item.source?.doc);
  const blocked = item.source && !source ? "原资料已移除，无法确认 AI 使用权限。" :
    source && !source.cloud ? "原资料设为仅本地，不能发送给 AI。" : "";
  const ready = state.hasKey && state.settings.cloud;

  useEffect(() => () => {
    const token = request.current;
    request.current = null;
    if (token) void window.subaudi.cancelPractice(token).catch(() => {});
  }, []);

  const generate = async () => {
    if (request.current || blocked || !ready) return;
    const provider = new URL(state.settings.baseUrl).host;
    const confirmed = await confirmAction({
      title: "生成一道同类题？",
      body: `将本题题干、考点和难度发送至 ${provider}（${state.settings.model}），不附带错因笔记、作答或其他资料。调用可能产生费用。${variant ? "成功后将替换上一次的 AI 练习。" : ""}`,
      confirm: "确认生成",
    });
    if (!confirmed || request.current) return;
    const token = crypto.randomUUID();
    request.current = token;
    setBusy(true);
    setError("");
    try {
      await window.subaudi.generatePractice(item.id, level, token);
    } catch (e) {
      setError(errText(e));
    } finally {
      request.current = null;
      // The provider can bill for a failed or cancelled response too.
      try { await refresh(); } catch { setError("无法刷新记录，请重新打开错题集。"); }
      setBusy(false);
    }
  };

  return <div className="mb-ai">
    <div className="mb-row">
      <strong><Icon name="spark" size={15} /> AI 变式练习</strong>
      {busy ? <button className="btn" onClick={() => {
        if (request.current) void window.subaudi.cancelPractice(request.current).catch(e => setError(errText(e)));
      }}>停止生成</button> : blocked ? null : ready ? <>
        <select aria-label="练习难度" value={level} onChange={e => setLevel(e.target.value as PracticeLevelType)}>
          <option>基础巩固</option><option>同等难度</option><option>进阶挑战</option>
        </select>
        <button className="btn primary" onClick={() => void generate()}>{variant ? "换一道" : "生成一道同类题"}</button>
      </> : <button className="btn" onClick={configure}>设置 AI 服务</button>}
    </div>
    <p role="status">{busy ? "正在生成题目与参考解答…" : blocked ||
      (!ready ? "配置并启用 AI 服务后，可根据原题生成新练习。" : "只在确认后发送题干、考点与难度。每道错题保留最近一次生成的练习。")}</p>
    {error && <p role="alert">{error}</p>}
    {variant && <div className="mb-variant">
      <small>AI 生成 · {variant.level} · 请自行核实</small>
      <div className="mb-stem">{variant.question}</div>
      <button className="btn" disabled={busy} onClick={() => practice({
        generated: true, question: variant.question, solution: variant.answer + "\n\n解析\n" + variant.explanation,
      })}>练这道 AI 题</button>
    </div>}
  </div>;
}
