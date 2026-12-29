/**
 * 管理 › 审计 › 代理当前视角: the StateBar block the agent is given each turn, exactly as the gateway renders it
 * (the gateway owns the rendering; we never rebuild it here), and per line the history behind it, read from
 * StateBar's SQLite file read-only (PI_WEB_STATEBAR_DB).
 */

import { existsSync } from "fs";
import { openReadOnlySqlite } from "./sqlite-readonly.ts";

export interface StatebarItem { text: string; category: string; key: string; value: string; status: string; state_id?: string }
export interface StatebarView {
  now: { at: string; text: string; items: StatebarItem[] };
  lastInjected: { at: string; query: string; text: string; items: StatebarItem[] } | null;
}

export interface StateHistory {
  available?: boolean;
  reason?: "unconfigured" | "db_missing" | "schema_missing";
  state: Record<string, unknown> | null;
  /** Each change of the state, oldest first, with the observation (and the owner's words) behind it. */
  changes: { at: string; from: string; to: string; reason: string; said: string; observedAt: string; value: string }[];
}

export class StateIdValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StateIdValidationError";
  }
}

export function isHexStateId(value: string): boolean {
  if (value.length < 8 || value.length > 64) return false;
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    const isDigit = c >= 48 && c <= 57;
    const isUpperHex = c >= 65 && c <= 70;
    const isLowerHex = c >= 97 && c <= 102;
    if (!isDigit && !isUpperHex && !isLowerHex) return false;
  }
  return true;
}

export async function stateHistory(stateId: string, env: NodeJS.ProcessEnv = process.env): Promise<StateHistory> {
  if (!isHexStateId(stateId)) throw new StateIdValidationError("state id 不对");
  const file = env.PI_WEB_STATEBAR_DB?.trim();
  if (!file) return { available: false, reason: "unconfigured", state: null, changes: [] };
  if (!existsSync(file)) return { available: false, reason: "db_missing", state: null, changes: [] };
  const subjectId = env.PI_WEB_STATEBAR_SUBJECT?.trim() || "primary-user";
  const db = await openReadOnlySqlite(file);
  try {
    const tables = new Set(
      (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Record<string, unknown>[]).map((r) => String(r.name ?? "")),
    );
    if (!tables.has("states") || !tables.has("state_transitions")) {
      return { available: false, reason: "schema_missing", state: null, changes: [] };
    }
    const stateCols = new Set(
      (db.prepare("PRAGMA table_info(states)").all() as Record<string, unknown>[]).map((r) => String(r.name ?? "")),
    );
    const transitionCols = new Set(
      (db.prepare("PRAGMA table_info(state_transitions)").all() as Record<string, unknown>[]).map((r) => String(r.name ?? "")),
    );
    const state = stateCols.has("subject_id")
      ? ((db.prepare("SELECT * FROM states WHERE state_id=? AND subject_id=?").get(stateId, subjectId) as Record<string, unknown> | undefined) ?? null)
      : ((db.prepare("SELECT * FROM states WHERE state_id=?").get(stateId) as Record<string, unknown> | undefined) ?? null);
    const hasObs = tables.has("observations");
    const rows = hasObs
      ? (transitionCols.has("subject_id")
          ? (db.prepare(`SELECT t.created_at, t.from_status, t.to_status, t.reason, o.raw_payload, o.observed_at, o.value
              FROM state_transitions t LEFT JOIN observations o ON o.id = t.source_observation_id
              WHERE t.state_id=? AND t.subject_id=? ORDER BY t.id`).all(stateId, subjectId) as Record<string, unknown>[])
          : (db.prepare(`SELECT t.created_at, t.from_status, t.to_status, t.reason, o.raw_payload, o.observed_at, o.value
              FROM state_transitions t LEFT JOIN observations o ON o.id = t.source_observation_id
              WHERE t.state_id=? ORDER BY t.id`).all(stateId) as Record<string, unknown>[]))
      : (transitionCols.has("subject_id")
          ? (db.prepare(`SELECT t.created_at, t.from_status, t.to_status, t.reason
              FROM state_transitions t
              WHERE t.state_id=? AND t.subject_id=? ORDER BY t.id`).all(stateId, subjectId) as Record<string, unknown>[])
          : (db.prepare(`SELECT t.created_at, t.from_status, t.to_status, t.reason
              FROM state_transitions t
              WHERE t.state_id=? ORDER BY t.id`).all(stateId) as Record<string, unknown>[]));
    const s = (v: unknown) => (v == null ? "" : String(v));
    return {
      available: true,
      state,
      changes: rows.map((r) => ({ at: s(r.created_at), from: s(r.from_status), to: s(r.to_status), reason: s(r.reason),
        said: s(r.raw_payload).slice(0, 400), observedAt: s(r.observed_at), value: s(r.value) })),
    };
  } finally {
    db.close();
  }
}
