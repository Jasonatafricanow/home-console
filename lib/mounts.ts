/**
 * What an agent really has mounted, and what it really used.
 *
 * - Mounted: a manifest the agent's gateway writes each time it builds a chat
 *   session (`agent-mounts.json`, see deploy/agent-gateway/): every tool with
 *   its source and whether it is active, the extensions loaded (and those that
 *   failed), the skills shown to the model and those filtered out, the MCP
 *   services and their allowed tools. It is the live session's own answer, not
 *   a reading of settings files; without it the page says so instead of guessing.
 * - Used: counted from the session transcripts: every tool call, whether its
 *   result was an error, when; MCP calls by service/tool; skills by reads of
 *   their SKILL.md.
 *
 * Configuration: PI_WEB_MOUNTS_FILE (default <PI_CODING_AGENT_DIR>/agent-mounts.json).
 */

import { readFileSync, statSync } from "fs";
import { homedir } from "os";
import { basename, dirname, join } from "path";

export interface MountedTool {
  name: string;
  active: boolean;
  exposure?: string;
  /** builtin | sdk (gateway custom tool) | an extension's source */
  source?: string;
  path?: string;
  description?: string;
  /** JSON schema of the arguments, as the model sees it. */
  parameters?: unknown;
}

export interface ProviderInfo {
  id: string;
  title?: string;
  /** Credentials configured (yes/no only; the manifest never holds them). */
  auth?: boolean;
  oauth?: boolean;
  subscription?: boolean;
  models: { alias?: string; id: string; name?: string }[];
}

export interface MountsManifest {
  version: number;
  at: string;
  gateway?: string;
  session: string | null;
  incognito?: boolean;
  model?: { provider?: string; id?: string };
  thinkingLevel?: string;
  /** What the model really got on the last chat turn, with where each agent-dir .md file sits in it (start -1: not in it). */
  effectivePrompt?: { at: string; text: string; parts: { path: string; chars: number; modified?: string; start: number; length: number }[] } | null;
  contextFiles?: { path: string; content: string }[];
  systemPromptSource?: string | null;
  appendSystemPromptSources?: string[];
  /** The base prompt the session was built with; each turn may add recalled memory and state. */
  systemPrompt?: string;
  providers?: ProviderInfo[];
  defaultModel?: { provider?: string; id?: string };
  taskModel?: string;
  tools: MountedTool[];
  extensions: { path: string; tools: string[]; commands: string[] }[];
  extensionErrors: { path: string; error: string }[];
  skills: {
    core?: string[];
    packs?: string[];
    mounted: { name: string; path: string; description?: string }[];
    hidden: { name: string; path: string }[];
  };
  mcp: { name: string; allowed: string[] }[];
  conditional?: Record<string, boolean>;
}

export interface UsageCount {
  calls: number;
  errors: number;
  lastAt?: string;
  sessions: number;
}

export interface Usage {
  scannedSessions: number;
  tools: Record<string, UsageCount>;
  mcp: Record<string, UsageCount>;
  /** By skill folder name (the folder holding the SKILL.md that was read). */
  skills: Record<string, UsageCount & { path: string }>;
  /** Agent's skill reference tool: opened by id, and listed as a match of a query, per workflow id; queries per entry. */
  workflows: Record<string, { opened: number; matched: number; lastAt?: string }>;
  entries: Record<string, UsageCount>;
}

export function mountsFile(env: NodeJS.ProcessEnv = process.env): string {
  return env.PI_WEB_MOUNTS_FILE?.trim()
    || join(env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent"), "agent-mounts.json");
}

export function readMounts(file: string = mountsFile()): { manifest: MountsManifest | null; error?: string; modified?: string } {
  try {
    const manifest = JSON.parse(readFileSync(file, "utf8")) as MountsManifest;
    if (!manifest || !Array.isArray(manifest.tools)) return { manifest: null, error: "unrecognised manifest" };
    return { manifest, modified: statSync(file).mtime.toISOString() };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { manifest: null, error: "missing" };
    if (code === "EACCES") return { manifest: null, error: "无权读取运行清单" };
    return { manifest: null, error: String((error as Error).message ?? error).replace(/(?:[A-Za-z]:\\|\/)[^\s'"`),;]+/g, "<path>") };
  }
}

type Block = { type?: string; id?: string; name?: string; arguments?: Record<string, unknown> };

function bump(map: Record<string, UsageCount>, key: string, at: string | undefined, session: string, seen: Map<string, Set<string>>) {
  const count = map[key] ??= { calls: 0, errors: 0, sessions: 0 };
  count.calls += 1;
  if (at && (!count.lastAt || at > count.lastAt)) count.lastAt = at;
  const sessions = seen.get(key) ?? new Set<string>();
  sessions.add(session);
  seen.set(key, sessions);
  count.sessions = sessions.size;
  return count;
}

function entryTime(entry: { timestamp?: unknown; message?: { timestamp?: unknown } }): string | undefined {
  const value = entry.timestamp ?? entry.message?.timestamp;
  if (typeof value === "string") return value;
  if (typeof value === "number") return new Date(value).toISOString();
  return undefined;
}

export function countUsage(sessions: { id: string; path: string }[]): Usage {
  const usage: Usage = { scannedSessions: 0, tools: {}, mcp: {}, skills: {}, workflows: {}, entries: {} };
  const seen = { tools: new Map<string, Set<string>>(), mcp: new Map<string, Set<string>>(), skills: new Map<string, Set<string>>(), entries: new Map<string, Set<string>>() };
  const workflow = (id: string, at: string | undefined) => {
    const row = usage.workflows[id] ??= { opened: 0, matched: 0 };
    if (at && (!row.lastAt || at > row.lastAt)) row.lastAt = at;
    return row;
  };
  for (const session of sessions) {
    let text: string;
    try { text = readFileSync(session.path, "utf8"); } catch { continue; }
    usage.scannedSessions += 1;
    // A call's error shows in its result, which comes later: remember what to mark.
    const pending = new Map<string, UsageCount[]>();
    // Skill reference calls by query: their result names the workflows it matched.
    const queries = new Map<string, string | undefined>();
    for (const line of text.split("\n")) {
      if (!line) continue;
      let entry: { timestamp?: unknown; message?: { role?: string; content?: unknown; toolCallId?: string; isError?: boolean; timestamp?: unknown } };
      try { entry = JSON.parse(line); } catch { continue; }
      const message = entry.message;
      if (!message) continue;
      if (message.role === "toolResult") {
        if (message.isError && message.toolCallId) for (const count of pending.get(message.toolCallId) ?? []) count.errors += 1;
        if (message.toolCallId && queries.has(message.toolCallId) && !message.isError && Array.isArray(message.content)) {
          const at = queries.get(message.toolCallId);
          for (const block of message.content as { type?: string; text?: string }[]) {
            if (block?.type !== "text" || !block.text) continue;
            try {
              const parsed = JSON.parse(block.text) as { matches?: { id?: unknown }[] };
              for (const match of parsed.matches ?? []) if (typeof match.id === "string") workflow(match.id, at).matched += 1;
            } catch { /* not the JSON listing */ }
          }
        }
        if (message.toolCallId) { pending.delete(message.toolCallId); queries.delete(message.toolCallId); }
        continue;
      }
      if (message.role !== "assistant" || !Array.isArray(message.content)) continue;
      const at = entryTime(entry);
      for (const block of message.content as Block[]) {
        if (block?.type !== "toolCall" || typeof block.name !== "string") continue;
        const counts = [bump(usage.tools, block.name, at, session.id, seen.tools)];
        const args = block.arguments ?? {};
        if ((block.name === "mcp_call" || block.name === "mcp_list") && typeof args.service === "string") {
          const key = block.name === "mcp_call" ? `${args.service}/${typeof args.name === "string" ? args.name : "?"}` : `${args.service}/(list)`;
          counts.push(bump(usage.mcp, key, at, session.id, seen.mcp));
        }
        if (block.name === "read" && typeof args.path === "string" && basename(args.path) === "SKILL.md") {
          const name = basename(dirname(args.path));
          const count = bump(usage.skills, name, at, session.id, seen.skills) as UsageCount & { path: string };
          count.path = args.path;
          counts.push(count);
        }
        if (block.name === "agent_skill_reference") {
          if (typeof args.entry === "string") counts.push(bump(usage.entries, args.entry, at, session.id, seen.entries));
          if (typeof args.id === "string") workflow(args.id.padStart(3, "0"), at).opened += 1;
          else if (block.id) queries.set(block.id, at);
        }
        if (block.id) pending.set(block.id, counts);
      }
    }
  }
  return usage;
}

export interface WorkflowRow {
  id: string;
  name: string;
  entry: string;
  disposition?: string;
  retained?: string;
  source?: string;
  keywords?: string[];
}

/**
 * Agent's specialised workflows (skill-catalog.json): each sits under one of the
 * entry skills the model sees (agent-image, agent-engineering, ...) and is opened
 * through the agent_skill_reference tool. PI_WEB_SKILL_CATALOG names the file.
 */
export function readWorkflowCatalog(file = process.env.PI_WEB_SKILL_CATALOG?.trim()): { rows: WorkflowRow[]; error?: string } | null {
  if (!file) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { skills?: Record<string, unknown>[] };
    const rows = (parsed.skills ?? []).map((row) => ({
      id: String(row.id), name: String(row.name), entry: String(row.entry),
      disposition: typeof row.disposition === "string" ? row.disposition : undefined,
      retained: typeof row.retained === "string" ? row.retained : undefined,
      source: typeof row.source === "string" ? row.source : undefined,
      keywords: Array.isArray(row.keywords) ? row.keywords.filter((k): k is string => typeof k === "string").slice(0, 12) : undefined,
    }));
    return { rows };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { rows: [], error: "工作流目录文件未找到" };
    if (code === "EACCES") return { rows: [], error: "无权读取工作流目录" };
    return { rows: [], error: (error instanceof Error ? error.message : String(error)).replace(/(?:[A-Za-z]:\\|\/)[^\s'"`),;]+/g, "<path>") };
  }
}
