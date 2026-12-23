/**
 * The services an agent's tools write to, read straight from their own
 * databases, read-only: what StateBar holds about the person (current states,
 * how they changed, what it was told), what the nutrition tracker logged.
 * pi-web never writes them; the SQLite files are opened with readOnly, so a
 * WAL database is read as its service sees it.
 *
 * Configuration (each optional; an unset one is left out):
 *   PI_WEB_STATEBAR_DB    e.g. /services/statebar/user_state.db
 *   PI_WEB_NUTRITION_DB   e.g. /services/nutrition/nutrition.db
 *   PI_WEB_NUTRITION_URL  the tracker's own dashboard, linked as its entry
 */

import { existsSync } from "fs";
import { openReadOnlySqlite, type ReadOnlySqliteDb } from "./sqlite-readonly.ts";

type Row = Record<string, string | number | null>;

async function withDb<T>(path: string | undefined, read: (db: ReadOnlySqliteDb) => T): Promise<{ data?: T; error?: string } | null> {
  if (!path) return null;
  if (!existsSync(path)) return { error: "数据文件未找到" };
  let db: ReadOnlySqliteDb | undefined;
  try {
    db = await openReadOnlySqlite(path);
    return { data: read(db) };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { error: "数据文件未找到" };
    if (code === "EACCES") return { error: "数据文件无权读取" };
    return { error: error instanceof Error ? error.message.replace(/(?:[A-Za-z]:\\|\/)[^\s'"`),;]+/g, "<path>") : "读取数据失败" };
  } finally {
    db?.close();
  }
}

const all = (db: ReadOnlySqliteDb, sql: string, ...params: unknown[]) => db.prepare(sql).all(...params) as Row[];
const one = (db: ReadOnlySqliteDb, sql: string, ...params: unknown[]) => db.prepare(sql).get(...params) as Row | undefined;

export interface StatebarView {
  states: Row[];
  transitions: Row[];
  observationsByDay: Row[];
  totals: Row;
}

export interface NutritionView {
  days: Row[];
  meals: Row[];
  journal: Row[];
  totals: Row;
  url?: string;
}

export async function statebarView(env: NodeJS.ProcessEnv = process.env) {
  return withDb<StatebarView>(env.PI_WEB_STATEBAR_DB?.trim(), (db) => ({
    // Live states first (active, planned, tentative), then the ones that ended, newest change first.
    states: all(db, `SELECT category, key, value, status, certainty, valid_from, valid_until, updated_at, last_observed_at
      FROM states ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'planned' THEN 1 WHEN 'tentative' THEN 2 ELSE 3 END, updated_at DESC`),
    transitions: all(db, `SELECT t.created_at, s.category, s.key, t.from_status, t.to_status, t.reason
      FROM state_transitions t LEFT JOIN states s ON s.state_id = t.state_id ORDER BY t.created_at DESC LIMIT 30`),
    observationsByDay: all(db, `SELECT substr(observed_at, 1, 10) AS day, count(*) AS observations, count(DISTINCT event_id) AS events
      FROM observations GROUP BY day ORDER BY day DESC LIMIT 14`),
    totals: one(db, `SELECT (SELECT count(*) FROM states) AS states, (SELECT count(*) FROM observations) AS observations,
      (SELECT count(*) FROM ingested_events) AS events, (SELECT max(observed_at) FROM ingested_events) AS last_event`) ?? {},
  }));
}

export async function nutritionView(env: NodeJS.ProcessEnv = process.env) {
  const result = await withDb<NutritionView>(env.PI_WEB_NUTRITION_DB?.trim(), (db) => ({
    days: all(db, `SELECT date, is_training_day, workout_focus, intake_kcal, intake_complete, p_g, c_g, f_g, target_tdee,
      scale_weight_kg, sleep_hours, steps FROM daily_ledger ORDER BY date DESC LIMIT 14`),
    meals: all(db, `SELECT date, slot, name, weight_g, p, c, f, source_kind, created_at FROM meal_logs ORDER BY created_at DESC LIMIT 30`),
    journal: all(db, `SELECT created_at, source, tool_name, summary FROM mcp_event_journal ORDER BY created_at DESC LIMIT 30`),
    totals: one(db, `SELECT (SELECT count(*) FROM meal_logs) AS meals, (SELECT count(*) FROM daily_ledger) AS days,
      (SELECT count(*) FROM foods) AS foods, (SELECT count(*) FROM mcp_event_journal) AS journal,
      (SELECT max(created_at) FROM mcp_event_journal) AS last_event`) ?? {},
  }));
  const url = env.PI_WEB_NUTRITION_URL?.trim() || undefined;
  if (!result) return url ? { data: undefined, url } : null;
  return { ...result, url };
}

export interface WorkbenchStatus {
  now?: string;
  line?: string;
  approvals?: number;
  human_actions?: number;
  overdue?: number;
  unknown?: number;
  waiting?: number;
  inbox?: number;
  host_state?: number;
  host_age_seconds?: number | null;
  level?: number;
  generated_at?: string;
}

/**
 * Agent-WorkBench (the work agent's task board): its read-only status (workbench.status.v1)
 * and a link to its own dashboard. PI_WEB_WORKBENCH_URL is where /status/v1 is served,
 * PI_WEB_WORKBENCH_STATUS_TOKEN its status token, PI_WEB_WORKBENCH_DASHBOARD_URL the board.
 */
export async function workbenchView(env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = fetch) {
  const url = env.PI_WEB_WORKBENCH_URL?.trim().replace(/\/+$/, "");
  const dashboard = env.PI_WEB_WORKBENCH_DASHBOARD_URL?.trim() || undefined;
  if (!url) return dashboard ? { url: dashboard } : null;
  try {
    const token = env.PI_WEB_WORKBENCH_STATUS_TOKEN?.trim();
    const response = await fetchImpl(`${url}/status/v1`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return { error: `status/v1: HTTP ${response.status}`, url: dashboard };
    return { data: await response.json() as WorkbenchStatus, url: dashboard };
  } catch (error) {
    return { error: `unreachable: ${error instanceof Error ? error.message : String(error)}`, url: dashboard };
  }
}

export interface MemoryEntry {
  id: string;
  text: string;
  kind?: string;
  occurred_at?: string;
  note?: string;
  sources: { session_id?: string; record_id?: string; source_namespace?: string }[];
}

export interface MemoryView {
  scope: string;
  entries: MemoryEntry[];
  byDay: { day: string; count: number }[];
}

/**
 * MR-Mem's long-term memories for the agent's scopes (PI_WEB_MRMEM_SCOPES, e.g. agent-runtime/memory),
 * read from the vector service's SQLite (PI_WEB_MRMEM_DB) read-only: each entry's text, when it
 * happened, and the sessions it came from. Other scopes in the same file are not read.
 */
export async function memoryView(env: NodeJS.ProcessEnv = process.env, scopeOverride?: string[]) {
  const rawScopes = scopeOverride && scopeOverride.length > 0
    ? scopeOverride
    : (env.PI_WEB_MRMEM_SCOPES ?? "").split(",");
  const scopes = rawScopes.map((pair) => pair.trim().split("/"))
    .filter((parts) => parts.length === 2 && parts[0] && parts[1]);
  if (scopes.length === 0) return env.PI_WEB_MRMEM_DB ? { error: "未配置记忆集合范围" } : null;
  return withDb<MemoryView[]>(env.PI_WEB_MRMEM_DB?.trim(), (db) => scopes.map(([scope, collection]) => {
    const entries = all(db, "SELECT metadata FROM entries WHERE scope = ? AND collection = ?", scope, collection).map((row) => {
      let meta: Record<string, unknown> = {};
      try { meta = JSON.parse(String(row.metadata ?? "{}")); } catch { /* unreadable entry: shown empty */ }
      return {
        id: String(meta.id ?? ""),
        text: typeof meta.text === "string" ? meta.text : "",
        kind: typeof meta.kind === "string" ? meta.kind : undefined,
        occurred_at: typeof meta.occurred_at === "string" ? meta.occurred_at : undefined,
        note: typeof meta.note === "string" ? meta.note : undefined,
        sources: Array.isArray(meta.sources) ? (meta.sources as Record<string, unknown>[]).map((s) => ({
          session_id: typeof s.session_id === "string" ? s.session_id : undefined,
          record_id: typeof s.record_id === "string" ? s.record_id : undefined,
          source_namespace: typeof s.source_namespace === "string" ? s.source_namespace : undefined,
        })) : [],
      };
    }).sort((a, b) => (b.occurred_at ?? "").localeCompare(a.occurred_at ?? ""));
    const days = new Map<string, number>();
    for (const e of entries) { const d = (e.occurred_at ?? "").slice(0, 10) || "—"; days.set(d, (days.get(d) ?? 0) + 1); }
    return { scope: `${scope}/${collection}`, entries, byDay: [...days].map(([day, count]) => ({ day, count })).slice(0, 14) };
  }));
}
