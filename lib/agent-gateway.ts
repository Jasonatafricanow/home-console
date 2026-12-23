import type { Agent } from "./agents";

/**
 * An agent gateway's LAN channel (service/lan.mjs on the NAS): chat in the same live session as
 * Telegram, and the model catalog the gateway really loaded. The token never reaches the browser;
 * pi-web's own routes call through with it.
 */

export class GatewayUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GatewayUnavailable";
  }
}

export function gatewayConfig(env: NodeJS.ProcessEnv = process.env): { url: string; token: string; owner?: string } | null {
  const url = env.PRIMARY_AGENT_LAN_URL?.trim().replace(/\/+$/, "");
  const token = env.PRIMARY_AGENT_LAN_TOKEN?.trim();
  const owner = env.PRIMARY_AGENT_OWNER_TOKEN?.trim() || undefined;
  return url && token ? { url, token, owner } : null;
}

export async function gatewayFetch(path: string, init: RequestInit & { timeoutMs?: number; agent?: Agent } = {}): Promise<Response> {
  const { timeoutMs = 15000, headers, agent, ...rest } = init;
  const config = agent ? (agent.lanUrl && agent.lanToken ? { url: agent.lanUrl, token: agent.lanToken, owner: agent.ownerToken } : null) : gatewayConfig();
  if (!config) throw new GatewayUnavailable(`${agent?.name ?? "Primary Agent"}没有配置网关的局域网通道`);
  try {
    return await fetch(config.url + path, {
      ...rest,
      // The console is behind its own login, so its calls are the owner's: the gateway wants this on every POST.
      headers: { ...(headers as Record<string, string> | undefined), Authorization: `Bearer ${config.token}`,
        ...(config.owner ? { "X-Console-Owner": config.owner } : {}) },
      signal: rest.signal ?? (timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined),
      cache: "no-store",
    });
  } catch (error) {
    throw new GatewayUnavailable(`连不上${agent?.name ?? "Primary Agent"}的网关：${error instanceof Error ? error.message : String(error)}`);
  }
}

export function hasGateway(agent?: Agent, env: NodeJS.ProcessEnv = process.env): boolean {
  if (agent) return Boolean(agent.lanUrl && agent.lanToken);
  return Boolean(gatewayConfig(env));
}

/** JSON call; a non-2xx answer becomes an Error carrying the gateway's message. */
export async function gatewayJson<T>(path: string, body?: unknown, timeoutMs?: number, agent?: Agent): Promise<T> {
  const res = await gatewayFetch(path, body === undefined
    ? { timeoutMs, agent }
    : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), timeoutMs, agent });
  const data = await res.json().catch(() => ({})) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `网关 HTTP ${res.status}`);
  return data;
}
