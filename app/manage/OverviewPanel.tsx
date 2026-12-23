"use client";

import { useCallback, useEffect, useState } from "react";
import { withBase } from "@/lib/base-path";
import { detectClientGatewayMode, resolveDesktopHref, type GatewayMode } from "@/lib/gateway-mode";
import { readJson } from "./ui";

export interface ErrandTenant {
  scope: string;
  label: string;
  desktopConfigured: boolean;
  desktopReady: boolean;
  browserInitialized: boolean;
  browserReady: boolean;
  active: boolean;
  viewerPath: string | null;
  viewerAvailable: boolean;
}

export interface ErrandActiveJob {
  id: string;
  task: string;
  status: string;
  summary: string;
}

export interface SpecialistsPayload {
  errand: {
    online: boolean;
    model: string;
    modelLabel: string;
    thinkingLevel: string;
    available: boolean;
    activeJob: ErrandActiveJob | null;
    tenants: ErrandTenant[];
    error: string | null;
  };
  vault: {
    initialized: boolean;
    unlocked: boolean;
    count: number;
    lockAt: string | null;
    error: string | null;
  };
  companions: {
    id: string;
    name: string;
    live: boolean;
    running: boolean;
    queued: number;
    model: string;
    line: string;
    error: string | null;
  }[];
}

const ACTIVE_ERRAND_STATUSES = new Set(["running", "starting", "waiting", "question", "blocked"]);
const ERRAND_STATUS_LABEL: Record<string, string> = {
  starting: "启动中",
  running: "进行中",
  waiting: "等批准",
  question: "等回复",
  blocked: "卡住了",
  done: "已完成",
  cancelled: "已取消",
  failed: "已失败",
  stalled: "已超时",
  limit: "已超限",
  error: "出错",
};

const btn = "min-h-8 shrink-0 whitespace-nowrap rounded border border-[var(--mg-line)] px-2.5 py-1 text-xs hover:bg-[var(--pb-hover)] disabled:opacity-40";

function formatLockTime(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString("zh-CN", { hour12: false, hour: "2-digit", minute: "2-digit" });
}

export function OverviewPanel({
  agentId,
  onNavigateTab,
  initialData = null,
  gatewayMode,
}: {
  agentId?: string;
  onNavigateTab?: (tab: "models" | "vault") => void;
  initialData?: SpecialistsPayload | null;
  gatewayMode?: GatewayMode;
}) {
  const effectiveGatewayMode: GatewayMode = gatewayMode ?? (typeof window !== "undefined" ? detectClientGatewayMode() : "zhongshu");
  const [data, setData] = useState<SpecialistsPayload | null>(initialData);
  const [loading, setLoading] = useState(initialData === null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmStop, setConfirmStop] = useState(false);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const q = agentId ? `?agent=${encodeURIComponent(agentId)}` : "";
      const res = await fetch(withBase(`/api/manage/specialists${q}`), { cache: "no-store" });
      const body = await readJson(res) as SpecialistsPayload & { error?: string };
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      setData(body);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [agentId]);

  useEffect(() => {
    void load(initialData !== null);
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load(true);
    }, 15000);
    return () => clearInterval(timer);
  }, [load, initialData]);

  useEffect(() => {
    if (!confirmStop) return;
    const timer = setTimeout(() => setConfirmStop(false), 5000);
    return () => clearTimeout(timer);
  }, [confirmStop]);

  const stopErrand = async (jobId: string) => {
    setConfirmStop(false);
    setBusy("stop-errand");
    setNotice(null);
    setError(null);
    try {
      const q = agentId ? `?agent=${encodeURIComponent(agentId)}` : "";
      const res = await fetch(withBase(`/api/chat/card-action${q}`), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cardId: `errand:${jobId}`, action: "stop" }),
      });
      const body = await readJson(res) as { ok?: boolean; error?: string };
      if (!res.ok || body.ok === false) throw new Error(body.error ?? `HTTP ${res.status}`);
      setNotice(`已请求停止差事 #${jobId}。`);
      await load(true);
    } catch (e) {
      setError(`停止差事失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(null);
    }
  };

  if (!data && loading) {
    return <main className="mg-mute px-4 py-6 text-sm">正在读取总览与专员状态…</main>;
  }

  if (!data) {
    return (
      <main className="space-y-3 px-4 py-6 text-sm">
        <p className="text-[var(--mg-bad)]">读取专员总览失败：{error ?? "未知错误"}</p>
        <button type="button" className={btn} onClick={() => void load(false)}>重试</button>
      </main>
    );
  }

  const { errand, vault, companions } = data;
  const activeJob = errand.activeJob;
  const jobIsActive = Boolean(activeJob && (ACTIVE_ERRAND_STATUSES.has(activeJob.status) || !activeJob.status));
  const lockTime = formatLockTime(vault.lockAt);

  return (
    <main className="mx-auto max-w-5xl space-y-5 px-4 pb-16 pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold">总览与专员</h2>
          <p className="mg-mute text-xs">多租户跑腿专员、密钥保险柜与代理运行态总览</p>
        </div>
        <button
          type="button"
          className={btn}
          disabled={loading || busy !== null}
          onClick={() => void load(false)}
        >
          {loading ? "刷新中…" : "刷新状态"}
        </button>
      </div>

      {notice && <p className="rounded border border-[var(--mg-ok)]/40 bg-[var(--mg-card)] px-3 py-2 text-xs text-[var(--mg-ok)]">{notice}</p>}
      {error && <p className="rounded border border-[var(--mg-bad)]/40 bg-[var(--mg-card)] px-3 py-2 text-xs text-[var(--mg-bad)]">{error}</p>}

      {/* 1. Companion Agents Online Status */}
      <section className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-medium">陪伴代理</h3>
          <span className="mg-mute text-xs tabular-nums">
            {companions.filter((c) => c.live).length} / {companions.length} 在线
          </span>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {companions.map((c) => (
            <div key={c.id} className="mg-card flex flex-col justify-between gap-2 rounded-lg p-3.5 text-sm">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span
                      className={`inline-block h-2 w-2 shrink-0 rounded-full ${
                        c.live
                          ? c.running
                            ? "animate-pulse bg-[var(--mg-warn)]"
                            : "bg-[var(--mg-ok)]"
                          : "bg-[var(--mg-bad)]"
                      }`}
                    />
                    <span className="truncate font-semibold">{c.name}</span>
                    <span className="mg-mute font-mono text-xs">{c.id}</span>
                  </div>
                  <p className="mg-mute mt-1 truncate text-xs">
                    {c.running ? "回复生成中" : c.line || (c.live ? "待命" : "离线")}
                    {c.queued > 0 ? ` · 排队 ${c.queued} 条` : ""}
                  </p>
                </div>
                <a
                  href={withBase(`/chat?agent=${encodeURIComponent(c.id)}`)}
                  className={btn}
                >
                  进入对话 ↗
                </a>
              </div>
              <div className="flex flex-wrap items-center gap-2 border-t border-[var(--mg-line)] pt-2 text-xs">
                <span className="mg-mute truncate font-mono">{c.model || "未上报模型"}</span>
                {c.error && <span className="ml-auto truncate text-[var(--mg-bad)]" title={c.error}>{c.error}</span>}
              </div>
            </div>
          ))}
          {companions.length === 0 && (
            <p className="mg-mute text-sm">暂无已配置的陪伴代理。</p>
          )}
        </div>
      </section>

      {/* 2. Errand Runner & 3-Tenant Desktop / Browser */}
      <section className="mg-card space-y-3 rounded-lg p-4 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`inline-block h-2 w-2 rounded-full ${errand.online ? "bg-[var(--mg-ok)]" : "bg-[var(--mg-bad)]"}`} />
          <h3 className="font-semibold">跑腿专员 · 三租户桌面</h3>
          <span className={`rounded-full border border-[var(--mg-line)] px-2 py-0.5 text-xs ${errand.online ? "text-[var(--mg-ok)]" : "text-[var(--mg-bad)]"}`}>
            {errand.online ? "在线" : "离线"}
          </span>
          {(errand.modelLabel || errand.model) && (
            <span className="mg-mute font-mono text-xs">
              模型：{errand.modelLabel || errand.model}
            </span>
          )}
          {errand.thinkingLevel && (
            <span className="rounded border border-[var(--mg-line)] px-1.5 py-0.5 text-xs text-[var(--mg-mute)]">
              思考：{errand.thinkingLevel}
            </span>
          )}
        </div>

        {errand.error && <p className="text-xs text-[var(--mg-warn)]">状态提示：{errand.error}</p>}

        {activeJob && (
          <div className="rounded-lg border border-[var(--mg-line)] bg-[var(--mg-bg)] p-3 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded border border-[var(--mg-line)] bg-[var(--mg-card)] px-1.5 py-0.5 font-mono">
                差事 #{activeJob.id || "active"}
              </span>
              <span className="min-w-0 flex-1 truncate font-medium text-[var(--mg-fg)]">
                {activeJob.task || "执行中任务"}
              </span>
              <span className={`rounded-full border border-[var(--mg-line)] px-2 py-0.5 ${jobIsActive ? "text-[var(--mg-warn)]" : "text-[var(--mg-mute)]"}`}>
                {ERRAND_STATUS_LABEL[activeJob.status] ?? (activeJob.status || "进行中")}
              </span>
              {jobIsActive && activeJob.id && (
                confirmStop ? (
                  <span className="inline-flex items-center gap-1">
                    <button
                      type="button"
                      disabled={busy === "stop-errand"}
                      onClick={() => void stopErrand(activeJob.id)}
                      className="min-h-7 rounded bg-[var(--mg-bad)] px-2.5 py-0.5 text-xs font-medium text-white disabled:opacity-40"
                    >
                      {busy === "stop-errand" ? "停止中…" : "确认停止"}
                    </button>
                    <button
                      type="button"
                      disabled={busy === "stop-errand"}
                      onClick={() => setConfirmStop(false)}
                      className="min-h-7 rounded border border-[var(--mg-line)] px-2 py-0.5 text-xs"
                    >
                      取消
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => setConfirmStop(true)}
                    className="min-h-7 rounded border border-[var(--mg-bad)]/50 px-2.5 py-0.5 text-xs text-[var(--mg-bad)] hover:bg-[var(--pb-hover)] disabled:opacity-40"
                  >
                    停止差事
                  </button>
                )
              )}
            </div>
            {activeJob.summary && (
              <p className="mg-mute mt-1.5 line-clamp-2 whitespace-pre-wrap break-words">{activeJob.summary}</p>
            )}
          </div>
        )}

        <div className="grid gap-2.5 sm:grid-cols-3">
          {errand.tenants.map((t) => (
            <div key={t.scope} className="flex flex-col justify-between gap-2 rounded-lg border border-[var(--mg-line)] bg-[var(--mg-bg)] p-3 text-xs">
              <div>
                <div className="flex items-center justify-between gap-1.5">
                  <span className="truncate font-semibold text-[var(--mg-fg)]">{t.label}</span>
                  <span className="mg-mute font-mono">{t.scope}</span>
                </div>
                <div className="mt-2 space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="mg-mute">桌面环境</span>
                    <span className={t.desktopReady ? "text-[var(--mg-ok)]" : t.desktopConfigured ? "text-[var(--mg-warn)]" : "mg-mute"}>
                      {t.desktopReady ? "就绪" : t.desktopConfigured ? "已配置未就绪" : "未配置"}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="mg-mute">浏览器</span>
                    <span className={t.browserReady ? "text-[var(--mg-ok)]" : t.browserInitialized ? "text-[var(--mg-warn)]" : "mg-mute"}>
                      {t.browserReady ? "运行中" : t.browserInitialized ? "已初始化" : "休眠"}
                    </span>
                  </div>
                  {t.active && (
                    <div className="flex items-center gap-1 pt-0.5 text-[var(--mg-warn)]">
                      <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--mg-warn)]" />
                      <span>当前活跃执行</span>
                    </div>
                  )}
                </div>
              </div>

              <div className="border-t border-[var(--mg-line)] pt-2">
                {t.viewerAvailable && t.viewerPath ? (() => {
                  const resolved = resolveDesktopHref(
                    t.viewerPath,
                    effectiveGatewayMode,
                    typeof window !== "undefined" ? window.location.hostname : undefined,
                  );
                  return (
                    <a
                      href={resolved.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex w-full items-center justify-center rounded border border-[var(--mg-line)] bg-[var(--mg-card)] px-2 py-1 text-xs font-medium text-[var(--mg-fg)] hover:bg-[var(--pb-hover)]"
                    >
                      {resolved.externalGateway ? "前往中枢 (:8780) 打开桌面 ↗" : "打开桌面 (noVNC) ↗"}
                    </a>
                  );
                })() : (
                  <span className="mg-mute block text-center">无直连桌面画面</span>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* 3. Vault Status */}
      <div className="grid gap-3">
        {/* Vault Lock Status */}
        <section className="mg-card flex flex-col justify-between gap-3 rounded-lg p-4 text-sm">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span
                  className={`inline-block h-2 w-2 rounded-full ${
                    !vault.initialized
                      ? "bg-[var(--mg-line)]"
                      : vault.unlocked
                        ? "bg-[var(--mg-ok)]"
                        : "bg-[var(--mg-warn)]"
                  }`}
                />
                <h3 className="font-semibold">密钥保险柜</h3>
              </div>
              <span className={`rounded-full border border-[var(--mg-line)] px-2 py-0.5 text-xs ${
                !vault.initialized ? "mg-mute" : vault.unlocked ? "text-[var(--mg-ok)]" : "text-[var(--mg-warn)]"
              }`}>
                {!vault.initialized ? "未初始化" : vault.unlocked ? "已解锁" : "已锁定"}
              </span>
            </div>

            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
              <dt className="mg-mute">已存条目</dt>
              <dd className="tabular-nums">{vault.count} 项</dd>
              <dt className="mg-mute">初始化</dt>
              <dd>{vault.initialized ? "已就绪" : "尚未创建"}</dd>
              {lockTime && (
                <>
                  <dt className="mg-mute">自动锁定</dt>
                  <dd className="tabular-nums">{lockTime}</dd>
                </>
              )}
            </dl>
            {vault.error && <p className="text-xs text-[var(--mg-bad)]">{vault.error}</p>}
          </div>

          <div className="flex items-center justify-end border-t border-[var(--mg-line)] pt-2.5">
            {onNavigateTab ? (
              <button type="button" className={btn} onClick={() => onNavigateTab("vault")}>
                管理保险柜 →
              </button>
            ) : (
              <a href={withBase("/manage?tab=vault")} className={btn}>
                管理保险柜 →
              </a>
            )}
          </div>
        </section>
      </div>
    </main>
  );
}
