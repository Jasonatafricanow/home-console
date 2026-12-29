/**
 * Deleting a session also deletes the long-term memories made from it in MR-Mem (TrueSpan v4.1).
 *
 * - Preview (`dryRun: true`) queries `POST /v1/memory/session_search` per `{ user_id, scope?, session_id }`
 *   in coordinate-window mode (zero-LLM, read-only) to list all unsealed turns/spans belonging to the session.
 * - Delete (`dryRun: false`) calls `POST /v1/memory/purge` with `{ user_id, scope?, session_id,
 *   strict_retract_contaminated_sb: true }` using `PI_WEB_MRMEM_ADMIN_TOKEN` (falling back to
 *   `PI_WEB_MRMEM_TOKEN`) so single-session spans/SBs and contaminated multi-source SBs are physically
 *   purged while uncontaminated multi-source SBs have only this session's bindings trimmed (`trimmed_sbs`).
 * - Fail-closed guard: empty/blank `session_id` values are rejected before any request so `/v1/memory/purge`
 *   can never be invoked without a `session_id` (which would otherwise trigger a tenant/scope-wide purge).
 *
 * Configuration (all optional; without a URL and scope nothing is forgotten):
 *   PI_WEB_MRMEM_URL          e.g. http://127.0.0.1:8765
 *   PI_WEB_MRMEM_TOKEN        read/write bearer token (`MR_MEM_AUTH_TOKEN`)
 *   PI_WEB_MRMEM_ADMIN_TOKEN  purge/admin bearer token (`MR_MEM_ADMIN_TOKEN`, falls back to PI_WEB_MRMEM_TOKEN)
 *   PI_WEB_MRMEM_USER_ID      default TrueSpan tenant user_id when scopes omit a `<user_id>/` prefix (default: "default")
 *   PI_WEB_MRMEM_SCOPES       comma-separated TrueSpan scopes (`personal`, `*`, or `<user_id>/<scope>`)
 */

import type {
  MemoryForgetResult,
  MemoryItem,
  MemoryPartialResult,
  MemoryScopeOutcome,
  MemoryScopeTarget,
} from "./memory-forget-types.ts";

export type {
  MemoryForgetResult,
  MemoryItem,
  MemoryPartialResult,
  MemoryScopeOutcome,
  MemoryScopeTarget,
} from "./memory-forget-types.ts";

export class MemoryForgetError extends Error {
  readonly partial?: MemoryPartialResult;

  constructor(message: string, partial?: MemoryPartialResult) {
    super(message);
    this.partial = partial;
  }
}

export interface MemoryConfig {
  url: string;
  token?: string;
  adminToken?: string;
  userId: string;
  scopes: MemoryScopeTarget[];
}

function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) end--;
  return value.slice(0, end);
}

export function parseMemoryScopeTarget(raw: string, defaultUserId = "default"): MemoryScopeTarget | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const slash = trimmed.indexOf("/");
  if (slash < 0) {
    return {
      userId: defaultUserId,
      scope: trimmed === "*" ? undefined : trimmed,
      label: trimmed,
    };
  }
  if (slash === 0 || trimmed.indexOf("/", slash + 1) >= 0) return null;
  const userId = trimmed.slice(0, slash).trim();
  const scopePart = trimmed.slice(slash + 1).trim();
  if (!userId || !scopePart) return null;
  return {
    userId,
    scope: scopePart === "*" ? undefined : scopePart,
    label: `${userId}/${scopePart}`,
  };
}

export function parseMemoryScopes(
  env: NodeJS.ProcessEnv = process.env,
  scopesOverride?: readonly string[],
): MemoryScopeTarget[] {
  const defaultUserId = env.PI_WEB_MRMEM_USER_ID?.trim() || "default";
  const rawScopes = scopesOverride !== undefined ? scopesOverride : (env.PI_WEB_MRMEM_SCOPES ?? "").split(",");
  const seen = new Set<string>();
  const out: MemoryScopeTarget[] = [];
  for (const raw of rawScopes) {
    const parsed = parseMemoryScopeTarget(raw, defaultUserId);
    if (!parsed) continue;
    const dedupKey = `${parsed.userId}\0${parsed.scope ?? "*"}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    out.push(parsed);
  }
  return out;
}

function normalizeConfigScopes(
  rawScopes: readonly (MemoryScopeTarget | { userId?: string; scope?: string; collection?: string; label?: string })[],
  defaultUserId: string,
): MemoryScopeTarget[] {
  const out: MemoryScopeTarget[] = [];
  for (const entry of rawScopes) {
    if ("label" in entry && typeof entry.label === "string" && typeof entry.userId === "string" && entry.userId.trim()) {
      const scopeVal = typeof entry.scope === "string" && entry.scope.trim() && entry.scope.trim() !== "*"
        ? entry.scope.trim()
        : undefined;
      out.push({ userId: entry.userId.trim(), scope: scopeVal, label: entry.label });
      continue;
    }
    if ("collection" in entry && typeof entry.scope === "string" && typeof entry.collection === "string") {
      const parsed = parseMemoryScopeTarget(`${entry.scope}/${entry.collection}`, defaultUserId);
      if (parsed) out.push(parsed);
      continue;
    }
    if (typeof entry.userId === "string" && entry.userId.trim()) {
      const uid = entry.userId.trim();
      const sc = typeof entry.scope === "string" && entry.scope.trim() ? entry.scope.trim() : undefined;
      out.push({
        userId: uid,
        scope: sc === "*" ? undefined : sc,
        label: sc ? `${uid}/${sc}` : `${uid}/*`,
      });
    }
  }
  return out;
}

export function memoryConfig(env: NodeJS.ProcessEnv = process.env, scopesOverride?: readonly string[]): MemoryConfig | null {
  const rawUrl = env.PI_WEB_MRMEM_URL?.trim();
  const url = rawUrl ? trimTrailingSlashes(rawUrl) : "";
  if (!url) return null;
  const userId = env.PI_WEB_MRMEM_USER_ID?.trim() || "default";
  const scopes = parseMemoryScopes(env, scopesOverride);
  if (scopes.length === 0) return null;
  const token = env.PI_WEB_MRMEM_TOKEN?.trim() || undefined;
  const adminToken = env.PI_WEB_MRMEM_ADMIN_TOKEN?.trim() || token;
  return { url, token, adminToken, userId, scopes };
}

interface SessionSearchTurn {
  msg_id?: unknown;
  msg_idx?: unknown;
  role?: unknown;
  timestamp?: unknown;
  span_ids?: unknown;
  text?: unknown;
}

interface SessionSearchWindow {
  session_id?: unknown;
  turns?: SessionSearchTurn[];
}

interface SessionSearchResponse {
  total_hits?: unknown;
  returned_turns?: unknown;
  windows?: SessionSearchWindow[];
}

interface PurgeResponse {
  status?: unknown;
  user_id?: unknown;
  purged_spans?: unknown;
  purged_sbs?: unknown;
  trimmed_sbs?: unknown;
}

export async function forgetSessionMemory(
  sessionIds: Iterable<string>,
  options: {
    dryRun: boolean;
    config?: {
      url: string;
      token?: string;
      adminToken?: string;
      userId?: string;
      scopes: readonly (MemoryScopeTarget | { scope: string; collection: string })[];
    } | null;
    scopes?: readonly string[];
    fetchImpl?: typeof fetch;
  },
): Promise<MemoryForgetResult> {
  const rawConfig = options.config === undefined ? memoryConfig(process.env, options.scopes) : options.config;
  if (!rawConfig) return { configured: false, scopes: [], count: 0, items: [], detached: [] };
  const defaultUserId = rawConfig.userId?.trim() || "default";
  const normalizedScopes = normalizeConfigScopes(rawConfig.scopes, defaultUserId);
  if (normalizedScopes.length === 0) {
    return { configured: false, scopes: [], count: 0, items: [], detached: [] };
  }
  const baseUrl = trimTrailingSlashes(rawConfig.url.trim());
  const readToken = rawConfig.token?.trim() || rawConfig.adminToken?.trim() || undefined;
  const purgeToken = rawConfig.adminToken?.trim() || rawConfig.token?.trim() || undefined;
  const scopeNames = normalizedScopes.map((s) => s.label);
  const doFetch = options.fetchImpl ?? fetch;

  const going = new Set<string>();
  for (const rawId of sessionIds) {
    const clean = typeof rawId === "string" ? rawId.trim() : "";
    if (!clean) {
      throw new MemoryForgetError("拒绝执行空 session_id 的记忆清理请求");
    }
    going.add(clean);
  }
  if (going.size === 0) {
    return { configured: true, scopes: scopeNames, count: 0, items: [], detached: [], scopeResults: [] };
  }

  const items = new Map<string, MemoryItem>();
  const detached = new Map<string, MemoryItem>();
  const perScope = normalizedScopes.map((s) => ({
    scope: s.label,
    items: new Map<string, MemoryItem>(),
    detached: new Map<string, MemoryItem>(),
    purgedSpans: 0,
    purgedSbs: 0,
    trimmedSbs: 0,
  }));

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
          ...(!options.dryRun ? { purgedSpans: entry.purgedSpans, purgedSbs: entry.purgedSbs, trimmedSbs: entry.trimmedSbs } : {}),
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
        ...(!options.dryRun ? { purgedSpans: entry.purgedSpans, purgedSbs: entry.purgedSbs, trimmedSbs: entry.trimmedSbs } : {}),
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

  for (let scopeIdx = 0; scopeIdx < normalizedScopes.length; scopeIdx++) {
    const target = normalizedScopes[scopeIdx];
    const scopeKey = target.label;
    const entry = perScope[scopeIdx];

    for (const sessionId of going) {
      if (!sessionId) {
        throw partialError(scopeIdx, "invalid_session_id", "拒绝执行空 session_id 的记忆清理请求");
      }

      if (options.dryRun) {
        const endpoint = `${baseUrl}/v1/memory/session_search`;
        const payload: Record<string, unknown> = {
          user_id: target.userId,
          session_id: sessionId,
          limit: 100,
          max_chars: 64000,
        };
        if (target.scope !== undefined) payload.scope = target.scope;

        let response: Response;
        try {
          response = await doFetch(endpoint, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...(readToken ? { Authorization: `Bearer ${readToken}` } : {}),
            },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(10_000),
          });
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          throw partialError(scopeIdx, detail, `MR-Mem unreachable: ${detail}`);
        }
        if (!response.ok) {
          const reason = `HTTP ${response.status}`;
          throw partialError(scopeIdx, reason, `MR-Mem /v1/memory/session_search ${scopeKey}: ${reason}`);
        }

        const body = (await response.json()) as SessionSearchResponse;
        const sessionSpanKeys = new Set<string>();
        const windows = Array.isArray(body.windows) ? body.windows : [];
        for (const win of windows) {
          const turns = Array.isArray(win?.turns) ? win.turns : [];
          for (const turn of turns) {
            const snippet = typeof turn?.text === "string" ? turn.text.trim().slice(0, 400) : "";
            const spanIds = Array.isArray(turn?.span_ids)
              ? turn.span_ids.filter((sid): sid is string => typeof sid === "string" && sid.trim().length > 0)
              : [];
            if (spanIds.length > 0) {
              for (const spanId of spanIds) {
                const key = `${scopeKey}/${spanId}`;
                const item: MemoryItem = { id: spanId, text: snippet, scope: scopeKey };
                items.set(key, item);
                entry.items.set(key, item);
                sessionSpanKeys.add(key);
              }
            } else if (typeof turn?.msg_id === "string" && turn.msg_id.trim()) {
              const msgId = turn.msg_id.trim();
              const key = `${scopeKey}/${sessionId}:${msgId}`;
              const item: MemoryItem = { id: `${sessionId}:${msgId}`, text: snippet, scope: scopeKey };
              items.set(key, item);
              entry.items.set(key, item);
              sessionSpanKeys.add(key);
            }
          }
        }
        const totalHits = typeof body.total_hits === "number" && Number.isFinite(body.total_hits)
          ? Math.max(0, Math.trunc(body.total_hits))
          : 0;
        for (let idx = sessionSpanKeys.size; idx < totalHits; idx++) {
          const syntheticId = `${sessionId}:span:${idx + 1}`;
          const key = `${scopeKey}/${syntheticId}`;
          const item: MemoryItem = { id: syntheticId, text: "", scope: scopeKey };
          items.set(key, item);
          entry.items.set(key, item);
        }
      } else {
        const endpoint = `${baseUrl}/v1/memory/purge`;
        const payload: Record<string, unknown> = {
          user_id: target.userId,
          session_id: sessionId,
          strict_retract_contaminated_sb: true,
        };
        if (target.scope !== undefined) payload.scope = target.scope;

        let response: Response;
        try {
          response = await doFetch(endpoint, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...(purgeToken ? { Authorization: `Bearer ${purgeToken}` } : {}),
            },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(15_000),
          });
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          throw partialError(scopeIdx, detail, `MR-Mem unreachable: ${detail}`);
        }
        if (!response.ok) {
          const reason = `HTTP ${response.status}`;
          throw partialError(scopeIdx, reason, `MR-Mem /v1/memory/purge ${scopeKey}: ${reason}`);
        }

        const body = (await response.json()) as PurgeResponse;
        const purgedSpans = typeof body.purged_spans === "number" && Number.isFinite(body.purged_spans)
          ? Math.max(0, Math.trunc(body.purged_spans))
          : 0;
        const purgedSbs = typeof body.purged_sbs === "number" && Number.isFinite(body.purged_sbs)
          ? Math.max(0, Math.trunc(body.purged_sbs))
          : 0;
        const trimmedSbs = typeof body.trimmed_sbs === "number" && Number.isFinite(body.trimmed_sbs)
          ? Math.max(0, Math.trunc(body.trimmed_sbs))
          : 0;

        entry.purgedSpans += purgedSpans;
        entry.purgedSbs += purgedSbs;
        entry.trimmedSbs += trimmedSbs;

        const deletedUnits = purgedSpans > 0 ? purgedSpans : purgedSbs;
        for (let idx = 0; idx < deletedUnits; idx++) {
          const id = `${sessionId}:purged:${idx + 1}`;
          const key = `${scopeKey}/${id}`;
          const item: MemoryItem = { id, text: "", scope: scopeKey };
          items.set(key, item);
          entry.items.set(key, item);
        }
        for (let idx = 0; idx < trimmedSbs; idx++) {
          const id = `${sessionId}:trimmed:${idx + 1}`;
          const key = `${scopeKey}/${id}`;
          const item: MemoryItem = { id, text: "", scope: scopeKey };
          detached.set(key, item);
          entry.detached.set(key, item);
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
