"use client";

import { useCallback, useEffect, useState } from "react";
import { PANEL_HUB_HEIGHT } from "@/components/PanelHub";
import { readJson } from "./ui";

function safeAtlasUrl(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? trimmed : null;
  } catch {
    return null;
  }
}

type AtlasState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "empty" }
  | { kind: "invalid" }
  | { kind: "ready"; url: string };

/**
 * 管理 › 记忆图谱: the Atlas instance that shows MR-Mem's compiled sessions beside the person's own WeChat words,
 * read-only. Embedded as-is (Atlas allows same-origin framing; both live behind the fnOS gateway on one origin).
 * PI_WEB_ATLAS_URL says where it is; unset, the tab says so instead of guessing an address.
 */
export function AtlasPanel({ embed = false }: { embed?: boolean } = {}) {
  const [state, setState] = useState<AtlasState>({ kind: "loading" });

  const load = useCallback(async () => {
    setState({ kind: "loading" });
    try {
      const r = await fetch("/api/manage/atlas", { cache: "no-store" });
      const body = await readJson(r) as { url?: string | null; error?: string };
      if (!r.ok) {
        setState({ kind: "error", message: body.error ?? `HTTP ${r.status}` });
        return;
      }
      const raw = body?.url?.trim();
      if (!raw) {
        setState({ kind: "empty" });
        return;
      }
      const safe = safeAtlasUrl(raw);
      setState(safe ? { kind: "ready", url: safe } : { kind: "invalid" });
    } catch (e) {
      setState({ kind: "error", message: e instanceof Error ? e.message : String(e) });
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  if (state.kind === "loading") return <p className="mg-mute px-4 py-6">加载中…</p>;
  if (state.kind === "error") {
    return (
      <div className="flex flex-wrap items-center gap-3 px-4 py-6 text-sm text-[var(--mg-bad)]">
        <span>读不出记忆图谱配置：{state.message}</span>
        <button type="button" onClick={() => void load()} className="rounded border border-[var(--mg-line)] px-2.5 py-1 text-[var(--mg-fg)]">重试</button>
      </div>
    );
  }
  if (state.kind === "empty") return <p className="mg-mute px-4 py-6">暂未配置记忆图谱地址。</p>;
  if (state.kind === "invalid") return <p className="px-4 py-6 text-sm text-[var(--mg-bad)]">记忆图谱地址格式不支持。</p>;
  return (
    <div className="flex flex-col">
      <div className="flex items-center justify-between gap-2 px-4 py-2 text-sm">
        <span className="mg-mute">MR-Mem 会话编译与微信里你自己说的话，只读显示，不改动 MR-Mem。</span>
        <a href={state.url} target="_blank" rel="noreferrer" className="shrink-0 underline-offset-2 hover:underline">新窗口打开 ↗</a>
      </div>
      <iframe src={state.url} title="记忆图谱" className="w-full border-t border-[var(--mg-line)]"
        style={{ height: embed ? "calc(100dvh - 2.5rem)" : `calc(100dvh - ${PANEL_HUB_HEIGHT} - var(--mg-header) - 2.5rem)` }} />
    </div>
  );
}
