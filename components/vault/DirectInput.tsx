"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { readJson } from "@/app/manage/ui";
import type { ActiveErrandStatus } from "@/lib/session-types";

/**
 * 直接输入: what the owner types here goes straight into a field of the agent's browser page.
 * It skips the model and the chat; the agent only learns which fields were filled.
 */

interface Field {
  index: number;
  kind: string;
  label: string;
  filled: boolean;
  focused: boolean;
  box: { x: number; y: number; w: number; h: number };
}

interface View {
  open: boolean;
  url?: string;
  title?: string;
  width?: number;
  height?: number;
  image?: string;
  fields?: Field[];
  typed?: number[];
  errand?: ActiveErrandStatus | null;
  desktopViewer?: string;
}

const pct = (value: number, total = 1) => `${(value / total) * 100}%`;

export function DirectInput({
  active = true,
  compact = false,
  agentId,
  agentName,
  desktopViewer,
  errand,
  onBrowserOpenChange,
}: {
  active?: boolean;
  compact?: boolean;
  agentId?: string | null;
  agentName?: string;
  desktopViewer?: string;
  errand?: ActiveErrandStatus | null;
  onBrowserOpenChange?: (open: boolean) => void;
}) {
  const actor = agentName || "当前代理";
  const [view, setView] = useState<View | null>(null);
  const [picked, setPicked] = useState<number | null>(null);
  const [hidden, setHidden] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const textRef = useRef<HTMLInputElement>(null);

  const call = useCallback(async <T,>(body?: object): Promise<T> => {
    const qs = agentId ? `?agent=${encodeURIComponent(agentId)}` : "";
    const res = await fetch(
      `/api/manage/browser/direct${qs}`,
      body
        ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
        : { cache: "no-store" },
    );
    const data = await readJson(res);
    if (!res.ok) throw new Error((data as { error?: string }).error ?? `HTTP ${res.status}`);
    return data as T;
  }, [agentId]);

  const load = useCallback(async () => {
    try {
      const v = await call<View>();
      setView(v);
      setError(null);
      onBrowserOpenChange?.(Boolean(v.open));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [call, onBrowserOpenChange]);

  // Only poll while active (panel open) AND page is visible.
  useEffect(() => {
    if (!active) return;
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 3000);
    const onVis = () => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [active, load]);

  const fields = view?.fields ?? [];
  const current = fields.find((f) => f.index === picked);
  const effectiveViewer = desktopViewer || view?.desktopViewer || "";
  const effectiveErrand = errand ?? view?.errand ?? null;

  function pick(index: number) {
    setPicked(index);
    setNotice(null);
    setTimeout(() => textRef.current?.focus(), 0);
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = textRef.current?.value ?? "";
    if (!current || !text) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await call<{ ok: boolean; error?: string }>({ action: "type", index: current.index, text });
      if (!r.ok) {
        setError(r.error ?? "没填进去");
      } else {
        if (textRef.current) textRef.current.value = "";
        setNotice(`已填进第 ${current.index} 号框。`);
        await load();
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handBack() {
    setBusy(true);
    setError(null);
    try {
      const r = await call<{ fields: number[] }>({ action: "done" });
      setNotice(r.fields.length ? `已告诉${actor}：第 ${r.fields.join("、")} 号框填好了（对方看不到内容）。` : "这次还没填任何框。");
      setPicked(null);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const button = compact
    ? "min-h-8 rounded border border-[var(--pb-line)] px-2.5 text-xs sm:text-sm hover:bg-[var(--pb-hover)] disabled:opacity-40"
    : "min-h-8 rounded border border-[var(--mg-line)] px-2.5 text-xs sm:text-sm hover:bg-[var(--pb-hover)] disabled:opacity-40";
  const input = compact
    ? "rounded border border-[var(--pb-line)] bg-[var(--pb-field)] px-2 py-1 text-sm"
    : "rounded border border-[var(--mg-line)] bg-[var(--mg-card)] px-2 py-1 text-sm";
  const width = view?.width ?? 1280;
  const height = view?.height ?? 900;

  return (
    <section className={compact ? "grid gap-3" : "mg-card grid gap-3 rounded p-4"}>
      {!compact && (
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="font-semibold">直接输入</h2>
          <span className="mg-mute text-sm">
            打的字直接进{actor}浏览器里的输入框，不经过聊天，{actor}看不到。只填字，不会点按钮；提交和付款还是{actor}来点、照常要你批准。
          </span>
        </div>
      )}

      {effectiveErrand && (
        <div className="rounded-lg border border-[var(--pb-line)] bg-[var(--pb-bg)] px-2.5 py-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate font-medium text-[var(--pb-ink)]">差事 #{effectiveErrand.id} · {effectiveErrand.task}</span>
            <span className="shrink-0 font-mono tabular-nums text-[var(--pb-muted)]">
              {effectiveErrand.steps ?? 0}{effectiveErrand.maxSteps ? `/${effectiveErrand.maxSteps}` : ""} 步
              {effectiveErrand.cost != null ? ` · $${effectiveErrand.cost.toFixed(2)}${effectiveErrand.maxUsd ? `/$${effectiveErrand.maxUsd.toFixed(2)}` : ""}` : ""}
            </span>
          </div>
          {effectiveErrand.maxUsd != null && effectiveErrand.cost != null && effectiveErrand.maxUsd > 0 && (
            <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--pb-hover)]">
              <div
                className={`h-full transition-all ${
                  effectiveErrand.cost / effectiveErrand.maxUsd >= 0.9
                    ? "bg-[var(--pb-bad)]"
                    : effectiveErrand.cost / effectiveErrand.maxUsd >= 0.7
                      ? "bg-[var(--pb-warn)]"
                      : "bg-[var(--pb-ink)]"
                }`}
                style={{ width: `${Math.min(100, Math.round((effectiveErrand.cost / effectiveErrand.maxUsd) * 100))}%` }}
              />
            </div>
          )}
        </div>
      )}

      {effectiveViewer && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--pb-line)] bg-[var(--pb-bg)] px-2.5 py-1.5 text-xs">
          <span className="text-[var(--pb-muted)]">家里桌面浏览器 (noVNC)</span>
          <a
            href={effectiveViewer}
            target="_blank"
            rel="noopener noreferrer"
            className="rounded border border-[var(--pb-line)] px-2 py-0.5 text-[var(--pb-ink)] hover:bg-[var(--pb-hover)]"
          >
            打开全屏控制 ↗
          </a>
        </div>
      )}

      {!view && !error && <p className="text-xs text-[var(--pb-muted)]">正在读取{actor}浏览器画面…</p>}

      {view && !view.open && (
        <div className="rounded-lg border border-dashed border-[var(--pb-line)] bg-[var(--pb-bg)] p-4 text-center">
          <p className="text-sm font-medium text-[var(--pb-ink)]">浏览器休眠中</p>
          <p className="mt-1 text-xs text-[var(--pb-muted)]">
            {actor}当前未打开网页；一旦开始浏览或需要你输入验证码，画面会在这里自动激活。
          </p>
          <button type="button" onClick={() => void load()} className="mt-3 rounded border border-[var(--pb-line)] px-2.5 py-1 text-xs text-[var(--pb-ink)] hover:bg-[var(--pb-hover)]">
            立即检查
          </button>
        </div>
      )}

      {view?.open && (
        <>
          <div className="flex items-center justify-between gap-2">
            <p className="min-w-0 flex-1 truncate text-xs text-[var(--pb-muted)]" title={view.url}>
              {view.title || "（无标题）"} · {view.url}
            </p>
            <button type="button" onClick={() => void load()} className="shrink-0 rounded border border-[var(--pb-line)] px-2 py-0.5 text-[11px] text-[var(--pb-muted)] hover:bg-[var(--pb-hover)]">
              刷新
            </button>
          </div>
          <div className={`relative w-full ${compact ? "" : "max-w-[960px]"} overflow-hidden rounded border border-[var(--pb-line)]`}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={`data:image/jpeg;base64,${view.image}`}
              alt={`${actor}浏览器当前画面（卡号、密码和你直接填的框已遮挡）`}
              className="block w-full"
            />
            {fields
              .filter((f) => f.box.w > 0 && f.box.y + f.box.h > 0 && f.box.y < height)
              .map((f) => {
                const isPicked = picked === f.index;
                const tone = isPicked
                  ? "border-[var(--pb-bad)] bg-[var(--pb-bad)]/15"
                  : f.focused
                    ? "border-rose-500/80 bg-rose-500/10 hover:bg-rose-500/20"
                    : "border-sky-500/75 hover:bg-sky-500/15";
                const badge = isPicked || f.focused ? "bg-rose-600" : "bg-sky-600";
                return (
                  <button
                    key={f.index}
                    type="button"
                    onClick={() => pick(f.index)}
                    title={`第 ${f.index} 号：${f.label || f.kind}`}
                    className={`absolute rounded border-2 ${tone}`}
                    style={{ left: pct(f.box.x, width), top: pct(f.box.y, height), width: pct(f.box.w, width), height: pct(f.box.h, height) }}
                  >
                    <span className={`absolute -left-2 -top-2 rounded px-1 text-[10px] leading-4 text-white ${badge}`}>{f.index}</span>
                  </button>
                );
              })}
          </div>
          {fields.length === 0 ? (
            <p className="text-xs text-[var(--pb-muted)]">这一页没有能输入的框。</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {fields.map((f) => (
                <button
                  key={f.index}
                  type="button"
                  onClick={() => pick(f.index)}
                  className={`${button} ${picked === f.index ? "border-[var(--pb-ink)] font-medium" : ""}`}
                >
                  {f.index}. {f.label || f.kind}{f.filled ? " ✓" : ""}{f.focused ? " · 光标" : ""}
                </button>
              ))}
            </div>
          )}
          <form onSubmit={send} className="flex flex-wrap items-end gap-2">
            <label className="grid min-w-0 flex-1 gap-1 text-xs">
              {current ? `填进第 ${current.index} 号「${current.label || current.kind}」（会替换原有内容）` : "先在画面或列表里选一个框"}
              <input
                ref={textRef}
                type={hidden ? "password" : "text"}
                disabled={!current || busy}
                maxLength={500}
                autoComplete="off"
                spellCheck={false}
                className={`${input} w-full min-w-[10rem]`}
              />
            </label>
            <label className="flex items-center gap-1 text-xs">
              <input type="checkbox" checked={!hidden} onChange={(e) => setHidden(!e.target.checked)} />
              显示
            </label>
            <button type="submit" className={button} disabled={!current || busy}>填入</button>
            <button type="button" className={button} disabled={busy || !view.typed?.length} onClick={() => void handBack()}>
              填好了，交给{actor}{view.typed?.length ? `（${view.typed.length} 个框）` : ""}
            </button>
          </form>
        </>
      )}

      {notice && <p className="text-xs text-[var(--pb-ok)]">{notice}</p>}
      {error && <p className="text-xs text-[var(--pb-bad)]">{error}</p>}
    </section>
  );
}
