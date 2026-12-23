"use client";

import { useCallback, useEffect, useState } from "react";
import { withBase } from "@/lib/base-path";
import type { ToolErrorGroup, ToolHealth } from "@/lib/tool-errors";
import { showToast } from "@/lib/toast";
import { readJson } from "./ui";

type Loaded = { groups: ToolErrorGroup[]; tools: ToolHealth[]; loadedAt: number } | { error: string };
const when = (at: number) => new Date(at).toLocaleString("zh-CN", { hour12: false, timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
const RECENT = 3 * 86400_000;

export function filterDiagnosticGroups(groups: readonly ToolErrorGroup[], query: string, onlyRecent: boolean, nowMs: number): ToolErrorGroup[] {
  const q = query.trim().toLowerCase();
  return groups.filter((g) => {
    if (onlyRecent && nowMs - g.lastAt >= RECENT) return false;
    if (!q) return true;
    return [g.tool, g.signature, g.example, g.lastSessionId]
      .some((v) => v && v.toLowerCase().includes(q));
  });
}

/** 管理 › 诊断: which tools fail, why, and whether the cause is still live. */
export function DiagnosticsPanel({ agentId, agentName = "当前伴侣" }: { agentId?: string; agentName?: string } = {}) {
  const [data, setData] = useState<Loaded | undefined>(undefined);
  const [onlyRecent, setOnlyRecent] = useState(true);
  const [query, setQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async (manual = false) => {
    if (manual) setRefreshing(true);
    try {
      const q = agentId ? `?agent=${encodeURIComponent(agentId)}` : "";
      const res = await fetch(`/api/manage/diagnostics${q}`, { cache: "no-store" });
      const body = await readJson(res) as { groups: ToolErrorGroup[]; tools: ToolHealth[]; error?: string };
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      setData({ ...body, loadedAt: Date.now() });
      if (manual) showToast("已刷新工具报错记录", "ok");
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setData({ error: msg });
      if (manual) showToast(`刷新失败：${msg}`, "bad");
    } finally {
      if (manual) setRefreshing(false);
    }
  }, [agentId]);

  useEffect(() => { void load(false); }, [load]);

  if (data === undefined) return <p className="mg-mute px-4 py-6">加载中…</p>;
  if ("error" in data) {
    return (
      <div className="space-y-2 px-4 py-6">
        <p className="text-sm text-[var(--mg-bad)]">读不出诊断：{data.error}</p>
        <button type="button" onClick={() => void load(true)} className="min-h-8 rounded border border-[var(--mg-line)] px-3 text-sm hover:bg-[var(--pb-hover)]">
          重试
        </button>
      </div>
    );
  }
  const now = data.loadedAt;
  const groups = filterDiagnosticGroups(data.groups, query, onlyRecent, now);
  const chatHrefFor = (sessionId: string) => {
    const qs = new URLSearchParams({ session: sessionId });
    if (agentId) qs.set("agent", agentId);
    return withBase(`/chat?${qs.toString()}`);
  };

  return (
    <main className="space-y-4 px-4 pb-16 pt-3">
      <section>
        <div className="mb-1.5 flex flex-wrap items-center gap-2">
          <h2 className="font-semibold">按工具</h2>
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void load(true)}
            className="ml-auto min-h-8 rounded border border-[var(--mg-line)] px-2.5 text-xs hover:bg-[var(--pb-hover)] disabled:opacity-40"
          >
            {refreshing ? "刷新中…" : "刷新诊断"}
          </button>
        </div>
        <div className="flex flex-wrap gap-2">
          {data.tools.map((t) => (
            <button
              key={t.tool}
              type="button"
              onClick={() => setQuery((cur) => (cur === t.tool ? "" : t.tool))}
              className={`mg-card rounded px-2 py-1 text-xs ${query === t.tool ? "ring-1 ring-[var(--pb-accent)]" : ""}`}
            >
              {t.tool} <b className={t.lastErrorAt && now - t.lastErrorAt < RECENT ? "text-[var(--mg-bad)]" : ""}>{t.errors}</b>/{t.calls}
              {t.lastErrorAt && <span className="mg-mute"> · 最近 {when(t.lastErrorAt)}</span>}
            </button>
          ))}
        </div>
      </section>
      <section>
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <h2 className="font-semibold">报错原因</h2>
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索工具名、报错关键词…"
            aria-label="搜索工具报错"
            className="min-h-8 min-w-[12rem] flex-1 rounded border border-[var(--mg-line)] bg-[var(--mg-card)] px-2.5 py-1 text-xs sm:max-w-xs"
          />
          <label className="ml-auto flex items-center gap-1 text-xs">
            <input type="checkbox" checked={onlyRecent} onChange={(e) => setOnlyRecent(e.target.checked)} />只看近 3 天还在出的
          </label>
        </div>
        <ul className="space-y-2">
          {groups.map((g) => (
            <li key={g.tool + g.signature} className="mg-card rounded px-3 py-2 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-xs">{g.tool}</span>
                <span className="font-semibold">×{g.count}</span>
                {g.lastSessionId && (
                  <a
                    href={chatHrefFor(g.lastSessionId)}
                    className="rounded border border-[var(--mg-line)] px-2 py-0.5 text-xs text-[var(--pb-accent)] hover:bg-[var(--pb-hover)]"
                  >
                    定位会话 ↗
                  </a>
                )}
                <span className="mg-mute ml-auto text-xs">{when(g.firstAt)} → {when(g.lastAt)}</span>
              </div>
              <p className="mt-1 break-words text-xs">{g.example}</p>
            </li>
          ))}
        </ul>
        {groups.length === 0 && (
          <p className="mg-mute text-sm">
            {query.trim() ? `没有匹配「${query.trim()}」的工具报错。` : onlyRecent ? "近 3 天没有工具报错。" : "没有工具报错。"}
          </p>
        )}
        <p className="mg-mute mt-2 text-xs">数据来自{agentName}的会话记录；最后一次出现很早的，多半是已经修掉的原因。</p>
      </section>
    </main>
  );
}
