/**
 * Keeping a workspace's checkpoint history in line with deleted artifacts.
 *
 * The agent snapshots its workspace into a shadow git repository before and after
 * every turn (`.workspace-checkpoints.git`, work tree = the workspace), and its
 * `restore` tool can bring any snapshot back. A file deleted from the gallery
 * would otherwise live on there. Purging:
 *
 * 1. rewrites the snapshots from the first one holding any of the paths, each
 *    commit rebuilt from its own raw object (author, dates, message unchanged)
 *    with only its tree and parents replaced;
 * 2. moves the branch with a compare-and-swap, so a snapshot the agent commits
 *    meanwhile makes it retry instead of being lost;
 * 3. drops the paths from the repository's index;
 * 4. deletes exactly the purged files' blobs that nothing still reachable (another
 *    path, the index) uses — never a blanket `gc --prune=now`, which could race
 *    the agent's own snapshot and remove objects it has just written;
 * 5. repacks only when a purged blob sits in a pack.
 *
 * Snapshot ids change from the first rewritten one on; older ids the agent showed
 * before stop resolving. Paths that could not be purged stay in a pending file
 * and are tried again on the next purge.
 *
 * Configuration:
 *   PI_WEB_CHECKPOINT_GIT_DIR   e.g. /data/agent/home/.workspace-checkpoints.git
 *   PI_WEB_CHECKPOINT_WORKTREE  the workspace as this host sees it, e.g. /data/agent/workspace
 */

import { execFile } from "child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "fs";
import { dirname, isAbsolute, join, relative, sep } from "path";

export interface CheckpointConfig {
  gitDir: string;
  worktree: string;
  pendingPath: string;
}

export interface CheckpointPurgeResult {
  configured: boolean;
  /** Paths (relative to the workspace) no longer in any snapshot. */
  purged: string[];
  rewrittenCommits: number;
  removedBlobs: number;
  /** Set when the purge failed; the paths stay pending. */
  error?: string;
}

export function checkpointConfig(env: NodeJS.ProcessEnv = process.env, indexPath?: string): CheckpointConfig | null {
  const gitDir = env.PI_WEB_CHECKPOINT_GIT_DIR?.trim();
  const worktree = env.PI_WEB_CHECKPOINT_WORKTREE?.trim();
  if (!gitDir || !worktree) return null;
  return { gitDir, worktree, pendingPath: `${indexPath ?? join(dirname(gitDir), "pi-web-artifacts")}.checkpoint-pending.json` };
}

/** `generated/x.png` for a file inside the workspace, else null. */
export function workspacePath(config: CheckpointConfig, file: string): string | null {
  const rel = relative(config.worktree, file);
  if (!rel || isAbsolute(rel) || rel.split(sep)[0] === "..") return null;
  return rel.split(sep).join("/");
}

function gitBuf(config: CheckpointConfig, args: string[], options: { input?: string | Buffer } = {}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile("git", ["-c", "core.quotepath=off", ...args], {
      env: {
        ...process.env,
        GIT_DIR: config.gitDir,
        GIT_WORK_TREE: config.worktree,
        GIT_LITERAL_PATHSPECS: "1",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_TERMINAL_PROMPT: "0",
      },
      maxBuffer: 64 * 1024 * 1024,
      timeout: 120_000,
      encoding: "buffer",
    }, (error, stdout, stderr) => {
      if (error) reject(new Error(`git ${args[0]}: ${String(stderr).trim() || error.message}`));
      else resolve(stdout);
    });
    if (options.input !== undefined) child.stdin?.end(options.input);
  });
}

const git = (config: CheckpointConfig, args: string[], options: { input?: string | Buffer } = {}) =>
  gitBuf(config, args, options).then((buf) => buf.toString("utf8"));

const lines = (text: string) => text.split("\n").map((line) => line.trim()).filter(Boolean);

function readPending(config: CheckpointConfig): string[] {
  try {
    const value = JSON.parse(readFileSync(config.pendingPath, "utf8"));
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function writePending(config: CheckpointConfig, paths: string[]): void {
  if (paths.length === 0) {
    rmSync(config.pendingPath, { force: true });
    return;
  }
  mkdirSync(dirname(config.pendingPath), { recursive: true });
  const temp = `${config.pendingPath}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(paths));
  renameSync(temp, config.pendingPath);
}

interface RawObject {
  sha: string;
  type: string;
  content: Buffer;
}

async function batchReadObjects(config: CheckpointConfig, shas: readonly string[]): Promise<Map<string, RawObject>> {
  const unique = [...new Set(shas)].filter(Boolean);
  const out = new Map<string, RawObject>();
  for (let i = 0; i < unique.length; i += 500) {
    const chunk = unique.slice(i, i + 500);
    const buf = await gitBuf(config, ["cat-file", "--batch"], { input: `${chunk.join("\n")}\n` });
    let pos = 0;
    while (pos < buf.length) {
      const nl = buf.indexOf(0x0a, pos);
      if (nl < 0) break;
      const header = buf.subarray(pos, nl).toString("utf8").trimEnd();
      pos = nl + 1;
      const parts = header.split(" ");
      if (parts.length < 3) continue;
      const [sha, type, sizeStr] = parts;
      const size = Number(sizeStr);
      if (!Number.isFinite(size) || size < 0) throw new Error(`git cat-file: invalid object size for ${sha}`);
      const content = buf.subarray(pos, pos + size);
      out.set(sha, { sha, type, content });
      pos += size + 1;
    }
  }
  return out;
}

interface TreeEntry {
  mode: string;
  type: "tree" | "blob" | "commit";
  sha: string;
  name: string;
}

function parseTree(buf: Buffer, hashBytes: number): TreeEntry[] {
  const entries: TreeEntry[] = [];
  let pos = 0;
  while (pos < buf.length) {
    const sp = buf.indexOf(0x20, pos);
    const nul = buf.indexOf(0x00, sp + 1);
    if (sp < 0 || nul < 0 || nul + 1 + hashBytes > buf.length) break;
    const rawMode = buf.subarray(pos, sp).toString("ascii");
    const name = buf.subarray(sp + 1, nul).toString("utf8");
    const sha = buf.subarray(nul + 1, nul + 1 + hashBytes).toString("hex");
    pos = nul + 1 + hashBytes;
    if (rawMode === "40000" || rawMode === "040000") entries.push({ mode: "040000", type: "tree", sha, name });
    else if (rawMode === "160000") entries.push({ mode: "160000", type: "commit", sha, name });
    else entries.push({ mode: rawMode.padStart(6, "0"), type: "blob", sha, name });
  }
  return entries;
}

interface TrieNode {
  id: number;
  depth: number;
  removeAll: boolean;
  children: Map<string, TrieNode>;
}

function buildPathTrie(paths: readonly string[]): TrieNode {
  let nextId = 0;
  const root: TrieNode = { id: nextId++, depth: 0, removeAll: false, children: new Map() };
  for (const rawPath of paths) {
    const segs = rawPath.split("/").filter((s) => s && s !== "." && s !== "..");
    if (segs.length === 0) continue;
    let cur = root;
    for (let i = 0; i < segs.length; i++) {
      if (cur.removeAll) break;
      const seg = segs[i];
      let child = cur.children.get(seg);
      if (!child) {
        child = { id: nextId++, depth: cur.depth + 1, removeAll: false, children: new Map() };
        cur.children.set(seg, child);
      }
      if (i === segs.length - 1) {
        child.removeAll = true;
        child.children.clear();
      }
      cur = child;
    }
  }
  return root;
}

interface PendingTree {
  key: string;
  depth: number;
  entries: Array<{ mode: string; type: "tree" | "blob" | "commit"; name: string; sha?: string; childKey?: string }>;
}

async function stripTreesBatch(
  config: CheckpointConfig,
  rootTrees: readonly string[],
  trie: TrieNode,
): Promise<{ cleanedRoots: Map<string, string>; purgedBlobs: Set<string> }> {
  const purgedBlobs = new Set<string>();
  const parsedTrees = new Map<string, TreeEntry[]>();
  const inspectQueue: Array<{ treeSha: string; node: TrieNode | null }> = [];
  const seenInspect = new Set<string>();
  const pushInspect = (treeSha: string, node: TrieNode | null) => {
    const key = `${treeSha}\0${node ? node.id : "ALL"}`;
    if (seenInspect.has(key)) return;
    seenInspect.add(key);
    inspectQueue.push({ treeSha, node });
  };
  for (const sha of new Set(rootTrees)) pushInspect(sha, trie);

  // Iteratively load unique trees that lie on matching target paths (or inside deleted subtrees).
  while (inspectQueue.length > 0) {
    const batch = inspectQueue.splice(0, inspectQueue.length);
    const missing = [...new Set(batch.map((b) => b.treeSha))].filter((sha) => !parsedTrees.has(sha));
    if (missing.length > 0) {
      const objs = await batchReadObjects(config, missing);
      for (const sha of missing) {
        const obj = objs.get(sha);
        parsedTrees.set(sha, obj?.type === "tree" ? parseTree(obj.content, obj.sha.length / 2) : []);
      }
    }
    for (const { treeSha, node } of batch) {
      const entries = parsedTrees.get(treeSha) ?? [];
      for (const entry of entries) {
        if (!node) {
          if (entry.type === "blob") purgedBlobs.add(entry.sha);
          else if (entry.type === "tree") pushInspect(entry.sha, null);
          continue;
        }
        const childNode = node.children.get(entry.name);
        if (!childNode) continue;
        if (childNode.removeAll) {
          if (entry.type === "blob") purgedBlobs.add(entry.sha);
          else if (entry.type === "tree") pushInspect(entry.sha, null);
        } else if (entry.type === "tree") {
          pushInspect(entry.sha, childNode);
        }
      }
    }
  }

  // Memoize tree edits bottom-up by trie depth: unchanged sha string, "" for empty tree, or PendingTree.
  const resolved = new Map<string, string>(); // `${treeSha}\0${node.id}` -> new sha (or "" if empty)
  const pending = new Map<string, PendingTree>();
  const plan = (treeSha: string, node: TrieNode): { sha?: string; empty?: boolean; key?: string } => {
    const key = `${treeSha}\0${node.id}`;
    const done = resolved.get(key);
    if (done !== undefined) return done ? { sha: done } : { empty: true };
    if (pending.has(key)) return { key };
    const entries = parsedTrees.get(treeSha) ?? [];
    let changed = false;
    const nextEntries: PendingTree["entries"] = [];
    for (const entry of entries) {
      const childNode = node.children.get(entry.name);
      if (!childNode) {
        nextEntries.push({ mode: entry.mode, type: entry.type, name: entry.name, sha: entry.sha });
        continue;
      }
      if (childNode.removeAll) {
        changed = true;
        continue;
      }
      if (entry.type !== "tree") {
        nextEntries.push({ mode: entry.mode, type: entry.type, name: entry.name, sha: entry.sha });
        continue;
      }
      const sub = plan(entry.sha, childNode);
      if (sub.empty) {
        changed = true;
      } else if (sub.sha === entry.sha) {
        nextEntries.push({ mode: entry.mode, type: entry.type, name: entry.name, sha: entry.sha });
      } else {
        changed = true;
        nextEntries.push({ mode: entry.mode, type: entry.type, name: entry.name, sha: sub.sha, childKey: sub.key });
      }
    }
    if (!changed) {
      resolved.set(key, treeSha);
      return { sha: treeSha };
    }
    if (nextEntries.length === 0) {
      resolved.set(key, "");
      return { empty: true };
    }
    pending.set(key, { key, depth: node.depth, entries: nextEntries });
    return { key };
  };

  let needsEmptyRoot = false;
  for (const sha of new Set(rootTrees)) {
    if (plan(sha, trie).empty) needsEmptyRoot = true;
  }

  // Write modified trees bottom-up with one `git mktree --batch -z` per trie depth level.
  if (pending.size > 0) {
    const maxDepth = Math.max(...[...pending.values()].map((t) => t.depth));
    for (let depth = maxDepth; depth >= 0; depth -= 1) {
      const level = [...pending.values()].filter((t) => t.depth === depth);
      if (level.length === 0) continue;
      const chunks: Buffer[] = [];
      for (const tree of level) {
        for (const e of tree.entries) {
          const sha = e.sha ?? resolved.get(e.childKey!)!;
          chunks.push(Buffer.from(`${e.mode} ${e.type} ${sha}\t${e.name}\0`));
        }
        chunks.push(Buffer.from("\0"));
      }
      const created = lines(await git(config, ["mktree", "--batch", "-z"], { input: Buffer.concat(chunks) }));
      if (created.length !== level.length) throw new Error(`git mktree: expected ${level.length} trees, got ${created.length}`);
      level.forEach((tree, idx) => resolved.set(tree.key, created[idx]));
    }
  }

  const emptyRootSha = needsEmptyRoot ? (await git(config, ["mktree"], { input: "" })).trim() : "";
  const cleanedRoots = new Map<string, string>();
  for (const sha of new Set(rootTrees)) {
    const out = resolved.get(`${sha}\0${trie.id}`);
    cleanedRoots.set(sha, out === undefined ? sha : out === "" ? emptyRootSha : out);
  }
  return { cleanedRoots, purgedBlobs };
}

async function rewrite(config: CheckpointConfig, paths: string[]) {
  let branch: string | null = null;
  try { branch = (await git(config, ["symbolic-ref", "-q", "HEAD"])).trim() || null; } catch {}
  const ref = branch ?? "HEAD";
  const head = (await git(config, ["rev-parse", "--verify", ref])).trim();
  const touching = lines(await git(config, ["rev-list", "--full-history", head, "--", ...paths]));
  if (touching.length === 0) return { ref, head, newHead: head, rewritten: 0, purgedBlobs: new Set<string>() };
  const order = lines(await git(config, ["rev-list", "--reverse", "--topo-order", head]));
  const first = Math.min(...touching.map((commit) => order.indexOf(commit)));
  const targetCommits = order.slice(first);

  const commitObjects = await batchReadObjects(config, targetCommits);
  const parsedCommits = targetCommits.map((commit) => {
    const raw = commitObjects.get(commit)?.content.toString("utf8");
    if (!raw) throw new Error(`git cat-file: missing commit ${commit}`);
    const split = raw.indexOf("\n\n");
    const header = raw.slice(0, split).split("\n");
    const oldTree = header.find((line) => line.startsWith("tree "))!.slice(5);
    return { commit, raw, split, header, oldTree };
  });

  const trie = buildPathTrie(paths);
  const { cleanedRoots, purgedBlobs } = await stripTreesBatch(config, parsedCommits.map((c) => c.oldTree), trie);

  const replaced = new Map<string, string>();
  let rewritten = 0;
  for (const { commit, raw, split, header, oldTree } of parsedCommits) {
    const tree = cleanedRoots.get(oldTree) ?? oldTree;
    let changed = tree !== oldTree;
    const newHeader = header.map((line) => {
      if (line.startsWith("tree ")) return `tree ${tree}`;
      if (line.startsWith("parent ")) {
        const prev = line.slice(7);
        const parent = replaced.get(prev) ?? prev;
        if (parent !== prev) changed = true;
        return `parent ${parent}`;
      }
      return line;
    });
    if (!changed) continue;
    const object = `${newHeader.join("\n")}${raw.slice(split)}`;
    replaced.set(commit, (await git(config, ["hash-object", "-t", "commit", "-w", "--stdin"], { input: object })).trim());
    rewritten += 1;
  }
  return { ref, head, newHead: replaced.get(head) ?? head, rewritten, purgedBlobs };
}

export async function purgeCheckpoints(
  newPaths: readonly string[],
  config: CheckpointConfig | null = checkpointConfig(),
): Promise<CheckpointPurgeResult> {
  if (!config || !existsSync(join(config.gitDir, "HEAD"))) {
    return { configured: Boolean(config), purged: [], rewrittenCommits: 0, removedBlobs: 0 };
  }
  const paths = [...new Set([...readPending(config), ...newPaths])];
  writePending(config, paths); // recorded before anything changes, so a crash leaves them pending
  if (paths.length === 0) return { configured: true, purged: [], rewrittenCommits: 0, removedBlobs: 0 };
  try {
    let result;
    for (let attempt = 0; ; attempt += 1) {
      result = await rewrite(config, paths);
      if (result.rewritten === 0) break;
      try {
        // Compare-and-swap: a snapshot committed since we read the ref makes this fail; start over.
        await git(config, ["update-ref", "-m", "pi-web: purge deleted artifacts", result.ref, result.newHead, result.head]);
        break;
      } catch (error) {
        if (attempt >= 4) throw error;
      }
    }
    const purgedBlobs = result.purgedBlobs;
    for (let attempt = 0; ; attempt += 1) {
      try {
        await git(config, ["rm", "--cached", "-r", "-q", "--ignore-unmatch", "--", ...paths]);
        break;
      } catch (error) {
        if (attempt >= 4 || !String(error).includes("index.lock")) throw error;
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 500));
      }
    }
    await git(config, ["reflog", "expire", "--expire=now", "--all"]);
    // Still used: reachable from any ref, or staged in the index (the same content under another path).
    const used = new Set<string>();
    for (const line of lines(await git(config, ["rev-list", "--objects", "--all"]))) used.add(line.split(" ")[0]);
    for (const line of lines(await git(config, ["ls-files", "-s"]))) used.add(line.split(" ")[1]);
    const unused = [...purgedBlobs].filter((sha) => !used.has(sha));
    let packed = false;
    for (const sha of unused) {
      const loose = join(config.gitDir, "objects", sha.slice(0, 2), sha.slice(2));
      if (existsSync(loose)) rmSync(loose, { force: true });
      else packed = true;
    }
    // Rewrites the packs from what is reachable; loose objects a concurrent snapshot is writing are untouched.
    if (packed) await git(config, ["repack", "-a", "-d", "-q"]);
    const removedBlobs = unused.length;
    writePending(config, []);
    return { configured: true, purged: paths, rewrittenCommits: result.rewritten, removedBlobs };
  } catch (error) {
    return { configured: true, purged: [], rewrittenCommits: 0, removedBlobs: 0,
      error: error instanceof Error ? error.message : String(error) };
  }
}
