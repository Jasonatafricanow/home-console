import { pathToFileURL } from "node:url";

export interface ReadOnlyStatement {
  all(...params: unknown[]): unknown[];
  get(...params: unknown[]): unknown;
}

export interface ReadOnlySqliteDb {
  prepare(sql: string): ReadOnlyStatement;
  close(): void;
}

/**
 * Opens a SQLite database read-only, falling back to `immutable=1` when the
 * database is in WAL mode inside a read-only mount where SQLite cannot create `-shm`.
 */
export async function openReadOnlySqlite(filePath: string): Promise<ReadOnlySqliteDb> {
  const { DatabaseSync } = await import("node:sqlite") as unknown as {
    DatabaseSync: new (path: string | URL, options: { readOnly: boolean }) => ReadOnlySqliteDb;
  };
  let db: ReadOnlySqliteDb | undefined;
  try {
    db = new DatabaseSync(filePath, { readOnly: true });
    db.prepare("SELECT 1 FROM sqlite_master LIMIT 1").get();
    return db;
  } catch {
    try { db?.close(); } catch { /* never opened */ }
    return new DatabaseSync(new URL(`${pathToFileURL(filePath).href}?immutable=1`), { readOnly: true });
  }
}
