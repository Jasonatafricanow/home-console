/**
 * The model gateway's admin API (AutoRoute-Gateway on the NAS, `/admin/*`): every consumer's requests,
 * tokens and cost, key switches and key states, read for 管理 › 用量 › 网关. Read-only from here.
 * The admin token stays on the server: pi-web's own route calls through with it, and nothing it
 * returns (data or error text) carries it.
 */

export const GATEWAY_VIEWS = ["usage", "logs", "switches", "keys", "consumers"] as const;
export type GatewayView = (typeof GATEWAY_VIEWS)[number];

/** Query parameters passed through to the gateway, each with the values it may take. */
const PARAMS: Record<string, RegExp> = {
  group_by: /^(consumer|provider|model|credential|day|status)$/,
  month: /^\d{4}-\d{2}$/,
  days: /^\d{1,3}$/,
  since: /^[\dT:.+\-Z]{10,40}$/,
  until: /^[\dT:.+\-Z]{10,40}$/,
  consumer: /^[\w.\-]{1,80}$/,
  provider: /^[\w.\-]{1,80}$/,
  model: /^[\w.\-:/@]{1,160}$/,
  credential: /^[\w.\-]{1,120}$/,
  errors: /^1$/,
  limit: /^\d{1,4}$/,
  offset: /^\d{1,7}$/,
};

export class GatewayError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "GatewayError";
  }
}

function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) end--;
  return value.slice(0, end);
}

export function modelGatewayConfig(env: NodeJS.ProcessEnv = process.env): { url: string; token: string } | null {
  const rawUrl = env.PI_WEB_MODEL_GATEWAY_URL?.trim();
  const url = rawUrl ? trimTrailingSlashes(rawUrl) : "";
  if (!url) return null;
  const token = env.PI_WEB_MODEL_GATEWAY_ADMIN_TOKEN?.trim() || "";
  return { url, token };
}

/** The gateway path for one view, keeping only the parameters it knows and values of the expected shape. */
export function gatewayPath(view: GatewayView, query: URLSearchParams): string {
  const out = new URLSearchParams();
  for (const [name, pattern] of Object.entries(PARAMS)) {
    const value = query.get(name);
    if (value && pattern.test(value)) out.set(name, value);
  }
  const qs = out.toString();
  return `/admin/${view}${qs ? "?" + qs : ""}`;
}

const scrub = (text: string, token: string) => (token ? text.split(token).join("***") : text);

function buildGatewayHeaders(token: string): Record<string, string> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function fetchGatewayEndpoint(
  config: { url: string; token: string },
  endpointPath: string,
  timeoutMs: number,
  allowNonOkStatuses: readonly number[] = [],
  fetchImpl: typeof fetch = fetch,
): Promise<{ status: number; ok: boolean; data: unknown }> {
  let res: Response;
  try {
    res = await fetchImpl(config.url + endpointPath, {
      headers: buildGatewayHeaders(config.token),
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
  } catch (error) {
    const cause = error instanceof Error
      ? (error.name === "TimeoutError"
          ? `${timeoutMs / 1000} 秒没有回应`
          : (error.cause as Error | undefined)?.message ?? error.message)
      : String(error);
    throw new GatewayError(scrub(`连不上模型网关（${config.url}）：${cause}`, config.token), 502);
  }
  const text = await res.text();
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new GatewayError(
      scrub(`模型网关返回的不是数据（HTTP ${res.status}）：${text.trim().slice(0, 80) || "空"}`, config.token),
      502,
    );
  }
  if (!res.ok && !allowNonOkStatuses.includes(res.status)) {
    const err = (data as { error?: unknown; detail?: unknown })?.error ?? (data as { detail?: unknown })?.detail;
    const message = typeof err === "string"
      ? err
      : typeof (err as { message?: unknown })?.message === "string"
        ? (err as { message: string }).message
        : `HTTP ${res.status}`;
    const hint = res.status === 401 ? "：管理员令牌不对" : res.status === 403 ? "：网关没开管理接口" : "";
    throw new GatewayError(scrub(`模型网关拒绝了请求（HTTP ${res.status}${hint}）：${message}`, config.token), 502);
  }
  return { status: res.status, ok: res.ok, data };
}

interface AutoRouteRawKey {
  id?: unknown;
  env?: unknown;
  priority?: unknown;
  reserve?: unknown;
  state?: unknown;
}

interface AutoRouteRawProvider {
  type?: unknown;
  base_url?: unknown;
  enabled?: unknown;
  models?: { id?: unknown; capabilities?: unknown }[];
  keys?: AutoRouteRawKey[];
}

function mapAutoRouteKeyState(providerEnabled: boolean, rawState: string, reserve: boolean): {
  state: string;
  exhausted: { reason: string; at: string } | null;
} {
  if (!providerEnabled || rawState === "disabled") {
    return { state: "DISABLED", exhausted: null };
  }
  if (rawState === "auth_error" || rawState === "invalid") {
    return { state: "AUTH_ERROR", exhausted: null };
  }
  if (rawState === "cooldown" || rawState === "exhausted" || rawState === "rate_limited") {
    return { state: reserve ? "RESERVE" : "ENABLED", exhausted: { reason: rawState, at: "" } };
  }
  return { state: reserve ? "RESERVE" : "ENABLED", exhausted: null };
}

async function autoRouteReadonlyView(
  view: GatewayView,
  query: URLSearchParams,
  config: { url: string; token: string },
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<unknown> {
  // AutoRoute-Gateway does not implement `/admin/*` billing accounting.
  // Probe `/providers` first so non-AutoRoute 404 upstreams still surface a clear 502 error.
  const providersRes = await fetchGatewayEndpoint(config, "/providers", timeoutMs, [], fetchImpl);

  if (view === "consumers") {
    return {
      available: false,
      reason: "unsupported_by_gateway",
      gatewayMode: "autoroute_readonly",
      consumers: [],
    };
  }
  if (view === "usage") {
    return {
      available: false,
      reason: "unsupported_by_gateway",
      gatewayMode: "autoroute_readonly",
      group_by: query.get("group_by") || "consumer",
      usd_cny: 0,
      rows: [],
    };
  }
  if (view === "logs") {
    return {
      available: false,
      reason: "unsupported_by_gateway",
      gatewayMode: "autoroute_readonly",
      total: 0,
      rows: [],
    };
  }
  if (view === "switches") {
    return {
      available: false,
      reason: "unsupported_by_gateway",
      gatewayMode: "autoroute_readonly",
      rows: [],
    };
  }

  // `view === "keys"`: assemble full live topology from AutoRoute-Gateway's read-only endpoints.
  const [healthRes, readyRes, routesRes, modelsRes] = await Promise.all([
    fetchGatewayEndpoint(config, "/health", timeoutMs, [503], fetchImpl),
    fetchGatewayEndpoint(config, "/ready", timeoutMs, [503], fetchImpl),
    fetchGatewayEndpoint(config, "/routes", timeoutMs, [404], fetchImpl),
    fetchGatewayEndpoint(config, "/v1/models", timeoutMs, [404], fetchImpl),
  ]);

  const rawProviders =
    providersRes.data && typeof providersRes.data === "object" && !Array.isArray(providersRes.data)
      ? (providersRes.data as Record<string, AutoRouteRawProvider>)
      : {};

  const providers = Object.entries(rawProviders).map(([providerId, info]) => {
    const enabled = info?.enabled !== false;
    const rawModels = Array.isArray(info?.models) ? info.models : [];
    const models = rawModels
      .map((m) => (typeof m?.id === "string" ? m.id : ""))
      .filter((m) => m.length > 0);
    const rawKeys = Array.isArray(info?.keys) ? info.keys : [];
    const keys = rawKeys.map((k, idx) => {
      const id = typeof k?.id === "string" && k.id ? k.id : `${providerId}-${idx + 1}`;
      const reserve = Boolean(k?.reserve);
      const priority = typeof k?.priority === "number" ? k.priority : idx + 1;
      const rawState = typeof k?.state === "string" ? k.state.toLowerCase() : "active";
      const mapped = mapAutoRouteKeyState(enabled, rawState, reserve);
      return {
        id,
        tail: "",
        tier: reserve ? "reserve" : `p${priority}`,
        account: typeof k?.env === "string" ? k.env : "",
        state: mapped.state,
        rawState,
        exhausted: mapped.exhausted,
        budget: null,
        spent_usd: 0,
      };
    });
    return {
      id: providerId,
      type: typeof info?.type === "string" ? info.type : "openai",
      baseUrl: typeof info?.base_url === "string" ? info.base_url : "",
      enabled,
      models,
      order: keys.map((k) => k.id),
      keys,
    };
  });

  const rawRoutes =
    routesRes.ok && routesRes.data && typeof routesRes.data === "object" && !Array.isArray(routesRes.data)
      ? (routesRes.data as Record<string, { provider?: unknown; model?: unknown }[]>)
      : {};
  const routes = Object.entries(rawRoutes).map(([routeName, chain]) => ({
    name: routeName,
    targets: (Array.isArray(chain) ? chain : [])
      .filter((t) => typeof t?.provider === "string" && typeof t?.model === "string")
      .map((t) => ({ provider: String(t.provider), model: String(t.model) })),
  }));

  const rawModelList =
    modelsRes.ok && Array.isArray((modelsRes.data as { data?: unknown[] })?.data)
      ? ((modelsRes.data as { data: { id?: unknown }[] }).data ?? [])
      : [];
  const models = rawModelList
    .map((m) => (typeof m?.id === "string" ? m.id : ""))
    .filter((id) => id.length > 0);

  const healthStatus = typeof (healthRes.data as { status?: unknown })?.status === "string"
    ? String((healthRes.data as { status: string }).status)
    : healthRes.ok ? "ok" : "error";
  const readyStatus = typeof (readyRes.data as { status?: unknown })?.status === "string"
    ? String((readyRes.data as { status: string }).status)
    : readyRes.ok ? "ready" : "not_ready";

  return {
    available: true,
    accountingAvailable: false,
    reason: "unsupported_by_gateway",
    gatewayMode: "autoroute_readonly",
    health: {
      ok: healthRes.ok,
      status: healthStatus,
      ready: readyRes.ok,
      readyStatus,
    },
    routes,
    models,
    providers,
    ledger: { usd_cny: 0, month: "" },
  };
}

export async function modelGatewayJson(
  view: GatewayView,
  query: URLSearchParams,
  env: NodeJS.ProcessEnv = process.env,
  timeoutMs = 15000,
  fetchImpl: typeof fetch = fetch,
): Promise<unknown> {
  const config = modelGatewayConfig(env);
  if (!config) throw new GatewayError("没有配置模型网关", 409);

  const adminRes = await fetchGatewayEndpoint(config, gatewayPath(view, query), timeoutMs, [404], fetchImpl);
  if (adminRes.status === 404) {
    return autoRouteReadonlyView(view, query, config, timeoutMs, fetchImpl);
  }
  return adminRes.data;
}
