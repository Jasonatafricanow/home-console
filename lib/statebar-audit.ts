/**
 * 管理 › 审计: StateBar's sleep records, by day, with manual corrections.
 *
 * Reading goes straight to StateBar's SQLite file, read-only (PI_WEB_STATEBAR_DB).
 * Writing never touches that file: marking a record wrong or bringing it back goes
 * through StateBar's own REST API, which keeps the record (git-style: superseded,
 * never deleted), writes the append-only audit row and re-sends the day's total
 * to the health plugin.
 *
 *   PI_WEB_STATEBAR_DB     e.g. /services/statebar/user_state.db (read-only mount)
 *   PI_WEB_STATEBAR_URL    StateBar REST, e.g. http://host.docker.internal:8766
 *   PI_WEB_STATEBAR_TOKEN  its DSH_USER_STATE_SERVE_TOKEN (required once it listens beyond loopback)
 */

import { existsSync } from "fs";
import { openReadOnlySqlite } from "./sqlite-readonly.ts";

type Row = Record<string, string | number | null>;

export interface SleepRow {
  episodeId: string;
  subjectId: string;
  wakeDate: string;
  start: string | null;   // local clock the user reported in, "MM-DD HH:mm"
  end: string | null;
  minutes: number | null;
  basis: string;          // 原话 / 推理 / 台账 / 日记
  status: string;         // active / superseded
  supersededBy: string;
  sourceText: string;
  observedAt: string;
}

export interface SleepDay {
  wakeDate: string;
  activeMinutes: number;
  episodes: SleepRow[];
}

export interface AuditRow {
  id: number;
  episodeId: string;
  wakeDate: string;
  action: string;
  actor: string;
  reason: string;
  before: string;
  after: string;
  at: string;
}

export type UnavailableDbReason = "unconfigured" | "db_missing" | "schema_missing";

export interface SleepAuditView {
  available?: boolean;
  reason?: UnavailableDbReason;
  subjects: string[];
  subject: string;
  since: string;
  days: SleepDay[];
  audit: AuditRow[];
  auditTable: boolean;
  sync: Row[];
  writable: boolean;
}

export class AuditValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuditValidationError";
  }
}

const pad = (n: number) => String(n).padStart(2, "0");

function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) end--;
  return value.slice(0, end);
}

/** The local wall clock of an instant at a fixed UTC offset (minutes), as "MM-DD HH:mm". */
export function localClock(iso: string | null, offsetMin: number): string | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  const d = new Date(t + offsetMin * 60_000);
  return `${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

const SOURCE_TAG_LABELS = ["原话", "台账", "日记", "推理", "截图"] as const;

/** Imports cite their source as "[台账] …"; live reports map structured SleepBasis ("stated" | "inferred" | "screenshot"). */
export function basisLabel(sourceText: string, bases: (string | null)[]): string {
  const text = sourceText ?? "";
  for (const label of SOURCE_TAG_LABELS) {
    if (text.startsWith(`[${label}]`)) return label;
  }
  const parts = bases.filter((b): b is string => Boolean(b));
  if (parts.length === 0) return "推理";
  if (parts.includes("inferred")) return "推理";
  if (parts.includes("screenshot")) return "截图";
  if (parts.every((b) => b === "stated")) return "原话";
  return "推理";
}

export function episodeMinutes(row: Row): number | null {
  if (row.start_at && row.end_at) return Math.floor((Date.parse(String(row.end_at)) - Date.parse(String(row.start_at))) / 60_000);
  return row.duration_min == null ? null : Number(row.duration_min);
}

export function toSleepRow(row: Row): SleepRow {
  const offset = Number(row.offset_min ?? 480);
  return {
    episodeId: String(row.episode_id),
    subjectId: String(row.subject_id),
    wakeDate: String(row.wake_date),
    start: localClock(row.start_at as string | null, offset),
    end: localClock(row.end_at as string | null, offset),
    minutes: episodeMinutes(row),
    basis: basisLabel(String(row.source_text ?? ""), [row.start_basis as string, row.end_basis as string, row.duration_basis as string]),
    status: String(row.status),
    supersededBy: String(row.superseded_by ?? ""),
    sourceText: String(row.source_text ?? "").slice(0, 300),
    observedAt: String(row.observed_at ?? ""),
  };
}

/** Newest day first; the day's total counts only active records (what the health plugin gets). */
export function groupByDay(rows: SleepRow[]): SleepDay[] {
  const days = new Map<string, SleepDay>();
  for (const r of rows) {
    const day = days.get(r.wakeDate) ?? { wakeDate: r.wakeDate, activeMinutes: 0, episodes: [] };
    day.episodes.push(r);
    if (r.status === "active" && r.minutes) day.activeMinutes += r.minutes;
    days.set(r.wakeDate, day);
  }
  return [...days.values()].sort((a, b) => b.wakeDate.localeCompare(a.wakeDate));
}

/** The calendar date in Beijing `daysBack` days ago, "YYYY-MM-DD". */
export function sinceDate(now: Date, daysBack: number): string {
  const d = new Date(now.getTime() + 8 * 3600_000 - daysBack * 86400_000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

export function statebarRest(env: NodeJS.ProcessEnv = process.env) {
  const rawUrl = env.PI_WEB_STATEBAR_URL?.trim();
  const url = rawUrl ? trimTrailingSlashes(rawUrl) : "";
  // Behind the gateway (/statebar) a write also needs the owner token; harmless when talking to statebar directly.
  return url ? { url, token: env.PI_WEB_STATEBAR_TOKEN?.trim() || "", owner: env.PRIMARY_AGENT_OWNER_TOKEN?.trim() || "" } : null;
}

function emptySleepAuditView(reason: UnavailableDbReason, env: NodeJS.ProcessEnv, now: Date, daysBack: number): SleepAuditView {
  return {
    available: false,
    reason,
    subjects: [],
    subject: "",
    since: sinceDate(now, daysBack),
    days: [],
    audit: [],
    auditTable: false,
    sync: [],
    writable: statebarRest(env) !== null,
  };
}

export async function readSleepAudit(subject: string | null, env: NodeJS.ProcessEnv = process.env, now = new Date(), daysBack = 30): Promise<SleepAuditView> {
  const dbPath = env.PI_WEB_STATEBAR_DB?.trim();
  if (!dbPath) return emptySleepAuditView("unconfigured", env, now, daysBack);
  if (!existsSync(dbPath)) return emptySleepAuditView("db_missing", env, now, daysBack);
  const db = await openReadOnlySqlite(dbPath);
  try {
    const all = (sql: string, ...params: unknown[]) => db.prepare(sql).all(...params) as Row[];
    const tables = new Set(
      all("SELECT name FROM sqlite_master WHERE type='table'").map((r) => String(r.name ?? "")),
    );
    if (!tables.has("sleep_episodes")) {
      return emptySleepAuditView("schema_missing", env, now, daysBack);
    }
    const defaultSubject = env.PI_WEB_STATEBAR_SUBJECT?.trim() || "primary-user";
    const subjects = all("SELECT subject_id, count(*) AS n FROM sleep_episodes GROUP BY subject_id ORDER BY n DESC").map((r) => String(r.subject_id));
    const chosen = subject && subjects.includes(subject)
      ? subject
      : subjects.includes(defaultSubject)
        ? defaultSubject
        : subjects[0] ?? "";
    const since = sinceDate(now, daysBack);
    const rows = all(`SELECT * FROM sleep_episodes WHERE subject_id=? AND wake_date >= ?
      ORDER BY wake_date DESC, COALESCE(end_at, '') DESC, observed_at DESC`, chosen, since);
    const auditTable = tables.has("sleep_audit");
    const audit = auditTable
      ? all("SELECT * FROM sleep_audit WHERE subject_id=? AND wake_date >= ? ORDER BY id DESC LIMIT 200", chosen, since).map((r) => ({
        id: Number(r.id), episodeId: String(r.episode_id), wakeDate: String(r.wake_date), action: String(r.action),
        actor: String(r.actor), reason: String(r.reason),
        before: r.before_superseded_by ? `${r.before_status} (${r.before_superseded_by})` : String(r.before_status),
        after: r.after_superseded_by ? `${r.after_status} (${r.after_superseded_by})` : String(r.after_status),
        at: String(r.at),
      }))
      : [];
    const sync = tables.has("sleep_sync")
      ? all("SELECT wake_date, status, attempts, last_error, payload_json, updated_at FROM sleep_sync WHERE subject_id=? AND wake_date >= ? ORDER BY wake_date DESC", chosen, since)
      : [];
    return {
      available: true,
      subjects,
      subject: chosen,
      since,
      days: groupByDay(rows.map(toSleepRow)),
      audit,
      auditTable,
      sync,
      writable: statebarRest(env) !== null,
    };
  } finally {
    db.close();
  }
}

export type CorrectionAction = "supersede" | "restore";

/** Validates the page's request and sends it to StateBar's REST. Reason is required to supersede. */
export function correctionRequest(body: Record<string, unknown>): { action: CorrectionAction; payload: Record<string, string> } {
  const action = body.action;
  if (action !== "supersede" && action !== "restore") throw new AuditValidationError("未知操作");
  const subject_id = typeof body.subjectId === "string" ? body.subjectId.trim() : "";
  const episode_id = typeof body.episodeId === "string" ? body.episodeId.trim() : "";
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (!subject_id || !episode_id) throw new AuditValidationError("缺少 subjectId 或 episodeId");
  if (action === "supersede" && !reason) throw new AuditValidationError("标为作废必须填原因");
  if (reason.length > 300) throw new AuditValidationError("原因最多 300 字");
  return { action, payload: { subject_id, episode_id, reason, actor: "pi-web:manage" } };
}

export async function sendCorrection(body: Record<string, unknown>, env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = fetch) {
  const rest = statebarRest(env);
  if (!rest) throw new Error("未配置 StateBar 写入接口，当前不可修改");
  const { action, payload } = correctionRequest(body);
  const res = await fetchImpl(`${rest.url}/v1/sleep/${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(rest.token ? { Authorization: `Bearer ${rest.token}` } : {}),
      ...(rest.owner ? { "X-Console-Owner": rest.owner } : {}) },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10000),
  });
  const out = await res.json().catch(() => ({})) as Record<string, unknown>;
  if (!res.ok) throw new Error(String(out.error ?? `statebar HTTP ${res.status}`));
  return out;
}
