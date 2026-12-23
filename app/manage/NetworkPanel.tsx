"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useConfirm } from "@/components/ConfirmDialog";
import { withBase } from "@/lib/base-path";
import { showToast } from "@/lib/toast";
import {
  delayTone,
  filterConnections,
  filterRules,
  formatDelay,
  groupTypeLabel,
  resolveLeafNode,
  type ConnectionRow,
  type DelaySample,
  type ProxyGroupSummary,
  type ProxyNodeSummary,
  type ProxyRuleRow,
} from "@/lib/network-helpers";
import { FuseBar, MihomoConfigEditor, type FuseInfo } from "./MihomoOps";
import { Pager, readJson, usePage } from "./ui";

/**
 * 管理 › 网络: the NAS's mihomo gateway (TUN mode; the LAN's phones route through it too) and the containers
 * behind it. Full proxy management: mode switching, proxy group node switching, group & per-node latency
 * testing, searchable active connections with single/bulk close, paginated rules, fuse protection, config
 * editing, topology and containers.
 */

interface Conns {
  total: number;
  uploadTotal: number;
  downloadTotal: number;
  sources: { ip: string; count: number; up: number; down: number; chains: { chain: string; count: number }[] }[];
  chains: { chain: string; count: number; up: number; down: number }[];
  hosts: { host: string; count: number; chain: string; down: number }[];
  recent: ConnectionRow[];
}
interface Container {
  name: string;
  image: string;
  state: string;
  status: string;
  networkMode: string;
  networks: { name: string; ip: string }[];
  ports: string[];
  compose: string | null;
}
interface Net { name: string; driver: string; bridge: string | null; subnet: string | null }
interface Settled<T> { data?: T; error?: string }

export interface NetworkOverview {
  dashboard: string | null;
  lanPanel?: string | null;
  gateway: {
    version?: string | null;
    error?: string | null;
    mode?: string | null;
    mixedPort?: number | null;
    allowLan?: boolean | null;
    tun?: { enable: boolean; device: string | null; stack: string | null; excludeInterface: string[] | null; routeExclude: string[] | null } | null;
  };
  proxies: Settled<{ groups: ProxyGroupSummary[]; nodes: ProxyNodeSummary[] }>;
  connections: Settled<Conns>;
  rules: Settled<ProxyRuleRow[]>;
  containers: Settled<Container[]>;
  networks: Settled<Net[]>;
  fuse?: FuseInfo;
  configEditable?: boolean;
}

export type NetworkSubTab = "proxies" | "connections" | "rules" | "topology";

const NAS_SELF = "198.18.0.1"; // the TUN's own address: traffic from the NAS itself and its bridged containers
const CONNECTIONS_PER_PAGE = 25;
const RULES_PER_PAGE = 50;

function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}
const isDirect = (chain: string) => chain === "DIRECT" || chain.endsWith("→ DIRECT") || chain.startsWith("DIRECT");
const sourceLabel = (ip: string) => (ip === NAS_SELF ? "NAS 本机 / 容器" : ip.startsWith("192.168.") ? `局域网 ${ip}` : ip);

function toneClass(tone: ReturnType<typeof delayTone>): string {
  if (tone === "ok") return "text-[var(--mg-ok)] border-[var(--mg-ok)]/35";
  if (tone === "warn") return "text-[var(--mg-warn)] border-[var(--mg-warn)]/35";
  if (tone === "bad") return "text-[var(--mg-bad)] border-[var(--mg-bad)]/35";
  return "mg-mute border-[var(--mg-line)]";
}

async function act(body: object) {
  const res = await fetch(withBase("/api/manage/network"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await readJson(res) as Record<string, unknown> & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}

export function NetworkPanel({
  initialData = null,
  initialSubTab = "proxies",
  onDirtyChange,
}: {
  initialData?: NetworkOverview | null;
  initialSubTab?: NetworkSubTab;
  onDirtyChange?: (source: string, dirty: boolean) => void;
} = {}) {
  const { ask, dialog } = useConfirm();
  const [data, setData] = useState<NetworkOverview | null>(initialData);
  const [conns, setConns] = useState<Conns | null>(initialData?.connections.data ?? null);
  const [rate, setRate] = useState<{ up: number; down: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [subTab, setSubTab] = useState<NetworkSubTab>(initialSubTab);
  const [configDirty, setConfigDirty] = useState(false);
  const [liveDelays, setLiveDelays] = useState<Record<string, DelaySample>>({});
  const [openGroups, setOpenGroups] = useState<Set<string>>(() => {
    const firstSel = initialData?.proxies.data?.groups.find((g) => g.type === "Selector")
      ?? initialData?.proxies.data?.groups[0];
    return firstSel ? new Set([firstSel.name]) : new Set();
  });
  const [groupQuery, setGroupQuery] = useState("");
  const [connQuery, setConnQuery] = useState("");
  const [ruleQuery, setRuleQuery] = useState("");
  const [ruleType, setRuleType] = useState("all");
  const last = useRef<{ at: number; up: number; down: number } | null>(null);
  const seededOpen = useRef(Boolean(initialData));

  const load = useCallback(async () => {
    try {
      const res = await fetch(withBase("/api/manage/network"), { cache: "no-store" });
      const body = await readJson(res) as NetworkOverview & { error?: string };
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      setData(body);
      if (body.connections.data) setConns(body.connections.data);
      if (!seededOpen.current && body.proxies.data?.groups?.length) {
        const firstSel = body.proxies.data.groups.find((g) => g.type === "Selector") ?? body.proxies.data.groups[0];
        if (firstSel) setOpenGroups(new Set([firstSel.name]));
        seededOpen.current = true;
      }
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  const refreshConnections = useCallback(async () => {
    try {
      const res = await fetch(withBase("/api/manage/network?part=connections"), { cache: "no-store" });
      const body = await readJson(res) as { connections?: Settled<Conns> };
      const c = body.connections?.data;
      if (!c) return;
      setConns(c);
      const now = Date.now();
      if (last.current && now > last.current.at) {
        const seconds = (now - last.current.at) / 1000;
        setRate({
          up: Math.max(0, (c.uploadTotal - last.current.up) / seconds),
          down: Math.max(0, (c.downloadTotal - last.current.down) / seconds),
        });
      }
      last.current = { at: now, up: c.uploadTotal, down: c.downloadTotal };
    } catch { /* ignore transient poll errors */ }
  }, []);

  useEffect(() => {
    if (!initialData) void load();
  }, [load, initialData]);

  // Live connections every 3 s while the tab is visible; the rate is the change in mihomo's totals.
  useEffect(() => {
    if (initialData) return;
    void refreshConnections();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void refreshConnections();
    }, 3000);
    return () => clearInterval(timer);
  }, [refreshConnections, initialData]);

  const run = async (key: string, body: object, after?: (result: Record<string, unknown>) => void) => {
    setBusy(key);
    setError(null);
    try {
      const result = await act(body);
      after?.(result);
      const actionName = (body as { action: string }).action;
      if (actionName === "select" || actionName === "mode") await load();
      if (actionName === "close" || actionName === "closeAll") await refreshConnections();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
      showToast(`网络操作失败：${msg}`, "bad");
    } finally {
      setBusy(null);
    }
  };

  const groups = useMemo(() => data?.proxies.data?.groups ?? [], [data]);
  const nodes = useMemo(() => data?.proxies.data?.nodes ?? [], [data]);
  const groupsByName = useMemo(() => new Map(groups.map((g) => [g.name, g])), [groups]);
  const nodesByName = useMemo(() => new Map(nodes.map((n) => [n.name, n])), [nodes]);
  const rules = useMemo(() => data?.rules.data ?? [], [data]);
  const containers = data?.containers.data ?? [];
  const bypass = useMemo(() => new Set(data?.gateway.tun?.excludeInterface ?? []), [data]);
  const nets = useMemo(() => new Map((data?.networks.data ?? []).map((n) => [n.name, n])), [data]);

  const filteredGroups = useMemo(() => {
    const q = groupQuery.trim().toLowerCase();
    if (!q) return groups;
    return groups.filter(
      (g) =>
        g.name.toLowerCase().includes(q)
        || (g.now ?? "").toLowerCase().includes(q)
        || g.all.some((m) => m.toLowerCase().includes(q)),
    );
  }, [groups, groupQuery]);

  const filteredConns = useMemo(() => filterConnections(conns?.recent ?? [], connQuery), [conns, connQuery]);
  const connPage = usePage(filteredConns, CONNECTIONS_PER_PAGE, connQuery);

  const ruleTypes = useMemo(() => {
    const set = new Set<string>();
    for (const r of rules) if (r.type) set.add(r.type);
    return [...set].sort();
  }, [rules]);
  const filteredRules = useMemo(() => filterRules(rules, ruleQuery, ruleType), [rules, ruleQuery, ruleType]);
  const rulePage = usePage(filteredRules, RULES_PER_PAGE, `${ruleQuery}:${ruleType}`);

  const delayOf = useCallback((name: string | null): DelaySample => {
    if (!name) return null;
    if (name in liveDelays) return liveDelays[name];
    const leaf = resolveLeafNode(name, groupsByName);
    if (leaf && leaf in liveDelays) return liveDelays[leaf];
    const node = nodesByName.get(name) ?? (leaf ? nodesByName.get(leaf) : undefined);
    return node?.delay && node.delay > 0 ? node.delay : null;
  }, [liveDelays, groupsByName, nodesByName]);

  const selectNode = (groupName: string, member: string) => {
    // Optimistically update current selection for crisp feedback
    setData((prev) => {
      if (!prev?.proxies.data) return prev;
      return {
        ...prev,
        proxies: {
          ...prev.proxies,
          data: {
            ...prev.proxies.data,
            groups: prev.proxies.data.groups.map((g) => (g.name === groupName ? { ...g, now: member } : g)),
          },
        },
      };
    });
    void run(`select:${groupName}:${member}`, { action: "select", group: groupName, name: member }, () => {
      showToast(`${groupName} 已切换至 ${member}`, "ok");
    });
  };

  const testGroupDelay = (groupName: string) => {
    void run(`groupDelay:${groupName}`, { action: "groupDelay", group: groupName }, (res) => {
      const updates: Record<string, DelaySample> = {};
      let okCount = 0;
      for (const [k, v] of Object.entries(res)) {
        if (typeof v === "number" && Number.isFinite(v) && v > 0) {
          updates[k] = v;
          okCount += 1;
        }
      }
      if (Object.keys(updates).length > 0) {
        setLiveDelays((prev) => ({ ...prev, ...updates }));
      }
      showToast(`${groupName} 测速完成（${okCount} 个节点有响应）`, "ok");
    });
  };

  const testNodeDelay = async (nodeName: string) => {
    setBusy(`delay:${nodeName}`);
    setError(null);
    try {
      const res = await act({ action: "delay", name: nodeName });
      const ms = typeof res.delay === "number" && Number.isFinite(res.delay) && res.delay > 0 ? res.delay : "timeout";
      setLiveDelays((prev) => ({ ...prev, [nodeName]: ms }));
      showToast(ms === "timeout" ? `${nodeName} 测速超时` : `${nodeName}：${Math.round(ms)} ms`, ms === "timeout" ? "warn" : "ok");
    } catch {
      setLiveDelays((prev) => ({ ...prev, [nodeName]: "timeout" }));
      showToast(`${nodeName} 测速超时或不可达`, "warn");
    } finally {
      setBusy(null);
    }
  };

  const toggleGroup = (name: string) => {
    setOpenGroups((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const handleConfigDirty = useCallback((source: string, dirty: boolean) => {
    setConfigDirty(dirty);
    onDirtyChange?.(source, dirty);
  }, [onDirtyChange]);

  const switchSubTab = async (next: NetworkSubTab) => {
    if (next === subTab) return;
    if (subTab === "topology" && configDirty) {
      const ok = await ask({
        title: "有未保存的配置修改",
        message: "切换网络子标签会丢失尚未应用的 config.yaml 编辑、节点导入草稿或预检结果，确定离开？",
        confirmLabel: "丢弃并切换",
        danger: true,
      });
      if (!ok) return;
    }
    setSubTab(next);
  };

  if (!data) return <main className="mg-mute px-4 py-6">{error ?? "加载中…"}</main>;
  const gw = data.gateway;

  const subTabs: { id: NetworkSubTab; label: string; count?: number }[] = [
    { id: "proxies", label: "代理组与测速", count: groups.length },
    { id: "connections", label: "活跃连接", count: conns?.total ?? 0 },
    { id: "rules", label: "分流规则", count: rules.length },
    { id: "topology", label: "拓扑与容器" },
  ];

  return (
    <main className="space-y-4 px-4 pb-16 pt-3">
      {error && <p className="rounded border border-[var(--mg-bad)]/40 bg-[var(--mg-card)] px-3 py-2 text-sm text-[var(--mg-bad)]">{error}</p>}

      {/* Gateway summary & mode switch bar */}
      <section className="mg-card flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg p-3 text-sm">
        {gw.error ? <span className="text-[var(--mg-bad)]">mihomo：{gw.error}</span> : (
          <>
            <span><b>mihomo</b> <span className="mg-mute">{gw.version}</span></span>
            <span className="mg-mute">TUN {gw.tun?.enable ? `开（${gw.tun.device}, ${gw.tun.stack}）` : "关"}</span>
            {rate && <span className="tabular-nums">↑ {bytes(rate.up)}/s ↓ {bytes(rate.down)}/s</span>}
            {conns && <span className="mg-mute tabular-nums">{conns.total} 条连接 · 累计 ↑{bytes(conns.uploadTotal)} ↓{bytes(conns.downloadTotal)}</span>}
            <span className="flex items-center gap-1">
              {(["rule", "global", "direct"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  disabled={busy !== null}
                  onClick={async () => {
                    const label = mode === "rule" ? "规则" : mode === "global" ? "全局代理" : "全部直连";
                    if (mode !== gw.mode) {
                      const ok = await ask({
                        title: `切换网关模式为「${label}」？`,
                        message: "局域网内所有经由 NAS 旁路网关的设备都会同步切换。",
                        confirmLabel: "确认切换",
                      });
                      if (!ok) return;
                    }
                    void run("mode", { action: "mode", mode }, () => showToast(`已切换至${mode === "rule" ? "规则" : mode === "global" ? "全局" : "直连"}模式`, "ok"));
                  }}
                  className={`min-h-7 rounded px-2.5 py-0.5 text-xs ${gw.mode === mode ? "bg-[var(--mg-fg)] text-[var(--mg-bg)] font-medium" : "border border-[var(--mg-line)]"}`}
                >
                  {mode === "rule" ? "规则" : mode === "global" ? "全局" : "直连"}
                </button>
              ))}
            </span>
          </>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-2 text-xs">
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void load()}
            className="min-h-7 rounded border border-[var(--mg-line)] px-2 py-0.5 hover:bg-[var(--pb-hover)] disabled:opacity-40"
          >
            刷新
          </button>
          {data.lanPanel && <a href={data.lanPanel} target="_blank" rel="noreferrer" className="underline">局域网与旁路代理 ↗</a>}
          {data.dashboard && <a href={data.dashboard} target="_blank" rel="noreferrer" className="underline">外部面板 ↗</a>}
        </div>
      </section>

      {data.fuse && !gw.error && <FuseBar fuse={data.fuse} groups={groups} onChange={() => void load()} />}

      {/* Sub-view switcher */}
      <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5" role="tablist" aria-label="网络管理分区">
        {subTabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={subTab === t.id}
            onClick={() => void switchSubTab(t.id)}
            className={`min-h-9 shrink-0 whitespace-nowrap rounded-full border px-3.5 py-1 text-sm ${
              subTab === t.id
                ? "border-transparent bg-[var(--mg-fg)] text-[var(--mg-bg)] font-medium"
                : "border-[var(--mg-line)] hover:bg-[var(--pb-hover)]"
            }`}
          >
            {t.label}
            {typeof t.count === "number" && (
              <span className={`ml-1.5 tabular-nums text-xs ${subTab === t.id ? "opacity-80" : "mg-mute"}`}>{t.count}</span>
            )}
          </button>
        ))}
      </div>

      {/* Sub-tab 1: Proxy groups & latency test */}
      {subTab === "proxies" && (
        <section className="space-y-3">
          {data.proxies.error && <p className="text-sm text-[var(--mg-bad)]">读取代理组失败：{data.proxies.error}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="search"
              value={groupQuery}
              onChange={(e) => setGroupQuery(e.target.value)}
              placeholder="搜索代理组或节点名…"
              aria-label="搜索代理组或节点"
              className="min-h-9 min-w-[12rem] flex-1 rounded border border-[var(--mg-line)] bg-[var(--mg-card)] px-3 py-1 text-sm"
            />
            <button
              type="button"
              className="min-h-9 rounded border border-[var(--mg-line)] px-3 text-xs hover:bg-[var(--pb-hover)]"
              onClick={() => {
                if (openGroups.size >= filteredGroups.length) setOpenGroups(new Set());
                else setOpenGroups(new Set(filteredGroups.map((g) => g.name)));
              }}
            >
              {openGroups.size >= filteredGroups.length && filteredGroups.length > 0 ? "全部收起" : "全部展开"}
            </button>
          </div>

          {filteredGroups.length === 0 && (
            <p className="mg-mute text-sm">{groups.length === 0 ? "暂无可用代理组。" : "没有匹配的代理组或节点。"}</p>
          )}

          <div className="space-y-2.5">
            {filteredGroups.map((g) => {
              const expanded = Boolean(groupQuery.trim()) || openGroups.has(g.name);
              const leaf = resolveLeafNode(g.now, groupsByName);
              const currentDelay = delayOf(g.now);
              const isSelector = g.type === "Selector";
              const testingGroup = busy === `groupDelay:${g.name}`;
              const members = groupQuery.trim()
                ? g.all.filter((m) => m.toLowerCase().includes(groupQuery.trim().toLowerCase()) || g.name.toLowerCase().includes(groupQuery.trim().toLowerCase()))
                : g.all;

              return (
                <div key={g.name} className="mg-card rounded-lg">
                  <div className="flex flex-wrap items-center gap-2 px-3 py-2.5 text-sm">
                    <button
                      type="button"
                      aria-expanded={expanded}
                      onClick={() => toggleGroup(g.name)}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    >
                      <span className="mg-mute w-3 shrink-0">{expanded ? "▾" : "▸"}</span>
                      <span className="truncate font-semibold">{g.name}</span>
                      <span className="mg-mute shrink-0 rounded border border-[var(--mg-line)] px-1.5 py-0.5 text-[11px]">
                        {groupTypeLabel(g.type)}
                      </span>
                      <span className="mg-mute min-w-0 truncate text-xs">
                        {g.now ?? "—"}
                        {leaf && leaf !== g.now ? ` → ${leaf}` : ""}
                      </span>
                    </button>

                    <span className={`shrink-0 rounded border px-2 py-0.5 font-mono text-xs tabular-nums ${toneClass(delayTone(currentDelay))}`}>
                      {formatDelay(currentDelay)}
                    </span>

                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => testGroupDelay(g.name)}
                      className="min-h-8 shrink-0 rounded border border-[var(--mg-line)] px-2.5 py-0.5 text-xs hover:bg-[var(--pb-hover)] disabled:opacity-40"
                    >
                      {testingGroup ? "测速中…" : "组测速"}
                    </button>
                  </div>

                  {expanded && (
                    <div className="border-t border-[var(--mg-line)] p-3">
                      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                        {members.map((member) => {
                          const selected = member === g.now;
                          const node = nodesByName.get(member);
                          const sample = delayOf(member);
                          const testingNode = busy === `delay:${member}`;
                          const canTestNode = Boolean(node) || !groupsByName.has(member);
                          return (
                            <div
                              key={member}
                              className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 text-xs ${
                                selected
                                  ? "border-[var(--mg-fg)] bg-[var(--mg-bg)] font-medium"
                                  : "border-[var(--mg-line)] bg-[var(--mg-card)]"
                              }`}
                            >
                              <button
                                type="button"
                                disabled={!isSelector || busy !== null || selected}
                                onClick={() => selectNode(g.name, member)}
                                title={isSelector ? (selected ? "当前使用中" : `切换到 ${member}`) : "自动策略组，不可手动切换"}
                                className="flex min-w-0 flex-1 items-center gap-2 text-left disabled:cursor-default"
                              >
                                <span
                                  className={`inline-block h-2 w-2 shrink-0 rounded-full ${
                                    selected
                                      ? "bg-[var(--mg-ok)]"
                                      : node?.alive === false
                                        ? "bg-[var(--mg-bad)]"
                                        : "bg-[var(--mg-line)]"
                                  }`}
                                />
                                <span className="min-w-0 flex-1">
                                  <span className="block truncate text-[var(--mg-fg)]">{member}</span>
                                  {(node?.type || node?.udp) && (
                                    <span className="mg-mute block truncate font-mono text-[10px]">
                                      {node?.type}{node?.udp ? " · UDP" : ""}
                                    </span>
                                  )}
                                </span>
                              </button>
                              {canTestNode && !["DIRECT", "REJECT", "REJECT-DROP", "PASS"].includes(member) ? (
                                <button
                                  type="button"
                                  disabled={busy !== null}
                                  onClick={() => void testNodeDelay(member)}
                                  title={`测试 ${member} 延迟`}
                                  className={`min-h-7 shrink-0 rounded border px-1.5 py-0.5 font-mono text-[11px] tabular-nums hover:bg-[var(--pb-hover)] disabled:opacity-40 ${toneClass(delayTone(sample))}`}
                                >
                                  {testingNode ? "…" : sample !== null ? formatDelay(sample) : "测速"}
                                </button>
                              ) : sample !== null ? (
                                <span className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[11px] tabular-nums ${toneClass(delayTone(sample))}`}>
                                  {formatDelay(sample)}
                                </span>
                              ) : null}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Sub-tab 2: Active connections with filter & single/all close */}
      {subTab === "connections" && (
        <section className="space-y-3">
          {data.connections.error && <p className="text-sm text-[var(--mg-bad)]">读取连接失败：{data.connections.error}</p>}

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="search"
              value={connQuery}
              onChange={(e) => setConnQuery(e.target.value)}
              placeholder="筛选域名、来源 IP、出口链或规则…"
              aria-label="筛选活跃连接"
              className="min-h-9 min-w-[12rem] flex-1 rounded border border-[var(--mg-line)] bg-[var(--mg-card)] px-3 py-1 text-sm"
            />
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void refreshConnections()}
              className="min-h-9 rounded border border-[var(--mg-line)] px-3 text-xs hover:bg-[var(--pb-hover)] disabled:opacity-40"
            >
              刷新连接
            </button>
            <button
              type="button"
              disabled={busy !== null || !conns?.total}
              onClick={async () => {
                const ok = await ask({
                  title: `断开全部 ${conns?.total ?? 0} 条活跃连接？`,
                  message: "正在进行的下载或长连接会中断并重新建立。",
                  confirmLabel: "全部断开",
                  danger: true,
                });
                if (ok) {
                  void run("closeAll", { action: "closeAll" }, () => showToast("已断开全部活跃连接", "ok"));
                }
              }}
              className="min-h-9 rounded border border-[var(--mg-bad)]/50 px-3 text-xs text-[var(--mg-bad)] hover:bg-[var(--pb-hover)] disabled:opacity-40"
            >
              {busy === "closeAll" ? "断开中…" : "全部断开"}
            </button>
          </div>

          {conns && conns.sources.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="mg-mute">按来源快筛：</span>
              {connQuery && (
                <button
                  type="button"
                  onClick={() => setConnQuery("")}
                  className="rounded-full border border-[var(--mg-line)] px-2.5 py-0.5 hover:bg-[var(--pb-hover)]"
                >
                  全部
                </button>
              )}
              {conns.sources.slice(0, 8).map((s) => (
                <button
                  key={s.ip}
                  type="button"
                  onClick={() => setConnQuery(connQuery === s.ip ? "" : s.ip)}
                  className={`rounded-full border px-2.5 py-0.5 tabular-nums ${
                    connQuery === s.ip
                      ? "border-transparent bg-[var(--mg-fg)] text-[var(--mg-bg)]"
                      : "border-[var(--mg-line)] hover:bg-[var(--pb-hover)]"
                  }`}
                >
                  {sourceLabel(s.ip)} ({s.count})
                </button>
              ))}
            </div>
          )}

          <p className="mg-mute text-xs tabular-nums">
            显示 {filteredConns.length} 条最近活跃连接（网关总计 {conns?.total ?? 0} 条）
          </p>

          {connPage.items.length === 0 ? (
            <p className="mg-mute text-sm">没有匹配的活跃连接。</p>
          ) : (
            <ul className="space-y-2">
              {connPage.items.map((c) => {
                const direct = isDirect(c.chain);
                const closing = busy === `close:${c.id}`;
                return (
                  <li key={c.id} className="mg-card flex items-center gap-3 rounded-lg px-3 py-2 text-xs">
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate font-mono text-sm font-medium text-[var(--mg-fg)]">
                          {c.host || "—"}{c.port ? `:${c.port}` : ""}
                        </span>
                        {c.network && (
                          <span className="mg-mute rounded border border-[var(--mg-line)] px-1 py-0.2 font-mono text-[10px] uppercase">
                            {c.network}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="mg-mute">{sourceLabel(c.source)}</span>
                        <span className={direct ? "mg-mute" : "text-[var(--mg-ok)]"}>{c.chain || "—"}</span>
                      </div>
                      <div className="mg-mute flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-[11px] tabular-nums">
                        <span className="truncate">{c.rule || "—"}</span>
                        <span>↑ {bytes(c.up)} · ↓ {bytes(c.down)}</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={busy !== null || !c.id}
                      onClick={() => void run(`close:${c.id}`, { action: "close", id: c.id }, () => showToast(`已断开 ${c.host || c.id}`, "ok"))}
                      className="min-h-8 shrink-0 rounded border border-[var(--mg-line)] px-2.5 text-xs hover:bg-[var(--pb-hover)] disabled:opacity-40"
                    >
                      {closing ? "断开中…" : "断开"}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          <Pager {...connPage} unit="条连接" />
        </section>
      )}

      {/* Sub-tab 3: Rules list with search, type filter & pagination */}
      {subTab === "rules" && (
        <section className="space-y-3">
          {data.rules.error && <p className="text-sm text-[var(--mg-bad)]">读取分流规则失败：{data.rules.error}</p>}

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="search"
              value={ruleQuery}
              onChange={(e) => setRuleQuery(e.target.value)}
              placeholder="搜索规则域名、IP、出口或类型…"
              aria-label="搜索分流规则"
              className="min-h-9 min-w-[12rem] flex-1 rounded border border-[var(--mg-line)] bg-[var(--mg-card)] px-3 py-1 text-sm"
            />
            <select
              value={ruleType}
              onChange={(e) => setRuleType(e.target.value)}
              aria-label="规则类型"
              className="min-h-9 rounded border border-[var(--mg-line)] bg-[var(--mg-card)] px-2.5 py-1 text-sm text-[var(--mg-fg)]"
            >
              <option value="all">全部类型 ({rules.length})</option>
              {ruleTypes.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </div>

          <p className="mg-mute text-xs tabular-nums">
            匹配 {filteredRules.length} / 共 {rules.length} 条规则（每页 {RULES_PER_PAGE} 条）
          </p>

          {rulePage.items.length === 0 ? (
            <p className="mg-mute text-sm">没有匹配的分流规则。</p>
          ) : (
            <div className="mg-card divide-y divide-[var(--mg-line)] rounded-lg text-xs">
              {rulePage.items.map((r, i) => (
                <div key={`${r.type}:${r.payload}:${r.proxy}:${rulePage.page * RULES_PER_PAGE + i}`} className="flex flex-wrap items-center gap-2 px-3 py-2">
                  <span className="mg-mute w-10 shrink-0 font-mono tabular-nums">#{rulePage.page * RULES_PER_PAGE + i + 1}</span>
                  <span className="shrink-0 rounded border border-[var(--mg-line)] px-1.5 py-0.5 font-mono text-[11px]">{r.type}</span>
                  <span className="min-w-0 flex-1 break-all font-mono text-[var(--mg-fg)]">{r.payload || "（默认匹配）"}</span>
                  <span className={`shrink-0 rounded border px-2 py-0.5 text-[11px] font-medium ${
                    isDirect(r.proxy) ? "mg-mute border-[var(--mg-line)]" : "border-[var(--mg-ok)]/35 text-[var(--mg-ok)]"
                  }`}>
                    {r.proxy}
                  </span>
                </div>
              ))}
            </div>
          )}
          <Pager {...rulePage} unit="条规则" />
        </section>
      )}

      {/* Sub-tab 4: Topology, config editor & containers */}
      {subTab === "topology" && (
        <div className="space-y-5">
          <Topology conns={conns} groups={groups} containers={containers} bypass={bypass} nets={nets} />
          {data.configEditable && <MihomoConfigEditor groups={groups} defaultGroup={data.fuse?.group ?? null} onApplied={() => void load()} onDirtyChange={handleConfigDirty} />}
          <section>
            <h2 className="mb-2 font-medium">容器与网络</h2>
            {data.containers.error && <p className="text-sm text-[var(--mg-warn)]">读不到容器列表：{data.containers.error}</p>}
            <ContainerGroups containers={containers} bypass={bypass} nets={nets} />
          </section>
        </div>
      )}
      {dialog}
    </main>
  );
}

function ContainerGroups({ containers, bypass, nets }: { containers: Container[]; bypass: Set<string>; nets: Map<string, Net> }) {
  const lanes = new Map<string, Container[]>();
  for (const c of containers) {
    const keys = c.networkMode === "host" ? ["host"] : c.networks.length ? c.networks.map((n) => n.name) : [c.networkMode || "none"];
    for (const key of keys) lanes.set(key, [...(lanes.get(key) ?? []), c]);
  }
  const ordered = [...lanes].sort(([a], [b]) => (a === "host" ? -1 : b === "host" ? 1 : a.localeCompare(b)));
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {ordered.map(([name, list]) => {
        const net = nets.get(name);
        const skipsTun = Boolean(net?.bridge && bypass.has(net.bridge));
        return (
          <div key={name} className="mg-card rounded-lg p-3 text-sm">
            <div className="mb-1 flex flex-wrap items-center gap-2">
              <b>{name === "host" ? "host 网络（与 NAS 共用）" : name}</b>
              {net?.subnet && <span className="mg-mute font-mono text-xs">{net.subnet}</span>}
              {net?.bridge && <span className="mg-mute font-mono text-xs">{net.bridge}</span>}
              {skipsTun
                ? <span className="rounded bg-[var(--mg-ok)]/15 px-1.5 text-xs text-[var(--mg-ok)]">绕过 TUN，直连</span>
                : <span className="rounded bg-[var(--mg-line)] px-1.5 text-xs">经 mihomo TUN</span>}
            </div>
            <ul className="space-y-0.5">
              {list.map((c) => (
                <li key={c.name} className="flex flex-wrap items-center gap-x-2">
                  <span className={`inline-block h-1.5 w-1.5 rounded-full ${c.state === "running" ? "bg-[var(--mg-ok)]" : "bg-[var(--mg-bad)]"}`} />
                  <span>{c.name}</span>
                  <span className="mg-mute font-mono text-xs">{c.networks.find((n) => n.name === name)?.ip}</span>
                  {c.ports.length > 0 && <span className="mg-mute font-mono text-xs">{c.ports.join(" ")}</span>}
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </div>
  );
}

/**
 * Who goes out through what: sources (LAN devices routing via the NAS, and the NAS with its containers) into the
 * mihomo gateway, out by chain; containers on a bypassed bridge go straight out without mihomo. Line width
 * follows live connection counts.
 */
function Topology({ conns, groups, containers, bypass, nets }: {
  conns: Conns | null; groups: ProxyGroupSummary[]; containers: Container[]; bypass: Set<string>; nets: Map<string, Net>;
}) {
  const sources = (conns?.sources ?? []).slice(0, 8);
  const chains = (conns?.chains ?? []).slice(0, 6);
  const bypassed = containers.filter((c) => c.networks.some((n) => {
    const net = nets.get(n.name);
    return net?.bridge && bypass.has(net.bridge);
  }));
  const rowH = 34;
  const activeRows = Math.max(sources.length, chains.length, 1);
  const mainHeight = Math.max(activeRows * rowH, 68);
  const topPad = 24;
  const gwY = topPad + mainHeight / 2;
  const statusY = !conns ? gwY + 46 : null;
  const bypassY = bypassed.length > 0 ? Math.max(topPad + activeRows * rowH + 22, statusY ? statusY + 26 : gwY + 46) : null;
  const height = Math.max(
    topPad + mainHeight + 16,
    statusY ? statusY + 18 : 0,
    bypassY ? bypassY + 24 : 0,
  );
  const W = 760;
  const x = { src: 10, srcW: 170, gw: 300, gwW: 160, out: 560, outW: 190 };
  const maxCount = Math.max(1, ...sources.map((s) => s.count), ...chains.map((c) => c.count));
  const width = (n: number) => 1.5 + (n / maxCount) * 9;
  const sy = (i: number) => topPad + i * rowH + rowH / 2;
  const selector = groups.find((g) => g.type === "Selector");
  const selectorSummary = selector ? `${selector.name.replace(/^\S+\s/, "")} → ${selector.now ?? "—"}` : "";

  return (
    <section className="mg-card rounded-lg p-3 sm:p-2">
      {/* Compact vertical topology for narrow viewports (e.g. 390px mobile / embed=1) */}
      <div className="space-y-2 text-xs sm:hidden" aria-label="网络拓扑">
        <div className="space-y-1">
          <div className="mg-mute font-medium">来源</div>
          {!conns ? (
            <p className="mg-mute rounded border border-dashed border-[var(--mg-line)] px-2.5 py-2 text-center">读取连接中…</p>
          ) : sources.length === 0 ? (
            <p className="mg-mute rounded border border-dashed border-[var(--mg-line)] px-2.5 py-2 text-center">暂无活跃连接</p>
          ) : (
            <div className="grid gap-1">
              {sources.map((s) => (
                <div key={s.ip} className="flex items-center justify-between gap-2 rounded border border-[var(--mg-line)] bg-[var(--mg-bg)] px-2.5 py-1.5">
                  <span className="min-w-0 truncate">{sourceLabel(s.ip)}</span>
                  <span className="mg-mute shrink-0 tabular-nums">{s.count}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="mg-mute text-center leading-none" aria-hidden="true">↓</div>

        <div className="rounded-lg border border-[var(--mg-fg)] bg-[var(--mg-card)] px-3 py-2 text-center">
          <div className="font-semibold">mihomo · TUN</div>
          {selectorSummary && <div className="mg-mute mt-0.5 truncate">{selectorSummary}</div>}
        </div>

        <div className="mg-mute text-center leading-none" aria-hidden="true">↓</div>

        <div className="space-y-1">
          <div className="mg-mute font-medium">出口</div>
          {!conns ? (
            <p className="mg-mute rounded border border-dashed border-[var(--mg-line)] px-2.5 py-2 text-center">读取连接中…</p>
          ) : chains.length === 0 ? (
            <p className="mg-mute rounded border border-dashed border-[var(--mg-line)] px-2.5 py-2 text-center">暂无活跃出口</p>
          ) : (
            <div className="grid gap-1">
              {chains.map((c) => {
                const direct = isDirect(c.chain);
                return (
                  <div
                    key={c.chain}
                    className={`flex items-center justify-between gap-2 rounded border bg-[var(--mg-bg)] px-2.5 py-1.5 ${direct ? "border-[var(--mg-line)]" : "border-[var(--mg-ok)]"}`}
                  >
                    <span className="min-w-0 truncate">{c.chain}</span>
                    <span className="mg-mute shrink-0 tabular-nums">{c.count}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {bypassed.length > 0 && (
          <div className="rounded border border-dashed border-[var(--mg-warn)] bg-[var(--mg-bg)] px-2.5 py-2">
            <div className="font-medium text-[var(--mg-warn)]">直连（不经 mihomo）</div>
            <div className="mt-0.5 break-words">{bypassed.map((c) => c.name).join("、")}</div>
          </div>
        )}
      </div>

      {/* Horizontal SVG topology for wider viewports (>= 640px) */}
      <div className="hidden overflow-x-auto sm:block">
        <svg viewBox={`0 0 ${W} ${height}`} className="block h-auto w-full" role="img" aria-label="网络拓扑">
          <style>{`.t{font:12px system-ui,"PingFang SC","Microsoft YaHei",sans-serif;fill:var(--mg-fg)} .m{fill:var(--mg-mute);font-size:11px}`}</style>
          <text x={x.src} y={14} className="t m">来源</text>
          <text x={x.gw} y={14} className="t m">NAS 网关</text>
          <text x={x.out} y={14} className="t m">出口</text>
          {sources.map((s, i) => (
            <g key={s.ip}>
              <path d={`M${x.src + x.srcW},${sy(i)} C${x.gw - 60},${sy(i)} ${x.gw - 60},${gwY} ${x.gw},${gwY}`} fill="none"
                stroke="var(--mg-line)" strokeWidth={width(s.count)} />
              <rect x={x.src} y={sy(i) - 12} width={x.srcW} height={24} rx={6} fill="var(--mg-bg)" stroke="var(--mg-line)" />
              <text x={x.src + 8} y={sy(i) + 4} className="t">{sourceLabel(s.ip)}</text>
              <text x={x.src + x.srcW - 8} y={sy(i) + 4} className="t m" textAnchor="end">{s.count}</text>
            </g>
          ))}
          {chains.map((c, i) => {
            const direct = isDirect(c.chain);
            return (
              <g key={c.chain}>
                <path d={`M${x.gw + x.gwW},${gwY} C${x.out - 60},${gwY} ${x.out - 60},${sy(i)} ${x.out},${sy(i)}`} fill="none"
                  stroke={direct ? "var(--mg-line)" : "var(--mg-ok)"} strokeOpacity={direct ? 1 : 0.6} strokeWidth={width(c.count)} />
                <rect x={x.out} y={sy(i) - 12} width={x.outW} height={24} rx={6} fill="var(--mg-bg)" stroke={direct ? "var(--mg-line)" : "var(--mg-ok)"} />
                <text x={x.out + 8} y={sy(i) + 4} className="t">{c.chain.length > 24 ? c.chain.slice(0, 23) + "…" : c.chain}</text>
                <text x={x.out + x.outW - 8} y={sy(i) + 4} className="t m" textAnchor="end">{c.count}</text>
              </g>
            );
          })}
          <rect x={x.gw} y={gwY - 26} width={x.gwW} height={52} rx={8} fill="var(--mg-card)" stroke="var(--mg-fg)" />
          <text x={x.gw + x.gwW / 2} y={gwY - 6} className="t" textAnchor="middle" fontWeight={600}>mihomo · TUN</text>
          <text x={x.gw + x.gwW / 2} y={gwY + 12} className="t m" textAnchor="middle">{selectorSummary}</text>
          {statusY !== null && <text x={W / 2} y={statusY} className="t m" textAnchor="middle">读取连接中…</text>}
          {bypassY !== null && (
            <g>
              <path d={`M${x.src + x.srcW},${bypassY} C${x.gw},${bypassY + 12} ${x.out - 120},${bypassY} ${x.out},${bypassY}`} fill="none" stroke="var(--mg-warn)" strokeDasharray="5 4" strokeWidth={2} />
              <rect x={x.src} y={bypassY - 12} width={x.srcW} height={24} rx={6} fill="var(--mg-bg)" stroke="var(--mg-warn)" />
              <text x={x.src + 8} y={bypassY + 4} className="t">{bypassed.map((c) => c.name).join("、").slice(0, 22)}</text>
              <rect x={x.out} y={bypassY - 12} width={x.outW} height={24} rx={6} fill="var(--mg-bg)" stroke="var(--mg-warn)" />
              <text x={x.out + 8} y={bypassY + 4} className="t">直连（不经 mihomo）</text>
            </g>
          )}
        </svg>
      </div>
    </section>
  );
}
