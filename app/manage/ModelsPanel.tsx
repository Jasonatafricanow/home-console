"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useConfirm } from "@/components/ConfirmDialog";
import { showToast } from "@/lib/toast";
import { readJson } from "./ui";

/**
 * 管理 › 模型: agent providers and the models on each, edited in models.json.
 * Saving reloads the gateway's catalog (no restart); the chat's /model picker and this console's chat
 * both list what the gateway loaded. Subscriptions (ChatGPT, Grok) and Gemini are the gateway's own and
 * shown read-only. API keys come back masked; leaving the mask keeps the saved key.
 */

interface ModelDef {
  id: string;
  name?: string;
  reasoning?: boolean;
  input?: string[];
  contextWindow?: number;
  maxTokens?: number;
  cost?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number };
  [key: string]: unknown;
}
interface ProviderDef { baseUrl?: string; api?: string; apiKey?: string; name?: string; models?: ModelDef[]; [key: string]: unknown }
interface ModelsJson { providers: Record<string, ProviderDef>; [key: string]: unknown }
interface GatewayProvider { id: string; title: string; configured: boolean; auth: boolean; subscription: boolean; models: { alias: string; id: string; name?: string }[] }
interface GatewayState {
  reload: { at: string; error: string | null; missing: string[]; count?: number };
  current: { provider: string; id: string } | null;
  defaultModel: { provider: string; id: string };
  taskModel: string;
  providers: GatewayProvider[];
}
interface Loaded { config: ModelsJson | null; fileError: string | null; gateway: GatewayState | null; gatewayError: string | null }
type TestResult = { ok: boolean; ms?: number; text?: string; error?: string; running?: boolean };

const APIS = ["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"];
const input = "rounded border border-[var(--mg-line)] bg-[var(--mg-card)] px-2 py-1 text-sm";
const button = "min-h-8 rounded border border-[var(--mg-line)] px-2.5 text-sm disabled:opacity-40";

async function call<T>(body: object, agentId?: string): Promise<T> {
  const q = agentId ? `?agent=${encodeURIComponent(agentId)}` : "";
  const res = await fetch(`/api/manage/models${q}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await readJson(res) as { error?: string };
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data as T;
}

const numberOrUndefined = (value: string) => {
  const n = Number(value);
  return value.trim() === "" || !Number.isFinite(n) ? undefined : n;
};

export function ModelsPanel({
  agentId,
  agentName,
  onDirtyChange,
}: {
  agentId?: string;
  agentName?: string;
  onDirtyChange?: (source: string, dirty: boolean) => void;
} = {}) {
  const { ask, dialog } = useConfirm();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [draft, setDraft] = useState<ModelsJson | null>(null);
  const [saved, setSaved] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [tests, setTests] = useState<Record<string, TestResult>>({});
  const [found, setFound] = useState<Record<string, { ids?: string[]; error?: string; running?: boolean }>>({});
  const [adding, setAdding] = useState<{ id: string; baseUrl: string; api: string; apiKey: string } | null>(null);
  const [newModel, setNewModel] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      const q = agentId ? `?agent=${encodeURIComponent(agentId)}` : "";
      const res = await fetch(`/api/manage/models${q}`, { cache: "no-store" });
      const data = await readJson(res) as Loaded & { error?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setLoaded(data);
      if (data.config) {
        setDraft(structuredClone(data.config));
        setSaved(JSON.stringify(data.config));
      }
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [agentId]);
  useEffect(() => { void load(); }, [load]);

  const dirty = draft !== null && JSON.stringify(draft) !== saved;
  useEffect(() => {
    onDirtyChange?.("models", dirty);
    return () => onDirtyChange?.("models", false);
  }, [dirty, onDirtyChange]);
  const providers = Object.entries(draft?.providers ?? {});
  const builtIn = (loaded?.gateway?.providers ?? []).filter((p) => !p.configured);
  const loadedIds = useMemo(() => new Set((loaded?.gateway?.providers ?? []).flatMap((p) => p.models.map((m) => `${p.id}/${m.id}`))), [loaded]);
  const current = loaded?.gateway?.current;
  // Models saved on disk: only those can be "not loaded" (a draft model is simply not saved yet).
  const savedKeys = useMemo(() => {
    const keys = new Set<string>();
    if (!saved) return keys;
    for (const [id, provider] of Object.entries((JSON.parse(saved) as ModelsJson).providers ?? {})) {
      for (const model of provider.models ?? []) keys.add(`${id}/${model.id}`);
    }
    return keys;
  }, [saved]);

  const edit = (mutate: (next: ModelsJson) => void) => setDraft((prev) => {
    if (!prev) return prev;
    const next = structuredClone(prev);
    mutate(next);
    return next;
  });
  const editProvider = (id: string, patch: Partial<ProviderDef>) => edit((next) => {
    const provider = next.providers[id];
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined || value === "") delete provider[key];
      else provider[key] = value;
    }
  });
  const editModel = (id: string, index: number, patch: Partial<ModelDef>) => edit((next) => {
    const model = next.providers[id].models![index];
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined || value === "") delete model[key];
      else model[key] = value;
    }
  });

  const save = async () => {
    if (!draft) return;
    setBusy(true);
    try {
      const result = await call<{ reload?: GatewayState["reload"]; reloadError?: string }>({ action: "save", config: draft }, agentId);
      if (result.reloadError) showToast(`已保存，但网关没有回应重新载入：${result.reloadError}（它也会在几秒内自己发现文件变化）`, "warn");
      else if (result.reload?.error) showToast(`已保存，但网关载入时报错：${result.reload.error}`, "warn");
      else if (result.reload?.missing?.length) showToast(`已保存，但这些模型未载入：${result.reload.missing.join("、")}`, "warn");
      else showToast(`已保存，网关已重新载入 ${result.reload?.count ?? ""} 个自定义模型。`, "ok");
      await load();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
      showToast(`保存失败：${msg}`, "bad");
    } finally {
      setBusy(false);
    }
  };

  const test = async (provider: string, id: string) => {
    const key = `${provider}/${id}`;
    setTests((prev) => ({ ...prev, [key]: { ok: false, running: true } }));
    try {
      const result = await call<TestResult>({ action: "test", provider, id }, agentId);
      setTests((prev) => ({ ...prev, [key]: result }));
    } catch (e) {
      setTests((prev) => ({ ...prev, [key]: { ok: false, error: e instanceof Error ? e.message : String(e) } }));
    }
  };

  const discover = async (id: string) => {
    const provider = draft?.providers[id];
    setFound((prev) => ({ ...prev, [id]: { running: true } }));
    try {
      const result = await call<{ ok: boolean; ids?: string[]; error?: string }>({ action: "discover", provider: id,
        baseUrl: provider?.baseUrl, apiKey: provider?.apiKey, api: provider?.api }, agentId);
      setFound((prev) => ({ ...prev, [id]: result.ok ? { ids: result.ids } : { error: result.error } }));
    } catch (e) {
      setFound((prev) => ({ ...prev, [id]: { error: e instanceof Error ? e.message : String(e) } }));
    }
  };

  const addModel = (provider: string, id: string) => {
    const modelId = id.trim();
    if (!modelId || draft?.providers[provider]?.models?.some((m) => m.id === modelId)) return;
    edit((next) => {
      const target = next.providers[provider];
      target.models = [...(target.models ?? []), { id: modelId, name: modelId, reasoning: false, input: ["text"],
        contextWindow: 128000, maxTokens: 8192, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }];
    });
    setNewModel((prev) => ({ ...prev, [provider]: "" }));
  };

  const addProvider = () => {
    if (!adding) return;
    const id = adding.id.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) { setError("供应商 ID 只能用字母、数字、点、下划线、横线"); return; }
    if (draft?.providers[id] || builtIn.some((p) => p.id === id)) { setError(`已有供应商 ${id}`); return; }
    edit((next) => {
      next.providers[id] = { baseUrl: adding.baseUrl.trim(), api: adding.api, ...(adding.apiKey.trim() ? { apiKey: adding.apiKey.trim() } : {}), models: [] };
    });
    setOpen(id);
    setAdding(null);
    setError(null);
  };

  if (!loaded) return <main className="mg-mute px-4 py-6">加载中…</main>;

  return (
    <main className="space-y-5 px-4 pb-28 pt-3">
      {error && <p className="text-sm text-[var(--mg-bad)]">{error}</p>}

      <section className="mg-card rounded-lg p-3 text-sm">
        {loaded.gatewayError
          ? <p className="text-[var(--mg-warn)]">网关：{loaded.gatewayError}</p>
          : loaded.gateway && (
            <div className="space-y-1">
              <p>正在用：<b>{current ? `${current.provider} / ${current.id}` : "—"}</b>
                <span className="mg-mute"> · 默认 {loaded.gateway.defaultModel.id} · 周期任务 {loaded.gateway.taskModel}</span></p>
              <p className="mg-mute">上次载入 {new Date(loaded.gateway.reload.at).toLocaleString("zh-CN", { hour12: false })}
                {loaded.gateway.reload.error && <span className="text-[var(--mg-bad)]"> · {loaded.gateway.reload.error}</span>}
                {loaded.gateway.reload.missing?.length ? <span className="text-[var(--mg-warn)]"> · 未载入：{loaded.gateway.reload.missing.join("、")}</span> : null}
              </p>
            </div>
          )}
        {loaded.fileError && <p className="text-[var(--mg-bad)]">models.json：{loaded.fileError}</p>}
      </section>

      <KeyNames agentId={agentId} />

      <section>
        <div className="mb-2 flex items-center gap-2">
          <h2 className="font-medium">自定义供应商</h2>
          <span className="mg-mute text-xs">models.json</span>
          <button type="button" className={`${button} ml-auto`} onClick={() => setAdding({ id: "", baseUrl: "https://", api: "openai-completions", apiKey: "" })}>＋ 供应商</button>
        </div>
        {adding && (
          <div className="mg-card mb-3 grid gap-2 rounded-lg p-3 sm:grid-cols-2">
            <label className="grid gap-1 text-xs">ID（模型引用里用，建好不能改）<input className={input} value={adding.id} onChange={(e) => setAdding({ ...adding, id: e.target.value })} placeholder="如 siliconflow" /></label>
            <label className="grid gap-1 text-xs">API 类型<select className={input} value={adding.api} onChange={(e) => setAdding({ ...adding, api: e.target.value })}>{APIS.map((a) => <option key={a}>{a}</option>)}</select></label>
            <label className="grid gap-1 text-xs sm:col-span-2">Base URL<input className={input} value={adding.baseUrl} onChange={(e) => setAdding({ ...adding, baseUrl: e.target.value })} placeholder="https://api.example.com/v1" /></label>
            <label className="grid gap-1 text-xs sm:col-span-2">API Key（选「Key 与用量」里存的 $名字；直接贴 key 会原样存进 models.json）<input className={`${input} font-mono`} list="mg-key-names" autoComplete="off" value={adding.apiKey} placeholder="$名字" onChange={(e) => setAdding({ ...adding, apiKey: e.target.value })} /></label>
            <div className="flex gap-2 sm:col-span-2">
              <button type="button" className={button} onClick={addProvider}>加入草稿</button>
              <button type="button" className={button} onClick={() => setAdding(null)}>取消</button>
            </div>
          </div>
        )}
        <div className="space-y-2">
          {providers.map(([id, provider]) => {
            const expanded = open === id;
            return (
              <div key={id} className="mg-card rounded-lg">
                <button type="button" className="flex w-full items-center gap-2 px-3 py-2 text-left" onClick={() => setOpen(expanded ? null : id)}>
                  <span className="font-medium">{provider.name || id}</span>
                  <span className="mg-mute truncate text-xs">{provider.baseUrl}</span>
                  <span className="mg-mute ml-auto shrink-0 text-xs">{provider.models?.length ?? 0} 个模型 {expanded ? "▾" : "▸"}</span>
                </button>
                {expanded && (
                  <div className="space-y-3 border-t border-[var(--mg-line)] px-3 py-3">
                    <div className="grid gap-2 sm:grid-cols-2">
                      <label className="grid gap-1 text-xs">显示名<input className={input} value={provider.name ?? ""} placeholder={id} onChange={(e) => editProvider(id, { name: e.target.value })} /></label>
                      <label className="grid gap-1 text-xs">API 类型<select className={input} value={provider.api ?? ""} onChange={(e) => editProvider(id, { api: e.target.value })}>
                        <option value="">（默认）</option>{APIS.map((a) => <option key={a}>{a}</option>)}</select></label>
                      <label className="grid gap-1 text-xs sm:col-span-2">Base URL<input className={input} value={provider.baseUrl ?? ""} onChange={(e) => editProvider(id, { baseUrl: e.target.value })} /></label>
                      <label className="grid gap-1 text-xs sm:col-span-2">API Key（选 $名字，换 key 去上面「API Key」；直接写的 key 显示为掩码，不改就保留原值）
                        <input className={`${input} font-mono`} list="mg-key-names" autoComplete="off" value={provider.apiKey ?? ""} onChange={(e) => editProvider(id, { apiKey: e.target.value })} /></label>
                    </div>

                    <div className="space-y-2">
                      {(provider.models ?? []).map((model, index) => {
                        const key = `${id}/${model.id}`;
                        const result = tests[key];
                        const isCurrent = current?.provider === id && current.id === model.id;
                        return (
                          <div key={index} className="rounded border border-[var(--mg-line)] p-2 text-xs">
                            <div className="flex flex-wrap items-center gap-2">
                              <input className={`${input} min-w-0 flex-1 font-mono`} value={model.id} aria-label="模型 ID"
                                onChange={(e) => editModel(id, index, { id: e.target.value })} />
                              <input className={`${input} min-w-0 flex-1`} value={model.name ?? ""} placeholder="显示名" aria-label="显示名"
                                onChange={(e) => editModel(id, index, { name: e.target.value })} />
                              {isCurrent && <span className="text-[var(--mg-ok)]">使用中</span>}
                              {!loadedIds.has(key) && savedKeys.has(key) && <span className="text-[var(--mg-warn)]">未载入</span>}
                              <button type="button" className={button} disabled={dirty || result?.running} title={dirty ? "先保存" : undefined}
                                onClick={() => void test(id, model.id)}>测试</button>
                              <button type="button" className={button} onClick={() => edit((next) => { next.providers[id].models!.splice(index, 1); })}>删除</button>
                            </div>
                            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
                              <label className="flex items-center gap-1"><input type="checkbox" checked={Boolean(model.reasoning)} onChange={(e) => editModel(id, index, { reasoning: e.target.checked })} />推理</label>
                              <label className="flex items-center gap-1"><input type="checkbox" checked={Boolean(model.input?.includes("image"))}
                                onChange={(e) => editModel(id, index, { input: e.target.checked ? ["text", "image"] : ["text"] })} />看图</label>
                              <label className="flex items-center gap-1">上下文<input className={`${input} w-24`} inputMode="numeric" value={model.contextWindow ?? ""}
                                onChange={(e) => editModel(id, index, { contextWindow: numberOrUndefined(e.target.value) })} /></label>
                              <label className="flex items-center gap-1">最大输出<input className={`${input} w-20`} inputMode="numeric" value={model.maxTokens ?? ""}
                                onChange={(e) => editModel(id, index, { maxTokens: numberOrUndefined(e.target.value) })} /></label>
                              <label className="flex items-center gap-1" title="每百万 token 价格">输入价<input className={`${input} w-16`} inputMode="decimal" value={model.cost?.input ?? ""}
                                onChange={(e) => editModel(id, index, { cost: { output: 0, cacheRead: 0, cacheWrite: 0, ...model.cost, input: numberOrUndefined(e.target.value) ?? 0 } })} /></label>
                              <label className="flex items-center gap-1" title="每百万 token 价格">输出价<input className={`${input} w-16`} inputMode="decimal" value={model.cost?.output ?? ""}
                                onChange={(e) => editModel(id, index, { cost: { input: 0, cacheRead: 0, cacheWrite: 0, ...model.cost, output: numberOrUndefined(e.target.value) ?? 0 } })} /></label>
                            </div>
                            {result && !result.running && (
                              <p className={`mt-1 ${result.ok ? "text-[var(--mg-ok)]" : "text-[var(--mg-bad)]"}`}>
                                {result.ok ? `通了，${result.ms} ms：${result.text || "（空回复）"}` : `失败：${result.error}`}
                              </p>
                            )}
                            {result?.running && <p className="mg-mute mt-1">测试中…</p>}
                          </div>
                        );
                      })}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <input className={`${input} min-w-0 flex-1 font-mono`} placeholder="模型 ID" value={newModel[id] ?? ""}
                        onChange={(e) => setNewModel((prev) => ({ ...prev, [id]: e.target.value }))}
                        onKeyDown={(e) => { if (e.key === "Enter") addModel(id, newModel[id] ?? ""); }} />
                      <button type="button" className={button} onClick={() => addModel(id, newModel[id] ?? "")}>＋ 模型</button>
                      <button type="button" className={button} disabled={found[id]?.running} onClick={() => void discover(id)}>拉取可用模型</button>
                      <button type="button" className={`${button} text-[var(--mg-bad)]`}
                        onClick={async () => {
                          const ok = await ask({
                            title: `删除供应商「${id}」？`,
                            message: `将移除供应商 ${id} 及其 ${provider.models?.length ?? 0} 个模型配置，保存后生效。`,
                            confirmLabel: "删除供应商",
                            danger: true,
                          });
                          if (ok) edit((next) => { delete next.providers[id]; });
                        }}>删除供应商</button>
                    </div>
                    {found[id]?.running && <p className="mg-mute text-xs">正在拉取…</p>}
                    {found[id]?.error && <p className="text-xs text-[var(--mg-bad)]">拉取失败：{found[id].error}</p>}
                    {found[id]?.ids && (
                      <div className="flex max-h-48 flex-wrap gap-1 overflow-y-auto">
                        {found[id].ids!.length === 0 && <span className="mg-mute text-xs">接口没有列出模型</span>}
                        {found[id].ids!.map((modelId) => {
                          const have = provider.models?.some((m) => m.id === modelId);
                          return (
                            <button key={modelId} type="button" disabled={have} onClick={() => addModel(id, modelId)}
                              className="rounded-full border border-[var(--mg-line)] px-2 py-0.5 font-mono text-xs disabled:opacity-40">{have ? "✓ " : "＋ "}{modelId}</button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          {providers.length === 0 && <p className="mg-mute text-sm">还没有自定义供应商。</p>}
        </div>
      </section>

      {builtIn.length > 0 && (
        <section>
          <h2 className="mb-2 font-medium">订阅与内置 <span className="mg-mute text-xs font-normal">网关自带，只读；订阅在 Telegram 用 /login 登录</span></h2>
          <div className="space-y-2">
            {builtIn.map((p) => (
              <div key={p.id} className="mg-card rounded-lg px-3 py-2 text-sm">
                <div className="flex items-center gap-2">
                  <span className="font-medium">{p.title}</span>
                  <span className={`text-xs ${p.auth ? "text-[var(--mg-ok)]" : "text-[var(--mg-warn)]"}`}>{p.auth ? "已登录 / 有密钥" : "未登录"}</span>
                </div>
                <div className="mg-mute mt-1 flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-xs">
                  {p.models.map((m) => {
                    const t = tests[`${p.id}/${m.id}`];
                    return (
                      <span key={m.id} className="inline-flex items-center gap-1">
                        {m.id}
                        <button type="button" className="underline disabled:opacity-40" disabled={Boolean(t?.running)} onClick={() => void test(p.id, m.id)}>
                          {t?.running ? "测中" : "测"}
                        </button>
                        {t && !t.running && (
                          <span className={t.ok ? "text-[var(--mg-ok)]" : "text-[var(--mg-bad)]"}>
                            {t.ok ? `${t.ms}ms` : "✗"}
                          </span>
                        )}
                      </span>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {dirty && (
        <div className="mg-card fixed inset-x-0 bottom-0 z-10 flex items-center gap-2 border-t px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <span className="text-sm">有未保存的修改</span>
          <button type="button" className="mg-mute ml-auto text-sm" onClick={() => { setDraft(JSON.parse(saved)); showToast("已撤销未保存的模型修改", "info"); }}>撤销</button>
          <button type="button" disabled={busy} className="rounded bg-[var(--mg-fg)] px-4 py-1.5 text-sm text-[var(--mg-bg)] disabled:opacity-40" onClick={() => void save()}>
            {busy ? "保存中…" : "保存并载入"}
          </button>
        </div>
      )}
      {dialog}
    </main>
  );
}

/** The saved key names for the provider forms' API Key field; the keys themselves live in 管理 › Key 与用量. */
function KeyNames({ agentId }: { agentId?: string }) {
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    const q = agentId ? `?agent=${encodeURIComponent(agentId)}` : "";
    fetch(`/api/manage/keys${q}`, { cache: "no-store" })
      .then((res) => (res.ok ? readJson(res) : null))
      .then((body) => {
        const parsed = body as { keys?: { name: string; enabled: boolean }[] } | null;
        setNames((parsed?.keys ?? []).filter((k) => k.enabled).map((k) => k.name));
      })
      .catch(() => setNames([]));
  }, [agentId]);
  return <datalist id="mg-key-names">{names.map((n) => <option key={n} value={`$${n}`} />)}</datalist>;
}
