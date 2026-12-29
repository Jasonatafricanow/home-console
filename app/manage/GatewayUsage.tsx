"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Pager, readJson, Table } from "./ui";

/**
 * 管理 › 用量 › 网关: what every consumer (primary, assistant, …) spends through the model gateway,
 * read from its admin API through /api/manage/gateway (the admin token stays on the server).
 */

interface Consumer { id: string; label: string }
interface ConsumersView { available?: boolean; reason?: string; gatewayMode?: string; consumers: Consumer[] }
interface SummaryRow {
  key: string | null; requests: number; errors: number; input_tokens: number; output_tokens: number; cache_read_tokens: number;
  cache_write_tokens: number; reasoning_tokens: number; cost_usd: number; unpriced: number; avg_latency_ms: number | null; avg_ttfb_ms: number | null; last_ts: string | null;
}
interface Summary { available?: boolean; reason?: string; gatewayMode?: string; group_by: string; usd_cny: number; rows: SummaryRow[] }
interface LogRow {
  ts: string; request_id: string; consumer: string; surface: string; provider_id: string; credential_id: string | null; model: string; stream: number;
  status: number; error_class: string | null; attempts: number; input_tokens: number; output_tokens: number; cache_read_tokens: number;
  cache_write_tokens: number; reasoning_tokens: number; cost_usd: number; priced: number; latency_ms: number | null; ttfb_ms: number | null;
}
interface Logs { available?: boolean; reason?: string; total: number; rows: LogRow[] }
interface SwitchRow { ts: string; provider_id: string; credential_id: string | null; model: string | null; error_class: string | null; action: string; extra: { reason?: string; status?: number; next?: string; consumer?: string } }
interface KeyRow {
  id: string; tail: string; tier: string; account: string; state: string; rawState?: string; exhausted: { reason: string; at: string } | null;
  budget: { limit: number; currency: string; spent: number; remaining: number; ratio: number } | null; spent_usd: number;
}
interface AutoRouteEntry { name: string; targets: { provider: string; model: string }[] }
interface KeysView {
  available?: boolean;
  accountingAvailable?: boolean;
  reason?: string;
  gatewayMode?: string;
  health?: { ok: boolean; status: string; ready: boolean; readyStatus: string };
  routes?: AutoRouteEntry[];
  models?: string[];
  providers: { id: string; type: string; baseUrl?: string; enabled?: boolean; models: string[]; order: string[]; keys: KeyRow[] }[];
  ledger: { usd_cny: number; month: string };
}

type Range = "month" | "7" | "30";
type Group = "consumer" | "model" | "credential" | "day";
const GROUPS: [Group, string][] = [["consumer", "使用者"], ["model", "模型"], ["credential", "key"], ["day", "天"]];
const RANGES: [Range, string][] = [["month", "本月"], ["7", "近 7 天"], ["30", "近 30 天"]];
const LOG_PAGE = 20;

async function gw<T>(view: string, params: Record<string, string | undefined> = {}): Promise<T> {
  const q = new URLSearchParams({ view });
  for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
  const res = await fetch(`/api/manage/gateway?${q}`, { cache: "no-store" });
  const data = await readJson(res);
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `HTTP ${res.status}`);
  return data as T;
}

/** This month in the gateway's accounting time (Beijing). */
export const beijingMonth = (now = Date.now()) => new Date(now + 8 * 3600_000).toISOString().slice(0, 7);
const rangeParams = (range: Range) => (range === "month" ? { month: beijingMonth() } : { days: range });

const tok = (n: number) => (!n ? "0" : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));
const usd = (v: number) => (v === 0 ? "$0" : v < 0.001 ? "<$0.001" : "$" + (v >= 1 ? v.toFixed(2) : v.toFixed(3)));
const cny = (v: number) => (v === 0 ? "¥0" : v < 0.01 ? "<¥0.01" : "¥" + v.toFixed(2));
const money = (v: number, currency: string) => (currency === "CNY" ? cny(v) : usd(v));
const secs = (ms: number | null | undefined) => (ms == null ? "—" : ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`);
const when = (ts: string) => new Date(ts).toLocaleString("zh-CN", { hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
const failed = (status: number) => status >= 400 || status === 0;
const Bad = ({ children }: { children: ReactNode }) => <span className="text-[var(--mg-bad)]">{children}</span>;

const select = "min-h-8 rounded border border-[var(--mg-line)] bg-[var(--mg-card)] px-2 text-sm";
function Choice<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="inline-flex overflow-hidden rounded border border-[var(--mg-line)] text-sm">
      {options.map(([v, label]) => (
        <button key={v} type="button" onClick={() => onChange(v)}
          className={`min-h-8 px-2.5 ${v === value ? "bg-[var(--mg-line)] font-medium" : ""}`}>{label}</button>
      ))}
    </div>
  );
}

/** Loads `load()` again whenever `key` changes; the last answer (or its error) wins. */
function useLoad<T>(load: () => Promise<T>, key: string) {
  const [state, setState] = useState<{ key: string; data?: T; error?: string } | null>(null);
  useEffect(() => {
    let live = true;
    load().then((data) => live && setState({ key, data }), (error: Error) => live && setState({ key, error: error.message }));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return state?.key === key ? state : null;
}

const Loading = () => <p className="mg-mute text-sm">加载中…</p>;
const Failed = ({ error }: { error: string }) => <p className="text-sm text-[var(--mg-bad)]">{error}</p>;

export function GatewayUsage() {
  const [reload, setReload] = useState(0);
  const base = useLoad(() => Promise.all([gw<ConsumersView>("consumers"), gw<KeysView>("keys"),
    gw<Summary>("usage", { group_by: "consumer", month: beijingMonth() })]), String(reload));
  const [range, setRange] = useState<Range>("month");
  const [group, setGroup] = useState<Group>("consumer");

  const labels = useMemo(() => new Map((base?.data?.[0].consumers ?? []).map((c) => [c.id, c.label || c.id])), [base]);
  const who = (id: string | null) => (id ? labels.get(id) ?? id : "（未识别）");

  const isAutoRouteReadonly = Boolean(
    base?.data && (
      base.data[1].gatewayMode === "autoroute_readonly" ||
      base.data[1].accountingAvailable === false ||
      base.data[2].available === false
    ),
  );

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-semibold">网关</h2>
        <button type="button" className="min-h-8 rounded border border-[var(--mg-line)] px-2.5 text-sm" onClick={() => setReload((n) => n + 1)}>刷新</button>
      </div>
      {!base ? <Loading /> : base.error ? (
        <div className="mg-card rounded-lg p-3 text-sm">
          <div className="font-medium text-[var(--mg-bad)]">读不到模型网关的数据</div>
          <div className="mt-1 break-words">{base.error}</div>
          <div className="mg-mute mt-1 text-xs">网关恢复后点「刷新」。</div>
        </div>
      ) : isAutoRouteReadonly ? (
        <AutoRouteReadonlyBody keys={base.data![1]} />
      ) : (
        <GatewayBody key={reload} consumers={base.data![0].consumers} keys={base.data![1]} month={base.data![2]} who={who}
          range={range} setRange={setRange} group={group} setGroup={setGroup} />
      )}
    </section>
  );
}

function AutoRouteReadonlyBody({ keys }: { keys: KeysView }) {
  const health = keys.health;
  const routes = keys.routes ?? [];
  const models = keys.models ?? [];
  const totalKeys = keys.providers.reduce((sum, p) => sum + p.keys.length, 0);
  const activeKeys = keys.providers.reduce(
    (sum, p) => sum + p.keys.filter((k) => k.state === "ENABLED" && !k.exhausted).length,
    0,
  );
  return (
    <div className="space-y-4">
      <div className="mg-card rounded-lg p-3 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold">AutoRoute-Gateway 路由状态</span>
          {health && (
            <span className={`rounded px-1.5 py-0.5 text-xs ${health.ready ? "bg-[var(--mg-line)] text-[var(--mg-ok)]" : "bg-[var(--mg-line)] text-[var(--mg-bad)]"}`}>
              {health.ready ? "已就绪" : `未就绪 (${health.readyStatus})`}
            </span>
          )}
          <span className="mg-mute text-xs">
            {keys.providers.length} 个供应商 · {activeKeys}/{totalKeys} 个在用 key · {models.length} 个对外模型
          </span>
        </div>
        <p className="mg-mute mt-1 text-xs">
          当前网关仅暴露只读健康、供应商、Key 与路由拓扑接口，未启用按使用者计费账本接口。
        </p>
      </div>

      <div>
        <h3 className="mb-1 font-semibold">路由策略</h3>
        {routes.length === 0 ? (
          <p className="mg-mute text-sm">网关未配置路由表。</p>
        ) : (
          <Table
            pageSize={20}
            head={["路由名", "回退链路（按优先级）"]}
            rows={routes.map((r) => [
              <span key="n" className="font-mono">{r.name}</span>,
              r.targets.map((t) => `${t.provider}/${t.model}`).join(" → ") || "—",
            ])}
          />
        )}
      </div>

      <div>
        <h3 className="mb-1 font-semibold">供应商与模型</h3>
        {keys.providers.length === 0 ? (
          <p className="mg-mute text-sm">网关未配置供应商。</p>
        ) : (
          <Table
            pageSize={20}
            head={["供应商", "类型", "状态", "开放模型", "Key 数量"]}
            rows={keys.providers.map((p) => [
              <span key="p" className="font-mono">{p.id}</span>,
              p.type,
              p.enabled === false ? <span className="mg-mute">已停用</span> : <span className="text-[var(--mg-ok)]">启用</span>,
              p.models.join(", ") || "—",
              p.keys.length,
            ])}
          />
        )}
      </div>

      <KeyStates keys={keys} />
    </div>
  );
}

function GatewayBody({ consumers, keys, month, who, range, setRange, group, setGroup }: {
  consumers: Consumer[]; keys: KeysView; month: Summary; who: (id: string | null) => string;
  range: Range; setRange: (r: Range) => void; group: Group; setGroup: (g: Group) => void;
}) {
  const rate = month.usd_cny || keys.ledger.usd_cny || 0;
  const byConsumer = new Map(month.rows.map((r) => [r.key ?? "", r]));
  // Every configured consumer gets a card, the ones with no traffic this month too; unknown keys in the log as well.
  const cards = [...consumers.map((c) => c.id), ...month.rows.map((r) => r.key ?? "").filter((k) => !consumers.some((c) => c.id === k))];
  return (
    <>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {cards.map((id) => {
          const r = byConsumer.get(id);
          return (
            <div key={id} className="mg-card rounded-lg p-3">
              <div className="mg-mute text-xs">{who(id || null)} · 本月</div>
              <div className="text-xl font-semibold tabular-nums">{usd(r?.cost_usd ?? 0)} <span className="mg-mute text-sm font-normal">≈{cny((r?.cost_usd ?? 0) * rate)}</span></div>
              <div className="mg-mute text-xs">{r?.requests ?? 0} 次请求{r?.errors ? <> · <Bad>{r.errors} 次出错</Bad></> : null} · 输入 {tok(r?.input_tokens ?? 0)} · 输出 {tok(r?.output_tokens ?? 0)}</div>
              {r?.unpriced ? <div className="text-xs text-[var(--mg-bad)]">{r.unpriced} 条未定价，未计入</div> : null}
            </div>
          );
        })}
      </div>
      <p className="mg-mute text-xs">汇率 1 USD ≈ {rate} CNY · 按北京时间分日、分月 · 记账月 {keys.ledger.month}</p>

      <div className="flex flex-wrap items-center gap-2">
        <Choice value={range} options={RANGES} onChange={setRange} />
      </div>
      <SummaryTable range={range} group={group} setGroup={setGroup} who={who} rate={rate} />
      <LogsTable range={range} consumers={consumers} who={who} />
      <Switches who={who} />
      <KeyStates keys={keys} />
    </>
  );
}

function SummaryTable({ range, group, setGroup, who, rate }: { range: Range; group: Group; setGroup: (g: Group) => void; who: (id: string | null) => string; rate: number }) {
  const state = useLoad(() => gw<Summary>("usage", { group_by: group, ...rangeParams(range) }), `${group}|${range}`);
  const rows = state?.data?.rows ?? [];
  const unpriced = rows.reduce((n, r) => n + (r.unpriced || 0), 0);
  const total = rows.reduce((n, r) => n + r.cost_usd, 0);
  const name = (r: SummaryRow) => (group === "consumer" ? who(r.key) : r.key || "—");
  return (
    <div>
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <h3 className="font-semibold">汇总</h3>
        <Choice value={group} options={GROUPS} onChange={setGroup} />
        {state?.data && <span className="mg-mute text-sm tabular-nums">合计 {usd(total)} ≈{cny(total * rate)}</span>}
        {unpriced > 0 && <span className="text-sm text-[var(--mg-bad)]">{unpriced} 条未定价（不计花费）</span>}
      </div>
      {!state ? <Loading /> : state.error ? <Failed error={state.error} /> : rows.length === 0 ? <p className="mg-mute text-sm">这段时间没有请求。</p> : (
        <Table pageSize={31}
          head={[GROUPS.find(([g]) => g === group)![1], "请求", "出错", "输入", "输出", "缓存读", "缓存写", "思考", "花费", "人民币", "未定价", "平均耗时", "首字"]}
          rows={rows.map((r) => [
            name(r), r.requests, r.errors ? <Bad>{r.errors}</Bad> : 0,
            tok(r.input_tokens), tok(r.output_tokens), tok(r.cache_read_tokens), tok(r.cache_write_tokens), tok(r.reasoning_tokens),
            usd(r.cost_usd), cny(r.cost_usd * rate), r.unpriced ? <Bad>{r.unpriced}</Bad> : "", secs(r.avg_latency_ms), secs(r.avg_ttfb_ms),
          ])} />
      )}
    </div>
  );
}

function LogsTable({ range, consumers, who }: { range: Range; consumers: Consumer[]; who: (id: string | null) => string }) {
  const [consumer, setConsumer] = useState("");
  const [model, setModel] = useState("");
  const [errors, setErrors] = useState(false);
  const [page, setPage] = useState(0);
  const filterKey = `${range}|${consumer}|${model}|${errors}`;
  useEffect(() => setPage(0), [filterKey]);
  const models = useLoad(() => gw<Summary>("usage", { group_by: "model", ...rangeParams(range) }), range);
  const slash = model.indexOf("/");
  const state = useLoad(() => gw<Logs>("logs", {
    ...rangeParams(range), consumer, provider: slash > 0 ? model.slice(0, slash) : undefined, model: slash > 0 ? model.slice(slash + 1) : undefined,
    errors: errors ? "1" : undefined, limit: String(LOG_PAGE), offset: String(page * LOG_PAGE),
  }), `${filterKey}|${page}`);
  const pages = Math.max(1, Math.ceil((state?.data?.total ?? 0) / LOG_PAGE));
  return (
    <div>
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <h3 className="font-semibold">明细</h3>
        <select className={select} value={consumer} onChange={(e) => setConsumer(e.target.value)} aria-label="使用者">
          <option value="">全部使用者</option>
          {consumers.map((c) => <option key={c.id} value={c.id}>{c.label || c.id}</option>)}
        </select>
        <select className={select} value={model} onChange={(e) => setModel(e.target.value)} aria-label="模型">
          <option value="">全部模型</option>
          {(models?.data?.rows ?? []).filter((r) => r.key).map((r) => <option key={r.key} value={r.key!}>{r.key}</option>)}
        </select>
        <label className="flex min-h-8 items-center gap-1 text-sm"><input type="checkbox" checked={errors} onChange={(e) => setErrors(e.target.checked)} />只看出错</label>
      </div>
      {!state ? <Loading /> : state.error ? <Failed error={state.error} /> : state.data!.rows.length === 0 ? <p className="mg-mute text-sm">没有符合的请求。</p> : (
        <>
          <Table pageSize={LOG_PAGE}
            head={["时间", "使用者", "模型", "key", "状态", "输入", "输出", "缓存读/写", "思考", "花费", "耗时", "首字"]}
            rows={state.data!.rows.map((r) => [
              <span key="t" className="tabular-nums">{when(r.ts)}</span>, who(r.consumer || null), `${r.provider_id}/${r.model}`,
              r.credential_id ?? "—",
              failed(r.status) ? <Bad>{r.status || "未送达"}{r.error_class ? ` ${r.error_class}` : ""}</Bad>
                : <span>{r.status}{r.attempts > 1 ? <span className="mg-mute">（第 {r.attempts} 次）</span> : null}</span>,
              tok(r.input_tokens), tok(r.output_tokens), `${tok(r.cache_read_tokens)} / ${tok(r.cache_write_tokens)}`, tok(r.reasoning_tokens),
              r.priced || failed(r.status) ? usd(r.cost_usd) : <Bad>未定价</Bad>, secs(r.latency_ms), secs(r.ttfb_ms),
            ])} />
          <Pager page={page} pages={pages} total={state.data!.total} setPage={setPage} />
        </>
      )}
    </div>
  );
}

const ACTIONS: Record<string, string> = { switch_key: "换 key", success_after_switch: "换后成功" };

function Switches({ who }: { who: (id: string | null) => string }) {
  const state = useLoad(() => gw<{ rows: SwitchRow[] }>("switches", { limit: "50" }), "switches");
  return (
    <div>
      <h3 className="mb-1 font-semibold">换 key 记录</h3>
      {!state ? <Loading /> : state.error ? <Failed error={state.error} /> : state.data!.rows.length === 0 ? <p className="mg-mute text-sm">还没有换过 key。</p> : (
        <Table pageSize={10}
          head={["时间", "动作", "供应商 / key", "换到", "模型", "原因", "使用者"]}
          rows={state.data!.rows.map((r) => [
            <span key="t" className="tabular-nums">{when(r.ts)}</span>, ACTIONS[r.action] ?? r.action, `${r.provider_id}/${r.credential_id ?? "—"}`,
            r.extra?.next ?? "", r.model ?? "",
            [r.error_class, r.extra?.status, r.extra?.reason].filter(Boolean).join(" · "), r.extra?.consumer ? who(r.extra.consumer) : "",
          ])} />
      )}
    </div>
  );
}

const STATES: Record<string, ReactNode> = {
  ENABLED: <span className="text-[var(--mg-ok)]">在用</span>,
  RESERVE: <span className="mg-mute">备用</span>,
  DISABLED: <span className="mg-mute">已停用</span>,
  AUTH_ERROR: <Bad>认证失败</Bad>,
};

function KeyStates({ keys }: { keys: KeysView }) {
  const rows = keys.providers.flatMap((p) => p.keys.map((k) => ({ provider: p.id, ...k })));
  return (
    <div>
      <h3 className="mb-1 font-semibold">key 状态</h3>
      {rows.length === 0 ? <p className="mg-mute text-sm">网关里没有 key。</p> : (
        <Table pageSize={20}
          head={["key", "供应商", "状态", "本月已花", "预算"]}
          rows={rows.map((k) => [
            <span key="k">{k.id} <span className="mg-mute">…{k.tail || "????"}{k.tier ? ` · ${k.tier}` : ""}{k.account ? ` · ${k.account}` : ""}</span></span>,
            k.provider,
            k.exhausted ? <Bad>额度耗尽：{k.exhausted.reason}</Bad>
              : k.state === "ENABLED" && k.budget && k.budget.ratio >= 1 ? <Bad>超预算</Bad> : STATES[k.state] ?? k.state,
            <span key="s" className="tabular-nums">{usd(k.spent_usd)}</span>,
            k.budget ? <span className={`tabular-nums ${k.budget.ratio >= 1 ? "text-[var(--mg-bad)]" : ""}`}>{money(k.budget.spent, k.budget.currency)} / {money(k.budget.limit, k.budget.currency)}（{Math.round(k.budget.ratio * 100)}%）</span> : <span className="mg-mute">无上限</span>,
          ])} />
      )}
    </div>
  );
}
