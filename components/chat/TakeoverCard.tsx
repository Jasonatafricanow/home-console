"use client";

import { useState } from "react";
import { mediaUrl } from "@/lib/result-media";
import type { TakeoverCardData } from "@/lib/session-types";

export function TakeoverCard({
  card,
  onAction,
  onOpenSidePanel,
}: {
  card: TakeoverCardData;
  onAction?: (cardId: string, action: string) => Promise<{ ok: boolean; error?: string }>;
  onOpenSidePanel?: () => void;
}) {
  const [busy, setBusy] = useState<"done" | "skip" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [zoomed, setZoomed] = useState(false);

  const toolName = card.tool === "agent_desktop" ? "家里浏览器" : card.tool === "agent_computer" ? "云电脑" : card.tool;

  if (card.status !== "pending") {
    const label = card.status === "skipped" ? "已跳过人工接管" : card.status === "expired" ? "人工接管已过期" : card.status === "cancelled" ? "人工接管已取消" : "已完成人工接管";
    return (
      <div className="w-full max-w-[94%] self-center rounded-lg border border-[var(--pb-line)] bg-[var(--pb-panel)] px-3 py-1.5 text-xs text-[var(--pb-muted)]">
        {label} · {toolName}
      </div>
    );
  }

  const handle = async (action: "done" | "skip") => {
    if (!onAction || busy) return;
    setBusy(action);
    setError(null);
    const res = await onAction(card.cardId, action);
    if (!res.ok) setError(res.error ?? "操作失败");
    setBusy(null);
  };

  const shot = card.screenshotPath ? mediaUrl(card.screenshotPath) : null;
  const primaryViewer = card.viewerUrls?.[0];
  const canOpenSidePanel = card.tool !== "agent_computer" && Boolean(onOpenSidePanel);

  const openControl = () => {
    if (canOpenSidePanel) {
      onOpenSidePanel?.();
      return;
    }
    if (primaryViewer?.url) window.open(primaryViewer.url, "_blank", "noopener,noreferrer");
  };

  const extraViewers = canOpenSidePanel ? (card.viewerUrls ?? []) : (card.viewerUrls?.slice(1) ?? []);

  return (
    <div className="w-full max-w-[94%] self-center rounded-xl border border-[var(--pb-line)] bg-[var(--pb-panel)] px-3.5 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="h-2 w-2 rounded-full bg-[var(--pb-warn)]" />
        <span className="font-medium text-[var(--pb-ink)]">需要你接管 · {toolName}</span>
      </div>
      {card.reason && <p className="mt-1 text-xs text-[var(--pb-muted)]">{card.reason}</p>}

      {shot && (
        <div className="mt-2">
          <button
            type="button"
            onClick={() => setZoomed((z) => !z)}
            className="block overflow-hidden rounded border border-[var(--pb-line)]"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={shot}
              alt="待接管画面"
              className={zoomed ? "max-h-[32rem] w-auto max-w-full" : "max-h-36 w-auto"}
              onError={(e) => { e.currentTarget.parentElement!.style.display = "none"; }}
            />
          </button>
        </div>
      )}

      {error && <p className="mt-2 text-xs text-[var(--pb-bad)]">{error}</p>}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {(canOpenSidePanel || primaryViewer) && (
          <button
            type="button"
            onClick={openControl}
            className="rounded border border-[var(--pb-line)] px-3 py-1 text-xs font-medium text-[var(--pb-ink)] hover:bg-[var(--pb-hover)]"
          >
            打开实时控制
          </button>
        )}
        {extraViewers.map((v, i) => (
          <a
            key={i}
            href={v.url}
            target="_blank"
            rel="noopener noreferrer"
            className="rounded border border-[var(--pb-line)] px-2.5 py-1 text-xs text-[var(--pb-muted)] hover:bg-[var(--pb-hover)]"
          >
            {canOpenSidePanel && i === 0 ? "新窗口打开 ↗" : v.label}
          </a>
        ))}
        <button
          type="button"
          disabled={!onAction || busy !== null}
          onClick={() => void handle("done")}
          className="rounded border border-[var(--pb-ink)] bg-[var(--pb-ink)] px-3 py-1 text-xs font-medium text-[var(--pb-panel)] hover:opacity-90 disabled:opacity-40"
        >
          {busy === "done" ? "提交中…" : "我弄好了"}
        </button>
        <button
          type="button"
          disabled={!onAction || busy !== null}
          onClick={() => void handle("skip")}
          className="rounded border border-[var(--pb-line)] px-3 py-1 text-xs text-[var(--pb-ink)] hover:bg-[var(--pb-hover)] disabled:opacity-40"
        >
          {busy === "skip" ? "跳过中…" : "跳过"}
        </button>
      </div>
    </div>
  );
}
