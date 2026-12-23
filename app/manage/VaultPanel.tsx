"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useConfirm } from "@/components/ConfirmDialog";
import { fieldsOf, VaultFields, type VaultKind } from "@/components/vault/VaultFields";
import { showToast } from "@/lib/toast";
import { readJson } from "./ui";
import { DirectInput } from "./DirectInput";

/**
 * 管理 › 保险柜 (O52, 11-27). Cards, website logins and API keys, kept encrypted by the gateway (vault.mjs).
 * Unlocked with the owner's passphrase for a while; a gateway restart locks it again. A value goes in once and
 * never comes back: the list shows names, sites and the last 4 only, and replacing is the only edit.
 * ?request=<id> (the one-time link the agent sends in Telegram) opens the secure form for what was requested.
 */

export const VAULT_SEARCH_THRESHOLD = 8;

type Kind = VaultKind;
export interface VaultItem { id: string; kind: Kind; label: string; owner: string; host?: string; username?: string; name?: string; tail?: string; created_at: string; updated_at: string; last_used_at: string | null }
export interface VaultView { initialized: boolean; unlocked: boolean; lock_at: string | null; count: number; items: VaultItem[] }
type Item = VaultItem;
type View = VaultView;
interface Pending { id: string; kind: "card" | "login"; label: string; reason: string; host: string; owner: string; expires_at: string; can_save: boolean }

export function filterVaultItems<T extends { label: string; host?: string; username?: string; tail?: string; owner?: string; name?: string }>(
  items: T[],
  query: string,
): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return items;
  return items.filter((item) =>
    [item.label, item.host, item.username, item.tail, item.name, item.owner]
      .some((v) => v && v.toLowerCase().includes(q)),
  );
}

const button = "min-h-8 rounded border border-[var(--mg-line)] bg-[var(--mg-card)] px-2.5 text-sm hover:bg-[var(--pb-hover)] disabled:opacity-40";
const primaryButton = "min-h-8 rounded bg-[var(--pb-accent)] px-3 text-sm text-[var(--pb-accent-ink)] disabled:opacity-40";
const input = "rounded border border-[var(--mg-line)] bg-[var(--mg-card)] px-2 py-1 text-sm";
const KIND_LABEL: Record<Kind, string> = { card: "卡", login: "登录", secret: "API Key" };
const when = (at?: string | null) => (at ? new Date(at).toLocaleString("zh-CN", { hour12: false }) : "");
const ownerLabel = (owner: string) => (!owner || owner === "self" ? "本人" : owner);
const normalizeOwnerInput = (raw: string) => {
  const clean = raw.trim();
  return !clean || clean === "本人" || clean === "我" ? "self" : clean;
};

async function call<T>(url: string, body?: object): Promise<T> {
  const res = await fetch(url, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : { cache: "no-store" });
  const data = await readJson(res);
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `HTTP ${res.status}`);
  return data as T;
}

function SecureForm({ requestId, unlocked, agentId, agentName, onDone }: { requestId: string; unlocked: boolean; agentId?: string; agentName: string; onDone: () => void }) {
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const postUrl = agentId ? `/api/manage/vault/request?agent=${encodeURIComponent(agentId)}` : "/api/manage/vault/request";
  // Re-read when the vault is unlocked or locked below, so "存进保险柜" follows it.
  useEffect(() => {
    if (done) return;
    const qs = new URLSearchParams({ id: requestId });
    if (agentId) qs.set("agent", agentId);
    call<Pending>(`/api/manage/vault/request?${qs.toString()}`).then(setPending, e => setError(e.message));
  }, [requestId, unlocked, done, agentId]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!pending) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    setBusy(true); setError(null);
    try {
      const r = await call<{ label: string; tail?: string; saved: boolean }>(postUrl, {
        id: pending.id, fields: fieldsOf(form, pending.kind), save: data.get("save") === "on",
        label: String(data.get("label") || pending.label), owner: normalizeOwnerInput(String(data.get("owner") || pending.owner)),
      });
      form.reset();
      setDone(`已交给${agentName}：${r.label}${r.tail ? ` ••••${r.tail}` : ""}，${r.saved ? "已存进保险柜" : "只这次用，30 分钟后作废"}。${agentName}只拿到名字和末四位。`);
      onDone();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  async function cancel() {
    await call(postUrl, { action: "cancel", id: requestId }).catch(() => {});
    setDone("已取消，这个链接作废了。");
  }
  if (done) return <section className="mg-card rounded p-4 text-sm text-[var(--mg-ok)]">{done}</section>;
  if (error && !pending) return <section className="mg-card rounded p-4 text-sm text-[var(--mg-bad)]">{error}</section>;
  if (!pending) return <section className="mg-card rounded p-4 text-sm mg-mute">读取申请…</section>;
  return (
    <form onSubmit={submit} className="mg-card grid gap-3 rounded p-4">
      <div>
        <h3 className="font-medium">{agentName}申请：{pending.kind === "card" ? "一张卡" : "一个登录"}「{pending.label}」{pending.host && `（${pending.host}）`}</h3>
        <p className="mg-mute text-sm">用途：{pending.reason || "未说明"} · {when(pending.expires_at)} 前有效 · 填的内容不经过聊天，{agentName}看不到</p>
      </div>
      <VaultFields kind={pending.kind} host={pending.host} inputClassName={input} />
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="grid gap-1 text-sm">名字<input name="label" defaultValue={pending.label} className={input} /></label>
        <label className="grid gap-1 text-sm">属于谁<input name="owner" defaultValue={pending.owner === "self" ? "本人" : pending.owner} placeholder="留空默认本人" className={input} /></label>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input key={String(pending.can_save)} type="checkbox" name="save" defaultChecked={pending.can_save} disabled={!pending.can_save} />
        存进保险柜{!pending.can_save && "（保险柜未解锁，这次只临时用 30 分钟；要存先在下面解锁）"}
      </label>
      {error && <p className="text-sm text-[var(--mg-bad)]">{error}</p>}
      <div className="flex gap-2">
        <button type="submit" className={button} disabled={busy}>交给{agentName}</button>
        <button type="button" className={button} onClick={cancel} disabled={busy}>不给，取消</button>
      </div>
    </form>
  );
}

function ModalFrame({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <div
      className="fixed inset-0 z-30 flex items-center justify-center bg-black/40 p-4"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="mg-card grid w-full max-w-lg gap-3 rounded-lg p-4 shadow-lg"
      >
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-sm font-semibold">{title}</h4>
          <button type="button" onClick={onClose} aria-label="关闭弹窗" className={button}>关闭 ✕</button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function VaultPanel({ requestId, initialView, agentId, agentName }: { requestId?: string | null; initialView?: View | null; agentId?: string; agentName?: string }) {
  const actor = agentName || "当前伴侣";
  const { ask, dialog } = useConfirm();
  const [view, setView] = useState<View | null>(initialView ?? null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [changingPass, setChangingPass] = useState(false);
  const [adding, setAdding] = useState<Kind | null>(null);
  const [replacing, setReplacing] = useState<Item | null>(null);
  const [renaming, setRenaming] = useState<Item | null>(null);
  const vaultUrl = agentId ? `/api/manage/vault?agent=${encodeURIComponent(agentId)}` : "/api/manage/vault";
  const load = useCallback(() => call<View>(vaultUrl).then(
    v => { setView(v); setError(null); },
    e => {
      const msg = e instanceof Error ? e.message : String(e);
      setError(/not found|HTTP 404/i.test(msg)
        ? `${actor} 当前未启用独立保险柜（如需管理主保险柜，请切换回主身份）。`
        : msg);
    },
  ), [vaultUrl, actor]);
  useEffect(() => {
    if (initialView !== undefined) return;
    load();
  }, [load, initialView]);

  const closeModals = useCallback(() => {
    setChangingPass(false);
    setAdding(null);
    setReplacing(null);
    setRenaming(null);
  }, []);

  useEffect(() => {
    if (!changingPass && !adding && !replacing && !renaming) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") closeModals(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [changingPass, adding, replacing, renaming, closeModals]);

  async function act(body: object, okText?: string) {
    setBusy(true); setError(null);
    try { await call(vaultUrl, body); if (okText) showToast(okText, "ok"); await load(); return true; }
    catch (e) {
      const msg = (e as Error).message;
      setError(msg);
      showToast(msg, "bad");
      return false;
    }
    finally { setBusy(false); }
  }
  async function onPassphrase(event: FormEvent<HTMLFormElement>, action: "init" | "unlock") {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const passphrase = String(data.get("passphrase") ?? "");
    if (action === "init" && passphrase !== String(data.get("confirm") ?? "")) { setError("两次口令不一样"); return; }
    if (await act({ action, passphrase, hours: Number(data.get("hours") || 12) }, action === "init" ? "口令已设置，保险柜已解锁。口令忘了就打不开，请记好。" : "已解锁。")) form.reset();
  }
  async function onChangePassphrase(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const old = String(data.get("old") ?? "");
    const nextPass = String(data.get("new") ?? "");
    if (nextPass !== String(data.get("confirm") ?? "")) { setError("两次新口令不一样"); return; }
    if (await act({ action: "passphrase", old, new: nextPass }, "口令已修改。")) {
      form.reset();
      setChangingPass(false);
    }
  }
  async function onPut(event: FormEvent<HTMLFormElement>, kind: Kind, id?: string) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const ok = await act({ action: "put", item: { id, kind, label: String(data.get("label") ?? ""), owner: normalizeOwnerInput(String(data.get("owner") ?? "")), fields: fieldsOf(form, kind) } },
      id ? "已替换。" : "已存入。");
    if (ok) { form.reset(); setAdding(null); setReplacing(null); }
  }
  async function onRename(event: FormEvent<HTMLFormElement>, item: Item) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const label = String(data.get("label") ?? "").trim();
    const owner = normalizeOwnerInput(String(data.get("owner") ?? ""));
    if (!label) { setError("名字不能为空"); return; }
    if (await act({ action: "rename", id: item.id, label, owner }, "已更新。")) {
      form.reset();
      setRenaming(null);
    }
  }

  const vaultItems = Array.isArray(view?.items) ? view.items : [];
  const showSearch = Boolean(view && vaultItems.length >= VAULT_SEARCH_THRESHOLD);
  const visibleItems = view ? (showSearch ? filterVaultItems(vaultItems, query) : vaultItems) : [];

  return (
    <div className="grid gap-4 px-4 py-4">
      {requestId && <SecureForm requestId={requestId} unlocked={Boolean(view?.unlocked)} agentId={agentId} agentName={actor} onDone={load} />}
      <DirectInput agentId={agentId || null} agentName={actor} />
      <section className="mg-card grid gap-3 rounded p-4">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="font-semibold">保险柜{agentName ? ` · ${agentName}` : ""}</h2>
          {view && <span className={`text-sm ${view.unlocked ? "text-[var(--mg-ok)]" : "mg-mute"}`}>
            {!view.initialized ? "还没设置口令" : view.unlocked ? `已解锁，到 ${when(view.lock_at)} 自动上锁` : "已上锁"}
          </span>}
          {view?.unlocked && <button type="button" className={button} disabled={busy} onClick={() => act({ action: "lock" }, "已上锁。")}>现在上锁</button>}
          {view?.initialized && <button type="button" className={button} disabled={busy} onClick={() => { closeModals(); setChangingPass(true); }}>改口令</button>}
        </div>
        <p className="mg-mute text-sm">卡、网站登录和 API Key 加密存在 NAS 上，用你的口令解锁。值存进去以后不能再看，只能改名、整条替换或删除；{actor}只看到名字、网站和末四位。网关重启后需要重新解锁。</p>
        {view && !view.initialized && (
          <form onSubmit={e => onPassphrase(e, "init")} className="flex flex-wrap items-end gap-2">
            <label className="grid gap-1 text-sm">设置口令（至少 8 位）<input name="passphrase" type="password" required minLength={8} className={input} autoComplete="new-password" /></label>
            <label className="grid gap-1 text-sm">再输一次<input name="confirm" type="password" required className={input} autoComplete="new-password" /></label>
            <button type="submit" className={primaryButton} disabled={busy}>设置并解锁</button>
          </form>
        )}
        {view?.initialized && !view.unlocked && (
          <form onSubmit={e => onPassphrase(e, "unlock")} className="flex flex-wrap items-end gap-2">
            <label className="grid gap-1 text-sm">口令<input name="passphrase" type="password" required className={input} autoComplete="current-password" /></label>
            <label className="grid gap-1 text-sm">解锁多久
              <select name="hours" defaultValue="12" className={input}>
                <option value="1">1 小时</option><option value="4">4 小时</option><option value="12">12 小时</option><option value="24">24 小时</option>
              </select>
            </label>
            <button type="submit" className={primaryButton} disabled={busy}>解锁</button>
          </form>
        )}
        {error && <p className="text-sm text-[var(--mg-bad)]">{error}</p>}
      </section>

      {view?.initialized && (
        <section className="mg-card grid gap-3 rounded p-4">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-medium">条目（{vaultItems.length}）</h3>
            {(["card", "login", "secret"] as const).map(kind => (
              <button key={kind} type="button" className={button} disabled={!view.unlocked || busy} onClick={() => { closeModals(); setAdding(kind); }}>
                + {KIND_LABEL[kind]}
              </button>
            ))}
            {!view.unlocked && <span className="mg-mute text-sm">解锁后才能新增、改名或替换</span>}
          </div>
          {showSearch && (
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索名字、网站、末四位或归属…"
              aria-label="筛选保险柜条目"
              className={`${input} w-full max-w-sm`}
            />
          )}
          {vaultItems.length === 0 ? <p className="mg-mute text-sm">还没有条目。</p> : visibleItems.length === 0 ? (
            <p className="mg-mute text-sm">没有匹配「{query}」的条目。</p>
          ) : (
            <ul className="grid gap-2">
              {visibleItems.map(item => (
                <li key={item.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded border border-[var(--mg-line)] px-3 py-2 text-sm">
                  <span className="rounded bg-[var(--pb-hover)] px-1.5 text-xs">{KIND_LABEL[item.kind]}</span>
                  <span className="font-medium">{item.label}</span>
                  {item.tail && <span className="mg-mute tabular-nums">••••{item.tail}</span>}
                  {item.host && <span className="mg-mute">{item.host}{item.username ? ` · ${item.username}` : ""}</span>}
                  {item.name && <span className="mg-mute">{item.name}</span>}
                  <span className="mg-mute">属于 {ownerLabel(item.owner)}</span>
                  <span className="mg-mute">最近使用 {item.last_used_at ? when(item.last_used_at) : "从未"}</span>
                  <span className="ml-auto flex gap-2">
                    <button type="button" className={button} disabled={!view.unlocked || busy} onClick={() => { closeModals(); setRenaming(item); }}>改名</button>
                    <button type="button" className={button} disabled={!view.unlocked || busy} onClick={() => { closeModals(); setReplacing(item); }}>替换</button>
                    <button type="button" className={button} disabled={busy}
                      onClick={async () => {
                        const ok = await ask({
                          title: `删除「${item.label}」？`,
                          message: "删除后将无法恢复该保险柜条目。",
                          confirmLabel: "删除",
                          danger: true,
                        });
                        if (ok) void act({ action: "remove", id: item.id }, "已删除。");
                      }}>删除</button>
                  </span>
                </li>
              ))}
            </ul>
          )}
          <p className="mg-mute text-xs">API Key 目前只是存着；把管理台 › 模型 › API Key 迁进保险柜是后续一步，迁之前模型仍用原来的 key。</p>
        </section>
      )}

      {view?.initialized && changingPass && (
        <ModalFrame title="修改保险柜口令" onClose={() => setChangingPass(false)}>
          <form onSubmit={onChangePassphrase} className="grid gap-3">
            <label className="grid gap-1 text-sm">原口令<input name="old" type="password" required className={input} autoComplete="current-password" /></label>
            <label className="grid gap-1 text-sm">新口令（至少 8 位）<input name="new" type="password" required minLength={8} className={input} autoComplete="new-password" /></label>
            <label className="grid gap-1 text-sm">再输一次<input name="confirm" type="password" required className={input} autoComplete="new-password" /></label>
            <div className="flex justify-end gap-2">
              <button type="button" className={button} onClick={() => setChangingPass(false)} disabled={busy}>取消</button>
              <button type="submit" className={primaryButton} disabled={busy}>确认修改</button>
            </div>
          </form>
        </ModalFrame>
      )}

      {view?.initialized && renaming && (
        <ModalFrame title={`修改「${renaming.label}」的名字或归属`} onClose={() => setRenaming(null)}>
          <form key={`rename-${renaming.id}`} onSubmit={e => onRename(e, renaming)} className="grid gap-3">
            <label className="grid gap-1 text-sm">名字<input name="label" required defaultValue={renaming.label} className={input} /></label>
            <label className="grid gap-1 text-sm">属于谁<input name="owner" defaultValue={renaming.owner === "self" ? "本人" : renaming.owner} placeholder="留空默认本人" className={input} /></label>
            <div className="flex justify-end gap-2">
              <button type="button" className={button} onClick={() => setRenaming(null)} disabled={busy}>取消</button>
              <button type="submit" className={primaryButton} disabled={busy}>保存</button>
            </div>
          </form>
        </ModalFrame>
      )}

      {view?.initialized && (adding || replacing) && (
        <ModalFrame
          title={replacing ? `替换「${replacing.label}」的内容` : `新增${KIND_LABEL[adding!]}`}
          onClose={() => { setAdding(null); setReplacing(null); }}
        >
          <form key={replacing ? `replace-${replacing.id}` : `add-${adding}`} onSubmit={e => onPut(e, replacing?.kind ?? adding!, replacing?.id)} className="grid gap-3">
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="grid gap-1 text-sm">名字<input name="label" required defaultValue={replacing?.label} placeholder={adding === "card" ? "招行信用卡" : adding === "login" ? "淘宝" : "DeepSeek 主账号"} className={input} /></label>
              <label className="grid gap-1 text-sm">属于谁<input name="owner" defaultValue={!replacing?.owner || replacing.owner === "self" ? "本人" : replacing.owner} placeholder="留空默认本人" className={input} /></label>
            </div>
            <VaultFields kind={replacing?.kind ?? adding!} host={replacing?.host} inputClassName={input} />
            <div className="flex justify-end gap-2">
              <button type="button" className={button} onClick={() => { setAdding(null); setReplacing(null); }} disabled={busy}>取消</button>
              <button type="submit" className={primaryButton} disabled={busy}>{replacing ? "替换" : "存入"}</button>
            </div>
          </form>
        </ModalFrame>
      )}
      {dialog}
    </div>
  );
}
