import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
const { basisLabel, readSleepAudit, sendCorrection, correctionRequest } = await import("./statebar-audit.ts");

function statebarDb({ withAudit }) {
  const dir = mkdtempSync(join(tmpdir(), "statebar-audit-"));
  const path = join(dir, "user_state.db");
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE sleep_episodes (episode_id TEXT PRIMARY KEY, subject_id TEXT, event_id TEXT, idx INTEGER, wake_date TEXT,
    start_at TEXT, end_at TEXT, duration_min INTEGER, start_basis TEXT, end_basis TEXT, duration_basis TEXT, observed_at TEXT,
    source_text TEXT, source_message_id TEXT, status TEXT, superseded_by TEXT, created_at TEXT, updated_at TEXT, offset_min INTEGER);
    CREATE TABLE sleep_sync (subject_id TEXT, wake_date TEXT, payload_json TEXT, status TEXT, attempts INTEGER, last_error TEXT, updated_at TEXT);`);
  const ins = db.prepare("INSERT INTO sleep_episodes VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'','',?)");
  ins.run("a", "primary-user", "m1", 0, "2026-11-18", "2026-11-17T23:30:00+00:00", "2026-11-18T02:30:00+00:00", null,
    "stated", "stated", null, "2026-11-18T03:54:00+00:00", "七点半睡的，十点半醒了", "", "active", "", 480);
  ins.run("b", "primary-user", "m2", 0, "2026-11-18", null, null, 120, null, null, "inferred", "2026-11-18T09:00:00+00:00",
    "睡了俩小时", "", "superseded", "manual:躺着没睡着", 480);
  ins.run("c", "primary-user", "history:x", 3, "2026-08-09", "2026-08-09T10:30:00+00:00", "2026-08-09T15:50:00+00:00", null,
    "stated", "stated", null, "2026-08-09T16:00:00+00:00", "[台账] UTC+2", "", "active", "", 120);
  ins.run("d", "kid", "m3", 0, "2026-11-18", null, null, 600, null, null, "stated", "2026-11-18T01:00:00+00:00", "娃睡了十小时", "", "active", "", 480);
  if (withAudit) {
    db.exec(`CREATE TABLE sleep_audit (id INTEGER PRIMARY KEY, subject_id TEXT, episode_id TEXT, wake_date TEXT, action TEXT, actor TEXT,
      reason TEXT, before_status TEXT, before_superseded_by TEXT, after_status TEXT, after_superseded_by TEXT, at TEXT)`);
    db.prepare("INSERT INTO sleep_audit VALUES (1,'primary-user','b','2026-11-18','supersede','pi-web:manage','躺着没睡着','active','','superseded','manual:躺着没睡着','2026-11-19T01:00:00+00:00')").run();
  }
  db.close();
  return { path, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test("records come by wake day, newest first, with the local clock, basis and an active-only total", async () => {
  const db = statebarDb({ withAudit: true });
  try {
    const now = new Date("2026-11-20T04:00:00Z");
    const v = await readSleepAudit(null, { PI_WEB_STATEBAR_DB: db.path }, now, 30);
    assert.equal(v.subject, "primary-user");
    assert.deepEqual(v.subjects.sort(), ["kid", "primary-user"]);
    assert.equal(v.since, "2026-10-21");
    assert.deepEqual(v.days.map((d) => [d.wakeDate, d.activeMinutes]), [["2026-11-18", 180]]); // 08-09 is older than 30 days
    const [night, nap] = v.days[0].episodes;
    assert.deepEqual([night.start, night.end, night.minutes, night.basis, night.status], ["11-18 07:30", "11-18 10:30", 180, "原话", "active"]);
    assert.deepEqual([nap.minutes, nap.basis, nap.status, nap.supersededBy], [120, "推理", "superseded", "manual:躺着没睡着"]);
    assert.equal(v.audit[0].after, "superseded (manual:躺着没睡着)");
    assert.equal(v.writable, false);
    const old = await readSleepAudit(null, { PI_WEB_STATEBAR_DB: db.path }, now, 120);
    const imported = old.days.find((d) => d.wakeDate === "2026-08-09").episodes[0];
    assert.deepEqual([imported.start, imported.end, imported.basis], ["08-09 12:30", "08-09 17:50", "台账"]); // UTC+2 clock
    const kid = await readSleepAudit("kid", { PI_WEB_STATEBAR_DB: db.path }, now);
    assert.deepEqual(kid.days.map((d) => d.activeMinutes), [600]);
  } finally { db.done(); }
});

test("a StateBar without the audit table still lists records", async () => {
  const db = statebarDb({ withAudit: false });
  try {
    const v = await readSleepAudit(null, { PI_WEB_STATEBAR_DB: db.path }, new Date("2026-11-20T04:00:00Z"));
    assert.equal(v.auditTable, false);
    assert.deepEqual(v.audit, []);
    assert.equal(v.days.length, 1);
  } finally { db.done(); }
});

test("corrections go to StateBar's REST with the token; superseding needs a reason", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ changed: true }), { status: 200 });
  };
  const env = { PI_WEB_STATEBAR_URL: "http://statebar.test:8766/", PI_WEB_STATEBAR_TOKEN: "tok" };
  await sendCorrection({ action: "supersede", subjectId: "primary-user", episodeId: "a", reason: " 误记 " }, env, fetchImpl);
  await sendCorrection({ action: "restore", subjectId: "primary-user", episodeId: "a" }, env, fetchImpl);
  assert.deepEqual(calls.map((c) => c.url), ["http://statebar.test:8766/v1/sleep/supersede", "http://statebar.test:8766/v1/sleep/restore"]);
  assert.equal(calls[0].init.headers.Authorization, "Bearer tok");
  assert.deepEqual(JSON.parse(calls[0].init.body), { subject_id: "primary-user", episode_id: "a", reason: "误记", actor: "pi-web:manage" });

  assert.throws(() => correctionRequest({ action: "supersede", subjectId: "x", episodeId: "a", reason: "  " }), /必须填原因/);
  assert.throws(() => correctionRequest({ action: "delete", subjectId: "x", episodeId: "a" }), /未知操作/);
  await assert.rejects(sendCorrection({ action: "restore", subjectId: "x", episodeId: "a" }, {}, fetchImpl), /未配置 StateBar 写入接口/);
  const refused = async () => new Response(JSON.stringify({ error: "sleep episode not found" }), { status: 400 });
  await assert.rejects(sendCorrection({ action: "restore", subjectId: "x", episodeId: "a" }, env, refused), /not found/);
  assert.equal(calls.length, 2);
});

test("HC-A5 & HC-B2: basisLabel maps screenshot basis cleanly and readSleepAudit degrades gracefully when DB is unset or missing", async () => {
  assert.equal(basisLabel("小米运动健康截图", ["screenshot", "screenshot", null]), "截图");
  assert.equal(basisLabel("醒来后补发截图", ["screenshot", "stated", null]), "截图");
  assert.equal(basisLabel("截图+估算入睡", ["screenshot", "inferred", null]), "推理");
  assert.equal(basisLabel("[截图] 手环记录", [null, null, null]), "截图");
  assert.equal(basisLabel("昨晚十一点睡到七点", ["stated", "stated", null]), "原话");

  const unset = await readSleepAudit(null, {});
  assert.equal(unset.available, false);
  assert.equal(unset.reason, "unconfigured");
  assert.deepEqual(unset.days, []);

  const missing = await readSleepAudit(null, { PI_WEB_STATEBAR_DB: join(tmpdir(), "nonexistent-sleep-audit.db") });
  assert.equal(missing.available, false);
  assert.equal(missing.reason, "db_missing");
  assert.deepEqual(missing.days, []);
});
