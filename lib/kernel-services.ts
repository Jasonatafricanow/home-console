/**
 * The services an agent's tools write to, read straight from their own
 * databases, read-only: what StateBar holds about the person (current states,
 * how they changed, what it was told), what the nutrition tracker logged, and
 * what MR-Mem TrueSpan persisted.
 * pi-web never writes them; the SQLite files are opened with readOnly, so a
 * WAL database is read as its service sees it.
 *
 * Configuration (each optional; an unset one is left out):
 *   PI_WEB_STATEBAR_DB       e.g. /services/statebar/user_state.db
 *   PI_WEB_STATEBAR_SUBJECT  subject_id isolated in StateBar view (default: "primary-user")
 *   PI_WEB_NUTRITION_DB      e.g. /services/nutrition/nutrition.db
 *   PI_WEB_NUTRITION_URL     the tracker's own dashboard, linked as its entry
 *   PI_WEB_MRMEM_DB          MR-Mem TrueSpan SQLite file (`truespan_v41.sqlite`) or data directory
 */

import { createHash } from "crypto";
import { existsSync, statSync } from "fs";
import path from "path";
import { parseMemoryScopes, type MemoryScopeTarget } from "./memory-forget.ts";
import { openReadOnlySqlite, type ReadOnlySqliteDb } from "./sqlite-readonly.ts";

type Row = Record<string, string | number | null>;

function scrubPathTokens(message: string, targetPath: string): string {
  if (!targetPath) return message;
  return message.split(targetPath).join("<path>");
}

async function withDb<T>(dbPath: string | undefined, read: (db: ReadOnlySqliteDb) => T): Promise<{ data?: T; error?: string } | null> {
  if (!dbPath) return null;
  if (!existsSync(dbPath)) return { error: "数据文件未找到" };
  let db: ReadOnlySqliteDb | undefined;
  try {
    db = await openReadOnlySqlite(dbPath);
    return { data: read(db) };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { error: "数据文件未找到" };
    if (code === "EACCES") return { error: "数据文件无权读取" };
    return { error: error instanceof Error ? scrubPathTokens(error.message, dbPath) : "读取数据失败" };
  } finally {
    db?.close();
  }
}

const all = (db: ReadOnlySqliteDb, sql: string, ...params: unknown[]) => db.prepare(sql).all(...params) as Row[];
const one = (db: ReadOnlySqliteDb, sql: string, ...params: unknown[]) => db.prepare(sql).get(...params) as Row | undefined;

function listTables(db: ReadOnlySqliteDb): Set<string> {
  return new Set(
    all(db, "SELECT name FROM sqlite_master WHERE type = 'table'").map((r) => String(r.name ?? "")),
  );
}

export interface StatebarView {
  subjectId?: string;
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
  const subjectId = env.PI_WEB_STATEBAR_SUBJECT?.trim() || "primary-user";
  return withDb<StatebarView>(env.PI_WEB_STATEBAR_DB?.trim(), (db) => {
    const tables = listTables(db);
    for (const required of ["states", "state_transitions", "observations", "ingested_events"]) {
      if (!tables.has(required)) {
        throw new Error(`StateBar 数据库缺少表 ${required}`);
      }
    }
    return {
      subjectId,
      // Live states first (active, planned, tentative), then the ones that ended, newest change first.
      states: all(
        db,
        `SELECT category, key, value, status, certainty, valid_from, valid_until, updated_at, last_observed_at
         FROM states
         WHERE subject_id = ?
         ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'planned' THEN 1 WHEN 'tentative' THEN 2 ELSE 3 END, updated_at DESC`,
        subjectId,
      ),
      transitions: all(
        db,
        `SELECT t.created_at, s.category, s.key, t.from_status, t.to_status, t.reason
         FROM state_transitions t
         LEFT JOIN states s ON s.state_id = t.state_id AND s.subject_id = t.subject_id
         WHERE t.subject_id = ?
         ORDER BY t.created_at DESC LIMIT 30`,
        subjectId,
      ),
      observationsByDay: all(
        db,
        `SELECT substr(observed_at, 1, 10) AS day, count(*) AS observations, count(DISTINCT event_id) AS events
         FROM observations
         WHERE subject_id = ?
         GROUP BY day ORDER BY day DESC LIMIT 14`,
        subjectId,
      ),
      totals:
        one(
          db,
          `SELECT
             (SELECT count(*) FROM states WHERE subject_id = ?) AS states,
             (SELECT count(*) FROM observations WHERE subject_id = ?) AS observations,
             (SELECT count(*) FROM ingested_events WHERE subject_id = ?) AS events,
             (SELECT max(observed_at) FROM ingested_events WHERE subject_id = ?) AS last_event`,
          subjectId,
          subjectId,
          subjectId,
          subjectId,
        ) ?? {},
    };
  });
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

function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) end--;
  return value.slice(0, end);
}

/**
 * Agent-WorkBench (the work agent's task board): its read-only status (workbench.status.v1)
 * and a link to its own dashboard. PI_WEB_WORKBENCH_URL is where /status/v1 is served,
 * PI_WEB_WORKBENCH_STATUS_TOKEN its status token, PI_WEB_WORKBENCH_DASHBOARD_URL the board.
 */
export async function workbenchView(env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = fetch) {
  const rawUrl = env.PI_WEB_WORKBENCH_URL?.trim();
  const url = rawUrl ? trimTrailingSlashes(rawUrl) : "";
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

function isAsciiSlugChar(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code === 45
  );
}

/** Deterministic per-user SQLite path matching MR-Mem `tenant_pool.tenant_sqlite_path(data_dir, user_id)`. */
export function mrMemTenantSqlitePath(dataDir: string, userId: string): string {
  const uid = userId.trim();
  let cleaned = "";
  for (let i = 0; i < uid.length && cleaned.length < 24; i++) {
    if (isAsciiSlugChar(uid.charCodeAt(i))) cleaned += uid[i];
  }
  const slug = cleaned || "u";
  const digest = createHash("sha256").update(uid, "utf8").digest("hex").slice(0, 16);
  return path.join(dataDir, "tenants", `${slug}_${digest}`, "truespan_v41.sqlite");
}

function matchTrueSpanScope(recordScope: string, pattern: string | undefined): boolean {
  if (pattern === undefined || pattern === "*") return true;
  if (!recordScope) return false;
  if (pattern === recordScope) return true;
  if (pattern.endsWith("*")) {
    const prefix = pattern.slice(0, -1);
    return prefix.length > 0 && recordScope.startsWith(prefix);
  }
  return false;
}

type ResolvedMrMemDb =
  | { status: "ready"; dbPath: string; isPerUserDb: boolean }
  | { status: "empty_tenant" }
  | { status: "missing" };

function resolveMrMemDbForTarget(configuredPath: string, userId: string): ResolvedMrMemDb {
  if (existsSync(configuredPath)) {
    const st = statSync(configuredPath);
    if (st.isFile()) {
      const parentDir = path.basename(path.dirname(path.dirname(configuredPath)));
      return { status: "ready", dbPath: configuredPath, isPerUserDb: parentDir === "tenants" };
    }
    if (st.isDirectory()) {
      const tenantFile = mrMemTenantSqlitePath(configuredPath, userId);
      if (existsSync(tenantFile)) {
        return { status: "ready", dbPath: tenantFile, isPerUserDb: true };
      }
      const sharedFile = path.join(configuredPath, "truespan_v41.sqlite");
      if (existsSync(sharedFile)) {
        return { status: "ready", dbPath: sharedFile, isPerUserDb: false };
      }
      if (existsSync(path.join(configuredPath, "tenants")) || existsSync(path.join(configuredPath, "audit.sqlite"))) {
        return { status: "empty_tenant" };
      }
      return { status: "missing" };
    }
  }
  if (path.basename(configuredPath) === "truespan_v41.sqlite") {
    const dataDir = path.dirname(configuredPath);
    const tenantFile = mrMemTenantSqlitePath(dataDir, userId);
    if (existsSync(tenantFile)) {
      return { status: "ready", dbPath: tenantFile, isPerUserDb: true };
    }
    if (existsSync(path.join(dataDir, "tenants"))) {
      return { status: "empty_tenant" };
    }
  }
  return { status: "missing" };
}

function summarizeByDay(entries: MemoryEntry[]): { day: string; count: number }[] {
  const days = new Map<string, number>();
  for (const e of entries) {
    const d = (e.occurred_at ?? "").slice(0, 10) || "—";
    days.set(d, (days.get(d) ?? 0) + 1);
  }
  return [...days].map(([day, count]) => ({ day, count })).slice(0, 14);
}

function readScopeIndex(db: ReadOnlySqliteDb, tables: Set<string>): Map<string, { u: string; sc: string }> {
  const map = new Map<string, { u: string; sc: string }>();
  if (!tables.has("schema_meta")) return map;
  const row = one(db, "SELECT meta_value FROM schema_meta WHERE meta_key = 'truespan_scope_index_json'");
  if (!row || typeof row.meta_value !== "string" || !row.meta_value.trim()) return map;
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.meta_value);
  } catch {
    return map;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return map;
  for (const [spanId, meta] of Object.entries(parsed as Record<string, unknown>)) {
    if (!meta || typeof meta !== "object" || Array.isArray(meta)) continue;
    const m = meta as Record<string, unknown>;
    map.set(spanId, {
      u: typeof m.u === "string" ? m.u : "",
      sc: typeof m.sc === "string" ? m.sc : "",
    });
  }
  return map;
}

function readTrueSpanView(db: ReadOnlySqliteDb, tables: Set<string>, target: MemoryScopeTarget, isPerUserDb: boolean): MemoryView {
  const scopeIndex = readScopeIndex(db, tables);
  const hasScopeOwnership = scopeIndex.size > 0;

  const spanMatches = (spanId: string): boolean => {
    const meta = scopeIndex.get(spanId);
    if (!isPerUserDb && hasScopeOwnership) {
      if (!meta || meta.u !== target.userId) return false;
    }
    if (target.scope !== undefined) {
      const recScope = meta?.sc ?? "";
      if (!matchTrueSpanScope(recScope, target.scope)) return false;
    }
    return true;
  };

  const facetsBySb = new Map<string, string[]>();
  if (tables.has("sb_facets")) {
    for (const r of all(db, "SELECT global_id, facet_label FROM sb_facets ORDER BY global_id, facet_ord ASC")) {
      const gid = String(r.global_id ?? "");
      const label = typeof r.facet_label === "string" ? r.facet_label.trim() : "";
      if (!gid || !label) continue;
      const list = facetsBySb.get(gid) ?? [];
      list.push(label);
      facetsBySb.set(gid, list);
    }
  }

  const bindingsBySb = new Map<string, { spanId: string; sessionId: string; timestamp: string }[]>();
  const coveredSpanIds = new Set<string>();
  if (tables.has("sb_span_bindings")) {
    const bindRows = all(
      db,
      `SELECT b.global_id, b.span_id, sp.session_id, sp.timestamp
       FROM sb_span_bindings b
       JOIN spans sp ON sp.span_id = b.span_id
       WHERE sp.is_sealed = 0
       ORDER BY b.global_id, b.bind_ord ASC`,
    );
    for (const r of bindRows) {
      const gid = String(r.global_id ?? "");
      const spanId = String(r.span_id ?? "");
      if (!gid || !spanId) continue;
      const list = bindingsBySb.get(gid) ?? [];
      list.push({
        spanId,
        sessionId: String(r.session_id ?? ""),
        timestamp: String(r.timestamp ?? ""),
      });
      bindingsBySb.set(gid, list);
    }
  }

  const sbSql = tables.has("governance_edges")
    ? `SELECT global_id, session_id, text, timestamp, occurred_at_hint, compile_profile
       FROM semantic_blocks sb
       WHERE sb.lifecycle = 'active'
         AND NOT EXISTS (
           SELECT 1 FROM governance_edges ge
           WHERE ge.src_id = sb.global_id AND ge.edge_kind = 'forgets'
         )
       ORDER BY sb.sb_ord DESC`
    : `SELECT global_id, session_id, text, timestamp, occurred_at_hint, compile_profile
       FROM semantic_blocks
       WHERE lifecycle = 'active'
       ORDER BY sb_ord DESC`;

  const entries: MemoryEntry[] = [];
  for (const r of all(db, sbSql)) {
    const gid = String(r.global_id ?? "");
    const bound = bindingsBySb.get(gid) ?? [];
    for (const b of bound) coveredSpanIds.add(b.spanId);

    const matchingSpans = bound.filter((b) => spanMatches(b.spanId));
    if (bound.length > 0) {
      if (matchingSpans.length === 0) continue;
    } else if (!isPerUserDb && (hasScopeOwnership || target.scope !== undefined)) {
      continue;
    }

    const seenSources = new Set<string>();
    const sources: MemoryEntry["sources"] = [];
    for (const b of matchingSpans) {
      const key = `${b.sessionId}\0${b.spanId}`;
      if (seenSources.has(key)) continue;
      seenSources.add(key);
      sources.push({
        session_id: b.sessionId || undefined,
        record_id: b.spanId,
        source_namespace: target.label,
      });
    }
    if (sources.length === 0 && r.session_id) {
      sources.push({ session_id: String(r.session_id), source_namespace: target.label });
    }

    const occurredAt =
      (typeof r.occurred_at_hint === "string" && r.occurred_at_hint.trim()) ||
      (typeof r.timestamp === "string" && r.timestamp.trim()) ||
      matchingSpans.find((b) => b.timestamp)?.timestamp ||
      undefined;
    const facets = facetsBySb.get(gid);
    entries.push({
      id: gid,
      text: typeof r.text === "string" ? r.text : "",
      kind: facets && facets.length > 0 ? facets.join(", ") : typeof r.compile_profile === "string" ? r.compile_profile : undefined,
      occurred_at: occurredAt,
      sources,
    });
  }

  // Also surface unsealed spans not yet bound to an active semantic block (e.g. deferred-compile or warm-layer noop turns).
  const unboundSpans = all(
    db,
    `SELECT span_id, msg_id, session_id, timestamp, kind, full_text
     FROM spans
     WHERE is_sealed = 0
     ORDER BY span_ord DESC`,
  );
  for (const sp of unboundSpans) {
    const spanId = String(sp.span_id ?? "");
    if (!spanId || coveredSpanIds.has(spanId) || !spanMatches(spanId)) continue;
    const sessionId = typeof sp.session_id === "string" && sp.session_id ? sp.session_id : undefined;
    const occurredAt = typeof sp.timestamp === "string" && sp.timestamp.trim() ? sp.timestamp.trim() : undefined;
    entries.push({
      id: spanId,
      text: typeof sp.full_text === "string" ? sp.full_text : "",
      kind: typeof sp.kind === "string" && sp.kind ? sp.kind : "span",
      occurred_at: occurredAt,
      sources: [{ session_id: sessionId, record_id: spanId, source_namespace: target.label }],
    });
  }

  entries.sort((a, b) => (b.occurred_at ?? "").localeCompare(a.occurred_at ?? ""));
  return {
    scope: target.label,
    entries,
    byDay: summarizeByDay(entries),
  };
}

function readLegacyEntriesView(db: ReadOnlySqliteDb, target: MemoryScopeTarget): MemoryView {
  const collection = target.scope ?? "memory";
  const entries = all(db, "SELECT metadata FROM entries WHERE scope = ? AND collection = ?", target.userId, collection)
    .map((row) => {
      let meta: Record<string, unknown> = {};
      try {
        meta = JSON.parse(String(row.metadata ?? "{}"));
      } catch {
        /* unreadable entry: shown empty */
      }
      return {
        id: String(meta.id ?? ""),
        text: typeof meta.text === "string" ? meta.text : "",
        kind: typeof meta.kind === "string" ? meta.kind : undefined,
        occurred_at: typeof meta.occurred_at === "string" ? meta.occurred_at : undefined,
        note: typeof meta.note === "string" ? meta.note : undefined,
        sources: Array.isArray(meta.sources)
          ? (meta.sources as Record<string, unknown>[]).map((s) => ({
              session_id: typeof s.session_id === "string" ? s.session_id : undefined,
              record_id: typeof s.record_id === "string" ? s.record_id : undefined,
              source_namespace: typeof s.source_namespace === "string" ? s.source_namespace : undefined,
            }))
          : [],
      };
    })
    .sort((a, b) => (b.occurred_at ?? "").localeCompare(a.occurred_at ?? ""));
  return { scope: target.label, entries, byDay: summarizeByDay(entries) };
}

/**
 * MR-Mem's long-term memories for the agent's scopes (`PI_WEB_MRMEM_SCOPES`),
 * read directly from TrueSpan's SQLite (`PI_WEB_MRMEM_DB`, supporting both shared `truespan_v41.sqlite`
 * and per-user `tenants/<slug>_<sha256_16>/truespan_v41.sqlite` layouts) read-only.
 */
export async function memoryView(env: NodeJS.ProcessEnv = process.env, scopeOverride?: string[]) {
  const configuredDb = env.PI_WEB_MRMEM_DB?.trim();
  const targets = parseMemoryScopes(
    env,
    scopeOverride && scopeOverride.length > 0 ? scopeOverride : undefined,
  );
  if (targets.length === 0) return configuredDb ? { error: "未配置记忆集合范围" } : null;
  if (!configuredDb) return null;

  const views: MemoryView[] = [];
  for (const target of targets) {
    const resolved = resolveMrMemDbForTarget(configuredDb, target.userId);
    if (resolved.status === "missing") {
      return { error: "数据文件未找到" };
    }
    if (resolved.status === "empty_tenant") {
      views.push({ scope: target.label, entries: [], byDay: [] });
      continue;
    }
    const single = await withDb<MemoryView>(resolved.dbPath, (db) => {
      const tables = listTables(db);
      if (tables.has("semantic_blocks") && tables.has("spans")) {
        return readTrueSpanView(db, tables, target, resolved.isPerUserDb);
      }
      if (tables.has("entries")) {
        return readLegacyEntriesView(db, target);
      }
      throw new Error("MR-Mem 数据库缺少 TrueSpan 数据表 (semantic_blocks/spans)");
    });
    if (!single) return null;
    if (single.error) return { error: single.error };
    if (single.data) views.push(single.data);
  }
  return { data: views };
}
