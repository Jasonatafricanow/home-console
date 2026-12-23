"use client";

import { useEffect, useState } from "react";
import type { ErrandCardData } from "@/lib/session-types";

// Module-level memory so expanding an errand survives LiveExtra -> sidecar TurnItem swaps without flicker.
const expandedErrands = new Set<string>();

const ACTIVE_STATUSES = new Set(["running", "starting", "waiting", "question", "blocked"]);

const STATUS_META: Record<string, { label: string; tone: string; dot: string; pulse?: boolean }> = {
  starting: { label: "启动中", tone: "text-[var(--pb-ink)]", dot: "bg-[var(--pb-ok)]", pulse: true },
  running: { label: "进行中", tone: "text-[var(--pb-ink)]", dot: "bg-[var(--pb-ok)]", pulse: true },
  waiting: { label: "等批准", tone: "text-[var(--pb-warn)]", dot: "bg-[var(--pb-warn)]" },
  question: { label: "等回复", tone: "text-[var(--pb-warn)]", dot: "bg-[var(--pb-warn)]" },
  blocked: { label: "卡住了", tone: "text-[var(--pb-warn)]", dot: "bg-[var(--pb-warn)]" },
  done: { label: "已完成", tone: "text-[var(--pb-ok)]", dot: "bg-[var(--pb-ok)]" },
  cancelled: { label: "已取消", tone: "text-[var(--pb-muted)]", dot: "bg-[var(--pb-muted)]" },
  failed: { label: "已失败", tone: "text-[var(--pb-bad)]", dot: "bg-[var(--pb-bad)]" },
  stalled: { label: "已超时", tone: "text-[var(--pb-bad)]", dot: "bg-[var(--pb-bad)]" },
  limit: { label: "已超限", tone: "text-[var(--pb-bad)]", dot: "bg-[var(--pb-bad)]" },
  error: { label: "出错", tone: "text-[var(--pb-bad)]", dot: "bg-[var(--pb-bad)]" },
};

export function ErrandCard({
  card,
  onAction,
}: {
  card: ErrandCardData;
  onAction?: (cardId: string, action: string) => Promise<{ ok: boolean; error?: string }>;
}) {
  const [open, setOpen] = useState(() => expandedErrands.has(card.errandId));
  const [confirmStop, setConfirmStop] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const meta = STATUS_META[card.status] ?? { label: card.status, tone: "text-[var(--pb-muted)]", dot: "bg-[var(--pb-muted)]" };
  const isActive = ACTIVE_STATUSES.has(card.status);

  useEffect(() => {
    if (!isActive) setConfirmStop(false);
  }, [isActive]);

  useEffect(() => {
    if (!confirmStop) return;
    const timer = setTimeout(() => setConfirmStop(false), 5000);
    return () => clearTimeout(timer);
  }, [confirmStop]);
  const previewLine = (card.summary || card.detail || (isActive ? "正在执行中…" : "已结束")).split("\n")[0];
  const usageText = card.costLine || (card.usage
    ? `${card.usage.calls} 次调用 · ${card.usage.tools} 步 · $${card.usage.cost.toFixed(3)}`
    : "");

  const toggle = () => {
    const next = !open;
    if (next) expandedErrands.add(card.errandId);
    else expandedErrands.delete(card.errandId);
    setOpen(next);
  };

  const handleStop = async () => {
    if (!onAction || stopping) return;
    setConfirmStop(false);
    setStopping(true);
    setError(null);
    const res = await onAction(card.cardId, "stop");
    if (!res.ok) setError(res.error ?? "停止失败");
    setStopping(false);
  };

  return (
    <div className="w-full max-w-[94%] self-center rounded-xl border border-[var(--pb-line)] bg-[var(--pb-panel)] px-3 py-2.5 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          <span className="shrink-0 text-xs text-[var(--pb-muted)]">{open ? "▾" : "▸"}</span>
          <span className="shrink-0 rounded border border-[var(--pb-line)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--pb-muted)]">
            差事 #{card.errandId}
          </span>
          <span className="min-w-0 flex-1 truncate font-medium text-[var(--pb-ink)]">{card.task}</span>
        </button>
        <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--pb-line)] px-2 py-0.5 text-[11px] ${meta.tone}`}>
          <span className={`h-1.5 w-1.5 rounded-full ${meta.dot} ${meta.pulse ? "animate-pulse" : ""}`} />
          {meta.label}
        </span>
        {isActive && onAction && (
          confirmStop ? (
            <span className="inline-flex shrink-0 items-center gap-1">
              <button
                type="button"
                disabled={stopping}
                onClick={() => void handleStop()}
                className="rounded border border-[var(--pb-bad)] bg-[var(--pb-bad)] px-2 py-0.5 text-xs font-medium text-white disabled:opacity-40"
              >
                {stopping ? "停止中…" : "确认停止"}
              </button>
              <button
                type="button"
                disabled={stopping}
                onClick={() => setConfirmStop(false)}
                className="rounded border border-[var(--pb-line)] px-2 py-0.5 text-xs text-[var(--pb-muted)] hover:bg-[var(--pb-hover)] disabled:opacity-40"
              >
                取消
              </button>
            </span>
          ) : (
            <button
              type="button"
              disabled={stopping}
              onClick={() => setConfirmStop(true)}
              className="shrink-0 rounded border border-[var(--pb-line)] px-2 py-0.5 text-xs text-[var(--pb-ink)] hover:bg-[var(--pb-hover)] disabled:opacity-40"
            >
              {stopping ? "停止中…" : "停止"}
            </button>
          )
        )}
      </div>

      {!open && (
        <button type="button" onClick={toggle} className="mt-1 block w-full truncate text-left text-xs text-[var(--pb-muted)]">
          {previewLine}
        </button>
      )}

      {open && (
        <div className="mt-2 space-y-2 border-t border-[var(--pb-line)] pt-2 text-xs">
          {card.detail && (
            <p className="whitespace-pre-wrap break-words text-[var(--pb-ink)]">{card.detail}</p>
          )}
          {Array.isArray(card.reports) && card.reports.length > 0 && (
            <ul className="space-y-1 text-[var(--pb-muted)]">
              {card.reports.slice(-6).map((r, i) => (
                <li key={i} className="flex gap-2">
                  <span className="shrink-0 font-mono">[{r.kind}]</span>
                  <span className="min-w-0 break-words">{r.text}</span>
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--pb-muted)]">
            {card.model && <span className="font-mono">{card.model}</span>}
            {usageText && <span className="tabular-nums">{usageText}</span>}
          </div>
        </div>
      )}
      {error && <p className="mt-1 text-xs text-[var(--pb-bad)]">{error}</p>}
    </div>
  );
}
