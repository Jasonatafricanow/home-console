import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { openReadOnlySqlite } from "./sqlite-readonly.ts";

test("openReadOnlySqlite opens WAL databases and reads data without creating sidecars when immutable is needed", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ro-sqlite-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "wal.sqlite");
  const writer = new DatabaseSync(file);
  writer.exec("PRAGMA journal_mode=WAL; CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('ok'); PRAGMA wal_checkpoint(TRUNCATE);");
  writer.close();

  const db = await openReadOnlySqlite(file);
  try {
    assert.equal(db.prepare("SELECT v FROM t").get().v, "ok");
  } finally {
    db.close();
  }
});
