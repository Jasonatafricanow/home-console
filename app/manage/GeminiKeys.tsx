"use client";

import { useCallback, useEffect, useState } from "react";
import { readJson } from "./ui";

/**
 * 管理 › 模型 › Gemini key: which key each Gemini model calls with, picked in three steps
 * (model → paid / free → account). The gateway holds the keys; only their last 4 characters show here.
 * The credit ledger is typed in by hand: the Gemini API does not report credits or balance.
 */

type Tier = "paid" | "free";
interface Check { ok: boolean; status?: number; error?: string; text?: string; model: string; ms: number; at: string }
interface Ledger { credit?: string; expires?: string; balance?: string; note?: string; source?: string; at?: string }
interface Account { account: string; keys: { tier: Tier; tail: string; check: Check | null }[]; ledger: Ledger | null }
interface Pick { account: string; tier: Tier; tail: string }
interface View { accounts: Account[]; models: { id: string; name?: string; paidOnly: boolean; selected: Pick | null; explicit: boolean }[] }

const TIER_LABEL: Record<Tier, string> = { paid: "付费", free: "免费" };
const button = "min-h-8 rounded border border-[var(--mg-line)] px-2.5 text-sm disabled:opacity-40";
const input = "rounded border border-[var(--mg-line)] bg-[var(--mg-card)] px-2 py-1 text-sm";
const LEDGER_FIELDS: [keyof Ledger, string][] = [["credit", "赠金额"], ["expires", "到期日"], ["balance", "当前余额"], ["note", "备注"]];

async function post<T>(body: object, agentId?: string): Promise<T> {
  const q = agentId ? `?agent=${encodeURIComponent(agentId)}` : "";
  const res = await fetch(`/api/manage/gemini${q}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await readJson(res) as { ok?: boolean; error?: string };
  if (!res.ok || data.ok === false) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data as T;
}

const checkLine = (check: Check | null) => !check ? <span className="mg-mute">未验证</span>
  : <span className={check.ok ? "text-[var(--mg-ok)]" : "text-[var(--mg-bad)]"} title={`${check.model} · ${new Date(check.at).toLocaleString("zh-CN", { hour12: false })}`}>
      {check.ok ? `✓ ${check.model} ${check.ms}ms` : `✗ ${check.model}：${check.error}`}
    </span>;

export function GeminiKeys({ agentId, agentName }: { agentId?: string; agentName?: string } = {}) {
  const actor = agentName || "当前助手";
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [model, setModel] = useState<string | null>(null);
  const [tier, setTier] = useState<Tier>("paid");
  const [busy, setBusy] = useState<string | null>(null);
  const [said, setSaid] = useState<{ model: string; ok: boolean; text?: string; error?: string; ms?: number; key?: Pick | null } | null>(null);
  const [ledgerDraft, setLedgerDraft] = useState<Record<string, Ledger>>({});

  const load = useCallback(async () => {
    try {
      const q = agentId ? `?agent=${encodeURIComponent(agentId)}` : "";
      const res = await fetch(`/api/manage/gemini${q}`, { cache: "no-store" });
      const data = await readJson(res) as View & { error?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setView(data as View);
      setError(null);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, [agentId]);
  useEffect(() => { void load(); }, [load]);

  const run = async (label: string, body: object) => {
    setBusy(label);
    try { await post(body, agentId); await load(); setError(null); return true; }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); return false; }
    finally { setBusy(null); }
  };

  const say = async (id: string) => {
    setBusy("say");
    setSaid(null);
    try { setSaid({ model: id, ...(await post<{ ok: boolean; text?: string; ms?: number; key?: Pick | null }>({ action: "say", model: id }, agentId)) }); }
    catch (e) { setSaid({ model: id, ok: false, error: e instanceof Error ? e.message : String(e) }); }
    finally { setBusy(null); }
  };

  if (!view) return error ? <p className="text-sm text-[var(--mg-warn)]">Gemini key：{error}</p> : null;
  if (view.accounts.length === 0) return null;
  const chosen = view.models.find((m) => m.id === model);

  return (
    <section>
      <h2 className="mb-2 font-medium">Gemini key <span className="mg-mute text-xs font-normal">模型 → 付费/免费 → 账号；只显示 key 末 4 位</span></h2>
      {error && <p className="mb-2 text-sm text-[var(--mg-bad)]">{error}</p>}

      <div className="mg-card space-y-1 rounded-lg p-2">
        {view.models.map((m) => (
          <button key={m.id} type="button" onClick={() => { setModel(model === m.id ? null : m.id); setTier(m.selected?.tier ?? "paid"); }}
            className={`flex w-full flex-wrap items-center gap-2 rounded px-2 py-1.5 text-left text-sm ${model === m.id ? "bg-[var(--mg-line)]" : ""}`}>
            <span className="font-mono">{m.id}</span>
            {m.paidOnly && <span className="mg-mute text-xs">仅付费</span>}
            <span className="mg-mute ml-auto text-xs">
              {m.selected ? `${m.selected.account} · ${TIER_LABEL[m.selected.tier]} · …${m.selected.tail}` : "无 key"}{m.explicit ? "" : "（默认）"} {model === m.id ? "▾" : "▸"}
            </span>
          </button>
        ))}
      </div>

      {chosen && (
        <div className="mg-card mt-2 space-y-2 rounded-lg p-3 text-sm">
          <div className="flex gap-2">
            {(["paid", "free"] as Tier[]).map((t) => (
              <button key={t} type="button" disabled={t === "free" && chosen.paidOnly}
                title={t === "free" && chosen.paidOnly ? "这个模型不开放免费层" : undefined}
                className={`${button} ${tier === t ? "bg-[var(--mg-fg)] text-[var(--mg-bg)]" : ""}`} onClick={() => setTier(t)}>{TIER_LABEL[t]} key</button>
            ))}
          </div>
          <div className="space-y-1">
            {view.accounts.map((a) => {
              const key = a.keys.find((k) => k.tier === tier);
              if (!key) return <p key={a.account} className="mg-mute text-xs">{a.account}：没有{TIER_LABEL[tier]} key</p>;
              const inUse = chosen.selected?.account === a.account && chosen.selected.tier === tier;
              return (
                <div key={a.account} className="flex flex-wrap items-center gap-2 rounded border border-[var(--mg-line)] px-2 py-1.5 text-xs">
                  <span className="font-medium">{a.account}</span>
                  <span className="mg-mute font-mono">…{key.tail}</span>
                  {checkLine(key.check)}
                  <span className="ml-auto flex gap-2">
                    {inUse ? <span className="text-[var(--mg-ok)]">使用中</span>
                      : <button type="button" className={button} disabled={busy !== null}
                          onClick={() => void run("select", { action: "select", model: chosen.id, tier, account: a.account })}>用这把</button>}
                    <button type="button" className={button} disabled={busy !== null}
                      onClick={() => void run(`check-${a.account}`, { action: "check", account: a.account, tier, model: chosen.id })}>
                      {busy === `check-${a.account}` ? "验证中…" : "验证"}</button>
                  </span>
                </div>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={button} disabled={busy !== null} onClick={() => void say(chosen.id)}>{busy === "say" ? `${actor}在想…` : `让${actor}说一句`}</button>
            {said?.model === chosen.id && (said.ok
              ? <span className="text-xs">「{said.text}」<span className="mg-mute">{said.ms}ms · {said.key?.account} {said.key && TIER_LABEL[said.key.tier]} …{said.key?.tail}</span></span>
              : <span className="text-xs text-[var(--mg-bad)]">{said.error}</span>)}
          </div>
          <p className="mg-mute text-xs">选中立即生效：下一次回复就用这把 key。验证会用这个模型发一句「好」（付费 key 计费，几分钱以内）；「让{actor}说一句」走一次性无痕会话，不进聊天记录、不写记忆。</p>
        </div>
      )}

      <h3 className="mb-1 mt-4 text-sm font-medium">赠金与余额 <span className="mg-mute text-xs font-normal">Gemini API 查不到，从 AI Studio / Cloud Billing 抄来</span></h3>
      <div className="space-y-2">
        {view.accounts.map((a) => {
          const draft = ledgerDraft[a.account];
          const shown = draft ?? a.ledger ?? {};
          return (
            <div key={a.account} className="mg-card rounded-lg p-2 text-xs">
              <div className="mb-1 flex flex-wrap items-center gap-2">
                <span className="font-medium">{a.account}</span>
                {a.keys.map((k) => <span key={k.tier} className="mg-mute">{TIER_LABEL[k.tier]} …{k.tail} {checkLine(k.check)}</span>)}
                {a.ledger?.at && !draft && <span className="mg-mute ml-auto">更新于 {new Date(a.ledger.at).toLocaleString("zh-CN", { hour12: false })}</span>}
              </div>
              <div className="grid gap-1 sm:grid-cols-4">
                {LEDGER_FIELDS.map(([field, label]) => (
                  <label key={field} className="grid gap-0.5">{label}
                    <input className={input} value={shown[field] ?? ""} placeholder="—"
                      onChange={(e) => setLedgerDraft((prev) => ({ ...prev, [a.account]: { ...shown, [field]: e.target.value } }))} /></label>
                ))}
              </div>
              {draft && (
                <div className="mt-1 flex gap-2">
                  <button type="button" className={button} disabled={busy !== null}
                    onClick={() => void run("ledger", { action: "ledger", account: a.account, fields: draft }).then((ok) => ok && setLedgerDraft((prev) => { const next = { ...prev }; delete next[a.account]; return next; }))}>保存</button>
                  <button type="button" className={button} onClick={() => setLedgerDraft((prev) => { const next = { ...prev }; delete next[a.account]; return next; })}>撤销</button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
