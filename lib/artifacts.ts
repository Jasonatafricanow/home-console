/**
 * Interaction artifacts: the files an agent made or was sent while it worked
 * (generated images, received photos, exported documents), gathered from a
 * few configured folders so they can be looked at, kept or cleaned up in one
 * place.
 *
 * - A file is never moved. "Keep" is a mark in an index file next to pi-web's
 *   own state, so the paths a session or a memory cites stay valid.
 * - Which session a file came from is derived, not recorded: a session whose
 *   transcript mentions `<folder name>/<relative path>` (container and host
 *   paths both end that way) is linked to it.
 * - Nothing is deleted on its own. Cleanup only lists candidates (not kept,
 *   and either no surviving session mentions it or it is older than
 *   PI_WEB_ARTIFACT_STALE_DAYS); the user ticks what goes.
 *
 * Configuration:
 *   PI_WEB_ARTIFACT_ROOTS       comma-separated absolute folders, e.g. .../workspace/generated,.../workspace/inbox
 *   PI_WEB_ARTIFACT_INDEX       keep-index file (default ~/.pi-web/artifacts.json)
 *   PI_WEB_ARTIFACT_STALE_DAYS  default 14
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "fs";
import { homedir } from "os";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "path";

export type ArtifactKind = "image" | "video" | "audio" | "document" | "code" | "other";

export interface Artifact {
  /** Stable key: the absolute path. */
  key: string;
  root: string;
  /** `<folder name>/<path below it>` with forward slashes: what transcripts cite. */
  ref: string;
  name: string;
  size: number;
  modified: string;
  kind: ArtifactKind;
  kept: boolean;
  keptAt?: string;
  /** Sessions whose transcript mentions this file. */
  sessionIds: string[];
  /** Not kept, and orphaned or stale: offered for cleanup. */
  cleanup?: "orphaned" | "stale";
}

export interface ArtifactConfig {
  roots: string[];
  /** Folders whose images may be shown inline in a conversation (PI_WEB_MEDIA_ROOTS, default: the artifact roots). */
  mediaRoots: string[];
  indexPath: string;
  staleDays: number;
}

export interface SessionTranscript {
  id: string;
  path: string;
}

const KIND_BY_EXT: Record<string, ArtifactKind> = {
  ".png": "image", ".jpg": "image", ".jpeg": "image", ".gif": "image", ".webp": "image", ".bmp": "image", ".svg": "image", ".heic": "image",
  ".mp4": "video", ".webm": "video", ".mov": "video", ".mkv": "video",
  ".mp3": "audio", ".wav": "audio", ".ogg": "audio", ".m4a": "audio", ".opus": "audio",
  ".pdf": "document", ".md": "document", ".txt": "document", ".docx": "document", ".xlsx": "document", ".pptx": "document", ".html": "document", ".csv": "document",
  ...Object.fromEntries([".py", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".json", ".sh", ".ps1", ".css", ".yaml", ".yml", ".toml", ".sql", ".go", ".rs", ".java", ".c", ".cpp", ".h", ".ipynb"]
    .map((ext) => [ext, "code" as const])),
};

const MAX_DEPTH = 4;
const MAX_FILES = 5000;

const rootList = (value: string | undefined) => (value ?? "")
  .split(",")
  .map((root) => root.trim())
  .filter(Boolean)
  .map((root) => resolve(root));

export function artifactConfig(env: NodeJS.ProcessEnv = process.env): ArtifactConfig {
  const roots = rootList(env.PI_WEB_ARTIFACT_ROOTS);
  const mediaRoots = rootList(env.PI_WEB_MEDIA_ROOTS);
  const staleDays = Number(env.PI_WEB_ARTIFACT_STALE_DAYS);
  return {
    roots,
    mediaRoots: mediaRoots.length > 0 ? mediaRoots : roots,
    indexPath: env.PI_WEB_ARTIFACT_INDEX?.trim() || join(homedir(), ".pi-web", "artifacts.json"),
    staleDays: Number.isFinite(staleDays) && staleDays > 0 ? staleDays : 14,
  };
}

interface KeepIndex {
  kept: Record<string, { at: string }>;
}

function readIndex(config: ArtifactConfig): KeepIndex {
  try {
    const parsed = JSON.parse(readFileSync(config.indexPath, "utf8")) as Partial<KeepIndex>;
    return { kept: parsed.kept && typeof parsed.kept === "object" ? parsed.kept : {} };
  } catch {
    return { kept: {} };
  }
}

function writeIndex(config: ArtifactConfig, index: KeepIndex): void {
  mkdirSync(dirname(config.indexPath), { recursive: true });
  // Written beside and renamed over, so a crash never leaves half an index.
  const temp = `${config.indexPath}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(index, null, 2), { mode: 0o600 });
  renameSync(temp, config.indexPath);
}

function walk(root: string, visit: (path: string) => void): boolean {
  let count = 0;
  let truncated = false;
  const step = (dir: string, depth: number) => {
    let names: string[];
    try { names = readdirSync(dir).sort(); } catch { return; }
    for (const name of names) {
      if (name.startsWith(".")) continue;
      if (count >= MAX_FILES) { truncated = true; return; }
      const path = join(dir, name);
      let stat;
      try { stat = statSync(path); } catch { continue; }
      if (stat.isDirectory()) {
        if (depth < MAX_DEPTH) step(path, depth + 1);
      } else if (stat.isFile()) {
        count += 1;
        visit(path);
      }
    }
  };
  step(root, 0);
  return truncated;
}

function refOf(root: string, path: string): string {
  return [basename(root), ...relative(root, path).split(sep)].join("/");
}

const MAX_TRANSCRIPT_CACHE = 1000;
// Transcripts are read once per change of the file (size + mtime); large base64 payloads are stripped to bound RAM.
const transcriptCache = new Map<string, { stamp: string; text: string }>();

function stripInlineBase64(raw: string): string {
  return raw
    .replace(/"data"\s*:\s*"[A-Za-z0-9+/=_-]{256,}"/g, '"data":""')
    .replace(/data:[^";\s]+;base64,[A-Za-z0-9+/=_-]{256,}/g, "data:;base64,");
}

function transcriptText(path: string): string {
  try {
    const stat = statSync(path);
    const stamp = `${stat.size}:${stat.mtimeMs}`;
    const cached = transcriptCache.get(path);
    if (cached?.stamp === stamp) {
      transcriptCache.delete(path);
      transcriptCache.set(path, cached);
      return cached.text;
    }
    const text = stripInlineBase64(readFileSync(path, "utf8"));
    if (transcriptCache.has(path)) transcriptCache.delete(path);
    transcriptCache.set(path, { stamp, text });
    while (transcriptCache.size > MAX_TRANSCRIPT_CACHE) {
      const oldest = transcriptCache.keys().next().value;
      if (oldest === undefined) break;
      transcriptCache.delete(oldest);
    }
    return text;
  } catch {
    return "";
  }
}

const REF_EDGE = /[A-Za-z0-9._-]/;

function mentionsRef(text: string, ref: string): boolean {
  let at = text.indexOf(ref);
  while (at >= 0) {
    const before = at > 0 ? text[at - 1] : "";
    const after = at + ref.length < text.length ? text[at + ref.length] : "";
    if (!REF_EDGE.test(before) && !REF_EDGE.test(after)) return true;
    at = text.indexOf(ref, at + 1);
  }
  return false;
}

function keptRealMap(index: KeepIndex, config: ArtifactConfig): Map<string, { at: string }> {
  const byReal = new Map<string, { at: string }>();
  for (const [k, meta] of Object.entries(index.kept)) {
    const real = resolveArtifact(k, config);
    if (real && !byReal.has(real)) byReal.set(real, meta);
  }
  return byReal;
}

export function listArtifactsResult(
  sessions: readonly SessionTranscript[],
  config: ArtifactConfig = artifactConfig(),
  now = Date.now(),
): { artifacts: Artifact[]; truncated: boolean } {
  const index = readIndex(config);
  const keptReals = keptRealMap(index, config);
  const activePaths = new Set(sessions.map((session) => session.path));
  for (const cachedPath of transcriptCache.keys()) if (!activePaths.has(cachedPath)) transcriptCache.delete(cachedPath);
  const texts = sessions.map((session) => ({ id: session.id, text: transcriptText(session.path) }));
  const staleBefore = now - config.staleDays * 86_400_000;
  const artifacts: Artifact[] = [];
  let truncated = false;
  for (const root of config.roots) {
    if (!existsSync(root)) continue;
    if (walk(root, (path) => {
      let stat;
      try { stat = statSync(path); } catch { return; }
      const ref = refOf(root, path);
      const sessionIds = texts.filter(({ text }) => mentionsRef(text, ref)).map(({ id }) => id);
      const real = resolveArtifact(path, config);
      const kept = index.kept[path] ?? (real ? keptReals.get(real) : undefined);
      const artifact: Artifact = {
        key: path,
        root,
        ref,
        name: basename(path),
        size: stat.size,
        modified: stat.mtime.toISOString(),
        kind: KIND_BY_EXT[extname(path).toLowerCase()] ?? "other",
        kept: Boolean(kept),
        keptAt: kept?.at,
        sessionIds,
      };
      if (!kept) {
        if (sessionIds.length === 0) artifact.cleanup = "orphaned";
        else if (stat.mtimeMs < staleBefore) artifact.cleanup = "stale";
      }
      artifacts.push(artifact);
    })) truncated = true;
  }
  return { artifacts: artifacts.sort((a, b) => b.modified.localeCompare(a.modified)), truncated };
}

export function listArtifacts(
  sessions: readonly SessionTranscript[],
  config: ArtifactConfig = artifactConfig(),
  now = Date.now(),
): Artifact[] {
  return listArtifactsResult(sessions, config, now).artifacts;
}

/** The real path of `key` when it is a regular file inside a configured root, else null. */
export function resolveArtifact(key: string, config: ArtifactConfig = artifactConfig()): string | null {
  return insideRoots(key, config.roots);
}

const INLINE_IMAGE = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"]);

/** An image a session names (e.g. a tool result's `file`), if it lies in a media root: shown inline in the chat. */
export function resolveMedia(path: string, config: ArtifactConfig = artifactConfig()): string | null {
  if (typeof path !== "string" || !INLINE_IMAGE.has(extname(path).toLowerCase())) return null;
  const real = insideRoots(path, config.mediaRoots);
  return real && INLINE_IMAGE.has(extname(real).toLowerCase()) ? real : null;
}

function insideRoots(key: string, roots: readonly string[]): string | null {
  if (typeof key !== "string" || !key) return null;
  let real: string;
  try {
    real = realpathSync(key);
    if (!statSync(real).isFile()) return null;
  } catch {
    return null;
  }
  for (const root of roots) {
    let realRoot: string;
    try { realRoot = realpathSync(root); } catch { continue; }
    const rel = relative(realRoot, real);
    const parts = rel.split(sep);
    // Inside the root (not the root itself, not another drive), and not in a dot folder the listing skips.
    if (rel && !isAbsolute(rel) && parts[0] !== ".." && !parts.some((part) => part.startsWith("."))) return real;
  }
  return null;
}

export function setKept(keys: readonly string[], kept: boolean, config: ArtifactConfig = artifactConfig(), now = new Date()): string[] {
  const index = readIndex(config);
  const changed: string[] = [];
  for (const key of keys) {
    if (!resolveArtifact(key, config)) continue;
    if (kept && !index.kept[key]) index.kept[key] = { at: now.toISOString() };
    else if (!kept && index.kept[key]) delete index.kept[key];
    else continue;
    changed.push(key);
  }
  if (changed.length > 0) writeIndex(config, index);
  return changed;
}

export interface ArtifactDeleteResult {
  deleted: string[];
  /** Kept files are never deleted: un-keep first. */
  kept: string[];
  /** Outside the roots, gone, or not a file. */
  refused: string[];
}

export function deleteArtifacts(keys: readonly string[], config: ArtifactConfig = artifactConfig()): ArtifactDeleteResult {
  const index = readIndex(config);
  const keptReals = keptRealMap(index, config);
  const result: ArtifactDeleteResult = { deleted: [], kept: [], refused: [] };
  for (const key of new Set(keys)) {
    const real = resolveArtifact(key, config);
    if (index.kept[key] || (real && keptReals.has(real))) { result.kept.push(key); continue; }
    if (!real) { result.refused.push(key); continue; }
    try {
      unlinkSync(real);
      result.deleted.push(key);
    } catch {
      result.refused.push(key);
    }
  }
  return result;
}

/**
 * What deleting these sessions would leave behind: files they mention that
 * are not kept and that no other session mentions.
 */
export function sessionOnlyArtifacts(sessionIds: readonly string[], artifacts: readonly Artifact[]): Artifact[] {
  const going = new Set(sessionIds);
  return artifacts.filter((artifact) => !artifact.kept
    && artifact.sessionIds.some((id) => going.has(id))
    && artifact.sessionIds.every((id) => going.has(id)));
}
