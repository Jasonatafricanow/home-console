import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
const { stateHistory } = await import("./statebar-view.ts");

test("a state's history lists each change with the owner's words behind it, read-only", async () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "sbv-")), "s.db");
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE states (state_id TEXT, value TEXT, status TEXT, certainty TEXT, valid_from TEXT);
    CREATE TABLE state_transitions (id INTEGER PRIMARY KEY, state_id TEXT, from_status TEXT, to_status TEXT, reason TEXT, source_observation_id INTEGER, created_at TEXT);
    CREATE TABLE observations (id INTEGER PRIMARY KEY, raw_payload TEXT, observed_at TEXT, value TEXT);
    INSERT INTO states VALUES ('abcdef1234', 'drinking beer', 'completed', 'confirmed', '2026-11-19T19:57:00Z');
    INSERT INTO observations VALUES (7, '在喝啤酒', '2026-11-19T19:57:00Z', 'drinking beer');
    INSERT INTO state_transitions VALUES (1, 'abcdef1234', NULL, 'active', 'R1 new', 7, '2026-11-19T19:57:01Z'),
                                         (2, 'abcdef1234', 'active', 'completed', 'R4 done', NULL, '2026-11-19T20:47:00Z');`);
  db.close();
  const h = await stateHistory("abcdef1234", { PI_WEB_STATEBAR_DB: file });
  assert.equal(h.state.status, "completed");
  assert.deepEqual(h.changes.map((c) => [c.from, c.to, c.said]), [["", "active", "在喝啤酒"], ["active", "completed", ""]]);
  await assert.rejects(stateHistory("../x", { PI_WEB_STATEBAR_DB: file }), /state id/);

  // HC-B2: valid state id with unset or missing DB degrades cleanly without throwing a client-error
  const unset = await stateHistory("abcdef1234", {});
  assert.equal(unset.available, false);
  assert.equal(unset.reason, "unconfigured");
  const missing = await stateHistory("abcdef1234", { PI_WEB_STATEBAR_DB: path.join(tmpdir(), "nonexistent-statebar-db.sqlite") });
  assert.equal(missing.available, false);
  assert.equal(missing.reason, "db_missing");
});
