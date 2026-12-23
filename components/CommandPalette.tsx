"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { withBase } from "@/lib/base-path";
import { detectClientGatewayMode, type GatewayMode } from "@/lib/gateway-mode";
import { THEME_LABELS, applyThemeMode, type ThemeMode } from "@/lib/theme";
import { showToast } from "@/lib/toast";

export const COMMAND_PALETTE_OPEN_EVENT = "homehub-cmdk-open";
export const CONSOLE_NAVIGATE_EVENT = "homehub-console-nav";

export function openCommandPalette(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(COMMAND_PALETTE_OPEN_EVENT));
}

export interface PaletteCommand {
  id: string;
  group: string;
  label: string;
  hint?: string;
  keywords: string;
  run: () => void;
}

interface PaletteAgent {
  id: string;
  name: string;
  live: boolean;
}

interface PaletteSession {
  id: string;
  title?: string;
  firstMessage?: string;
  modified?: string;
}

const MANAGE_ITEMS: readonly { tab: string; label: string; keywords: string }[] = [
  { tab: "overview", label: "管理 › 总览与专员", keywords: "overview specialists 专员 总览" },
  { tab: "models", label: "管理 › 模型配置", keywords: "models provider 模型 路由" },
  { tab: "usage", label: "管理 › Key 与用量", keywords: "usage keys gemini 账单 用量 密钥" },
  { tab: "diagnostics", label: "管理 › 工具报错诊断", keywords: "diagnostics errors 报错 诊断" },
  { tab: "audit", label: "管理 › 改动与睡眠（全局）", keywords: "audit sleep 审计 改动 睡眠" },
  { tab: "network", label: "管理 › 旁路代理与网络", keywords: "network proxy mihomo 网络 代理" },
  { tab: "vault", label: "管理 › 保险柜与直接输入", keywords: "vault secret card login 保险柜" },
  { tab: "artifacts", label: "管理 › 交互产物", keywords: "artifacts files 产物 文件" },
  { tab: "sessions", label: "管理 › 删除会话", keywords: "sessions delete 会话 删除" },
  { tab: "mounts", label: "管理 › 内核、工具与技能挂载", keywords: "mounts kernel skills 内核 技能" },
  { tab: "atlas", label: "管理 › 记忆图谱", keywords: "atlas memory 记忆 图谱" },
];

export interface ExternalPaletteItem {
  readonly id: string;
  readonly label: string;
  readonly href: string;
  readonly keywords: string;
}

const ZHONGSHU_EXTERNAL_ITEMS: readonly ExternalPaletteItem[] = [
  { id: "ext-portal", label: "直达 › HomeHub 统一门户", href: "/", keywords: "portal home 门户 首页" },
  { id: "ext-workbench", label: "直达 › 工作台 WorkBench", href: "/app/workbench/", keywords: "workbench todo task 工作台 验收" },
  { id: "ext-health", label: "直达 › 家庭健康", href: "/app/health/", keywords: "health band nutrition 健康 手环" },
  { id: "ext-desktop", label: "直达 › 家里桌面 (noVNC)", href: "/app/desktop/vnc.html?path=app/desktop/websockify&autoconnect=1&resize=scale", keywords: "desktop vnc novnc 桌面 远程" },
  { id: "ext-proxy", label: "直达 › 旁路代理面板", href: "/app/proxypanel/", keywords: "proxypanel metacubexd 代理" },
  { id: "ext-fluxdown", label: "直达 › 下载中心", href: "/app/fluxdown/", keywords: "fluxdown download 下载" },
  { id: "ext-ow", label: "直达 › MR 观察窗", href: "/ow/agent/", keywords: "ow observer 观察窗 心智" },
  { id: "ext-atlas", label: "直达 › 记忆图谱", href: "/app/atlas-me/", keywords: "atlas memory 记忆 图谱" },
];

const FNOS_EXTERNAL_ITEMS: readonly ExternalPaletteItem[] = [
  { id: "ext-portal-fnos", label: "直达 › HomeHub 统一门户", href: "/app/homehub-portal/", keywords: "portal home 门户 首页" },
  { id: "ext-workbench", label: "直达 › 工作台 WorkBench", href: "/app/workbench/", keywords: "workbench todo task 工作台 验收" },
  { id: "ext-nutrition", label: "直达 › 家庭营养与健康", href: "/app/nutrition/", keywords: "health nutrition 营养 健康" },
  { id: "ext-proxy", label: "直达 › 旁路代理面板", href: "/app/proxypanel/", keywords: "proxypanel metacubexd 代理" },
];

export const MAX_PALETTE_VISIBLE = 40;

export function externalItemsForGateway(mode: GatewayMode): readonly ExternalPaletteItem[] {
  if (mode === "zhongshu") return ZHONGSHU_EXTERNAL_ITEMS;
  if (mode === "fnos") return FNOS_EXTERNAL_ITEMS;
  return [];
}

export function clampPaletteIndex(index: number, totalCount: number, maxVisible: number = MAX_PALETTE_VISIBLE): number {
  const cap = Math.min(totalCount, maxVisible);
  if (cap <= 0) return 0;
  return Math.max(0, Math.min(cap - 1, index));
}

export function filterPaletteCommands(commands: readonly PaletteCommand[], query: string): PaletteCommand[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...commands];
  const tokens = q.split(/\s+/).filter(Boolean);
  return commands.filter((cmd) => {
    const haystack = `${cmd.group} ${cmd.label} ${cmd.hint ?? ""} ${cmd.keywords}`.toLowerCase();
    return tokens.every((tok) => haystack.includes(tok));
  });
}

export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [agents, setAgents] = useState<PaletteAgent[]>([]);
  const [sessions, setSessions] = useState<PaletteSession[]>([]);
  const [gatewayMode, setGatewayMode] = useState<GatewayMode>("direct");
  const inputRef = useRef<HTMLInputElement>(null);

  const close = useCallback(() => {
    setOpen(false);
    setQuery("");
    setSelectedIdx(0);
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((prev) => !prev);
      } else if (e.key === "Escape") {
        setOpen((prev) => {
          if (prev) {
            e.preventDefault();
            setQuery("");
            setSelectedIdx(0);
          }
          return false;
        });
      }
    };
    const onOpenEvent = () => setOpen(true);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener(COMMAND_PALETTE_OPEN_EVENT, onOpenEvent);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener(COMMAND_PALETTE_OPEN_EVENT, onOpenEvent);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    setGatewayMode(detectClientGatewayMode());
    requestAnimationFrame(() => inputRef.current?.focus());
    fetch("/api/agents", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { agents?: PaletteAgent[] } | null) => {
        if (Array.isArray(body?.agents)) setAgents(body.agents);
      })
      .catch(() => {});
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const currentAgent = new URLSearchParams(window.location.search).get("agent")
      || localStorage.getItem("console-agent")
      || agents[0]?.id
      || "";
    if (!currentAgent) return;
    const timer = setTimeout(() => {
      const qParam = query.trim() ? `&q=${encodeURIComponent(query.trim())}` : "";
      fetch(`/api/sessions?agent=${encodeURIComponent(currentAgent)}${qParam}`, { cache: "no-store" })
        .then((res) => (res.ok ? res.json() : null))
        .then((body: { sessions?: PaletteSession[] } | null) => {
          if (Array.isArray(body?.sessions)) setSessions(body.sessions.slice(0, 8));
        })
        .catch(() => {});
    }, query.trim() ? 180 : 0);
    return () => clearTimeout(timer);
  }, [open, query, agents]);

  const navigateManage = useCallback((tab: string, agent?: string) => {
    const isManage = window.location.pathname.endsWith("/manage");
    if (isManage) {
      window.dispatchEvent(new CustomEvent(CONSOLE_NAVIGATE_EVENT, { detail: { kind: "manage", tab, agent } }));
      return;
    }
    const qs = new URLSearchParams();
    if (tab && tab !== "overview") qs.set("tab", tab);
    if (agent) qs.set("agent", agent);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    window.location.href = withBase(`/manage${suffix}`);
  }, []);

  const navigateChat = useCallback((agent?: string, session?: string | null) => {
    const isChat = window.location.pathname.endsWith("/chat");
    if (isChat) {
      window.dispatchEvent(new CustomEvent(CONSOLE_NAVIGATE_EVENT, { detail: { kind: "chat", agent, session } }));
      return;
    }
    const qs = new URLSearchParams();
    if (agent) qs.set("agent", agent);
    if (session) qs.set("session", session);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    window.location.href = withBase(`/chat${suffix}`);
  }, []);

  const commands = useMemo<PaletteCommand[]>(() => {
    const out: PaletteCommand[] = [];
    const currentAgent = typeof window !== "undefined"
      ? (new URLSearchParams(window.location.search).get("agent") || localStorage.getItem("console-agent") || agents[0]?.id || "")
      : "";

    for (const a of agents) {
      out.push({
        id: `agent-chat-${a.id}`,
        group: "切换身份",
        label: `切到 ${a.name} · 实时对话`,
        hint: a.live ? "在线" : "只读",
        keywords: `agent switch chat ${a.id} ${a.name} 切换 身份 对话`,
        run: () => {
          navigateChat(a.id, null);
          showToast(`已切换至 ${a.name}`, "info");
        },
      });
      out.push({
        id: `agent-manage-${a.id}`,
        group: "切换身份",
        label: `切到 ${a.name} · 管理总览`,
        hint: a.id,
        keywords: `agent switch manage ${a.id} ${a.name} 管理`,
        run: () => {
          navigateManage("overview", a.id);
          showToast(`已切换管理身份：${a.name}`, "info");
        },
      });
    }

    for (const s of sessions) {
      const title = (s.title || s.firstMessage || s.id).trim().slice(0, 48);
      out.push({
        id: `session-${s.id}`,
        group: "历史会话",
        label: title || s.id.slice(0, 8),
        hint: s.modified ? s.modified.slice(0, 10) : "会话",
        keywords: `session chat ${s.id} ${title}`,
        run: () => navigateChat(currentAgent || undefined, s.id),
      });
    }

    for (const item of MANAGE_ITEMS) {
      out.push({
        id: `manage-${item.tab}`,
        group: "管理面板",
        label: item.label,
        hint: item.tab,
        keywords: item.keywords,
        run: () => navigateManage(item.tab),
      });
    }

    (["system", "light", "dark"] as ThemeMode[]).forEach((mode) => {
      out.push({
        id: `theme-${mode}`,
        group: "外观主题",
        label: `主题 › ${THEME_LABELS[mode]}`,
        hint: mode,
        keywords: `theme dark light system 主题 深色 浅色 暖纸 暖墨 ${THEME_LABELS[mode]}`,
        run: () => {
          applyThemeMode(mode, true);
          showToast(`已切换外观主题：${THEME_LABELS[mode]}`, "ok");
        },
      });
    });

    for (const ext of externalItemsForGateway(gatewayMode)) {
      out.push({
        id: ext.id,
        group: "门户与外链",
        label: ext.label,
        hint: ext.href,
        keywords: ext.keywords,
        run: () => {
          window.location.href = ext.href;
        },
      });
    }

    return out;
  }, [agents, sessions, gatewayMode, navigateChat, navigateManage]);

  const filtered = useMemo(() => filterPaletteCommands(commands, query), [commands, query]);
  const visible = useMemo(() => filtered.slice(0, MAX_PALETTE_VISIBLE), [filtered]);
  const safeIdx = clampPaletteIndex(selectedIdx, filtered.length, MAX_PALETTE_VISIBLE);

  useEffect(() => {
    setSelectedIdx(0);
  }, [query]);

  if (!open) return null;

  const execute = (cmd: PaletteCommand | undefined) => {
    if (!cmd) return;
    close();
    cmd.run();
  };

  return (
    <div
      className="fixed inset-0 z-[1180] flex items-start justify-center bg-black/45 px-3 pt-[12vh]"
      onClick={(e) => { if (e.target === e.currentTarget) close(); }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="全局命令面板"
        className="flex max-h-[72dvh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-[var(--pb-line)] bg-[var(--pb-panel)] text-[var(--pb-ink)] shadow-2xl"
      >
        <div className="flex items-center gap-2 border-b border-[var(--pb-line)] px-3.5 py-2.5">
          <span className="text-xs font-mono text-[var(--pb-muted)]">⌘K</span>
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setSelectedIdx((i) => clampPaletteIndex(i + 1, filtered.length, MAX_PALETTE_VISIBLE));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setSelectedIdx((i) => clampPaletteIndex(i - 1, filtered.length, MAX_PALETTE_VISIBLE));
              } else if (e.key === "Enter") {
                e.preventDefault();
                execute(visible[safeIdx]);
              }
            }}
            placeholder="切身份、搜会话、跳管理页、切主题或直达门户…"
            aria-label="搜索命令或会话"
            className="min-w-0 flex-1 bg-transparent text-sm text-[var(--pb-ink)] outline-none placeholder:text-[var(--pb-muted)]"
          />
          <button
            type="button"
            onClick={close}
            className="rounded border border-[var(--pb-line)] px-2 py-0.5 text-xs text-[var(--pb-muted)] hover:bg-[var(--pb-hover)]"
          >
            Esc
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {filtered.length === 0 ? (
            <p className="px-3 py-6 text-center text-sm text-[var(--pb-muted)]">没有匹配的指令或会话。</p>
          ) : (
            <ul className="space-y-0.5" role="listbox" aria-label="命令结果">
              {visible.map((cmd, idx) => {
                const active = idx === safeIdx;
                return (
                  <li key={cmd.id} role="option" aria-selected={active}>
                    <button
                      type="button"
                      onMouseEnter={() => setSelectedIdx(idx)}
                      onClick={() => execute(cmd)}
                      className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm ${
                        active
                          ? "bg-[var(--pb-accent-soft)] text-[var(--pb-ink)]"
                          : "hover:bg-[var(--pb-hover)]"
                      }`}
                    >
                      <span className="shrink-0 rounded bg-[var(--pb-hover)] px-1.5 py-0.5 text-[11px] text-[var(--pb-muted)]">
                        {cmd.group}
                      </span>
                      <span className="min-w-0 flex-1 truncate font-medium">{cmd.label}</span>
                      {cmd.hint && (
                        <span className="shrink-0 truncate font-mono text-[11px] text-[var(--pb-muted)] max-w-[10rem]">
                          {cmd.hint}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <div className="flex items-center justify-between border-t border-[var(--pb-line)] px-3.5 py-1.5 text-[11px] text-[var(--pb-muted)]">
          <span>↑↓ 选择 · Enter 执行 · Esc 关闭</span>
          <span>Ctrl/Cmd + K</span>
        </div>
      </div>
    </div>
  );
}
