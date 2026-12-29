import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

const { memoryView, mrMemTenantSqlitePath, statebarView } = await import("./kernel-services.ts");

function initTrueSpanSchema(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE schema_meta (meta_key TEXT PRIMARY KEY, meta_value TEXT, meta_blob BLOB, updated_at TEXT);
    CREATE TABLE spans (
      span_id TEXT PRIMARY KEY,
      span_ord INTEGER NOT NULL,
      msg_id TEXT NOT NULL,
      msg_idx INTEGER NOT NULL,
      part_idx INTEGER NOT NULL,
      session_id TEXT NOT NULL,
      role TEXT NOT NULL,
      speaker TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      time_given INTEGER NOT NULL DEFAULT 1,
      kind TEXT NOT NULL,
      source_kind TEXT NOT NULL,
      full_text TEXT NOT NULL,
      is_noop INTEGER NOT NULL DEFAULT 0,
      is_sealed INTEGER NOT NULL DEFAULT 0,
      window_id TEXT
    );
    CREATE TABLE semantic_blocks (
      global_id TEXT PRIMARY KEY,
      sb_ord INTEGER NOT NULL,
      session_id TEXT NOT NULL,
      text TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      occurred_at_hint TEXT,
      compile_profile TEXT NOT NULL,
      standing INTEGER NOT NULL DEFAULT 0,
      lifecycle TEXT NOT NULL,
      happened TEXT NOT NULL DEFAULT 'happened'
    );
    CREATE TABLE sb_span_bindings (
      global_id TEXT NOT NULL,
      span_id TEXT NOT NULL,
      bind_ord INTEGER NOT NULL,
      bind_origin TEXT NOT NULL DEFAULT 'compile',
      PRIMARY KEY (global_id, span_id)
    );
    CREATE TABLE sb_facets (
      global_id TEXT NOT NULL,
      facet_ord INTEGER NOT NULL,
      facet_label TEXT NOT NULL,
      raw_facet_label TEXT NOT NULL,
      PRIMARY KEY (global_id, facet_ord)
    );
    CREATE TABLE governance_edges (
      src_id TEXT NOT NULL,
      dst_id TEXT NOT NULL,
      edge_kind TEXT NOT NULL,
      edge_ord INTEGER NOT NULL,
      PRIMARY KEY (src_id, dst_id, edge_kind)
    );
  `);
  return db;
}

test("HC-A2: memoryView reads TrueSpan v4.1 shared & per-user SQLite schemas with scope isolation", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "truespan-mem-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const sharedDbPath = path.join(dir, "truespan_v41.sqlite");
  const db = initTrueSpanSchema(sharedDbPath);
  const scopeIndex = {
    sp_1: { u: "agent-runtime", sc: "memory" },
    sp_2: { u: "agent-runtime", sc: "memory" },
    sp_sealed: { u: "agent-runtime", sc: "memory" },
    sp_other: { u: "other-user", sc: "memory" },
  };
  db.prepare("INSERT INTO schema_meta VALUES ('truespan_scope_index_json', ?, NULL, '2026-12-29T00:00:00Z')").run(
    JSON.stringify(scopeIndex),
  );
  db.prepare("INSERT INTO spans VALUES ('sp_1', 0, 'm1', 0, 0, 'sess-a', 'user', 'User', '2026-12-28T10:00:00Z', 1, 'dialogue', 'chat', '喜欢喝手冲咖啡', 0, 0, 'w1')").run();
  db.prepare("INSERT INTO spans VALUES ('sp_2', 1, 'm2', 1, 0, 'sess-b', 'user', 'User', '2026-12-29T10:00:00Z', 1, 'dialogue', 'chat', '明天下午三点开会', 1, 0, 'w2')").run();
  db.prepare("INSERT INTO spans VALUES ('sp_sealed', 2, 'm3', 2, 0, 'sess-c', 'user', 'User', '2026-12-29T11:00:00Z', 1, 'dialogue', 'chat', '已遗忘内容', 0, 1, 'w3')").run();
  db.prepare("INSERT INTO spans VALUES ('sp_other', 3, 'm4', 3, 0, 'sess-d', 'user', 'User', '2026-12-29T12:00:00Z', 1, 'dialogue', 'chat', '其他租户隐私', 0, 0, 'w4')").run();

  db.prepare("INSERT INTO semantic_blocks VALUES ('sb_1', 0, 'sess-a', '用户偏好手冲咖啡', '2026-12-28T10:00:00Z', '2026-12-28T10:00:00Z', 'personal', 1, 'active', 'happened')").run();
  db.prepare("INSERT INTO sb_span_bindings VALUES ('sb_1', 'sp_1', 0, 'compile')").run();
  db.prepare("INSERT INTO sb_facets VALUES ('sb_1', 0, 'preference', 'preference')").run();

  db.prepare("INSERT INTO semantic_blocks VALUES ('sb_other', 1, 'sess-d', '其他租户块', '2026-12-29T12:00:00Z', NULL, 'personal', 0, 'active', 'happened')").run();
  db.prepare("INSERT INTO sb_span_bindings VALUES ('sb_other', 'sp_other', 0, 'compile')").run();
  db.close();

  const sharedRes = await memoryView({
    PI_WEB_MRMEM_DB: sharedDbPath,
    PI_WEB_MRMEM_SCOPES: "agent-runtime/memory",
  });
  assert.equal(sharedRes?.error, undefined);
  assert.equal(sharedRes?.data?.length, 1);
  assert.equal(sharedRes.data[0].scope, "agent-runtime/memory");
  // sb_1 + unbound unsealed sp_2; sealed sp_sealed and other-user sb_other/sp_other excluded!
  assert.deepEqual(
    sharedRes.data[0].entries.map((e) => e.id),
    ["sp_2", "sb_1"],
  );
  assert.equal(sharedRes.data[0].entries[1].sources[0].session_id, "sess-a");

  // Per-user tenant sharding resolution (`<dataDir>/truespan_v41.sqlite` -> `<dataDir>/tenants/<slug>_<sha256_16>/truespan_v41.sqlite`)
  const perUserRoot = mkdtempSync(path.join(tmpdir(), "truespan-per-user-"));
  t.after(() => rmSync(perUserRoot, { recursive: true, force: true }));
  const tenantDbFile = mrMemTenantSqlitePath(perUserRoot, "primary-user");
  mkdirSync(path.dirname(tenantDbFile), { recursive: true });
  const tdb = initTrueSpanSchema(tenantDbFile);
  tdb.prepare("INSERT INTO schema_meta VALUES ('truespan_scope_index_json', ?, NULL, '2026-12-29T00:00:00Z')").run(
    JSON.stringify({ sp_t1: { u: "primary-user", sc: "personal" } }),
  );
  tdb.prepare("INSERT INTO spans VALUES ('sp_t1', 0, 'm1', 0, 0, 'sess-p1', 'user', 'User', '2026-12-29T08:00:00Z', 1, 'dialogue', 'chat', '租户专属记忆', 0, 0, 'w1')").run();
  tdb.close();

  const perUserRes = await memoryView({
    PI_WEB_MRMEM_DB: path.join(perUserRoot, "truespan_v41.sqlite"),
    PI_WEB_MRMEM_USER_ID: "primary-user",
    PI_WEB_MRMEM_SCOPES: "personal",
  });
  assert.equal(perUserRes?.error, undefined);
  assert.equal(perUserRes?.data?.[0].entries.length, 1);
  assert.equal(perUserRes?.data?.[0].entries[0].id, "sp_t1");
});

test("HC-A5: statebarView strictly isolates subject_id (no cross-family state leakage)", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "statebar-iso-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = path.join(dir, "user_state.db");
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE states (
      subject_id TEXT NOT NULL,
      state_id TEXT NOT NULL,
      category TEXT,
      key TEXT,
      value TEXT,
      status TEXT,
      certainty TEXT,
      valid_from TEXT,
      valid_until TEXT,
      updated_at TEXT,
      last_observed_at TEXT,
      PRIMARY KEY (subject_id, state_id)
    );
    CREATE TABLE state_transitions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      subject_id TEXT NOT NULL,
      state_id TEXT NOT NULL,
      from_status TEXT,
      to_status TEXT,
      reason TEXT,
      created_at TEXT
    );
    CREATE TABLE observations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      subject_id TEXT NOT NULL,
      event_id TEXT,
      observed_at TEXT
    );
    CREATE TABLE ingested_events (
      subject_id TEXT NOT NULL,
      event_id TEXT NOT NULL,
      observed_at TEXT,
      PRIMARY KEY (subject_id, event_id)
    );
  `);
  db.prepare("INSERT INTO states VALUES ('primary-user','s1','health','mood','focused','active','confirmed','2026-12-29T01:00:00Z',NULL,'2026-12-29T01:00:00Z','2026-12-29T01:00:00Z')").run();
  db.prepare("INSERT INTO states VALUES ('kid','s2','school','homework','math','active','confirmed','2026-12-29T02:00:00Z',NULL,'2026-12-29T02:00:00Z','2026-12-29T02:00:00Z')").run();
  db.prepare("INSERT INTO state_transitions (subject_id, state_id, from_status, to_status, reason, created_at) VALUES ('primary-user','s1',NULL,'active','focus start','2026-12-29T01:00:00Z')").run();
  db.prepare("INSERT INTO state_transitions (subject_id, state_id, from_status, to_status, reason, created_at) VALUES ('kid','s2',NULL,'active','kid homework','2026-12-29T02:00:00Z')").run();
  db.prepare("INSERT INTO observations (subject_id, event_id, observed_at) VALUES ('primary-user','e1','2026-12-29T01:00:00Z')").run();
  db.prepare("INSERT INTO observations (subject_id, event_id, observed_at) VALUES ('kid','e2','2026-12-29T02:00:00Z')").run();
  db.prepare("INSERT INTO observations (subject_id, event_id, observed_at) VALUES ('kid','e3','2026-12-29T02:30:00Z')").run();
  db.prepare("INSERT INTO ingested_events VALUES ('primary-user','e1','2026-12-29T01:00:00Z')").run();
  db.prepare("INSERT INTO ingested_events VALUES ('kid','e2','2026-12-29T02:00:00Z')").run();
  db.close();

  const primary = await statebarView({ PI_WEB_STATEBAR_DB: dbPath });
  assert.equal(primary?.error, undefined);
  assert.equal(primary?.data?.states.length, 1);
  assert.equal(primary?.data?.states[0].key, "mood");
  assert.equal(primary?.data?.transitions.length, 1);
  assert.equal(primary?.data?.transitions[0].reason, "focus start");
  assert.equal(primary?.data?.totals.states, 1);
  assert.equal(primary?.data?.totals.observations, 1);
  assert.equal(primary?.data?.totals.events, 1);

  const kid = await statebarView({ PI_WEB_STATEBAR_DB: dbPath, PI_WEB_STATEBAR_SUBJECT: "kid" });
  assert.equal(kid?.data?.states.length, 1);
  assert.equal(kid?.data?.states[0].key, "homework");
  assert.equal(kid?.data?.totals.observations, 2);
});
