/**
 * 管理 › 用量: tokens and cost per day and per model, from the agent's own session files. Every assistant
 * reply records its usage (tokens, cost at list price, duration); nothing else is kept. Subscription
 * providers have a list-price cost too, but only PAID providers are money actually spent.
 */

import { readFileSync, statSync } from "fs";
import path from "path";
import { defaultSessionsDir } from "./agents.ts";
import { sessionFiles } from "./sessions.ts";

export interface UsageRow {
  key: string;
  calls: number;
  input: number;
  output: number;
  cacheRead: number;
  cost: number;
  /** Output tokens per second over replies that recorded a duration. */
  tokensPerSecond: number | null;
  /** Median time to first token (ms), from the gateway's latency log; null until it has calls. */
  ttftMs?: number | null;
  paid: boolean;
}

export interface UsageReport {
  days: number;
  paidProviders: string[];
  totals: { today: Omit<UsageRow, "key" | "tokensPerSecond" | "paid">; week: Omit<UsageRow, "key" | "tokensPerSecond" | "paid">; period: Omit<UsageRow, "key" | "tokensPerSecond" | "paid"> };
  byDay: (UsageRow & { paidCost: number })[];
  byModel: UsageRow[];
}

interface Reply { at: number; provider: string; model: string; input: number; output: number; cacheRead: number; cost: number; durationMs: number }

const DAY = (at: number) => new Date(at + 8 * 3600_000).toISOString().slice(0, 10); // Beijing calendar day

/** Replies in one session file (JSON lines). Lines that are not assistant replies with usage are skipped. */
export function repliesOf(text: string): Reply[] {
  const out: Reply[] = [];
  for (const line of text.split("\n")) {
    if (!line.includes("\"usage\"")) continue;
    let entry: { message?: Record<string, unknown>; timestamp?: string };
    try { entry = JSON.parse(line); } catch { continue; }
    const m = entry.message as { role?: string; provider?: string; model?: string; timestamp?: number; durationMs?: number;
      usage?: { input?: number; output?: number; cacheRead?: number; cost?: { total?: number } } } | undefined;
    if (!m || m.role !== "assistant" || !m.usage) continue;
    const at = typeof m.timestamp === "number" ? m.timestamp : Date.parse(entry.timestamp ?? "");
    if (!Number.isFinite(at)) continue;
    out.push({ at, provider: m.provider ?? "?", model: m.model ?? "?", input: m.usage.input ?? 0, output: m.usage.output ?? 0,
      cacheRead: m.usage.cacheRead ?? 0, cost: m.usage.cost?.total ?? 0, durationMs: m.durationMs ?? 0 });
  }
  return out;
}

const cache = new Map<string, { mtimeMs: number; size: number; replies: Reply[] }>();

function allReplies(root: string): Reply[] {
  const replies: Reply[] = [];
  for (const file of sessionFiles(root)) {
    try {
      const st = statSync(file);
      let hit = cache.get(file);
      if (!hit || hit.mtimeMs !== st.mtimeMs || hit.size !== st.size) {
        hit = { mtimeMs: st.mtimeMs, size: st.size, replies: repliesOf(readFileSync(file, "utf8")) };
        cache.set(file, hit);
      }
      replies.push(...hit.replies);
    } catch { /* a file being rotated: skip this round */ }
  }
  return replies;
}

export interface Latency { at: number; provider: string; model: string; ttftMs: number }

/** The gateway's latency log: one JSON line per model call. */
export function latencyOf(text: string): Latency[] {
  const out: Latency[] = [];
  for (const line of text.split("\n")) {
    try { const l = JSON.parse(line); if (Number.isFinite(l.at) && Number.isFinite(l.ttftMs)) out.push(l); } catch { /* partial line */ }
  }
  return out;
}

const median = (values: number[]) => {
  if (!values.length) return null;
  const v = [...values].sort((a, b) => a - b), mid = v.length >> 1;
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
};

export function summarize(replies: Reply[], { days = 30, now = Date.now(), paidProviders = ["google", "agent-model"], latency = [] as Latency[] } = {}): UsageReport {
  const paid = new Set(paidProviders);
  const today = DAY(now);
  const from = DAY(now - (days - 1) * 86400_000), weekFrom = DAY(now - 6 * 86400_000);
  const blank = () => ({ calls: 0, input: 0, output: 0, cacheRead: 0, cost: 0 });
  const totals = { today: blank(), week: blank(), period: blank() };
  const day = new Map<string, ReturnType<typeof blank> & { paidCost: number; paidCalls: number }>();
  const model = new Map<string, ReturnType<typeof blank> & { paid: boolean; outTimed: number; ms: number }>();
  const add = (t: ReturnType<typeof blank>, r: Reply) => { t.calls += 1; t.input += r.input; t.output += r.output; t.cacheRead += r.cacheRead; t.cost += r.cost; };
  for (const r of replies) {
    const d = DAY(r.at);
    if (d < from || d > today) continue;
    const isPaid = paid.has(r.provider);
    // Money totals count paid providers only; token totals count everything.
    const money = isPaid ? r : { ...r, cost: 0 };
    add(totals.period, money);
    if (d >= weekFrom) add(totals.week, money);
    if (d === today) add(totals.today, money);
    const dd = day.get(d) ?? { ...blank(), paidCost: 0, paidCalls: 0 };
    add(dd, r); if (isPaid) { dd.paidCost += r.cost; dd.paidCalls += 1; }
    day.set(d, dd);
    const key = `${r.provider}/${r.model}`;
    const mm = model.get(key) ?? { ...blank(), paid: isPaid, outTimed: 0, ms: 0 };
    add(mm, r); if (r.durationMs > 0) { mm.outTimed += r.output; mm.ms += r.durationMs; }
    model.set(key, mm);
  }
  return {
    days, paidProviders: [...paid], totals,
    byDay: [...day].sort(([a], [b]) => b.localeCompare(a)).map(([key, v]) => ({ key, calls: v.calls, input: v.input, output: v.output,
      cacheRead: v.cacheRead, cost: v.cost, paidCost: v.paidCost, tokensPerSecond: null, paid: v.paidCalls > 0 })),
    byModel: [...model].sort(([, a], [, b]) => b.cost - a.cost || b.calls - a.calls).map(([key, v]) => ({ key, calls: v.calls, input: v.input,
      output: v.output, cacheRead: v.cacheRead, cost: v.cost, paid: v.paid, tokensPerSecond: v.ms > 0 ? v.outTimed / (v.ms / 1000) : null,
      ttftMs: median(latency.filter((l) => `${l.provider}/${l.model}` === key && DAY(l.at) >= from).map((l) => l.ttftMs)) })),
  };
}

export function usageReport(days = 30, sessionsRoot?: string): UsageReport {
  const root = sessionsRoot || defaultSessionsDir();
  const paid = (process.env.PI_WEB_PAID_PROVIDERS ?? "google,agent-model").split(",").map((s) => s.trim()).filter(Boolean);
  let latency: Latency[] = [];
  try { latency = latencyOf(readFileSync(path.join(root, "--agent-latency--", "latency.ndjson"), "utf8")); } catch { /* not recorded yet */ }
  return summarize(allReplies(root), { days, paidProviders: paid, latency });
}
