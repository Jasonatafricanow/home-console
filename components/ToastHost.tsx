"use client";

import { useEffect, useState } from "react";
import { TOAST_EVENT, type ToastItem, type ToastTone } from "@/lib/toast";

const TONE_STYLE: Record<ToastTone, string> = {
  info: "border-[var(--pb-line)] text-[var(--pb-ink)]",
  ok: "border-[var(--pb-ok)] text-[var(--pb-ink)]",
  warn: "border-[var(--pb-warn)] text-[var(--pb-ink)]",
  bad: "border-[var(--pb-bad)] text-[var(--pb-bad)]",
};

const DOT_STYLE: Record<ToastTone, string> = {
  info: "bg-[var(--pb-accent)]",
  ok: "bg-[var(--pb-ok)]",
  warn: "bg-[var(--pb-warn)]",
  bad: "bg-[var(--pb-bad)]",
};

export function ToastHost() {
  const [items, setItems] = useState<ToastItem[]>([]);

  useEffect(() => {
    const timers = new Map<number, ReturnType<typeof setTimeout>>();
    const onToast = (ev: Event) => {
      const detail = (ev as CustomEvent<ToastItem>).detail;
      if (!detail?.text) return;
      setItems((prev) => [...prev.slice(-3), detail]);
      const t = setTimeout(() => {
        timers.delete(detail.id);
        setItems((prev) => prev.filter((item) => item.id !== detail.id));
      }, detail.tone === "bad" ? 6000 : 4200);
      timers.set(detail.id, t);
    };
    window.addEventListener(TOAST_EVENT, onToast);
    return () => {
      window.removeEventListener(TOAST_EVENT, onToast);
      for (const t of timers.values()) clearTimeout(t);
    };
  }, []);

  if (items.length === 0) return null;

  return (
    <div
      aria-live="polite"
      aria-label="操作通知"
      className="pointer-events-none fixed bottom-4 right-4 z-[1200] flex max-w-sm flex-col gap-2 pb-[env(safe-area-inset-bottom)]"
    >
      {items.map((item) => (
        <div
          key={item.id}
          role={item.tone === "bad" ? "alert" : "status"}
          className={`pointer-events-auto flex items-start gap-2.5 rounded-lg border bg-[var(--pb-panel)] px-3.5 py-2.5 text-sm shadow-lg ${TONE_STYLE[item.tone]}`}
        >
          <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${DOT_STYLE[item.tone]}`} aria-hidden="true" />
          <p className="min-w-0 flex-1 break-words leading-snug">{item.text}</p>
          <button
            type="button"
            onClick={() => setItems((prev) => prev.filter((x) => x.id !== item.id))}
            aria-label="关闭通知"
            className="shrink-0 rounded px-1 text-xs text-[var(--pb-muted)] hover:bg-[var(--pb-hover)] hover:text-[var(--pb-ink)]"
          >
            ✕
          </button>
        </div>
      ))}
    </div>
  );
}
