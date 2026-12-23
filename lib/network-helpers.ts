export interface ProxyGroupSummary {
  name: string;
  type: string;
  now: string | null;
  all: string[];
}

export interface ProxyNodeSummary {
  name: string;
  type: string;
  delay: number | null;
  alive: boolean | null;
  udp: boolean;
}

export interface ConnectionRow {
  id: string;
  start: string;
  source: string;
  host: string;
  port: string;
  network: string;
  chain: string;
  rule: string;
  up: number;
  down: number;
}

export interface ProxyRuleRow {
  type: string;
  payload: string;
  proxy: string;
}

export type DelaySample = number | "timeout" | null;

export const GROUP_TYPE_LABELS: Record<string, string> = {
  Selector: "手动",
  URLTest: "测速优选",
  Fallback: "容灾",
  LoadBalance: "负载均衡",
  Relay: "链式",
};

export function groupTypeLabel(type: string): string {
  return GROUP_TYPE_LABELS[type] ?? type;
}

/** Follows nested proxy group selections down to the leaf node name without infinite loops. */
export function resolveLeafNode(
  name: string | null,
  groupsByName: ReadonlyMap<string, ProxyGroupSummary>,
  maxDepth = 8,
): string | null {
  let current = name;
  const seen = new Set<string>();
  for (let depth = 0; depth < maxDepth && current; depth++) {
    if (seen.has(current)) break;
    seen.add(current);
    const group = groupsByName.get(current);
    if (!group || !group.now) break;
    current = group.now;
  }
  return current;
}

export function delayTone(sample: DelaySample): "ok" | "warn" | "bad" | "muted" {
  if (sample === "timeout") return "bad";
  if (typeof sample !== "number" || !Number.isFinite(sample) || sample <= 0) return "muted";
  if (sample <= 250) return "ok";
  if (sample <= 550) return "warn";
  return "bad";
}

export function formatDelay(sample: DelaySample): string {
  if (sample === "timeout") return "超时";
  if (typeof sample !== "number" || !Number.isFinite(sample) || sample <= 0) return "—";
  return `${Math.round(sample)} ms`;
}

export function filterConnections(items: readonly ConnectionRow[], query: string): ConnectionRow[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...items];
  return items.filter(
    (c) =>
      c.host.toLowerCase().includes(q)
      || c.source.toLowerCase().includes(q)
      || c.chain.toLowerCase().includes(q)
      || c.rule.toLowerCase().includes(q)
      || c.network.toLowerCase().includes(q)
      || c.port.toLowerCase().includes(q),
  );
}

export function filterRules(
  rules: readonly ProxyRuleRow[],
  query: string,
  typeFilter = "all",
): ProxyRuleRow[] {
  const q = query.trim().toLowerCase();
  return rules.filter((r) => {
    if (typeFilter !== "all" && r.type !== typeFilter) return false;
    if (!q) return true;
    return (
      r.payload.toLowerCase().includes(q)
      || r.proxy.toLowerCase().includes(q)
      || r.type.toLowerCase().includes(q)
    );
  });
}
