/**
 * 管理 › 诊断: tool calls that failed, grouped by tool and error, from the agent's session files. A group
 * shows how often, first and last seen, so a fixed cause (last seen long ago) reads apart from a live one.
 */

import { readFileSync, statSync } from "fs";
import { defaultSessionsDir } from "./agents.ts";
import { sessionFiles } from "./sessions.ts";

export interface ToolErrorGroup {
  tool: string;
  /** The error text with numbers and ids blanked, so one cause is one group. */
  signature: string;
  example: string;
  count: number;
  firstAt: number;
  lastAt: number;
  lastSessionId?: string;
}

export interface ToolHealth { tool: string; calls: number; errors: number; lastErrorAt: number | null }

interface Failure { at: number; tool: string; text: string; sessionId?: string }
interface Parsed { calls: Map<string, number>; failures: Failure[] }

// mcp_call wraps every MCP service; the service tool name is the useful one.
const toolOf = (name: string, args: unknown) => {
  const a = args as { service?: string; name?: string } | undefined;
  return name === "mcp_call" && a?.name ? `mcp:${a.name}` : name;
};

export const signatureOf = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 160)
  .replace(/[0-9a-f]{8}-[0-9a-f-]{20,}/gi, "#").replace(/\d+(\.\d+)?/g, "#");

export function parseSession(text: string): Parsed {
  const calls = new Map<string, number>();
  const failures: Failure[] = [];
  const callsById = new Map<string, { name?: string; args: unknown }>();
  let sessionId: string | undefined;
  const lines = text.split("\n");
  if (lines[0]) {
    try {
      const header = JSON.parse(lines[0]) as { type?: string; id?: string };
      if (header?.type === "session" && typeof header.id === "string" && header.id.trim()) {
        sessionId = header.id.trim();
      }
    } catch { /* ignore malformed header */ }
  }
  for (const line of lines) {
    if (!line.includes("toolCall") && !line.includes("toolResult")) continue;
    let entry: { timestamp?: string; message?: { role?: string; content?: unknown; toolName?: string; toolCallId?: string; isError?: boolean; timestamp?: number } };
    try { entry = JSON.parse(line); } catch { continue; }
    const m = entry.message;
    if (!m) continue;
    if (m.role === "assistant" && Array.isArray(m.content)) {
      for (const c of m.content as { type?: string; id?: string; name?: string; arguments?: unknown }[]) {
        if (c.type === "toolCall" && c.id) callsById.set(c.id, { name: c.name, args: c.arguments });
      }
      continue;
    }
    if (m.role !== "toolResult") continue;
    const call = m.toolCallId ? callsById.get(m.toolCallId) : undefined;
    const rawName = m.toolName || call?.name;
    if (!rawName) continue;
    const tool = toolOf(rawName, call?.args);
    calls.set(tool, (calls.get(tool) ?? 0) + 1);
    const body = Array.isArray(m.content) ? (m.content as { text?: string }[]).map((c) => c.text ?? "").join("") : "";
    // MCP services answer errors as a normal result whose text says so; treat those as failures too.
    const failed = m.isError || /"ok":\s*false/.test(body);
    if (!failed) continue;
    const at = typeof m.timestamp === "number" ? m.timestamp : Date.parse(entry.timestamp ?? "");
    failures.push({
      at: Number.isFinite(at) ? at : 0,
      tool,
      text: body.replace(/^\{"content":\[\{"type":"text","text":"/, "").slice(0, 400),
      ...(sessionId ? { sessionId } : {}),
    });
  }
  return { calls, failures };
}

export function groupFailures(parsed: Parsed[]): { groups: ToolErrorGroup[]; tools: ToolHealth[] } {
  const groups = new Map<string, ToolErrorGroup>();
  const calls = new Map<string, number>();
  const health = new Map<string, ToolHealth>();
  for (const p of parsed) {
    for (const [tool, n] of p.calls) calls.set(tool, (calls.get(tool) ?? 0) + n);
    for (const f of p.failures) {
      const signature = signatureOf(f.text);
      const key = f.tool + "\u0000" + signature;
      const g = groups.get(key) ?? {
        tool: f.tool,
        signature,
        example: f.text,
        count: 0,
        firstAt: f.at,
        lastAt: f.at,
        ...(f.sessionId ? { lastSessionId: f.sessionId } : {}),
      };
      g.count += 1;
      if (f.at < g.firstAt) g.firstAt = f.at;
      if (f.at >= g.lastAt) {
        g.lastAt = f.at;
        g.example = f.text;
        if (f.sessionId) g.lastSessionId = f.sessionId;
      }
      groups.set(key, g);
    }
  }
  for (const [tool, n] of calls) health.set(tool, { tool, calls: n, errors: 0, lastErrorAt: null });
  for (const g of groups.values()) {
    const h = health.get(g.tool) ?? { tool: g.tool, calls: 0, errors: 0, lastErrorAt: null };
    h.errors += g.count;
    h.lastErrorAt = Math.max(h.lastErrorAt ?? 0, g.lastAt);
    health.set(g.tool, h);
  }
  return {
    groups: [...groups.values()].sort((a, b) => b.lastAt - a.lastAt),
    tools: [...health.values()].filter((h) => h.errors > 0).sort((a, b) => b.errors / Math.max(1, b.calls) - a.errors / Math.max(1, a.calls)),
  };
}

const cache = new Map<string, { mtimeMs: number; size: number; parsed: Parsed }>();

export function toolErrorReport(sessionsRoot?: string) {
  const root = sessionsRoot || defaultSessionsDir();
  const parsed: Parsed[] = [];
  for (const file of sessionFiles(root)) {
    try {
      const st = statSync(file);
      let hit = cache.get(file);
      if (!hit || hit.mtimeMs !== st.mtimeMs || hit.size !== st.size) {
        hit = { mtimeMs: st.mtimeMs, size: st.size, parsed: parseSession(readFileSync(file, "utf8")) };
        cache.set(file, hit);
      }
      parsed.push(hit.parsed);
    } catch { /* rotated mid-read */ }
  }
  return groupFailures(parsed);
}
