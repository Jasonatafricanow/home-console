"use client";

import { useEffect, useState } from "react";
import type { UsageReport, UsageRow } from "@/lib/usage-stats";
import { ApiKeys } from "./ApiKeys";
import { GatewayUsage } from "./GatewayUsage";
import { GeminiKeys } from "./GeminiKeys";
import { readJson } from "./ui";

type Loaded = { report: UsageReport; balance: string | null } | { error: string };

const tok = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));
const usd = (v: number) => "$" + (v >= 1 ? v.toFixed(2) : v.toFixed(3));

/** 管理 › Key 与用量: every key and what it spent in one place. The model gateway (shared keys, every consumer)
 * first; then the agent's own keys and session records. */
export function UsagePanel({ agentId, agentName = "Primary Agent" }: { agentId?: string; agentName?: string } = {}) {
  const [keysChanged, setKeysChanged] = useState(0); // remounts the Gemini picker after a key is added or removed
  return (
    <main className="space-y-6 px-4 pb-16 pt-3">
      <GatewayUsage />
      <section className="space-y-4">
        <h2 className="text-lg font-semibold">{agentName}自己的 Key</h2>
        <ApiKeys agentId={agentId} agentName={agentName} onChanged={() => setKeysChanged((n) => n + 1)} />
        <GeminiKeys key={`${agentId ?? ""}:${keysChanged}`} agentId={agentId} agentName={agentName} />
      </section>
      <AgentUsage agentId={agentId} agentName={agentName} />
    </main>
  );
}

/** What the agent's replies cost, by day and by model, from session records. */
function AgentUsage({ agentId, agentName }: { agentId?: string; agentName: string }) {
  const [data, setData] = useState<Loaded | undefined>(undefined);
  useEffect(() => {
    const q = agentId ? `?agent=${encodeURIComponent(agentId)}` : "";
    fetch(`/api/manage/usage${q}`, { cache: "no-store" })
      .then(async (res) => {
        const body = await readJson(res) as { report: UsageReport; balance: string | null; error?: string };
        if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
        return body;
      })
      .then(setData).catch((error: Error) => setData({ error: error.message }));
  }, [agentId]);
  if (data === undefined) return <p className="mg-mute">加载中…</p>;
  if ("error" in data) return <p className="text-sm text-[var(--mg-bad)]">读不出用量：{data.error}</p>;
  const { report, balance } = data;
  const card = (label: string, t: UsageReport["totals"]["today"]) => (
    <div className="mg-card rounded-lg p-3">
      <div className="mg-mute text-xs">{label}</div>
      <div className="text-xl font-semibold">{usd(t.cost)}</div>
      <div className="mg-mute text-xs">{t.calls} 次回复 · 输入 {tok(t.input)} · 输出 {tok(t.output)}</div>
    </div>
  );
  const th = "px-2 py-1 text-left font-normal mg-mute";
  const td = "px-2 py-1 whitespace-nowrap";
  return (
    <section className="space-y-4">
      <h2 className="text-lg font-semibold">{agentName}的用量</h2>
      {balance && <p className="text-sm">{balance}</p>}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {card("今天（实际花费）", report.totals.today)}
        {card("近 7 天", report.totals.week)}
        {card(`近 ${report.days} 天`, report.totals.period)}
      </div>
      <p className="mg-mute text-xs">
        花费只算按量付费的（{report.paidProviders.join("、")}）；订阅模型的 token 照算，金额按标价折算、不计入花费。数据来自{agentName}的会话记录，按北京时间分日；首字延迟是中位数，11-20 起才开始记录。
      </p>
      <section>
        <h2 className="mb-1 font-semibold">按模型</h2>
        <div className="overflow-x-auto"><table className="w-full text-sm">
          <thead><tr><th className={th}>模型</th><th className={th}>次数</th><th className={th}>输入</th><th className={th}>缓存命中</th><th className={th}>输出</th><th className={th}>金额</th><th className={th}>输出速度</th><th className={th}>首字延迟</th></tr></thead>
          <tbody>{report.byModel.map((r: UsageRow) => (
            <tr key={r.key} className="border-t border-[var(--mg-line)]">
              <td className={td}>{r.key}{!r.paid && <span className="mg-mute text-xs">（订阅）</span>}</td>
              <td className={td}>{r.calls}</td><td className={td}>{tok(r.input)}</td>
              <td className={td}>{r.input + r.cacheRead > 0 ? Math.round((r.cacheRead / (r.input + r.cacheRead)) * 100) + "%" : "—"}</td>
              <td className={td}>{tok(r.output)}</td>
              <td className={td}>{r.paid ? usd(r.cost) : <span className="mg-mute">≈{usd(r.cost)}</span>}</td>
              <td className={td}>{r.tokensPerSecond == null ? "—" : `${r.tokensPerSecond.toFixed(0)} tok/s`}</td>
              <td className={td}>{r.ttftMs == null ? "—" : `${(r.ttftMs / 1000).toFixed(1)} s`}</td>
            </tr>))}</tbody>
        </table></div>
      </section>
      <section>
        <h2 className="mb-1 font-semibold">按天</h2>
        <div className="overflow-x-auto"><table className="w-full text-sm">
          <thead><tr><th className={th}>日期</th><th className={th}>次数</th><th className={th}>输入</th><th className={th}>输出</th><th className={th}>实际花费</th></tr></thead>
          <tbody>{report.byDay.map((r) => (
            <tr key={r.key} className="border-t border-[var(--mg-line)]">
              <td className={td}>{r.key}</td><td className={td}>{r.calls}</td><td className={td}>{tok(r.input)}</td>
              <td className={td}>{tok(r.output)}</td><td className={td}>{usd(r.paidCost)}</td>
            </tr>))}</tbody>
        </table></div>
        {report.byDay.length === 0 && <p className="mg-mute text-sm">这段时间没有回复记录。</p>}
      </section>
    </section>
  );
}
