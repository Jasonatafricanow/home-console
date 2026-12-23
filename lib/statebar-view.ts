/**
 * 管理 › 审计 › 代理当前视角: the StateBar block the agent is given each turn, exactly as the gateway renders it
 * (the gateway owns the rendering; we never rebuild it here), and per line the history behind it, read from
 * StateBar's SQLite file read-only (PI_WEB_STATEBAR_DB).
 */

import { openReadOnlySqlite } from "./sqlite-readonly.ts";

export interface StatebarItem { text: string; category: string; key: string; value: string; status: string; state_id?: string }
export interface StatebarView {
  now: { at: string; text: string; items: StatebarItem[] };
  lastInjected: { at: string; query: string; text: string; items: StatebarItem[] } | null;
}

export interface StateHistory {
  state: Record<string, unknown> | null;
  /** Each change of the state, oldest first, with the observation (and the owner's words) behind it. */
  changes: { at: string; from: string; to: string; reason: string; said: string; observedAt: string; value: string }[];
}

export async function stateHistory(stateId: string, env: NodeJS.ProcessEnv = process.env): Promise<StateHistory> {
  const file = env.PI_WEB_STATEBAR_DB?.trim();
  if (!file) throw new Error("未配置 StateBar 数据库");
  if (!/^[0-9a-f]{8,64}$/i.test(stateId)) throw new Error("state id 不对");
  const db = await openReadOnlySqlite(file);
  try {
    const state = (db.prepare("SELECT * FROM states WHERE state_id=?").get(stateId) as Record<string, unknown> | undefined) ?? null;
    const rows = db.prepare(`SELECT t.created_at, t.from_status, t.to_status, t.reason, o.raw_payload, o.observed_at, o.value
      FROM state_transitions t LEFT JOIN observations o ON o.id = t.source_observation_id
      WHERE t.state_id=? ORDER BY t.id`).all(stateId) as Record<string, unknown>[];
    const s = (v: unknown) => (v == null ? "" : String(v));
    return {
      state,
      changes: rows.map((r) => ({ at: s(r.created_at), from: s(r.from_status), to: s(r.to_status), reason: s(r.reason),
        said: s(r.raw_payload).slice(0, 400), observedAt: s(r.observed_at), value: s(r.value) })),
    };
  } finally {
    db.close();
  }
}
