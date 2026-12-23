/**
 * An agent's session transcripts, read straight from its `sessions/` folder (pi's JSONL, version 3).
 *
 * A file is one header line `{type:"session", id, timestamp, cwd, parentSession?}` and then entries that each
 * name their parent (`id`, `parentId`): messages (user / assistant / toolResult / system), model and thinking
 * changes, compactions, context edits. The conversation shown is the branch that ends at the last entry.
 *
 * Nothing here writes, except `deleteSessionFiles`.
 */

import { readdirSync, readFileSync, statSync, unlinkSync } from "fs";
import { basename, join } from "path";

export type { SessionSummary, StepPart, ToolResult, TurnItem, SessionView, ChatCard } from "./session-types";
import type { ChatCard, SessionSummary, StepPart, ToolResult, TurnItem, SessionView } from "./session-types";
import { systemMessage, visibleAnswer } from "./visible-text.ts";

interface RawEntry {
  type: string;
  id?: string;
  parentId?: string | null;
  timestamp?: string;
  [key: string]: unknown;
}

const TITLE_LENGTH = 80;
const summaryCache = new Map<string, { mtimeMs: number; size: number; summary: SessionSummary }>();

/** Session files below `dir` (one folder per working directory, as pi lays them out). */
export function sessionFiles(dir: string): string[] {
  const files: string[] = [];
  let top: import("fs").Dirent[];
  try { top = readdirSync(dir, { withFileTypes: true }); } catch { return files; }
  for (const entry of top) {
    const path = join(dir, entry.name);
    if (entry.isFile() && entry.name.endsWith(".jsonl")) files.push(path);
    else if (entry.isDirectory()) {
      try {
        for (const name of readdirSync(path)) if (name.endsWith(".jsonl")) files.push(join(path, name));
      } catch { /* unreadable folder */ }
    }
  }
  return files;
}

function parseLines(text: string): RawEntry[] {
  const out: RawEntry[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { /* a torn last line while it is being written */ }
  }
  return out;
}

export function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter((part) => part?.type === "text" && typeof part.text === "string").map((part) => part.text).join("");
}

function imagesOf(content: unknown): number {
  return Array.isArray(content) ? content.filter((part) => part?.type === "image").length : 0;
}

function summarize(path: string, entries: RawEntry[], mtimeMs: number, size: number): SessionSummary | null {
  const header = entries[0];
  if (header?.type !== "session" || typeof header.id !== "string") return null;
  let title = "";
  let messages = 0;
  for (const entry of entries) {
    if (entry.type !== "message") continue;
    const message = entry.message as { role?: string; content?: unknown };
    if (message?.role !== "user" && message?.role !== "assistant") continue;
    messages += 1;
    if (!title && message.role === "user") title = textOf(message.content).replace(/\s+/g, " ").trim().slice(0, TITLE_LENGTH);
  }
  return {
    id: header.id,
    path,
    started: String(header.timestamp ?? ""),
    modified: new Date(mtimeMs).toISOString(),
    title: title || "（没有文字）",
    messages,
    bytes: size,
    parentSession: typeof header.parentSession === "string" ? header.parentSession : undefined,
  };
}

/** Every session under `dir`, newest first. Unchanged files are not read again. */
export function listSessions(dir: string): SessionSummary[] {
  const out: SessionSummary[] = [];
  for (const path of sessionFiles(dir)) {
    let stat;
    try { stat = statSync(path); } catch { continue; }
    const cached = summaryCache.get(path);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) { out.push(cached.summary); continue; }
    let entries: RawEntry[];
    try { entries = parseLines(readFileSync(path, "utf8")); } catch { continue; }
    const summary = summarize(path, entries, stat.mtimeMs, stat.size);
    if (!summary) continue;
    summaryCache.set(path, { mtimeMs: stat.mtimeMs, size: stat.size, summary });
    out.push(summary);
  }
  return out.sort((a, b) => b.modified.localeCompare(a.modified));
}

export function findSession(dir: string, id: string): SessionSummary | undefined {
  return listSessions(dir).find((session) => session.id === id);
}

/** The entries on the branch that ends at the file's last entry, oldest first. */
function activeBranch(entries: RawEntry[]): RawEntry[] {
  const byId = new Map<string, RawEntry>();
  let leaf: RawEntry | undefined;
  for (const entry of entries) {
    if (entry.type === "session" || typeof entry.id !== "string") continue;
    byId.set(entry.id, entry);
    leaf = entry;
  }
  const branch: RawEntry[] = [];
  const seen = new Set<string>();
  for (let at = leaf; at && typeof at.id === "string" && !seen.has(at.id); at = at.parentId ? byId.get(at.parentId) : undefined) {
    seen.add(at.id);
    branch.push(at);
  }
  return branch.reverse();
}

function short(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}\n…（共 ${text.length} 字）` : text;
}

/** The conversation as turns: each assistant entry with its tool calls paired with their results. */
export function sessionItems(entries: RawEntry[], options: { resultChars?: number } = {}): {
  items: TurnItem[]; model?: { provider: string; id: string }; thinkingLevel?: string; contextTokens?: number;
} {
  const resultChars = options.resultChars ?? 4000;
  const items: TurnItem[] = [];
  const pendingCalls = new Map<string, Extract<StepPart, { kind: "tool" }>>();
  let model: { provider: string; id: string } | undefined;
  let thinkingLevel: string | undefined;
  let contextTokens: number | undefined;
  for (const entry of activeBranch(entries)) {
    const id = String(entry.id);
    const at = String(entry.timestamp ?? "");
    if (entry.type === "model_change") { model = { provider: String(entry.provider), id: String(entry.modelId) }; continue; }
    if (entry.type === "thinking_level_change") { thinkingLevel = String(entry.thinkingLevel); continue; }
    if (entry.type === "compaction") {
      items.push({ kind: "notice", id, at, text: "更早的内容已压缩" + (typeof entry.summary === "string" ? `：${short(entry.summary, 300)}` : "") });
      continue;
    }
    if (entry.type !== "message") continue;
    const message = entry.message as Record<string, unknown>;
    const role = message?.role;
    if (role === "user") {
      const text = textOf(message.content);
      const system = systemMessage(text);
      items.push(system === null ? { kind: "user", id, at, text, images: imagesOf(message.content) }
        : { kind: "user", id, at, text: system, images: imagesOf(message.content), system: true });
    } else if (role === "assistant") {
      const parts: StepPart[] = [];
      for (const part of Array.isArray(message.content) ? message.content : []) {
        if (part?.type === "text" && part.text) {
          const text = visibleAnswer(String(part.text));
          if (text) parts.push({ kind: "text", text });
        }
        else if (part?.type === "thinking" && part.thinking) parts.push({ kind: "thinking", text: String(part.thinking) });
        else if (part?.type === "toolCall") {
          const call = { kind: "tool" as const, callId: String(part.id ?? ""), name: String(part.name ?? "?"), args: part.arguments ?? {} };
          parts.push(call);
          pendingCalls.set(call.callId, call);
        }
      }
      const usage = message.usage as { input?: number; output?: number; cacheRead?: number; cost?: { total?: number } } | undefined;
      if (usage) contextTokens = (usage.input ?? 0) + (usage.cacheRead ?? 0);
      if (typeof message.provider === "string" && typeof message.model === "string") model = { provider: message.provider, id: message.model };
      items.push({
        kind: "assistant", id, at, parts,
        model: typeof message.model === "string" ? message.model : undefined,
        error: typeof message.errorMessage === "string" ? message.errorMessage.slice(0, 600) : undefined,
        usage: usage ? { input: usage.input ?? 0, output: usage.output ?? 0, cacheRead: usage.cacheRead ?? 0, cost: usage.cost?.total ?? 0 } : undefined,
        durationMs: typeof message.durationMs === "number" ? message.durationMs : undefined,
      });
    } else if (role === "toolResult") {
      const call = pendingCalls.get(String(message.toolCallId ?? ""));
      const result: ToolResult = {
        text: short(textOf(message.content), resultChars),
        images: imagesOf(message.content),
        isError: Boolean(message.isError),
        durationMs: typeof message.durationMs === "number" ? message.durationMs : undefined,
        entryId: id,
      };
      if (call) { call.result = result; pendingCalls.delete(call.callId); }
    }
  }
  return { items, model, thinkingLevel, contextTokens };
}

/** Where the gateway keeps what only its LAN channel saw for a transcript (lan.mjs): notices, progress, files sent. */
export function sidecarPath(transcript: string): string {
  return transcript.replace(/\.jsonl$/, "") + ".lan.ndjson";
}

/** The sidecar as items: a progress line keeps only its last text (refs restart with the gateway, so a gap starts a new one). */
export function sidecarItems(transcript: string): TurnItem[] {
  let text: string;
  try { text = readFileSync(sidecarPath(transcript), "utf8"); } catch { return []; }
  const items: TurnItem[] = [];
  const progress = new Map<string, { item: Extract<TurnItem, { kind: "notice" }>; last: number }>();
  const cards = new Map<string, Extract<TurnItem, { kind: "card" }>>();
  for (const raw of parseLines(text)) {
    const at = String(raw.at ?? "");
    if (raw.type === "file" && typeof raw.path === "string") {
      items.push({ kind: "file", id: `lan:${at}`, at, file: {
        kind: raw.kind === "voice" || raw.kind === "photo" ? raw.kind : "document", path: raw.path,
        name: String(raw.name ?? basename(raw.path)), caption: typeof raw.caption === "string" ? raw.caption : undefined } });
    } else if (raw.type === "notice") {
      items.push({ kind: "notice", id: `lan:${at}`, at, text: String(raw.text ?? "") });
    } else if (raw.type === "progress") {
      const ref = String(raw.ref ?? "");
      const time = Date.parse(at);
      const open = progress.get(ref);
      if (open && time - open.last < 3600_000) { open.item.text = String(raw.text ?? ""); open.last = time; continue; }
      const item: Extract<TurnItem, { kind: "notice" }> = { kind: "notice", id: `lan:${at}`, at, text: String(raw.text ?? ""), ref };
      progress.set(ref, { item, last: time });
      items.push(item);
    } else if (raw.type === "card" && raw.card && typeof (raw.card as { cardId?: unknown }).cardId === "string") {
      const card = raw.card as ChatCard;
      const existing = cards.get(card.cardId);
      if (existing) {
        existing.card = { ...existing.card, ...card } as ChatCard;
      } else {
        const cardItem: Extract<TurnItem, { kind: "card" }> = {
          kind: "card",
          id: `lan:${card.cardId}`,
          at: card.createdAt || at,
          card,
        };
        cards.set(card.cardId, cardItem);
        items.push(cardItem);
      }
    } else if (raw.type === "card_update" && typeof raw.cardId === "string" && raw.patch && typeof raw.patch === "object") {
      const existing = cards.get(raw.cardId);
      if (existing) {
        existing.card = { ...existing.card, ...(raw.patch as Record<string, unknown>) } as ChatCard;
      }
    }
  }
  return items.sort((x, y) => x.at.localeCompare(y.at));
}

/** Transcript items and sidecar items in time order (each list is already in order). */
function mergeByTime(a: TurnItem[], b: TurnItem[]): TurnItem[] {
  if (!b.length) return a;
  const out: TurnItem[] = [];
  let j = 0;
  for (const item of a) {
    while (j < b.length && b[j].at < item.at) out.push(b[j++]);
    out.push(item);
  }
  return out.concat(b.slice(j));
}

export function readEntries(path: string): RawEntry[] {
  return parseLines(readFileSync(path, "utf8"));
}

/** A session's conversation; `before` and `limit` page backwards from the end (in items). */
export function readSession(summary: SessionSummary, page: { before?: number; limit?: number } = {}): SessionView {
  const parsed = sessionItems(readEntries(summary.path));
  const { model, thinkingLevel, contextTokens } = parsed;
  const items = mergeByTime(parsed.items, sidecarItems(summary.path));
  const end = Math.min(page.before ?? items.length, items.length);
  const from = Math.max(0, end - (page.limit ?? 60));
  return { summary, items: items.slice(from, end), from, total: items.length, model, thinkingLevel, contextTokens };
}

/** An image inside an entry (a user's photo, a tool result's picture), by its order among the entry's images. */
export function entryImage(summary: SessionSummary, entryId: string, index: number): { data: Buffer; mimeType: string } | null {
  for (const entry of readEntries(summary.path)) {
    if (entry.id !== entryId || entry.type !== "message") continue;
    const content = (entry.message as { content?: unknown })?.content;
    const images = Array.isArray(content) ? content.filter((part) => part?.type === "image") : [];
    const image = images[index];
    if (!image) return null;
    const data = typeof image.data === "string" ? image.data : image.source?.data;
    if (typeof data !== "string") return null;
    return { data: Buffer.from(data, "base64"), mimeType: String(image.mimeType ?? image.source?.media_type ?? "image/jpeg") };
  }
  return null;
}

/** Full text of one tool result (the view cuts long ones). */
export function entryText(summary: SessionSummary, entryId: string): string | null {
  for (const entry of readEntries(summary.path)) {
    if (entry.id === entryId && entry.type === "message") return textOf((entry.message as { content?: unknown })?.content);
  }
  return null;
}

/** A session and the sessions that name it (or one of them) as their parent. */
export function sessionFamily(all: SessionSummary[], id: string): SessionSummary[] {
  const children = new Map<string, SessionSummary[]>();
  for (const session of all) if (session.parentSession) children.set(session.parentSession, [...(children.get(session.parentSession) ?? []), session]);
  const family: SessionSummary[] = [];
  const seen = new Set<string>();
  const visit = (session: SessionSummary | undefined) => {
    if (!session || seen.has(session.id)) return;
    seen.add(session.id);
    family.push(session);
    for (const child of children.get(session.id) ?? []) visit(child);
  };
  visit(all.find((session) => session.id === id));
  return family;
}

export interface SessionDeleteFailure {
  id: string;
  fileName: string;
  error: string;
}

export interface SessionDeleteResult {
  deleted: string[];
  failed: SessionDeleteFailure[];
}

function unlinkOrIgnoreMissing(filePath: string, unlink: (path: string) => void): string | null {
  try {
    unlink(filePath);
    return null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    return error instanceof Error ? error.message : String(error);
  }
}

export function deleteSessionFilesDetailed(
  sessions: SessionSummary[],
  unlink: (path: string) => void = unlinkSync,
): SessionDeleteResult {
  const deleted: string[] = [];
  const failed: SessionDeleteFailure[] = [];
  for (const session of sessions) {
    const sidecar = sidecarPath(session.path);
    const sidecarError = unlinkOrIgnoreMissing(sidecar, unlink);
    if (sidecarError) {
      failed.push({ id: session.id, fileName: basename(sidecar), error: sidecarError });
      continue;
    }
    const mainError = unlinkOrIgnoreMissing(session.path, unlink);
    if (mainError) {
      failed.push({ id: session.id, fileName: basename(session.path), error: mainError });
      continue;
    }
    deleted.push(session.id);
    summaryCache.delete(session.path);
  }
  return { deleted, failed };
}

export function deleteSessionFiles(sessions: SessionSummary[]): string[] {
  return deleteSessionFilesDetailed(sessions).deleted;
}

/** Session ids are UUIDs (v7 in practice); anything else never reaches the file system. */
export const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
