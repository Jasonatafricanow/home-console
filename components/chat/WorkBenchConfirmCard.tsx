"use client";

import { useEffect, useState } from "react";
import { formatCountdown, parseExpiresAt } from "@/lib/card-expiry";
import type { WorkBenchConfirmCardData } from "@/lib/session-types";

export function WorkBenchConfirmCard({
  card,
  onAction,
}: {
  card: WorkBenchConfirmCardData;
  onAction?: (cardId: string, action: string) => Promise<{ ok: boolean; error?: string }>;
}) {
  const [busy, setBusy] = useState<"confirm" | "cancel" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const expiryMs = parseExpiresAt(card.expiresAt);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const pending = card.status === "pending";
  const remainingMs = expiryMs === null ? null : expiryMs - nowMs;
  const expired = remainingMs !== null && remainingMs <= 0;

  useEffect(() => {
    if (!pending || expiryMs === null || expired) return;
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [pending, expiryMs, expired]);

  const who = card.resolvedBy === "telegram" ? "Telegram" : card.resolvedBy === "web" || card.resolvedBy === "app" ? "控制台" : "";

  if (!pending) {
    const tone = card.status === "confirmed" || card.status === "approved" || card.status === "done"
      ? "text-[var(--pb-ok)]"
      : card.status === "failed" || card.status === "error"
        ? "text-[var(--pb-bad)]"
        : "text-[var(--pb-muted)]";
    const statusLabel = card.status === "confirmed" || card.status === "approved" || card.status === "done"
      ? "✓ 已执行"
      : card.status === "failed" || card.status === "error"
        ? "✗ 执行失败"
        : card.status === "cancelled" || card.status === "denied"
          ? "已取消"
          : "已过期";
    return (
      <div className="w-full max-w-[94%] self-center rounded-lg border border-[var(--pb-line)] bg-[var(--pb-panel)] px-3 py-1.5 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`font-medium ${tone}`}>{statusLabel}</span>
          <span className="text-[var(--pb-ink)]">WorkBench {card.actionLabel} · {card.summary}</span>
          {who && <span className="ml-auto text-[var(--pb-muted)]">经 {who}</span>}
        </div>
        {card.resultText && (
          <p className={`mt-1 text-[11px] ${card.status === "failed" ? "text-[var(--pb-bad)]" : "text-[var(--pb-muted)]"}`}>
            {card.resultText}
          </p>
        )}
      </div>
    );
  }

  const submit = async (act: "confirm" | "cancel") => {
    if (!onAction || busy || expired) return;
    setBusy(act);
    setError(null);
    const res = await onAction(card.cardId, act);
    if (!res.ok) setError(res.error ?? "操作失败");
    setBusy(null);
  };

  const isDestructive = card.action === "kill" || card.action === "complete";

  return (
    <div className="w-full max-w-[94%] self-center rounded-xl border border-[var(--pb-line)] bg-[var(--pb-panel)] px-3.5 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`h-2 w-2 rounded-full ${expired ? "bg-[var(--pb-muted)]" : isDestructive ? "bg-[var(--pb-bad)]" : "bg-[var(--pb-warn)]"}`} />
        <span className="font-medium text-[var(--pb-ink)]">
          需管理员确认 · WorkBench {card.actionLabel}
        </span>
        <span className={`ml-auto text-xs tabular-nums ${expired ? "font-medium text-[var(--pb-bad)]" : "text-[var(--pb-muted)]"}`}>
          {remainingMs === null ? "待确认" : expired ? "已过期" : formatCountdown(remainingMs)}
        </span>
      </div>

      <div className="mt-2 space-y-1 text-xs text-[var(--pb-ink)]">
        <p><span className="text-[var(--pb-muted)]">动作：</span>{card.summary}</p>
        {card.targetLabel && <p><span className="text-[var(--pb-muted)]">目标：</span>{card.targetLabel}</p>}
        {card.executorLabel && (
          <p className={card.executorOnline === false ? "text-[var(--pb-bad)]" : undefined}>
            <span className="text-[var(--pb-muted)]">执行器：</span>
            {card.executorLabel}{card.executorOnline === false ? "（离线）" : ""}
          </p>
        )}
        {card.reason && <p className="text-[var(--pb-muted)]">说明：{card.reason}</p>}
        {card.warning && <p className="text-[var(--pb-bad)]">提示：{card.warning}</p>}
      </div>

      <p className={`mt-2 text-[11px] ${expired ? "text-[var(--pb-bad)]" : "text-[var(--pb-muted)]"}`}>
        {expired
          ? "确认卡片已过期，按钮已锁定；如需执行请重新发起。"
          : remainingMs === null
            ? "点击下方「确认执行」后才会真正写入 WorkBench（15 分钟内有效）。"
            : `点击下方「确认执行」后才会真正写入 WorkBench（${formatCountdown(remainingMs)}）。`}
      </p>

      {error && <p className="mt-2 text-xs text-[var(--pb-bad)]">{error}</p>}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={!onAction || busy !== null || expired}
          onClick={() => void submit("confirm")}
          className={`rounded border px-3 py-1 text-xs font-medium text-[var(--pb-panel)] hover:opacity-90 disabled:opacity-40 ${
            isDestructive
              ? "border-[var(--pb-bad)] bg-[var(--pb-bad)] text-white"
              : "border-[var(--pb-ink)] bg-[var(--pb-ink)]"
          }`}
        >
          {busy === "confirm" ? "执行中…" : "确认执行"}
        </button>
        <button
          type="button"
          disabled={!onAction || busy !== null || expired}
          onClick={() => void submit("cancel")}
          className="rounded border border-[var(--pb-line)] px-3 py-1 text-xs text-[var(--pb-ink)] hover:bg-[var(--pb-hover)] disabled:opacity-40"
        >
          {busy === "cancel" ? "取消中…" : "取消"}
        </button>
      </div>
    </div>
  );
}
