"use client";

import { useEffect, useState } from "react";
import type { StateHistory, StatebarItem, StatebarView } from "@/lib/statebar-view";
import { readJson } from "./ui";

const when = (iso: string) => (iso ? new Date(iso).toLocaleString("zh-CN", { hour12: false, timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : "");

/** 当前伴侣看到的状态: the StateBar block as the gateway gives it; a line opens its history. */
export function StatebarNow({ agentName = "当前伴侣" }: { agentName?: string } = {}) {
  const [view, setView] = useState<StatebarView | { error: string } | undefined>(undefined);
  const [shown, setShown] = useState<"now" | "last">("now");
  const [open, setOpen] = useState<string | null>(null);
  const [history, setHistory] = useState<Record<string, StateHistory | { error: string }>>({});
  useEffect(() => {
    fetch("/api/manage/statebar", { cache: "no-store" })
      .then(async (res) => {
        const body = await readJson(res) as StatebarView & { error?: string };
        setView(res.ok ? body : { error: body.error ?? `HTTP ${res.status}` });
      })
      .catch((e: Error) => setView({ error: e.message }));
  }, []);
  async function toggle(item: StatebarItem) {
    const id = item.state_id;
    if (!id) return;
    setOpen(open === id ? null : id);
    if (history[id]) return;
    try {
      const res = await fetch(`/api/manage/statebar?state=${encodeURIComponent(id)}`, { cache: "no-store" });
      const body = await readJson(res) as StateHistory & { error?: string };
      setHistory((h) => ({ ...h, [id]: res.ok ? body : { error: body.error ?? `HTTP ${res.status}` } }));
    } catch (e) {
      setHistory((h) => ({ ...h, [id]: { error: e instanceof Error ? e.message : String(e) } }));
    }
  }
  if (view === undefined) return <p className="mg-mute text-sm">加载中…</p>;
  if ("error" in view) return <p className="text-sm text-[var(--mg-bad)]">读不到{agentName}看到的状态：{view.error}</p>;
  const block = shown === "now" || !view.lastInjected ? view.now : view.lastInjected;
  const items = block.items ?? [];
  return (
    <section className="mg-card rounded px-3 py-2">
      <div className="flex flex-wrap items-baseline gap-2">
        <h2 className="font-semibold">{agentName}现在看到的</h2>
        <div className="ml-auto flex gap-1 text-xs">
          <button type="button" className={`rounded px-2 py-0.5 ${shown === "now" ? "bg-[var(--mg-line)]" : ""}`} onClick={() => setShown("now")}>此刻</button>
          {view.lastInjected && (
            <button type="button" className={`rounded px-2 py-0.5 ${shown === "last" ? "bg-[var(--mg-line)]" : ""}`} onClick={() => setShown("last")}>
              上一轮实际注入（{when(view.lastInjected.at)}）
            </button>
          )}
        </div>
      </div>
      <pre className="mt-2 whitespace-pre-wrap break-words text-xs leading-5">{block.text || "（空）"}</pre>
      {items.length > 0 && (
        <ul className="mt-2 space-y-1 border-t border-[var(--mg-line)] pt-2">
          {items.map((item, i) => {
            const id = item.state_id ?? "";
            const h = id ? history[id] : undefined;
            return (
              <li key={`${id}-${i}`} className="text-sm">
                <button type="button" disabled={!id} onClick={() => void toggle(item)}
                  className="flex w-full items-baseline gap-2 text-left disabled:cursor-default">
                  <span className="min-w-0 flex-1 break-words">{item.text}</span>
                  <span className="mg-mute text-xs">{item.category}/{item.key}</span>
                  {id && <span className="mg-mute text-xs">{open === id ? "收起" : "详情"}</span>}
                </button>
                {open === id && h && ("error" in h ? <p className="text-xs text-[var(--mg-bad)]">{h.error}</p> : h.available === false ? (
                  <p className="mg-mute mt-1 border-l border-[var(--mg-line)] pl-2 text-xs">暂未接入 StateBar 历史状态库。</p>
                ) : (
                  <div className="mg-mute mt-1 space-y-1 border-l border-[var(--mg-line)] pl-2 text-xs">
                    {h.state && <p>值：{String(h.state.value)} · 状态 {String(h.state.status)} · 把握 {String(h.state.certainty ?? "")} · 自 {when(String(h.state.valid_from ?? ""))}</p>}
                    {h.changes.map((c, k) => (
                      <div key={k}>
                        <span className="tabular-nums">{when(c.at)}</span> {c.from || "（新建）"} → {c.to} <span>· {c.reason}</span>
                        {c.said && <p className="break-words text-[var(--mg-fg)]">原话：{c.said}</p>}
                      </div>
                    ))}
                    {h.changes.length === 0 && <p>没有变更记录。</p>}
                  </div>
                ))}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
