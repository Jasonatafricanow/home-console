/**
 * The 需求 note on /manage: the open tasks of the workbench's 需求 project (one to-do system since 11-29).
 *
 * Read straight from the workbench database, opened read-only (the folder is mounted read-only too);
 * the console never writes there. Changing an item stays in the workbench.
 */

import { openReadOnlySqlite } from "./sqlite-readonly.ts";

export interface Requirement {
  id: string;
  title: string;
  state: string;
  priority: number;
  nextAction: string;
  updatedAt: string;
}

export interface Requirements {
  projectId: string;
  project: string;
  openCount: number;
  items: Requirement[];
}

export const DEFAULT_PROJECT = "prj-8d6e12b5daba469f98a7fbcddbbc5c82";

/** Open tasks first by priority, then the ten most recently finished. */
export async function readRequirements(path: string, projectId = DEFAULT_PROJECT): Promise<Requirements> {
  const db = await openReadOnlySqlite(path);
  try {
    const tables = new Set(
      (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Record<string, unknown>[]).map((r) => String(r.name ?? "")),
    );
    const project = tables.has("projects")
      ? (db.prepare("SELECT title FROM projects WHERE id = ?").get(projectId) as Record<string, unknown> | undefined)
      : undefined;
    if (!tables.has("tasks")) {
      return { projectId, project: String(project?.title ?? "需求"), openCount: 0, items: [] };
    }
    const totalRow = db.prepare("SELECT COUNT(*) AS count FROM tasks WHERE project_id = ? AND state NOT IN ('DONE','CANCELLED')").get(projectId) as Record<string, unknown> | undefined;
    const row = (r: Record<string, unknown>): Requirement => ({
      id: String(r.id), title: String(r.title), state: String(r.state), priority: Number(r.priority),
      nextAction: String(r.next_action ?? ""), updatedAt: String(r.updated_at ?? ""),
    });
    const open = (db.prepare(`SELECT id, title, state, priority, next_action, updated_at FROM tasks
      WHERE project_id = ? AND state NOT IN ('DONE','CANCELLED') ORDER BY priority, updated_at DESC LIMIT 200`).all(projectId) as Record<string, unknown>[]).map(row);
    const done = (db.prepare(`SELECT id, title, state, priority, next_action, COALESCE(completed_at, updated_at) AS updated_at FROM tasks
      WHERE project_id = ? AND state = 'DONE' ORDER BY COALESCE(completed_at, updated_at) DESC LIMIT 10`).all(projectId) as Record<string, unknown>[]).map(row);
    return { projectId, project: String(project?.title ?? "需求"), openCount: Number(totalRow?.count ?? open.length), items: [...open, ...done] };
  } finally {
    db.close();
  }
}
