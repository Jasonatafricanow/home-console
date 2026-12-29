import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";

const { readRequirements } = await import("./requirements.ts");

test("readRequirements counts all open tasks beyond the 200-item display limit and keeps projectId", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "req-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, "wb.sqlite");
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE projects (id TEXT PRIMARY KEY, title TEXT NOT NULL);
    CREATE TABLE tasks (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      title TEXT NOT NULL,
      state TEXT NOT NULL,
      priority INTEGER NOT NULL,
      next_action TEXT,
      updated_at TEXT,
      completed_at TEXT
    );
  `);
  db.prepare("INSERT INTO projects (id, title) VALUES (?, ?)").run("prj-custom", "自定义项目");
  const insert = db.prepare("INSERT INTO tasks (id, project_id, title, state, priority, next_action, updated_at, completed_at) VALUES (?, ?, ?, ?, ?, '', ?, ?)");
  for (let i = 1; i <= 201; i++) {
    insert.run(`t-${i}`, "prj-custom", `任务 ${i}`, "READY", 2, `2026-12-01T00:${String(i % 60).padStart(2, "0")}:00Z`, null);
  }
  insert.run("t-done", "prj-custom", "已完成任务", "DONE", 2, "2026-12-01T00:00:00Z", "2026-12-01T01:00:00Z");
  db.close();

  const res = await readRequirements(dbPath, "prj-custom");
  assert.equal(res.projectId, "prj-custom");
  assert.equal(res.project, "自定义项目");
  assert.equal(res.openCount, 201);
  assert.equal(res.items.filter((i) => i.state !== "DONE").length, 200);
  assert.equal(res.items.filter((i) => i.state === "DONE").length, 1);

  // HC-B2: uninitialized empty SQLite DB returns 0 items cleanly instead of throwing "no such table"
  const emptyPath = join(dir, "empty.sqlite");
  const emptyDb = new DatabaseSync(emptyPath);
  emptyDb.close();
  const emptyRes = await readRequirements(emptyPath, "prj-custom");
  assert.equal(emptyRes.openCount, 0);
  assert.deepEqual(emptyRes.items, []);
});
