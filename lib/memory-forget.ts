/**
 * Deleting a session also deletes the long-term memories made from it.
 *
 * MR-Mem's vector service keeps, on every entry, the sessions it was taken
 * from (`sources[].session_id`). `POST /forget { scope, collection, session_id,
 * dry_run }` deletes the entries that session alone backs (`items`) and, from
 * entries other sessions back too, removes only that session (`detached`,
 * kept); with `dry_run` it only lists both. pi-web calls it before it unlinks the session file, so a
 * session is never gone while its memories stay: if MR-Mem is configured but
 * cannot be reached, the delete is refused and the session stays.
 *
 * Configuration (all optional; without a URL nothing is forgotten):
 *   PI_WEB_MRMEM_URL     e.g. http://127.0.0.1:8880
 *   PI_WEB_MRMEM_TOKEN   bearer token accepted by the service for these scopes
 *   PI_WEB_MRMEM_SCOPES  comma-separated scope/collection pairs, e.g. agent-runtime/memory
 */

import type {
  MemoryForgetResult,
  MemoryItem,
  MemoryPartialResult,
  MemoryScopeOutcome,
} from "./memory-forget-types.ts";

export type {
  MemoryForgetResult,
  MemoryItem,
  MemoryPartialResult,
  MemoryScopeOutcome,
} from "./memory-forget-types.ts";

export class MemoryForgetError extends Error {
  readonly partial?: MemoryPartialResult;

  constructor(message: string, partial?: MemoryPartialResult) {
    super(message);
    this.partial = partial;
  }
}

interface MemoryConfig {
  url: string;
  token?: string;
  scopes: { scope: string; collection: string }[];
}

export function memoryConfig(env: NodeJS.ProcessEnv = process.env, scopesOverride?: readonly string[]): MemoryConfig | null {
  const url = env.PI_WEB_MRMEM_URL?.trim().replace(/\/+$/, "");
  if (!url) return null;
  const rawScopes = scopesOverride !== undefined ? scopesOverride : (env.PI_WEB_MRMEM_SCOPES ?? "").split(",");
  const scopes = rawScopes
    .map((pair) => pair.trim().split("/"))
    .filter((parts) => parts.length === 2 && parts[0] && parts[1])
    .map(([scope, collection]) => ({ scope, collection }));
  if (scopes.length === 0) return null;
  return { url, token: env.PI_WEB_MRMEM_TOKEN?.trim() || undefined, scopes };
}

function entryText(meta: Record<string, unknown>): string {
  for (const key of ["text", "summary", "content"]) {
    const value = meta[key];
    if (typeof value === "string" && value.trim()) return value.trim().slice(0, 400);
  }
  return "";
}

export async function forgetSessionMemory(
  sessionIds: Iterable<string>,
  options: { dryRun: boolean; config?: MemoryConfig | null; scopes?: readonly string[]; fetchImpl?: typeof fetch },
): Promise<MemoryForgetResult> {
  const config = options.config === undefined ? memoryConfig(process.env, options.scopes) : options.config;
  if (!config) return { configured: false, scopes: [], count: 0, items: [], detached: [] };
  const scopeNames = config.scopes.map((s) => `${s.scope}/${s.collection}`);
  const doFetch = options.fetchImpl ?? fetch;
  const items = new Map<string, MemoryItem>();
  const detached = new Map<string, MemoryItem>();
  const going = new Set(sessionIds);
  const perScope = config.scopes.map((s) => ({
    scope: `${s.scope}/${s.collection}`,
    items: new Map<string, MemoryItem>(),
    detached: new Map<string, MemoryItem>(),
  }));

  // Several deleted sessions: an entry deleted for one of them is not also "kept" for another.
  const finalize = (failedAt?: { index: number; error: string }): MemoryScopeOutcome[] => {
    for (const key of items.keys()) detached.delete(key);
    return perScope.map((entry, idx) => {
      for (const key of entry.items.keys()) entry.detached.delete(key);
      if (failedAt && idx === failedAt.index) {
        return {
          scope: entry.scope,
          status: "failed",
          count: entry.items.size,
          detachedCount: entry.detached.size,
          error: failedAt.error,
        };
      }
      if (failedAt && idx > failedAt.index) {
        return { scope: entry.scope, status: "pending", count: 0, detachedCount: 0 };
      }
      return {
        scope: entry.scope,
        status: "done",
        count: entry.items.size,
        detachedCount: entry.detached.size,
      };
    });
  };

  const partialError = (scopeIdx: number, errorReason: string, message: string): MemoryForgetError => {
    const scopeResults = finalize({ index: scopeIdx, error: errorReason });
    return new MemoryForgetError(message, {
      configured: true,
      scopes: scopeNames,
      count: items.size,
      items: [...items.values()],
      detached: [...detached.values()],
      scopeResults,
    });
  };

  for (let scopeIdx = 0; scopeIdx < config.scopes.length; scopeIdx++) {
    const { scope, collection } = config.scopes[scopeIdx];
    const scopeKey = `${scope}/${collection}`;
    const entry = perScope[scopeIdx];
    for (const sessionId of going) {
      let response: Response;
      try {
        response = await doFetch(`${config.url}/forget`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(config.token ? { Authorization: `Bearer ${config.token}` } : {}),
          },
          body: JSON.stringify({ scope, collection, session_id: sessionId, dry_run: options.dryRun }),
          signal: AbortSignal.timeout(10_000),
        });
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        throw partialError(scopeIdx, detail, `MR-Mem unreachable: ${detail}`);
      }
      if (!response.ok) {
        const reason = `HTTP ${response.status}`;
        throw partialError(scopeIdx, reason, `MR-Mem /forget ${scopeKey}: ${reason}`);
      }
      const body = await response.json() as { items?: Record<string, unknown>[]; detached?: Record<string, unknown>[] };
      for (const [list, target, scopeTarget] of [
        [body.items, items, entry.items],
        [body.detached, detached, entry.detached],
      ] as const) {
        for (const meta of list ?? []) {
          const id = typeof meta.id === "string" ? meta.id : JSON.stringify(meta).slice(0, 64);
          // A kept entry whose remaining sources are all being deleted too goes in the end
          // (the service answers one session at a time; a dry run does not see the others go).
          const rest = Array.isArray(meta.sources) ? meta.sources as { session_id?: unknown }[] : [];
          const gone = target === detached && rest.length > 0 && rest.every((source) => going.has(String(source.session_id)));
          const key = `${scopeKey}/${id}`;
          const item: MemoryItem = { id, text: entryText(meta), scope: scopeKey };
          (gone ? items : target).set(key, item);
          (gone ? entry.items : scopeTarget).set(key, item);
        }
      }
    }
  }
  const scopeResults = finalize();
  return {
    configured: true,
    scopes: scopeNames,
    count: items.size,
    items: [...items.values()],
    detached: [...detached.values()],
    scopeResults,
  };
}
