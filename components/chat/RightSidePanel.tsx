"use client";

import { useEffect, useRef, useState } from "react";
import { PANEL_HUB_HEIGHT } from "@/components/PanelHub";
import { DirectInput } from "@/components/vault/DirectInput";
import type { ActiveErrandStatus } from "@/lib/session-types";

const WIDTH_KEY = "console-browser-side-width";
const MIN_WIDTH = 300;
const MAX_WIDTH = 680;
const DEFAULT_WIDTH = 400;

export function RightSidePanel({
  open,
  onClose,
  agentId,
  agentName,
  desktopViewer,
  errand,
  onBrowserOpenChange,
  embed = false,
}: {
  open: boolean;
  onClose: () => void;
  agentId: string | null;
  agentName?: string;
  desktopViewer?: string;
  errand?: ActiveErrandStatus | null;
  onBrowserOpenChange?: (open: boolean) => void;
  embed?: boolean;
}) {
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  const widthRef = useRef(DEFAULT_WIDTH);
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);

  useEffect(() => {
    try {
      const saved = Number(localStorage.getItem(WIDTH_KEY));
      if (Number.isFinite(saved) && saved >= MIN_WIDTH && saved <= MAX_WIDTH) {
        widthRef.current = saved;
        setWidth(saved);
      }
    } catch { /* no storage */ }
  }, []);

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      const next = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, drag.startWidth + (drag.startX - e.clientX)));
      widthRef.current = next;
      setWidth(next);
    };
    const onEnd = () => {
      if (!dragRef.current) return;
      dragRef.current = null;
      document.body.style.userSelect = "";
      try { localStorage.setItem(WIDTH_KEY, String(widthRef.current)); } catch { /* no storage */ }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      if (dragRef.current) {
        dragRef.current = null;
        document.body.style.userSelect = "";
      }
    };
  }, []);

  if (!open) return null;

  return (
    <div
      className="fixed inset-x-0 bottom-0 z-40 flex justify-end md:static md:inset-auto md:z-auto md:flex"
      style={{ top: embed ? "0px" : PANEL_HUB_HEIGHT }}
    >
      <button
        type="button"
        aria-label="关闭右侧面板"
        onClick={onClose}
        className="flex-1 bg-black/35 md:hidden"
      />
      <aside
        aria-label="实时浏览器与直接输入"
        className="relative flex h-full w-full max-w-[min(100vw,28rem)] shrink-0 flex-col border-l border-[var(--pb-line)] bg-[var(--pb-panel)] md:w-[var(--side-w)] md:max-w-none"
        style={{ ["--side-w" as string]: `${width}px` }}
      >
        {/* Desktop drag resize handle */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="拖动调整右侧栏宽度"
          onPointerDown={(e) => {
            dragRef.current = { startX: e.clientX, startWidth: width };
            document.body.style.userSelect = "none";
          }}
          className="hidden md:block absolute -left-1 top-0 bottom-0 z-10 w-2 cursor-col-resize hover:bg-[var(--pb-line)]"
        />
        <div className="flex min-h-0 flex-1 flex-col">
          <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-[var(--pb-line)] px-3">
            <span className="truncate text-sm font-medium text-[var(--pb-ink)]">实时浏览器 · 直接输入</span>
            <button
              type="button"
              onClick={onClose}
              aria-label="收起实时浏览器侧栏"
              className="min-h-8 shrink-0 rounded border border-[var(--pb-line)] px-2.5 text-xs text-[var(--pb-ink)] hover:bg-[var(--pb-hover)]"
            >
              收起 ✕
            </button>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3">
            <DirectInput
              active={open}
              compact
              agentId={agentId}
              agentName={agentName}
              desktopViewer={desktopViewer}
              errand={errand}
              onBrowserOpenChange={onBrowserOpenChange}
            />
          </div>
        </div>
      </aside>
    </div>
  );
}
