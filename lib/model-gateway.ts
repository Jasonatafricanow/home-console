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

export function modelGatewayConfig(env: NodeJS.ProcessEnv = process.env): { url: string; token: string } | null {
  const url = env.PI_WEB_MODEL_GATEWAY_URL?.trim().replace(/\/+$/, "");
  const token = env.PI_WEB_MODEL_GATEWAY_ADMIN_TOKEN?.trim();
  return url && token ? { url, token } : null;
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

export async function modelGatewayJson(view: GatewayView, query: URLSearchParams, env: NodeJS.ProcessEnv = process.env, timeoutMs = 15000): Promise<unknown> {
  const config = modelGatewayConfig(env);
  if (!config) throw new GatewayError("没有配置模型网关", 409);
  let res: Response;
  try {
    res = await fetch(config.url + gatewayPath(view, query), {
      headers: { Authorization: `Bearer ${config.token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
  } catch (error) {
    const cause = error instanceof Error ? (error.name === "TimeoutError" ? `${timeoutMs / 1000} 秒没有回应` : (error.cause as Error | undefined)?.message ?? error.message) : String(error);
    throw new GatewayError(scrub(`连不上模型网关（${config.url}）：${cause}`, config.token), 502);
  }
  const text = await res.text();
  let data: unknown;
  try { data = JSON.parse(text); }
  catch { throw new GatewayError(scrub(`模型网关返回的不是数据（HTTP ${res.status}）：${text.trim().slice(0, 80) || "空"}`, config.token), 502); }
  if (!res.ok) {
    // The admin API answers { ok: false, error: "…" }; its auth layer { error: { message } }.
    const err = (data as { error?: unknown })?.error;
    const message = typeof err === "string" ? err : typeof (err as { message?: unknown })?.message === "string" ? (err as { message: string }).message : `HTTP ${res.status}`;
    const hint = res.status === 401 ? "：管理员令牌不对" : res.status === 403 ? "：网关没开管理接口" : "";
    throw new GatewayError(scrub(`模型网关拒绝了请求（HTTP ${res.status}${hint}）：${message}`, config.token), 502);
  }
  return data;
}
