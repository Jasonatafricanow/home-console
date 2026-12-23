"use client";

import { useEffect, useState, type FormEvent } from "react";
import { fieldsOf, VaultFields } from "@/components/vault/VaultFields";
import { withBase } from "@/lib/base-path";
import type { SecretAskCardData } from "@/lib/session-types";

export function SecretAskCard({
  card,
  agentId,
  agentName,
  embed,
  onAction,
  onFulfilled,
}: {
  card: SecretAskCardData;
  agentId?: string;
  agentName?: string;
  embed?: boolean;
  onAction?: (cardId: string, action: string) => Promise<{ ok: boolean; error?: string }>;
  onFulfilled?: (cardId: string, patch: { status: string; tail?: string; saved?: boolean; label?: string }) => void;
}) {
  const actor = agentName || "当前代理";
  const [open, setOpen] = useState(card.status === "pending");
  const [canSave, setCanSave] = useState(card.can_save);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [localDone, setLocalDone] = useState<{ label: string; tail?: string; saved: boolean } | null>(null);

  useEffect(() => {
    setCanSave(card.can_save);
  }, [card.can_save]);

  const agentQuery = agentId ? `?agent=${encodeURIComponent(agentId)}` : "";

  useEffect(() => {
    if (card.status !== "pending" || !open) return;
    let active = true;
    const qs = new URLSearchParams({ id: card.requestId });
    if (agentId) qs.set("agent", agentId);
    fetch(`/api/manage/vault/request?${qs.toString()}`, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { can_save?: boolean } | null) => {
        if (active && data && typeof data.can_save === "boolean") setCanSave(data.can_save);
      })
      .catch(() => {});
    return () => { active = false; };
  }, [card.requestId, card.status, open, agentId]);

  if (localDone || card.status === "fulfilled") {
    const tail = localDone?.tail ?? card.tail;
    const saved = localDone?.saved ?? card.saved;
    const label = localDone?.label ?? card.label;
    return (
      <div className="w-full max-w-[94%] self-center rounded-lg border border-[var(--pb-line)] bg-[var(--pb-panel)] px-3 py-1.5 text-xs">
        <span className="font-medium text-[var(--pb-ok)]">✓ 已交给{actor}</span>
        <span className="ml-2 text-[var(--pb-ink)]">
          {label}
          {tail ? `（••••${tail}）` : ""}
        </span>
        <span className="ml-2 text-[var(--pb-muted)]">{saved ? "· 已存进保险柜" : "· 只这次用（30 分钟）"}</span>
      </div>
    );
  }

  if (card.status === "cancelled" || card.status === "expired") {
    return (
      <div className="w-full max-w-[94%] self-center rounded-lg border border-[var(--pb-line)] bg-[var(--pb-panel)] px-3 py-1.5 text-xs text-[var(--pb-muted)]">
        {card.status === "cancelled" ? "已取消安全输入" : "安全输入申请已过期"} · {card.label}
      </div>
    );
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const fields = fieldsOf(form, card.secretKind);
    const save = data.get("save") === "on";
    const label = String(data.get("label") || card.label);
    const rawOwner = String(data.get("owner") ?? "").trim();
    const owner = !rawOwner || rawOwner === "本人" || rawOwner === "我" ? (card.owner || "self") : rawOwner;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/manage/vault/request${agentQuery}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: card.requestId, fields, save, label, owner }),
      });
      const result = await res.json().catch(() => ({})) as { error?: string; label?: string; tail?: string; saved?: boolean };
      if (!res.ok) throw new Error(result.error ?? `HTTP ${res.status}`);
      form.reset();
      const doneInfo = { label: result.label ?? label, tail: result.tail ?? "", saved: Boolean(result.saved) };
      setLocalDone(doneInfo);
      onFulfilled?.(card.cardId, { status: "fulfilled", ...doneInfo });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (onAction) {
        const res = await onAction(card.cardId, "cancel");
        if (!res.ok) setError(res.error ?? "取消失败");
      } else {
        await fetch(`/api/manage/vault/request${agentQuery}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "cancel", id: card.requestId }),
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const manageParams = new URLSearchParams({ tab: "vault", request: card.requestId });
  if (agentId) manageParams.set("agent", agentId);
  if (embed) manageParams.set("embed", "1");
  const manageHref = withBase(`/manage?${manageParams.toString()}`);

  return (
    <div className="w-full max-w-[94%] self-center rounded-xl border border-[var(--pb-line)] bg-[var(--pb-panel)] px-3.5 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="h-2 w-2 rounded-full bg-[var(--pb-warn)]" />
        <span className="font-medium text-[var(--pb-ink)]">
          安全输入：{card.secretKind === "card" ? "一张卡" : "一个登录"}「{card.label}」{card.host ? `（${card.host}）` : ""}
        </span>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="ml-auto rounded border border-[var(--pb-line)] px-2 py-0.5 text-xs text-[var(--pb-ink)] hover:bg-[var(--pb-hover)]"
        >
          {open ? "收起" : "填写"}
        </button>
      </div>
      <p className="mt-1 text-xs text-[var(--pb-muted)]">
        用途：{card.reason || "未说明"} · 内容直接进网关，不经过对话与模型
      </p>

      {open && (
        <form onSubmit={submit} className="mt-3 grid gap-2.5 border-t border-[var(--pb-line)] pt-2.5">
          <VaultFields kind={card.secretKind} host={card.host} />
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="grid gap-1 text-xs">
              名字
              <input name="label" defaultValue={card.label} className="rounded border border-[var(--pb-line)] bg-[var(--pb-field)] px-2 py-1 text-sm" />
            </label>
            <label className="grid gap-1 text-xs">
              属于谁
              <input name="owner" defaultValue={!card.owner || card.owner === "self" ? "本人" : card.owner} placeholder="留空默认本人" className="rounded border border-[var(--pb-line)] bg-[var(--pb-field)] px-2 py-1 text-sm" />
            </label>
          </div>
          <label className="flex items-center gap-2 text-xs text-[var(--pb-ink)]">
            <input key={String(canSave)} type="checkbox" name="save" defaultChecked={canSave} disabled={!canSave} />
            存进保险柜{!canSave && "（保险柜未解锁，这次只临时用 30 分钟）"}
          </label>
          {error && <p className="text-xs text-[var(--pb-bad)]">{error}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              disabled={busy}
              className="rounded border border-[var(--pb-ink)] bg-[var(--pb-ink)] px-3 py-1 text-xs font-medium text-[var(--pb-panel)] hover:opacity-90 disabled:opacity-40"
            >
              {busy ? "提交中…" : `交给${actor}`}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void cancel()}
              className="rounded border border-[var(--pb-line)] px-3 py-1 text-xs text-[var(--pb-ink)] hover:bg-[var(--pb-hover)] disabled:opacity-40"
            >
              不给，取消
            </button>
            <a href={manageHref} className="ml-auto text-[11px] text-[var(--pb-muted)] underline">
              管理台表单
            </a>
          </div>
        </form>
      )}
    </div>
  );
}
