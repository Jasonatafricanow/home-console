"use client";

import { useCallback, useEffect, useState } from "react";
import { useConfirm } from "@/components/ConfirmDialog";
import { showToast } from "@/lib/toast";
import { readJson } from "./ui";

/**
 * 管理 › 模型 › API Key (11-24): add, replace, test, disable and delete model API keys from here.
 * The gateway keeps them (provider-keys.json, mode 600) and puts each into its environment under its name,
 * so a provider's "$NAME" and the Gemini picker use it from the next call; nothing restarts.
 * A pasted key goes in once and never comes back: only its last 4 characters show.
 * Keys still in model.env are listed read-only; replacing one here takes it over (model.env becomes the fallback).
 */

interface Check { ok: boolean; error?: string; text?: string; model?: string; at?: string; ms?: number }
interface Row {
  name: string; source: "store" | "env"; tail: string; enabled: boolean; usedBy: string[];
  provider?: string; account?: string; tier?: string; note?: string; expires?: string;
  updatedAt?: string; check?: Check | null; envFallback?: boolean;
}
interface Provider { id: string; title: string; apiKey: string | null }
type KeyState = "ok" | "over_budget" | "exhausted";
interface KeyBudget { spentUsd: number; limit: number | null; currency: "USD" | "CNY"; spent: number | null; remaining: number | null; state: KeyState; reason: string | null; since: string | null }
interface Switch { at: string; scope: string; from: string | null; to: string | null; reason: string }
interface Budget { month: string; usdCny: number; order: Record<string, string[]>; switches: Switch[]; active: Record<string, string | null>; keys: Record<string, KeyBudget> }
interface View { keys: Row[]; providers: Provider[]; budget?: Budget }
interface Draft { name: string; value: string; provider: string; account: string; tier: string; note: string; expires: string; baseUrl: string; named: boolean }

const TIERS: [string, string][] = [["paid", "付费"], ["free", "免费"], ["plan", "订阅/plan"], ["credit", "赠金"]];
const tierLabel = (tier?: string) => TIERS.find(([t]) => t === tier)?.[1] ?? tier ?? "";
const button = "min-h-8 rounded border border-[var(--mg-line)] px-2.5 text-sm disabled:opacity-40";
const input = "rounded border border-[var(--mg-line)] bg-[var(--mg-card)] px-2 py-1 text-sm";
const empty: Draft = { name: "", value: "", provider: "", account: "", tier: "paid", note: "", expires: "", baseUrl: "", named: false };

// The name a key gets unless typed: Gemini's picker reads GEMINI_KEY_<ACCOUNT>_<PAID|FREE>; others <PROVIDER>_API_KEY[_<ACCOUNT>].
// A new key never lands on a taken name by default (that would replace it): _2, _3… are added. Replacing is 换 key.
export function suggestName(provider: string, account: string, tier: string, taken: ReadonlySet<string> = new Set()): string {
  const part = (s: string) => s.trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  if (provider === "google") return `GEMINI_KEY_${part(account) || "MAIN"}_${tier === "free" ? "FREE" : "PAID"}`;
  const base = part(provider) || "NEW";
  const name = part(account) ? `${base}_API_KEY_${part(account)}` : `${base}_API_KEY`;
  let n = 2;
  let free = name;
  while (taken.has(free)) free = `${name}_${n++}`;
  return free;
}

async function post<T>(body: object, agentId?: string): Promise<T> {
  const q = agentId ? `?agent=${encodeURIComponent(agentId)}` : "";
  const res = await fetch(`/api/manage/keys${q}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await readJson(res);
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `HTTP ${res.status}`);
  return data as T;
}

// Amounts under a tenth of a cent read "<$0.001", not a misleading "$0.000".
const money = (value: number, currency: string) => {
  const sign = currency === "CNY" ? "¥" : "$";
  if (value === 0) return sign + "0";
  if (value < 0.001) return "<" + sign + "0.001";
  return sign + (value >= 1 ? value.toFixed(2) : value.toFixed(3));
};
// The monthly-budget line of one key, and what it is doing now: in use, standby, stopped over budget, credit used up.
function budgetLine(b: KeyBudget | undefined, inUse: boolean, standby: boolean) {
  if (!b) return null;
  const spent = b.limit ? `本月 ${money(b.spent ?? 0, b.currency)} / ${money(b.limit, b.currency)} · 剩 ${money(b.remaining ?? 0, b.currency)}`
    : b.spentUsd > 0 ? `本月 ${money(b.spentUsd, "USD")} · 无上限` : "";
  const status = b.state === "over_budget" ? <span className="text-[var(--mg-bad)]">超预算停用</span>
    : b.state === "exhausted" ? <span className="text-[var(--mg-bad)]" title={when(b.since ?? undefined)}>额度耗尽：{b.reason}</span>
    : inUse ? <span className="text-[var(--mg-ok)]">在用</span> : standby ? <span className="mg-mute">备用</span> : null;
  if (!spent && !status) return null;
  return <span className="flex flex-wrap gap-2">{status}{spent && <span className="mg-mute tabular-nums">{spent}</span>}</span>;
}

const when = (at?: string) => (at ? new Date(at).toLocaleString("zh-CN", { hour12: false }) : "");
const checkLine = (check?: Check | null) => !check ? <span className="mg-mute">未测试</span>
  : <span className={check.ok ? "text-[var(--mg-ok)]" : "text-[var(--mg-bad)]"} title={when(check.at)}>
      {check.ok ? `✓ ${check.text || check.model || "可用"}` : `✗ ${check.error || "失败"}`}
    </span>;

export function ApiKeys({ agentId, agentName, onUse, onChanged }: { agentId?: string; agentName?: string; onUse?: (provider: string, name: string) => void; onChanged?: () => void }) {
  const { ask, dialog } = useConfirm();
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [tested, setTested] = useState<Check | null>(null);
  const [rowTests, setRowTests] = useState<Record<string, Check>>({});
  const [budgetDraft, setBudgetDraft] = useState<{ name: string; limit: string; currency: "USD" | "CNY" } | null>(null);
  const [rate, setRate] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const q = agentId ? `?agent=${encodeURIComponent(agentId)}` : "";
      const res = await fetch(`/api/manage/keys${q}`, { cache: "no-store" });
      const data = await readJson(res) as View & { error?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setView(data as View);
      setError(null);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, [agentId]);
  useEffect(() => { void load(); }, [load]);

  const providerOf = (id: string) => view?.providers.find((p) => p.id === id);
  const name = draft ? (draft.named ? draft.name : suggestName(draft.provider, draft.account, draft.tier, new Set(view?.keys.map((k) => k.name)))) : "";
  const known = draft ? Boolean(providerOf(draft.provider)) : false;
  const replacing = view?.keys.find((k) => k.name === name);

  const change = (patch: Partial<Draft>) => { setDraft((prev) => prev && { ...prev, ...patch }); setTested(null); };

  const testDraft = async () => {
    if (!draft) return;
    setBusy("test");
    try { setTested(await post<Check>({ action: "test", key: { name, value: draft.value, provider: draft.provider, baseUrl: known ? "" : draft.baseUrl } }, agentId)); }
    catch (e) { setTested({ ok: false, error: e instanceof Error ? e.message : String(e) }); }
    finally { setBusy(null); }
  };

  const save = async () => {
    if (!draft) return;
    if (!tested?.ok) {
      const ok = await ask({
        title: tested ? "测试未通过，仍要保存？" : "尚未测试，直接保存？",
        message: tested
          ? "刚才的连通性测试未通过，继续保存可能会导致模型调用报错。"
          : "建议先点「测试」确认 Key 可用后再保存。",
        confirmLabel: "仍然保存",
      });
      if (!ok) return;
    }
    setBusy("save");
    try {
      const result = await post<{ ok: boolean; error?: string; name: string; tail: string; replaced: boolean }>({ action: "put",
        key: { name, value: draft.value, provider: draft.provider, account: draft.account, tier: draft.tier, note: draft.note, expires: draft.expires } }, agentId);
      if (!result.ok) throw new Error(result.error);
      const p = providerOf(draft.provider);
      const used = p?.apiKey === `$${result.name}` || draft.provider === "google";
      showToast(`已保存 ${result.name}（…${result.tail}），立即生效。` + (used ? "" : p ? `供应商 ${p.id} 可在「模型」页改用 $${result.name}。` : `在「模型」页填 $${result.name} 即可引用。`), "ok");
      setDraft(null);
      setTested(null);
      await load();
      onChanged?.();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
      showToast(`保存 Key 失败：${msg}`, "bad");
    }
    finally { setBusy(null); }
  };

  const act = async (label: string, body: object) => {
    setBusy(label);
    try {
      const result = await post<{ ok: boolean; error?: string; fallback?: string | null }>(body, agentId);
      if (!result.ok) throw new Error(result.error);
      await load();
      onChanged?.();
      setError(null);
      return result;
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); return null; }
    finally { setBusy(null); }
  };

  const testRow = async (row: Row) => {
    setBusy(`test-${row.name}`);
    try {
      const result = await post<Check>({ action: "test", key: { name: row.name, provider: row.provider || (row.name.startsWith("GEMINI_") ? "google" : guessProvider(row.name)) } }, agentId);
      setRowTests((prev) => ({ ...prev, [row.name]: result }));
      if (row.source === "store") await load();
    } catch (e) { setRowTests((prev) => ({ ...prev, [row.name]: { ok: false, error: e instanceof Error ? e.message : String(e) } })); }
    finally { setBusy(null); }
  };
  // A model.env key has no provider recorded: the provider whose apiKey names it.
  const guessProvider = (keyName: string) => view?.providers.find((p) => p.apiKey === `$${keyName}`)?.id ?? "";

  if (!view) return error ? <p className="text-sm text-[var(--mg-warn)]">API Key：{error}</p> : null;
  const budget = view.budget;
  // A model.env key carries no provider: the one whose apiKey names it, or whose backup order holds it.
  const rowProvider = (row: Row) => row.provider || (row.name.startsWith("GEMINI_") ? "google" : guessProvider(row.name))
    || Object.entries(budget?.order ?? {}).find(([, names]) => names.includes(row.name))?.[0] || "";
  const active = new Set(Object.values(budget?.active ?? {}).filter(Boolean));
  const ordered = new Set(Object.values(budget?.order ?? {}).flat());
  // Backups a provider can take: its own keys, and keys no provider claims yet (a model.env key with no provider).
  const candidates = (id: string) => view.keys.filter((k) => k.enabled && (rowProvider(k) === id || (!rowProvider(k) && id !== "google"))).map((k) => k.name);
  const switchable = view.providers.filter((p) => (budget?.order[p.id]?.length ?? 0) > 0 || candidates(p.id).filter((n) => p.apiKey !== `$${n}`).length > 0);
  const setOrder = (provider: string, names: string[]) => void act(`order-${provider}`, { action: "order", provider, names });

  return (
    <section>
      <div className="mb-2 flex items-center gap-2">
        <h2 className="font-medium">API Key <span className="mg-mute text-xs font-normal">保存即生效，不用重启；只显示末 4 位</span></h2>
        <button type="button" className={`${button} ml-auto`} onClick={() => { setDraft({ ...empty, provider: view.providers[0]?.id ?? "" }); setTested(null); }}>＋ 加 key</button>
      </div>
      {error && <p className="mb-2 text-sm text-[var(--mg-bad)]">{error}</p>}

      {draft && (
        <div className="mg-card mb-3 grid gap-2 rounded-lg p-3 sm:grid-cols-2">
          <label className="grid gap-1 text-xs">供应商
            <select className={input} value={known || !draft.provider ? draft.provider : "__new"} onChange={(e) => change({ provider: e.target.value === "__new" ? "" : e.target.value })}>
              {view.providers.map((p) => <option key={p.id} value={p.id}>{p.title}（{p.id}）</option>)}
              <option value="__new">新供应商…</option>
            </select></label>
          {!known && (
            <>
              <label className="grid gap-1 text-xs">新供应商 ID（之后在「模型」页建同名供应商）<input className={input} value={draft.provider} placeholder="如 siliconflow" onChange={(e) => change({ provider: e.target.value })} /></label>
              <label className="grid gap-1 text-xs sm:col-span-2">Base URL（只用来测试）<input className={input} value={draft.baseUrl} placeholder="https://api.example.com/v1" onChange={(e) => change({ baseUrl: e.target.value })} /></label>
            </>
          )}
          <label className="grid gap-1 text-xs">账号（谁的 key）<input className={input} value={draft.account} placeholder="如 main" onChange={(e) => change({ account: e.target.value })} /></label>
          <label className="grid gap-1 text-xs">层<select className={input} value={draft.tier} onChange={(e) => change({ tier: e.target.value })}>
            {(draft.provider === "google" ? TIERS.slice(0, 2) : TIERS).map(([t, label]) => <option key={t} value={t}>{label}</option>)}</select></label>
          <label className="grid gap-1 text-xs sm:col-span-2">Key（粘贴，保存后不再显示）
            <input className={input} type="password" autoComplete="new-password" value={draft.value} onChange={(e) => change({ value: e.target.value })} /></label>
          <label className="grid gap-1 text-xs">名字（模型里写 $名字 引用）
            <input className={`${input} font-mono`} value={name} onChange={(e) => change({ name: e.target.value.toUpperCase(), named: true })} /></label>
          <label className="grid gap-1 text-xs">到期日<input className={input} value={draft.expires} placeholder="可空，如 2026-12-31" onChange={(e) => change({ expires: e.target.value })} /></label>
          <label className="grid gap-1 text-xs sm:col-span-2">备注<input className={input} value={draft.note} placeholder="可空" onChange={(e) => change({ note: e.target.value })} /></label>
          {replacing && <p className="text-xs text-[var(--mg-warn)] sm:col-span-2">已有 {name}（…{replacing.tail}{replacing.source === "env" ? "，在 model.env" : ""}）：保存会换成新 key{replacing.usedBy.length ? `，${replacing.usedBy.join("、")} 会跟着换` : ""}。</p>}
          <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
            <button type="button" className={button} disabled={busy !== null || !draft.value.trim()} onClick={() => void testDraft()}>{busy === "test" ? "测试中…" : "测试"}</button>
            <button type="button" className={button} disabled={busy !== null || !draft.value.trim() || !draft.provider.trim()} onClick={() => void save()}>{busy === "save" ? "保存中…" : "保存"}</button>
            <button type="button" className={button} onClick={() => { setDraft(null); setTested(null); }}>取消</button>
            {tested && <span className="text-xs">{checkLine(tested)}</span>}
          </div>
          <p className="mg-mute text-xs sm:col-span-2">测试：Gemini 发一句「好」（付费 key 计费，几分钱以内）；其他供应商只列一次模型清单，不花钱。</p>
        </div>
      )}

      <div className="space-y-1">
        {view.keys.map((row) => {
          const test = rowTests[row.name] ?? row.check;
          const provider = rowProvider(row);
          const p = providerOf(provider);
          return (
            <div key={row.name} className={`mg-card flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg px-3 py-2 text-xs ${row.enabled ? "" : "opacity-60"}`}>
              <span className="font-mono text-sm">{row.name}</span>
              <span className="mg-mute font-mono">…{row.tail}</span>
              {provider && <span>{p?.title ?? provider}</span>}
              {(row.account || row.tier) && <span className="mg-mute">{[row.account, tierLabel(row.tier)].filter(Boolean).join(" · ")}</span>}
              <span className="mg-mute">{row.source === "env" ? "model.env（只读）" : row.enabled ? "界面添加" : "已停用"}{row.source === "store" && row.envFallback ? " · model.env 有备用" : ""}</span>
              {row.expires && <span className="mg-mute">到期 {row.expires}</span>}
              <span className="mg-mute">{row.usedBy.length ? `在用：${row.usedBy.join("、")}` : "没人用"}</span>
              {checkLine(test)}
              {row.enabled && budgetLine(budget?.keys[row.name], row.usedBy.length > 0 || active.has(row.name),
                ordered.has(row.name) || (provider === "google" && !row.name.endsWith("_FREE")))}
              {row.note && <span className="mg-mute w-full">{row.note}</span>}
              {budgetDraft?.name === row.name && (
                <span className="flex w-full flex-wrap items-center gap-2">
                  每月上限
                  <input className={`${input} w-24`} inputMode="decimal" value={budgetDraft.limit} placeholder="不限"
                    onChange={(e) => setBudgetDraft({ ...budgetDraft, limit: e.target.value })} />
                  <select className={input} value={budgetDraft.currency} onChange={(e) => setBudgetDraft({ ...budgetDraft, currency: e.target.value as "USD" | "CNY" })}>
                    <option value="USD">USD</option><option value="CNY">CNY</option></select>
                  <button type="button" className={button} disabled={busy !== null} onClick={() => {
                    const raw = budgetDraft.limit.trim();
                    const limit = raw === "" ? null : Number(raw);
                    if (limit !== null && (!Number.isFinite(limit) || limit < 0)) { setError("每月上限要填非负数字，或留空表示不限"); return; }
                    void act(`budget-${row.name}`, { action: "budget", name: row.name, limit, currency: budgetDraft.currency }).then((r) => r && setBudgetDraft(null));
                  }}>保存</button>
                  <button type="button" className={button} onClick={() => setBudgetDraft(null)}>取消</button>
                  <span className="mg-mute">留空=不限；到 80% {agentName || "网关"}提醒，到上限自动停用、换下一把</span>
                </span>
              )}
              <span className="ml-auto flex flex-wrap gap-1.5">
                <button type="button" className={button} disabled={busy !== null} onClick={() => void testRow(row)}>{busy === `test-${row.name}` ? "测试中…" : "测试"}</button>
                <button type="button" className={button} disabled={busy !== null} onClick={() => {
                  const b = budget?.keys[row.name];
                  setBudgetDraft({ name: row.name, limit: b?.limit ? String(b.limit) : "", currency: b?.currency ?? "USD" });
                }}>预算</button>
                {budget?.keys[row.name]?.state === "exhausted" && (
                  <button type="button" className={button} disabled={busy !== null} title="充值后点这里，下一次调用先用它"
                    onClick={() => void act(`restore-${row.name}`, { action: "restore", name: row.name })}>恢复</button>
                )}
                <button type="button" className={button} disabled={busy !== null} onClick={() => {
                  setDraft({ ...empty, name: row.name, named: true, provider, account: row.account ?? "", tier: row.tier || (row.name.endsWith("_FREE") ? "free" : "paid"), note: row.note ?? "", expires: row.expires ?? "" });
                  setTested(null);
                }}>换 key</button>
                {onUse && p && provider !== "google" && p.apiKey !== `$${row.name}` && row.enabled && (
                  <button type="button" className={button} onClick={() => { onUse(provider, row.name); showToast(`供应商 ${provider} 改用 $${row.name}：请点击「保存」生效。`, "info"); }}>给 {provider} 用</button>
                )}
                {row.source === "store" && (
                  <button type="button" className={button} disabled={busy !== null} onClick={() => void act(`en-${row.name}`, { action: "enable", name: row.name, enabled: !row.enabled })}>{row.enabled ? "停用" : "启用"}</button>
                )}
                {row.source === "store" && (
                  <button type="button" className={button} disabled={busy !== null} onClick={async () => {
                    const ok = await ask({
                      title: `删除 ${row.name}（…${row.tail}）？`,
                      message: row.envFallback ? "删除后会回退到 model.env 中的备用值。" : "删了就没有了，后续需要重新粘贴。",
                      confirmLabel: "删除",
                      danger: true,
                    });
                    if (!ok) return;
                    const r = await act(`rm-${row.name}`, { action: "remove", name: row.name });
                    if (r) showToast(`已删除 ${row.name}` + (r.fallback ? "，已回退到 model.env 的值" : ""), "ok");
                  }}>删除</button>
                )}
              </span>
            </div>
          );
        })}
        {view.keys.length === 0 && <p className="mg-mute text-sm">还没有 key。</p>}
      </div>

      {budget && (
        <div className="mt-3 space-y-2 text-xs">
          <h3 className="text-sm font-medium">用尽后换哪把 <span className="mg-mute font-normal">超预算或报额度用完（402、配额类 429、余额不足）时，回答开始前换下一把；503 过载和限速不换</span></h3>
          {switchable.map((p) => {
            const order = budget.order[p.id] ?? [];
            const rest = candidates(p.id).filter((name) => !order.includes(name) && p.apiKey !== `$${name}`);
            const first = p.id === "google" ? "每个模型选中的 key" : p.apiKey ?? "供应商的 key";
            return (
              <div key={p.id} className="mg-card flex flex-wrap items-center gap-1.5 rounded-lg px-3 py-2">
                <span className="font-medium">{p.title}</span>
                <span className="mg-mute">{first} →</span>
                {order.map((name, i) => (
                  <span key={name} className="flex items-center gap-0.5 rounded border border-[var(--mg-line)] px-1.5 py-0.5 font-mono">
                    {i + 1}. {name}
                    {i > 0 && <button type="button" className="px-1" aria-label="往前" disabled={busy !== null}
                      onClick={() => setOrder(p.id, [...order.slice(0, i - 1), name, order[i - 1], ...order.slice(i + 1)])}>↑</button>}
                    <button type="button" className="px-1" aria-label="移出" disabled={busy !== null} onClick={() => setOrder(p.id, order.filter((n) => n !== name))}>×</button>
                  </span>
                ))}
                {order.length === 0 && <span className="mg-mute">{p.id === "google" ? "没排：先其他付费 key，再免费 key；都用完就提示没额度" : "没排：不换，直接报错"}</span>}
                {rest.length > 0 && (
                  <select className={input} value="" disabled={busy !== null} onChange={(e) => e.target.value && setOrder(p.id, [...order, e.target.value])}>
                    <option value="">＋ 备选</option>
                    {rest.map((name) => <option key={name} value={name}>{name}</option>)}
                  </select>
                )}
              </div>
            );
          })}
          {budget.switches[0] && (
            <p className="mg-mute">最近切换：{when(budget.switches[0].at)} {budget.switches[0].scope}：{budget.switches[0].from ?? "无"} → {budget.switches[0].to ?? "无可用 key"}（{budget.switches[0].reason}）</p>
          )}
          <p className="mg-mute flex flex-wrap items-center gap-2">
            {budget.month} 的花费按每次回答的 token 用量和单价累计（USD），重启不清零；月初从零算。
            <span>1 USD =</span>
            <input className={`${input} w-16`} inputMode="decimal" value={rate ?? String(budget.usdCny)} onChange={(e) => setRate(e.target.value)} />
            <span>CNY</span>
            {rate !== null && <button type="button" className={button} disabled={busy !== null}
              onClick={() => {
                const usdCny = Number(rate.trim());
                if (!Number.isFinite(usdCny) || usdCny <= 0) { setError("汇率要填大于 0 的数字"); return; }
                void act("rate", { action: "rate", usdCny }).then((r) => r && setRate(null));
              }}>保存汇率</button>}
          </p>
        </div>
      )}
      {/* The providers' API Key fields below offer these names. */}
      <datalist id="mg-key-names">{view.keys.filter((k) => k.enabled).map((k) => <option key={k.name} value={`$${k.name}`} />)}</datalist>
      {dialog}
    </section>
  );
}
