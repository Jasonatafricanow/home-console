"use client";

import { withBase } from "@/lib/base-path";
import { detectClientGatewayMode, type GatewayMode } from "@/lib/gateway-mode";
import { RequirementsNote } from "./RequirementsNote";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { CONSOLE_NAVIGATE_EVENT } from "@/components/CommandPalette";
import { showToast } from "@/lib/toast";
import { MountsPanel } from "./MountsPanel";
import { ModelsPanel } from "./ModelsPanel";
import { NetworkPanel } from "./NetworkPanel";
import { OverviewPanel } from "./OverviewPanel";
import { VaultPanel } from "./VaultPanel";
import { Pager, readJson, usePage } from "./ui";
import { UsagePanel } from "./UsagePanel";
import { PanelHub, PANEL_HUB_HEIGHT } from "@/components/PanelHub";
import { LogoutButton } from "@/components/LogoutButton";
import { DiagnosticsPanel } from "./DiagnosticsPanel";
import { AuditPanel } from "./AuditPanel";
import { AtlasPanel } from "./AtlasPanel";
import { DirectInput } from "@/components/vault/DirectInput";
import { MemoryScopeList } from "@/components/MemoryScopeList";
import type { MemoryPartialResult } from "@/lib/memory-forget-types";

interface Artifact {
  key: string;
  ref: string;
  name: string;
  size: number;
  modified: string;
  kind: "image" | "video" | "audio" | "document" | "code" | "other";
  kept: boolean;
  sessionIds: string[];
  cleanup?: "orphaned" | "stale";
}

interface SessionRow {
  id: string;
  agentId?: string;
  agentName?: string;
  name?: string;
  firstMessage: string;
  modified: string;
}

interface Listing {
  roots: string[];
  staleDays: number;
  memoryConfigured: boolean;
  truncated?: boolean;
  sessions: SessionRow[];
  artifacts: Artifact[];
}

interface DeleteFailure { id: string; fileName: string; error: string }
interface MemorySummary { configured: boolean; scopes?: string[]; count: number; items: { id: string; text: string }[]; detached: { id: string; text: string }[] }
interface Preview {
  sessions: string[];
  memory?: MemorySummary;
  memoryError?: string;
  memoryPartial?: MemoryPartialResult;
  artifacts: Artifact[];
}

type Filter = "all" | "cleanup" | "kept" | "unlinked";
type KindFilter = "all" | "image" | "document" | "code" | "other";
const KIND_LABEL: Record<KindFilter, string> = { all: "全部类型", image: "图片", document: "文档", code: "代码", other: "其他" };
const kindOf = (a: Artifact): KindFilter => (a.kind === "image" || a.kind === "document" || a.kind === "code" ? a.kind : "other");

export type ManageTab = "overview" | "artifacts" | "sessions" | "mounts" | "models" | "usage" | "diagnostics" | "audit" | "network" | "vault" | "atlas" | "direct";
const GLOBAL_TABS: ReadonlySet<ManageTab> = new Set(["audit", "network", "atlas"]);

// One nav entry per area; 会话与产物 and 记录 each hold two views, switched inside the page.
const NAV: { label: string; tabs: readonly ManageTab[]; global?: boolean }[] = [
  { label: "总览与专员", tabs: ["overview"] },
  { label: "模型", tabs: ["models"] },
  { label: "Key 与用量", tabs: ["usage"] },
  { label: "记录", tabs: ["diagnostics", "audit"] },
  { label: "网络", tabs: ["network"], global: true },
  { label: "保险柜", tabs: ["vault"] },
  { label: "会话与产物", tabs: ["artifacts", "sessions"] },
  { label: "内核", tabs: ["mounts"] },
  { label: "记忆图谱", tabs: ["atlas"], global: true },
];
// The open-items list moved into the workbench (11-29): one to-do system, the 需求 project there.
const REQUIREMENTS = "/app/workbench/projects?project=prj-8d6e12b5daba469f98a7fbcddbbc5c82";
const SUB: Partial<Record<ManageTab, [ManageTab, string][]>> = Object.fromEntries(
  ([[["artifacts", "交互产物"], ["sessions", "删除会话"]], [["diagnostics", "工具报错"], ["audit", "改动与睡眠 · 全局"]]] as [ManageTab, string][][])
    .flatMap((views) => views.map(([t]) => [t, views])));

const ARTIFACTS_PER_PAGE = 30;
const SESSION_GROUPS_PER_PAGE = 20;

const fileUrl = (key: string) => withBase(`/api/manage/artifacts/file?key=${encodeURIComponent(key)}`);

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

function day(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function sessionTitle(session: SessionRow | undefined): string {
  if (!session) return "（会话已删除）";
  return session.name || session.firstMessage.slice(0, 40) || session.id.slice(0, 8);
}

async function post(body: object, agentId?: string | null) {
  const q = agentId ? `?agent=${encodeURIComponent(agentId)}` : "";
  const res = await fetch(`/api/manage/artifacts${q}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await readJson(res) as { error?: string; checkpoint?: { error?: string } };
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}

interface ConsoleAgent { id: string; name: string; live: boolean }

export interface ManageClientProps {
  initialEmbed?: boolean;
  initialTab?: ManageTab;
  initialAgent?: string;
  initialVaultRequest?: string | null;
  gatewayMode?: GatewayMode;
}

export function ManageClient({
  initialEmbed = false,
  initialTab = "overview",
  initialAgent = "",
  initialVaultRequest = null,
  gatewayMode,
}: ManageClientProps) {
  const effectiveGatewayMode = gatewayMode ?? detectClientGatewayMode();
  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.dataset.gateway = effectiveGatewayMode;
    }
  }, [effectiveGatewayMode]);
  const [data, setData] = useState<Listing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<ManageTab>(initialTab);
  const [tabReady, setTabReady] = useState(true);
  const [embed, setEmbed] = useState(initialEmbed);
  const [agentList, setAgentList] = useState<ConsoleAgent[]>([]);
  const [agentId, setAgentId] = useState<string>(initialAgent);
  const [vaultRequest, setVaultRequest] = useState<string | null>(initialVaultRequest);
  const [artifactQuery, setArtifactQuery] = useState("");
  const [sessionQuery, setSessionQuery] = useState("");
  const dirtySourcesRef = useRef<Set<string>>(new Set());
  const [dirtyCount, setDirtyCount] = useState(0);
  const [pendingLeaveAction, setPendingLeaveAction] = useState<(() => void) | null>(null);

  const handleDirtyChange = useCallback((source: string, dirty: boolean) => {
    const set = dirtySourcesRef.current;
    if (dirty) set.add(source);
    else set.delete(source);
    setDirtyCount(set.size);
  }, []);

  useEffect(() => {
    if (dirtyCount === 0) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirtyCount]);

  const applySelectTab = useCallback((next: ManageTab) => {
    dirtySourcesRef.current.clear();
    setDirtyCount(0);
    setTab(next);
    if (next !== "vault") setVaultRequest(null);
    const url = new URL(window.location.href);
    if (next === "overview") url.searchParams.delete("tab");
    else url.searchParams.set("tab", next);
    if (next !== "vault") url.searchParams.delete("request");
    window.history.replaceState(null, "", url);
  }, []);

  const applySelectAgent = useCallback((nextAgent: string) => {
    dirtySourcesRef.current.clear();
    setDirtyCount(0);
    setAgentId(nextAgent);
    setData(null);
    const url = new URL(window.location.href);
    if (nextAgent) url.searchParams.set("agent", nextAgent);
    else url.searchParams.delete("agent");
    window.history.replaceState(null, "", url);
  }, []);

  const selectTab = useCallback((next: ManageTab) => {
    if (next === tab) return;
    if (dirtySourcesRef.current.size > 0) {
      setPendingLeaveAction(() => () => applySelectTab(next));
      return;
    }
    applySelectTab(next);
  }, [tab, applySelectTab]);

  const selectAgent = useCallback((nextAgent: string) => {
    if (nextAgent === agentId) return;
    if (dirtySourcesRef.current.size > 0) {
      setPendingLeaveAction(() => () => applySelectAgent(nextAgent));
      return;
    }
    applySelectAgent(nextAgent);
  }, [agentId, applySelectAgent]);

  useEffect(() => {
    const onNav = (ev: Event) => {
      const detail = (ev as CustomEvent<{ kind?: string; tab?: ManageTab; agent?: string }>).detail;
      if (detail?.kind !== "manage") return;
      const run = () => {
        if (detail.agent) applySelectAgent(detail.agent);
        if (detail.tab) applySelectTab(detail.tab);
      };
      if (dirtySourcesRef.current.size > 0) {
        setPendingLeaveAction(() => run);
      } else {
        run();
      }
    };
    window.addEventListener(CONSOLE_NAVIGATE_EVENT, onNav);
    return () => window.removeEventListener(CONSOLE_NAVIGATE_EVENT, onNav);
  }, [applySelectAgent, applySelectTab]);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const value = params.get("tab");
    const ag = params.get("agent") ?? initialAgent;
    if (params.has("embed")) setEmbed(params.get("embed") === "1");
    if (ag) setAgentId(ag);
    if (value === "vault") { setTab("vault"); setVaultRequest(params.get("request")); }
    if (value === "roadmap") { window.location.replace(new URL(REQUIREMENTS, window.location.origin).href); return; }
    if (value === "overview" || value === "artifacts" || value === "mounts" || value === "sessions" || value === "models" || value === "usage" || value === "diagnostics" || value === "audit" || value === "network" || value === "atlas" || value === "direct") setTab(value);
    setTabReady(true);
    fetch("/api/agents", { cache: "no-store" })
      .then((res) => (res.ok ? readJson(res) : null))
      .then((body) => {
        const list = (body as { agents?: ConsoleAgent[] } | null)?.agents ?? [];
        setAgentList(list);
        if (!ag && list[0]?.id) setAgentId(list[0].id);
      })
      .catch(() => {});
  }, [initialAgent]);
  const [filter, setFilter] = useState<Filter>("all");
  const [groupBy, setGroupBy] = useState<"session" | "day">("day");
  const [kindFilter, setKindFilter] = useState<KindFilter>("all");
  const [openGroups, setOpenGroups] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [preview, setPreview] = useState<{
    session: SessionRow;
    data?: Preview;
    error?: string;
    files: Set<string>;
    deleteResult?: { deleted: string[]; failed: DeleteFailure[]; memory?: MemorySummary; memoryPartial?: MemoryPartialResult };
  } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!confirmDelete && !preview) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (confirmDelete) setConfirmDelete(false);
        else if (preview && !busy) setPreview(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [confirmDelete, preview, busy]);

  const load = useCallback(async () => {
    try {
      const q = agentId ? `?agent=${encodeURIComponent(agentId)}` : "";
      const res = await fetch(`/api/manage/artifacts${q}`, { cache: "no-store" });
      const body = await readJson(res) as Listing & { error?: string };
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      setData(body);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [agentId]);
  useEffect(() => {
    if (tabReady && (tab === "artifacts" || tab === "sessions")) void load();
  }, [tabReady, tab, agentId, load]);

  const sessionsById = useMemo(() => new Map((data?.sessions ?? []).map((s) => [s.id, s])), [data]);
  const counts = useMemo(() => {
    const list = data?.artifacts ?? [];
    return {
      all: list.length,
      cleanup: list.filter((a) => a.cleanup).length,
      kept: list.filter((a) => a.kept).length,
      unlinked: list.filter((a) => a.sessionIds.length === 0).length,
    };
  }, [data]);
  const shown = useMemo(() => {
    const q = artifactQuery.trim().toLowerCase();
    return (data?.artifacts ?? []).filter((a) => {
      if (kindFilter !== "all" && kindOf(a) !== kindFilter) return false;
      if (filter === "cleanup" && !a.cleanup) return false;
      if (filter === "kept" && !a.kept) return false;
      if (filter === "unlinked" && a.sessionIds.length !== 0) return false;
      if (!q) return true;
      const titles = a.sessionIds.map((sid) => sessionTitle(sessionsById.get(sid)));
      return [a.name, a.ref, ...titles].some((v) => v.toLowerCase().includes(q));
    });
  }, [data, filter, kindFilter, artifactQuery, sessionsById]);
  const groupKey = useCallback((a: Artifact) => (groupBy === "day" ? day(a.modified) : (a.sessionIds[0] ?? "")), [groupBy]);
  const ordered = useMemo(() => {
    const totals = new Map<string, { count: number; bytes: number; newest: string }>();
    for (const a of shown) {
      const t = totals.get(groupKey(a)) ?? { count: 0, bytes: 0, newest: "" };
      t.count += 1; t.bytes += a.size; if (a.modified > t.newest) t.newest = a.modified;
      totals.set(groupKey(a), t);
    }
    const list = [...shown].sort((a, b) => {
      const ga = totals.get(groupKey(a))!.newest, gb = totals.get(groupKey(b))!.newest;
      return gb.localeCompare(ga) || groupKey(a).localeCompare(groupKey(b)) || b.modified.localeCompare(a.modified);
    });
    return { list, totals };
  }, [shown, groupKey]);
  const artifactPage = usePage(ordered.list, ARTIFACTS_PER_PAGE, `${filter}:${groupBy}:${kindFilter}:${artifactQuery}`);
  const allGroups = useMemo(() => {
    const map = new Map<string, Artifact[]>();
    for (const a of groupBy === "session" ? ordered.list : artifactPage.items) map.set(groupKey(a), [...(map.get(groupKey(a)) ?? []), a]);
    return [...map.entries()];
  }, [groupBy, ordered.list, artifactPage.items, groupKey]);
  const groupPage = usePage(allGroups, SESSION_GROUPS_PER_PAGE, `${filter}:${groupBy}:${kindFilter}:${artifactQuery}`);
  const groups = groupBy === "session" ? groupPage.items : allGroups;
  const toggleGroup = (group: string) => setOpenGroups((prev) => {
    const next = new Set(prev);
    if (next.has(group)) next.delete(group); else next.add(group);
    return next;
  });
  const sortedSessions = useMemo(() => {
    const q = sessionQuery.trim().toLowerCase();
    const list = [...(data?.sessions ?? [])].sort((a, b) => b.modified.localeCompare(a.modified));
    if (!q) return list;
    return list.filter((s) =>
      [s.id, s.name, s.firstMessage, s.agentName].some((v) => v && v.toLowerCase().includes(q)),
    );
  }, [data, sessionQuery]);
  const sessionPage = usePage(sortedSessions, 20, sessionQuery);
  const selectedArtifacts = (data?.artifacts ?? []).filter((a) => selected.has(a.key));
  const deletable = selectedArtifacts.filter((a) => !a.kept);

  const toggle = (key: string) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  const act = async (action: "keep" | "unkeep" | "delete", keys: string[]) => {
    if (keys.length === 0) return;
    setBusy(true);
    try {
      const result = await post({ action, keys }, agentId);
      setSelected(new Set());
      await load();
      if (result.checkpoint?.error) {
        const msg = `文件已删除，但检查点历史还没清理（下次删除时会重试）：${result.checkpoint.error}`;
        setError(msg);
        showToast(msg, "warn");
      } else {
        const verb = action === "keep" ? "已保留" : action === "unkeep" ? "已取消保留" : "已删除";
        showToast(`${verb} ${keys.length} 个文件`, "ok");
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
      showToast(msg, "bad");
    } finally {
      setBusy(false);
      setConfirmDelete(false);
    }
  };

  const openPreview = async (session: SessionRow) => {
    setPreview({ session, files: new Set() });
    try {
      const q = session.agentId ? `?agent=${encodeURIComponent(session.agentId)}` : "";
      const res = await fetch(`/api/manage/sessions/${encodeURIComponent(session.id)}/delete-preview${q}`, { cache: "no-store" });
      const body = await readJson(res) as Preview & { error?: string };
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      setPreview({ session, data: body, files: new Set(body.artifacts.map((a) => a.key)) });
    } catch (e) {
      setPreview({ session, error: e instanceof Error ? e.message : String(e), files: new Set() });
    }
  };

  const deleteSession = async () => {
    if (!preview?.data) return;
    setBusy(true);
    try {
      const q = preview.session.agentId ? `?agent=${encodeURIComponent(preview.session.agentId)}` : "";
      const targets = preview.deleteResult?.failed.length
        ? [...new Set(preview.deleteResult.failed.map((f) => f.id))]
        : [preview.session.id];
      const deletedSet = new Set<string>(preview.deleteResult?.deleted ?? []);
      const attempted = new Set<string>();
      const remainingFailed: DeleteFailure[] = [];
      let rememberedMemory = preview.deleteResult?.memory;
      let memoryPartial: MemoryPartialResult | undefined;
      let fatalError: string | undefined;

      try {
        for (const targetId of targets) {
          const res = await fetch(`/api/sessions/${encodeURIComponent(targetId)}${q}`, { method: "DELETE" });
          attempted.add(targetId);
          const body = await readJson(res) as {
            error?: string; deleted?: string[]; failed?: DeleteFailure[]; memory?: MemorySummary; memoryPartial?: MemoryPartialResult;
          };
          if (!rememberedMemory && body.memory) rememberedMemory = body.memory;
          if (body.memoryPartial) memoryPartial = body.memoryPartial;
          for (const id of body.deleted ?? []) deletedSet.add(id);
          if (!res.ok) {
            if (Array.isArray(body.failed) && body.failed.length > 0) {
              remainingFailed.push(...body.failed);
            } else if (res.status !== 404 || targets.length === 1) {
              fatalError = body.error ?? `HTTP ${res.status}`;
              break;
            }
          }
        }
      } catch (e) {
        fatalError = e instanceof Error ? e.message : String(e);
      }

      const carriedFailed = (preview.deleteResult?.failed ?? []).filter((f) => !attempted.has(f.id) && !deletedSet.has(f.id));
      const allFailed = [...remainingFailed, ...carriedFailed];

      if (fatalError || memoryPartial) {
        setPreview((p) => p && {
          ...p,
          error: fatalError ? `删除未完成：${fatalError}` : p.error,
          deleteResult: { deleted: [...deletedSet], failed: allFailed, memory: rememberedMemory, memoryPartial },
        });
        if (deletedSet.size > 0) await load();
        return;
      }

      if (allFailed.length > 0) {
        setPreview((p) => p && {
          ...p,
          error: undefined,
          deleteResult: { deleted: [...deletedSet], failed: allFailed, memory: rememberedMemory },
        });
        if (deletedSet.size > 0) await load();
        return;
      }

      const result = preview.files.size > 0 ? await post({ action: "delete", keys: [...preview.files] }, agentId) : null;
      setPreview(null);
      await load();
      if (result?.checkpoint?.error) {
        const msg = `文件已删除，但检查点历史还没清理（下次删除时会重试）：${result.checkpoint.error}`;
        setError(msg);
        showToast(msg, "warn");
      } else {
        showToast("会话已删除", "ok");
      }
    } catch (e) {
      setPreview((p) => p && { ...p, error: `删除失败，会话未删除：${e instanceof Error ? e.message : String(e)}` });
    } finally {
      setBusy(false);
    }
  };

  const chip = (value: Filter, label: string, count: number) => (
    <button key={value} type="button" onClick={() => setFilter(value)}
      className={`min-h-9 shrink-0 whitespace-nowrap rounded-full px-3 py-1 text-sm border ${filter === value ? "bg-[var(--mg-fg)] text-[var(--mg-bg)] border-transparent" : "border-[var(--mg-line)]"}`}>
      {label} {count}
    </button>
  );

  const multiAgent = useMemo(() => new Set((data?.sessions ?? []).map((s) => s.agentId).filter(Boolean)).size > 1, [data]);
  const isGlobalTab = GLOBAL_TABS.has(tab);

  const activeAgentObj = agentList.find((a) => a.id === agentId) ?? agentList[0];
  const agentName = activeAgentObj?.name || "Primary Agent";

  return (
    // The app shell keeps html/body one screen tall with overflow hidden: this page scrolls itself.
    <>
    {!embed && <PanelHub active="manage" gatewayMode={effectiveGatewayMode} />}
    <div className="mg overflow-y-auto overscroll-contain" style={{ height: embed ? "100dvh" : `calc(100dvh - ${PANEL_HUB_HEIGHT})` }}>
      <style>{`
        .mg { --mg-header:${embed ? "0px" : "3.25rem"}; --mg-bg:var(--pb-bg); --mg-fg:var(--pb-ink); --mg-mute:var(--pb-muted); --mg-line:var(--pb-line); --mg-card:var(--pb-panel); --mg-warn:var(--pb-warn); --mg-ok:var(--pb-ok); --mg-bad:var(--pb-bad);
              background:var(--mg-bg); color:var(--mg-fg); font-family:var(--pb-font); }
        .mg-card { background:var(--mg-card); border:1px solid var(--mg-line); }
        .mg-mute { color:var(--mg-mute); }
      `}</style>
      {!embed && (
      <header className="sticky top-0 z-10 flex h-[var(--mg-header)] items-center gap-2 border-b border-[var(--mg-line)] bg-[var(--mg-bg)] px-3 sm:px-4">
        <h1 className="hidden shrink-0 text-lg font-semibold sm:block">管理</h1>
        {agentList.length > 1 && (
          isGlobalTab ? (
            <span
              className="shrink-0 whitespace-nowrap rounded-full border border-[var(--mg-line)] px-2.5 py-1 text-xs text-[var(--mg-mute)]"
              title="当前页面为全局共享视图，不随身份切换"
            >
              全局共享
            </span>
          ) : (
            <div className="flex shrink-0 items-center gap-0.5 rounded-full border border-[var(--mg-line)] p-0.5 text-xs">
              {agentList.map((a) => (
                <button key={a.id} type="button" onClick={() => selectAgent(a.id)}
                  className={`min-h-7 rounded-full px-2.5 py-0.5 ${agentId === a.id ? "bg-[var(--mg-fg)] text-[var(--mg-bg)] font-medium" : "text-[var(--mg-mute)]"}`}>
                  {a.name}
                </button>
              ))}
            </div>
          )
        )}
        <nav className="no-scrollbar flex min-w-0 items-center gap-1 overflow-x-auto">
          {NAV.map(({ label, tabs, global }) => (
            <button key={label} type="button" onClick={() => selectTab(tabs[0])}
              title={global ? "全局共享视图（不区分身份）" : undefined}
              className={`min-h-10 whitespace-nowrap rounded px-3 py-1.5 text-sm sm:min-h-8 ${(tabs as readonly string[]).includes(tab) ? "bg-[var(--mg-line)] font-medium" : ""}`}>
              {label}
            </button>
          ))}
        </nav>
        <RequirementsNote boardUrl={REQUIREMENTS} />
        <LogoutButton variant="header" gatewayMode={effectiveGatewayMode} />
      </header>
      )}
      {SUB[tab] && (
        <div className="no-scrollbar flex gap-1.5 overflow-x-auto px-4 pt-3">
          {SUB[tab]!.map(([value, label]) => (
            <button key={value} type="button" onClick={() => selectTab(value)}
              className={`min-h-9 shrink-0 whitespace-nowrap rounded-full border px-3.5 py-1 text-sm ${tab === value ? "border-transparent bg-[var(--mg-fg)] text-[var(--mg-bg)]" : "border-[var(--mg-line)]"}`}>{label}</button>
          ))}
        </div>
      )}
      {data && !data.memoryConfigured && (tab === "artifacts" || tab === "sessions") && <p className="px-4 pt-2 text-xs text-[var(--mg-warn)]">未配置 MR-Mem：删会话不会删记忆</p>}
      {data?.truncated && (tab === "artifacts" || tab === "sessions") && <p className="px-4 pt-2 text-xs text-[var(--mg-warn)]">产物目录单次扫描已达上限（5000 个/目录），部分较后文件未全部列出</p>}

      {error && (tab === "artifacts" || tab === "sessions") && <p className="px-4 py-2 text-sm text-[var(--mg-bad)]">{error}</p>}
      {!data && !error && (tab === "artifacts" || tab === "sessions") && <p className="mg-mute px-4 py-6">加载中…</p>}

      {data && tab === "artifacts" && (
        <main className="px-4 pb-24 pt-3">
          {data.roots.length === 0 && <p className="mg-mute">暂未配置产物目录。</p>}
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <input
              type="search"
              value={artifactQuery}
              onChange={(e) => setArtifactQuery(e.target.value)}
              placeholder="搜索产物文件名、路径或所属会话…"
              aria-label="搜索交互产物"
              className="mg-card min-h-9 min-w-[13rem] flex-1 rounded px-3 py-1 text-sm sm:max-w-sm"
            />
          </div>
          <div className="no-scrollbar -mx-4 flex items-center gap-2 overflow-x-auto px-4 pb-1">
            {chip("all", "全部", counts.all)}
            {chip("cleanup", "待清理", counts.cleanup)}
            {chip("kept", "已保留", counts.kept)}
            {chip("unlinked", "未关联会话", counts.unlinked)}
            <select value={kindFilter} onChange={(e) => setKindFilter(e.target.value as KindFilter)} aria-label="类型"
              className="mg-card ml-auto min-h-9 shrink-0 rounded px-2 py-1 text-sm">
              {(Object.keys(KIND_LABEL) as KindFilter[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
            </select>
            <select value={groupBy} onChange={(e) => setGroupBy(e.target.value as "session" | "day")} aria-label="分组"
              className="mg-card min-h-9 shrink-0 rounded px-2 py-1 text-sm">
              <option value="day">按日期</option>
              <option value="session">按会话</option>
            </select>
          </div>
          {filter === "cleanup" && (
            <p className="mg-mute mt-2 text-sm">
              没保留，并且没有会话再引用它，或者已经超过 {data.staleDays} 天。不会自动删除，勾选后再删。
              {counts.cleanup > 0 && (
                <button type="button" className="ml-2 underline" onClick={() => setSelected(new Set(shown.map((a) => a.key)))}>全选这些</button>
              )}
            </p>
          )}
          {groups.map(([group, items]) => {
            const folded = groupBy === "session" && !openGroups.has(group);
            const heading = (
              <>
                {groupBy === "session" && <span className="mg-mute mr-1 inline-block w-3">{folded ? "▸" : "▾"}</span>}
                {groupBy === "day" ? group : group ? sessionTitle(sessionsById.get(group)) : "未关联会话"}
                <span className="mg-mute ml-2 font-normal">{ordered.totals.get(group)?.count ?? items.length} 个 · {size(ordered.totals.get(group)?.bytes ?? 0)}</span>
              </>
            );
            return (
            <section key={group} className={groupBy === "session" ? "mt-2" : "mt-5"}>
              <h2 className="mb-2 text-sm font-medium">
                {groupBy === "session"
                  ? <button type="button" aria-expanded={!folded} className="w-full text-left" onClick={() => toggleGroup(group)}>{heading}</button>
                  : heading}
              </h2>
              {!folded && <div className="grid grid-cols-3 gap-2 sm:gap-3 sm:[grid-template-columns:repeat(auto-fill,minmax(150px,1fr))]">
                {items.map((a) => (
                  <div key={a.key} className={`mg-card overflow-hidden rounded-lg ${selected.has(a.key) ? "ring-2 ring-[var(--mg-fg)]" : ""}`}>
                    <button type="button" className="block aspect-square w-full bg-[var(--mg-line)]" onClick={() => toggle(a.key)} title={a.ref}>
                      {a.kind === "image"
                        ? <img src={fileUrl(a.key)} alt={a.name} loading="lazy" className="h-full w-full object-cover" />
                        : <span className="mg-mute flex h-full items-center justify-center text-sm uppercase">{a.name.split(".").pop()}</span>}
                    </button>
                    <div className="space-y-0.5 p-1.5 text-xs sm:space-y-1 sm:p-2">
                      <div className="flex min-w-0 items-center gap-1">
                        <input type="checkbox" checked={selected.has(a.key)} onChange={() => toggle(a.key)} aria-label={`选择 ${a.name}`} />
                        <a href={fileUrl(a.key)} target="_blank" rel="noreferrer" className="truncate underline-offset-2 hover:underline" title={a.name}>{a.name}</a>
                      </div>
                      <div className="mg-mute truncate">{size(a.size)}<span className="hidden sm:inline"> · {day(a.modified)}</span></div>
                      {groupBy === "day" && <div className="mg-mute hidden truncate sm:block">{a.sessionIds.length ? sessionTitle(sessionsById.get(a.sessionIds[0])) : "未关联会话"}{a.sessionIds.length > 1 ? ` 等 ${a.sessionIds.length} 个` : ""}</div>}
                      <div>
                        {a.kept && <span className="text-[var(--mg-ok)]">已保留</span>}
                        {a.cleanup === "orphaned" && <span className="text-[var(--mg-warn)]">无会话引用</span>}
                        {a.cleanup === "stale" && <span className="text-[var(--mg-warn)]">超过 {data.staleDays} 天</span>}
                      </div>
                    </div>
                  </div>
                ))}
              </div>}
            </section>
            );
          })}
          {groupBy === "session" ? <Pager {...groupPage} unit="个会话" /> : <Pager {...artifactPage} unit="个文件" />}
          {shown.length === 0 && data.roots.length > 0 && <p className="mg-mute mt-6">这里没有文件。</p>}

          {selected.size > 0 && (
            <div className="mg-card fixed inset-x-0 bottom-0 z-10 flex flex-wrap items-center gap-2 border-t px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
              <span className="text-sm">已选 {selected.size} 个 · {size(selectedArtifacts.reduce((n, a) => n + a.size, 0))}</span>
              <button type="button" disabled={busy} className="rounded border border-[var(--mg-line)] px-3 py-1 text-sm" onClick={() => act("keep", [...selected])}>保留</button>
              <button type="button" disabled={busy} className="rounded border border-[var(--mg-line)] px-3 py-1 text-sm" onClick={() => act("unkeep", [...selected])}>取消保留</button>
              <button type="button" disabled={busy || deletable.length === 0} className="rounded bg-[var(--mg-bad)] px-3 py-1 text-sm text-white disabled:opacity-40" onClick={() => setConfirmDelete(true)}>删除</button>
              <button type="button" className="mg-mute ml-auto text-sm" onClick={() => setSelected(new Set())}>取消选择</button>
            </div>
          )}
          {confirmDelete && (
            <div className="fixed inset-0 z-20 flex items-center justify-center bg-black/40 p-4">
              <div className="mg-card w-full max-w-md rounded-lg p-4">
                <p>删除 {deletable.length} 个文件（{size(deletable.reduce((n, a) => n + a.size, 0))}）？删除后不能恢复。</p>
                {selectedArtifacts.length > deletable.length && <p className="mg-mute mt-1 text-sm">{selectedArtifacts.length - deletable.length} 个已保留的文件不会删。</p>}
                <div className="mt-4 flex justify-end gap-2">
                  <button type="button" className="rounded px-3 py-1" onClick={() => setConfirmDelete(false)}>取消</button>
                  <button type="button" disabled={busy} className="rounded bg-[var(--mg-bad)] px-3 py-1 text-white" onClick={() => act("delete", deletable.map((a) => a.key))}>删除</button>
                </div>
              </div>
            </div>
          )}
        </main>
      )}

      {tab === "overview" && <OverviewPanel key={`overview:${agentId}`} agentId={agentId} onNavigateTab={selectTab} gatewayMode={effectiveGatewayMode} />}
      {tab === "mounts" && <MountsPanel key={`mounts:${agentId}`} agentId={agentId} agentName={agentName} embed={embed} />}
      {tab === "models" && <ModelsPanel key={`models:${agentId}`} agentId={agentId} agentName={agentName} onDirtyChange={handleDirtyChange} />}
      {tab === "usage" && <UsagePanel key={`usage:${agentId}`} agentId={agentId} agentName={agentName} />}
      {tab === "diagnostics" && <DiagnosticsPanel key={`diag:${agentId}`} agentId={agentId} agentName={agentName} />}
      {tab === "audit" && <AuditPanel />}
      {tab === "network" && <NetworkPanel onDirtyChange={handleDirtyChange} />}
      {tab === "atlas" && <AtlasPanel embed={embed} />}
      {tab === "vault" && <VaultPanel key={`vault:${agentId}`} requestId={vaultRequest} agentId={agentId} agentName={agentName} />}
      {tab === "direct" && (
        <main className="px-3 pb-10 pt-3">
          <DirectInput key={`direct:${agentId}`} active compact={embed} agentId={agentId || null} agentName={agentName} />
        </main>
      )}

      {data && tab === "sessions" && (
        <main className="px-4 pb-10 pt-3">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <input
              type="search"
              value={sessionQuery}
              onChange={(e) => setSessionQuery(e.target.value)}
              placeholder="搜索会话标题、首条消息或会话 ID…"
              aria-label="搜索会话"
              className="mg-card min-h-9 min-w-[13rem] flex-1 rounded px-3 py-1 text-sm sm:max-w-sm"
            />
            <span className="mg-mute text-xs">共 {sortedSessions.length} 个会话</span>
          </div>
          {sortedSessions.length === 0 ? (
            <p className="mg-mute text-sm">{sessionQuery.trim() ? `没有匹配「${sessionQuery.trim()}」的会话。` : "暂无会话。"}</p>
          ) : (
            <ul className="divide-y divide-[var(--mg-line)]">
            {sessionPage.items.map((s) => {
              const linked = data.artifacts.filter((a) => a.sessionIds.includes(s.id)).length;
              return (
                <li key={`${s.agentId ?? ""}:${s.id}`} className="flex items-center gap-3 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="truncate">{multiAgent && s.agentName ? <span className="mg-mute mr-1.5 rounded border border-[var(--mg-line)] px-1 text-xs">{s.agentName}</span> : null}{sessionTitle(s)}</div>
                    <div className="mg-mute text-xs">{day(s.modified)} · 引用 {linked} 个文件</div>
                  </div>
                  <button type="button" className="min-h-9 shrink-0 rounded border border-[var(--mg-line)] px-3 text-sm" onClick={() => openPreview(s)}>删除…</button>
                </li>
              );
            })}
            </ul>
          )}
          <Pager {...sessionPage} unit="个会话" />
        </main>
      )}

      <ConfirmDialog
        open={pendingLeaveAction !== null}
        title="离开当前页面？"
        message="当前页面有尚未保存的修改，切换后未保存的内容将会丢失。"
        confirmLabel="放弃修改并离开"
        cancelLabel="留在此页"
        danger
        onConfirm={() => {
          const fn = pendingLeaveAction;
          setPendingLeaveAction(null);
          fn?.();
        }}
        onCancel={() => setPendingLeaveAction(null)}
      />

      {preview && (
        <div className="fixed inset-0 z-20 flex items-center justify-center bg-black/40 p-4">
          <div className="mg-card max-h-[85vh] w-full max-w-lg overflow-auto rounded-lg p-4">
            <h2 className="font-medium">删除「{sessionTitle(preview.session)}」</h2>
            {!preview.data && !preview.error && <p className="mg-mute mt-3">正在列出会一起删掉的内容…</p>}
            {preview.error && <p className="mt-3 text-sm text-[var(--mg-bad)]">{preview.error}</p>}
            {preview.deleteResult && (
              <div className="mt-3 space-y-2 rounded border border-[var(--mg-bad)] p-3 text-sm">
                {preview.deleteResult.memory?.configured && (
                  <p>
                    已执行 MR-Mem 遗忘：删除 {preview.deleteResult.memory.count} 条记忆
                    {preview.deleteResult.memory.detached.length > 0 ? `，保留并剥离来源 ${preview.deleteResult.memory.detached.length} 条` : ""}
                    {preview.deleteResult.memory.scopes?.length ? `（集合：${preview.deleteResult.memory.scopes.join("、")}）` : ""}
                  </p>
                )}
                {preview.deleteResult.memoryPartial && (
                  <div>
                    <p>
                      各记忆集合执行情况（已删除 {preview.deleteResult.memoryPartial.count} 条
                      {preview.deleteResult.memoryPartial.detached.length > 0 ? `，保留并剥离来源 ${preview.deleteResult.memoryPartial.detached.length} 条` : ""}）：
                    </p>
                    <MemoryScopeList partial={preview.deleteResult.memoryPartial} tone="mg" />
                  </div>
                )}
                {preview.deleteResult.deleted.length > 0 && <p>已删除 {preview.deleteResult.deleted.length} 个会话文件。</p>}
                {preview.deleteResult.failed.length > 0 && (
                  <div className="text-[var(--mg-bad)]">
                    <p>以下会话文件未能删除，可解除占用后重试（勾选产物将在剩余文件删除后处理）：</p>
                    <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs">
                      {preview.deleteResult.failed.map((f) => <li key={`${f.id}:${f.fileName}`}>{f.fileName}：{f.error}</li>)}
                    </ul>
                  </div>
                )}
              </div>
            )}
            {preview.data && !preview.deleteResult && (
              <div className="mt-3 space-y-3 text-sm">
                {preview.data.sessions.length > 1 && <p>连同它下面的 {preview.data.sessions.length - 1} 个子会话。</p>}
                <div>
                  {preview.data.memoryError
                    ? (
                      <div className="space-y-1">
                        <p className="text-[var(--mg-bad)]">读不到 MR-Mem（{preview.data.memoryError}），现在删除会被拒绝。</p>
                        {preview.data.memoryPartial && <MemoryScopeList partial={preview.data.memoryPartial} dryRun tone="mg" />}
                      </div>
                    )
                    : !preview.data.memory?.configured
                      ? <p className="mg-mute">未配置 MR-Mem，不会删除记忆。</p>
                      : <>
                          {preview.data.memory.scopes?.length ? (
                            <p className="mg-mute mb-1 text-xs">作用集合：{preview.data.memory.scopes.join("、")}</p>
                          ) : null}
                          <details>
                            <summary>会删除 {preview.data.memory.count} 条记忆</summary>
                            <ul className="mg-mute mt-1 list-disc space-y-1 pl-5">
                              {preview.data.memory.items.map((m) => <li key={m.id}>{m.text || m.id}</li>)}
                            </ul>
                          </details>
                          {preview.data.memory.detached.length > 0 && (
                            <details>
                              <summary>{preview.data.memory.detached.length} 条也来自其他会话，保留，只去掉这个来源</summary>
                              <ul className="mg-mute mt-1 list-disc space-y-1 pl-5">
                                {preview.data.memory.detached.map((m) => <li key={m.id}>{m.text || m.id}</li>)}
                              </ul>
                            </details>
                          )}
                        </>}
                </div>
                <div>
                  <p>只有这个会话引用、没保留的文件 {preview.data.artifacts.length} 个{preview.data.artifacts.length > 0 ? "（勾选的会一起删）" : ""}：</p>
                  <ul className="mt-1 space-y-1">
                    {preview.data.artifacts.map((a) => (
                      <li key={a.key} className="flex items-center gap-2">
                        <input type="checkbox" checked={preview.files.has(a.key)} aria-label={`一起删除 ${a.name}`}
                          onChange={() => setPreview((p) => {
                            if (!p) return p;
                            const files = new Set(p.files);
                            if (files.has(a.key)) files.delete(a.key); else files.add(a.key);
                            return { ...p, files };
                          })} />
                        {a.kind === "image" && <img src={fileUrl(a.key)} alt="" className="h-8 w-8 rounded object-cover" />}
                        <a href={fileUrl(a.key)} target="_blank" rel="noreferrer" className="truncate hover:underline">{a.name}</a>
                        <span className="mg-mute ml-auto">{size(a.size)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
                <p className="mg-mute">删除后不能恢复。</p>
              </div>
            )}
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" className="rounded px-3 py-1" onClick={() => setPreview(null)}>取消</button>
              <button type="button" disabled={busy || !preview.data || Boolean(preview.data.memoryError)}
                className="rounded bg-[var(--mg-bad)] px-3 py-1 text-white disabled:opacity-40" onClick={deleteSession}>
                {preview.deleteResult?.failed.length ? "重试删除剩余文件" : preview.deleteResult || preview.error ? "重试删除" : `删除会话${preview.files.size > 0 ? `和 ${preview.files.size} 个文件` : ""}`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
    </>
  );
}
