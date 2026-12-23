/**
 * 管理 › 网络: the NAS's proxy gateway (mihomo, TUN mode, also the LAN's side router) and the containers behind
 * it. mihomo's controller secret and the Docker API stay on this server; the browser only sees the summary.
 * Docker is read through a socket proxy that allows nothing but the container and network lists.
 */

type Json = Record<string, unknown>;

export function mihomoConfig(env: NodeJS.ProcessEnv = process.env) {
  const url = env.PI_WEB_MIHOMO_URL?.trim().replace(/\/+$/, "");
  return url ? { url, secret: env.PI_WEB_MIHOMO_SECRET?.trim() ?? "", dashboard: env.PI_WEB_MIHOMO_DASHBOARD_URL?.trim() || null,
    // the LAN / side-router panel (lan-topology: which device goes through which node)
    lanPanel: env.PI_WEB_LAN_PANEL_URL?.trim() || null } : null;
}

export async function mihomo<T = Json>(path: string, init: RequestInit = {}): Promise<T> {
  const config = mihomoConfig();
  if (!config) throw new Error("未配置 mihomo 网关地址");
  const res = await fetch(config.url + path, {
    ...init,
    headers: { ...(init.headers as Record<string, string> | undefined), ...(config.secret ? { Authorization: `Bearer ${config.secret}` } : {}) },
    signal: init.signal ?? AbortSignal.timeout(12000),
    cache: "no-store",
  });
  if (res.status === 204) return {} as T;
  const text = await res.text();
  if (!res.ok) throw new Error(`mihomo HTTP ${res.status} ${text.slice(0, 200)}`);
  return (text ? JSON.parse(text) : {}) as T;
}

export interface ContainerRow {
  name: string;
  image: string;
  state: string;
  status: string;
  networkMode: string;
  networks: { name: string; ip: string }[];
  ports: string[];
  compose: string | null;
}

export interface NetworkRow {
  name: string;
  driver: string;
  bridge: string | null;
  subnet: string | null;
}

async function docker<T>(path: string): Promise<T> {
  const url = process.env.PI_WEB_DOCKER_URL?.trim().replace(/\/+$/, "");
  if (!url) throw new Error("未配置 Docker 拓扑服务");
  const res = await fetch(url + path, { signal: AbortSignal.timeout(8000), cache: "no-store" });
  if (!res.ok) throw new Error(`docker HTTP ${res.status}`);
  return res.json() as Promise<T>;
}

export async function listContainers(): Promise<ContainerRow[]> {
  const rows = await docker<Json[]>("/v1.41/containers/json?all=1");
  return rows.map((row) => {
    const settings = (row.NetworkSettings as Json | undefined)?.Networks as Record<string, Json> | undefined;
    const labels = (row.Labels ?? {}) as Record<string, string>;
    const ports = ((row.Ports ?? []) as Json[])
      .filter((port) => port.PublicPort)
      .map((port) => `${port.IP === "::" ? "[::]" : port.IP ?? ""}:${port.PublicPort}→${port.PrivatePort}/${port.Type}`);
    return {
      name: String(((row.Names ?? []) as string[])[0] ?? row.Id).replace(/^\//, ""),
      image: String(row.Image ?? ""),
      state: String(row.State ?? ""),
      status: String(row.Status ?? ""),
      networkMode: String((row.HostConfig as Json | undefined)?.NetworkMode ?? ""),
      networks: Object.entries(settings ?? {}).map(([name, net]) => ({ name, ip: String(net.IPAddress ?? "") })),
      ports: [...new Set(ports)],
      compose: labels["com.docker.compose.project"] ?? null,
    };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

export async function listNetworks(): Promise<NetworkRow[]> {
  const rows = await docker<Json[]>("/v1.41/networks");
  return rows.map((row) => {
    const options = (row.Options ?? {}) as Record<string, string>;
    const config = (((row.IPAM as Json | undefined)?.Config ?? []) as Json[])[0];
    return {
      name: String(row.Name),
      driver: String(row.Driver ?? ""),
      bridge: options["com.docker.network.bridge.name"] ?? null,
      subnet: config?.Subnet ? String(config.Subnet) : null,
    };
  });
}

interface Connection {
  id: string;
  upload: number;
  download: number;
  start: string;
  chains: string[];
  rule: string;
  rulePayload: string;
  metadata: Json;
}

/** Live connections reduced to what the topology draws: who (source), through what (chain), to where. */
export function summarizeConnections(data: { connections?: Connection[] | null; uploadTotal?: number; downloadTotal?: number }) {
  const list = data.connections ?? [];
  const bySource = new Map<string, { count: number; up: number; down: number; chains: Map<string, number> }>();
  const byChain = new Map<string, { count: number; up: number; down: number }>();
  const byHost = new Map<string, { count: number; chain: string; down: number }>();
  for (const c of list) {
    const source = String(c.metadata.sourceIP ?? "?");
    const chain = [...c.chains].reverse().join(" → ") || "?";
    const s = bySource.get(source) ?? { count: 0, up: 0, down: 0, chains: new Map() };
    s.count += 1; s.up += c.upload; s.down += c.download;
    s.chains.set(chain, (s.chains.get(chain) ?? 0) + 1);
    bySource.set(source, s);
    const ch = byChain.get(chain) ?? { count: 0, up: 0, down: 0 };
    ch.count += 1; ch.up += c.upload; ch.down += c.download;
    byChain.set(chain, ch);
    const host = String(c.metadata.host || c.metadata.sniffHost || c.metadata.destinationIP || c.metadata.remoteDestination || "?");
    const h = byHost.get(host) ?? { count: 0, chain, down: 0 };
    h.count += 1; h.down += c.download;
    byHost.set(host, h);
  }
  return {
    total: list.length,
    uploadTotal: data.uploadTotal ?? 0,
    downloadTotal: data.downloadTotal ?? 0,
    sources: [...bySource].map(([ip, s]) => ({ ip, count: s.count, up: s.up, down: s.down,
      chains: [...s.chains].map(([chain, count]) => ({ chain, count })).sort((a, b) => b.count - a.count) }))
      .sort((a, b) => b.count - a.count),
    chains: [...byChain].map(([chain, s]) => ({ chain, ...s })).sort((a, b) => b.count - a.count),
    hosts: [...byHost].map(([host, h]) => ({ host, ...h })).sort((a, b) => b.count - a.count).slice(0, 40),
    recent: list.slice().sort((a, b) => b.start.localeCompare(a.start)).slice(0, 100).map((c) => ({
      id: c.id, start: c.start, source: String(c.metadata.sourceIP ?? ""), host: String(c.metadata.host || c.metadata.destinationIP || ""),
      port: String(c.metadata.destinationPort ?? ""), network: String(c.metadata.network ?? ""),
      chain: [...c.chains].reverse().join(" → "), rule: c.rulePayload ? `${c.rule},${c.rulePayload}` : c.rule, up: c.upload, down: c.download,
    })),
  };
}

export interface ProxyGroup {
  name: string;
  type: string;
  now: string | null;
  all: string[];
}

export interface ProxyNode {
  name: string;
  type: string;
  delay: number | null;
  alive: boolean | null;
  udp: boolean;
}

const GROUP_TYPES = new Set(["Selector", "URLTest", "Fallback", "LoadBalance", "Relay"]);
const BUILTIN = new Set(["DIRECT", "REJECT", "REJECT-DROP", "PASS", "COMPATIBLE", "GLOBAL"]);

export function splitProxies(proxies: Record<string, Json>) {
  const groups: ProxyGroup[] = [];
  const nodes: ProxyNode[] = [];
  for (const [name, proxy] of Object.entries(proxies)) {
    const type = String(proxy.type ?? "");
    if (GROUP_TYPES.has(type)) {
      if (name === "GLOBAL") continue;
      groups.push({ name, type, now: proxy.now ? String(proxy.now) : null, all: (proxy.all ?? []) as string[] });
    } else if (!BUILTIN.has(name) && !["Direct", "Reject", "RejectDrop", "Pass", "PassRule", "Compatible"].includes(type)) {
      const history = (proxy.history ?? []) as { delay: number }[];
      const last = history[history.length - 1];
      nodes.push({ name, type, delay: last ? last.delay : null, alive: typeof proxy.alive === "boolean" ? proxy.alive : null, udp: Boolean(proxy.udp) });
    }
  }
  return { groups, nodes };
}
