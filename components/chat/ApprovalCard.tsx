"use client";

import { useEffect, useState } from "react";
import { formatCountdown, parseExpiresAt } from "@/lib/card-expiry";
import { mediaUrl } from "@/lib/result-media";
import type { ApprovalCardData } from "@/lib/session-types";

const ownerLabel = (owner?: string) => (!owner || owner === "self" ? "本人" : owner);

export function ApprovalCard({
  card,
  agentId,
  agentName,
  onAction,
}: {
  card: ApprovalCardData;
  agentId?: string;
  agentName?: string;
  onAction?: (cardId: string, action: string) => Promise<{ ok: boolean; error?: string }>;
}) {
  const actor = agentName || "当前代理";
  const [busy, setBusy] = useState<"approve" | "deny" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [zoomed, setZoomed] = useState(false);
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

  const who = card.resolvedBy === "telegram" ? "Telegram" : card.resolvedBy === "web" ? "控制台" : "";

  if (!pending) {
    const tone = card.status === "approved"
      ? "text-[var(--pb-ok)]"
      : card.status === "denied"
        ? "text-[var(--pb-bad)]"
        : "text-[var(--pb-muted)]";
    const statusLabel = card.status === "approved" ? "✓ 已批准" : card.status === "denied" ? "✗ 已拒绝" : "已过期";
    const subject = card.approvalKind === "card"
      ? `用卡 ${card.label ? `「${card.label}」` : ""}${card.tail ? `••••${card.tail}` : ""}`
      : `付款 ${card.receipt?.button ? `「${card.receipt.button}」` : ""}${card.receipt?.amount ? ` ${card.receipt.amount}` : ""}`;
    return (
      <div className="w-full max-w-[94%] self-center rounded-lg border border-[var(--pb-line)] bg-[var(--pb-panel)] px-3 py-1.5 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`font-medium ${tone}`}>{statusLabel}</span>
          <span className="text-[var(--pb-ink)]">{card.host} · {subject}</span>
          {who && <span className="ml-auto text-[var(--pb-muted)]">经 {who}</span>}
        </div>
      </div>
    );
  }

  const submit = async (decision: "approve" | "deny") => {
    if (!onAction || busy || expired) return;
    setBusy(decision);
    setError(null);
    const res = await onAction(card.cardId, decision);
    if (!res.ok) setError(res.error ?? "操作失败");
    setBusy(null);
  };

  const receipt = card.receipt;
  const shot = card.screenshotPath ? mediaUrl(card.screenshotPath) : null;

  return (
    <div className="w-full max-w-[94%] self-center rounded-xl border border-[var(--pb-line)] bg-[var(--pb-panel)] px-3.5 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="h-2 w-2 rounded-full bg-[var(--pb-warn)]" />
        <span className="font-medium text-[var(--pb-ink)]">
          {card.approvalKind === "card" ? "用卡批准" : "付款批准"} · {card.host}
        </span>
        {card.tail && (
          <span className="rounded border border-[var(--pb-line)] px-1.5 py-0.5 font-mono text-xs text-[var(--pb-muted)]">
            ••••{card.tail}
          </span>
        )}
        <span className="ml-auto text-xs text-[var(--pb-muted)]">归属：{ownerLabel(card.owner)}</span>
      </div>

      {card.approvalKind === "card" ? (
        <p className="mt-2 text-xs text-[var(--pb-muted)]">
          {actor}要在 <span className="font-mono text-[var(--pb-ink)]">{card.host}</span> 填写卡
          {card.label ? `「${card.label}」` : ""}
          {card.tail ? ` ••••${card.tail}` : ""}
          。批准后 10 分钟内可填写本单卡信息；点付款前仍会再次确认。
        </p>
      ) : (
        <div className="mt-2.5 space-y-2 rounded-lg border border-[var(--pb-line)] bg-[var(--pb-bg)] p-2.5 text-xs">
          {receipt?.items && receipt.items.length > 0 && (
            <div className="space-y-1">
              {receipt.items.map((item, i) => (
                <div key={i} className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0 truncate text-[var(--pb-ink)]">{item.name}</span>
                  <span className="shrink-0 font-mono tabular-nums text-[var(--pb-ink)]">{item.amount}</span>
                </div>
              ))}
              {receipt.moreCount > 0 && (
                <div className="text-[11px] text-[var(--pb-muted)]">… 另有 {receipt.moreCount} 项（{receipt.moreCount} more）</div>
              )}
            </div>
          )}
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-t border-[var(--pb-line)] pt-1.5">
            <span className="text-[var(--pb-muted)]">按钮：{receipt?.button || "确认"}</span>
            <span className="font-mono font-semibold tabular-nums text-[var(--pb-ink)]">
              {receipt?.amount || "金额未识别，请看截图"}
            </span>
          </div>
          {receipt?.total && receipt.total !== receipt.amount && (
            <div className="flex justify-between text-[11px] text-[var(--pb-muted)]">
              <span>页面总价</span>
              <span className="font-mono tabular-nums">{receipt.total}</span>
            </div>
          )}
          <p className="text-[11px] text-[var(--pb-muted)]">
            {card.disclaimer || "按钮文案与明细从页面读取，未经模型核验"}
          </p>
          {shot && (
            <div className="pt-1">
              <button
                type="button"
                onClick={() => setZoomed((z) => !z)}
                className="block overflow-hidden rounded border border-[var(--pb-line)]"
                title={zoomed ? "收起截图" : "点击放大查看遮罩截图"}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={shot}
                  alt="付款页面遮罩截图"
                  className={zoomed ? "max-h-[32rem] w-auto max-w-full" : "max-h-32 w-auto"}
                  onError={(e) => { e.currentTarget.parentElement!.style.display = "none"; }}
                />
              </button>
            </div>
          )}
        </div>
      )}

      {error && <p className="mt-2 text-xs text-[var(--pb-bad)]">{error}</p>}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={!onAction || busy !== null || expired}
          onClick={() => void submit("approve")}
          className="rounded border border-[var(--pb-ink)] bg-[var(--pb-ink)] px-3 py-1 text-xs font-medium text-[var(--pb-panel)] hover:opacity-90 disabled:opacity-40"
        >
          {busy === "approve" ? "记录中…" : "批准"}
        </button>
        <button
          type="button"
          disabled={!onAction || busy !== null || expired}
          onClick={() => void submit("deny")}
          className="rounded border border-[var(--pb-line)] px-3 py-1 text-xs text-[var(--pb-ink)] hover:bg-[var(--pb-hover)] disabled:opacity-40"
        >
          {busy === "deny" ? "处理中…" : "拒绝"}
        </button>
        <span className={`ml-auto text-[11px] tabular-nums ${expired ? "font-medium text-[var(--pb-bad)]" : "text-[var(--pb-muted)]"}`}>
          {remainingMs === null
            ? "10 分钟内有效 · 也可继续发消息"
            : expired
              ? "已过期，操作已锁定"
              : `${formatCountdown(remainingMs)} · 也可继续发消息`}
        </span>
      </div>
    </div>
  );
}
