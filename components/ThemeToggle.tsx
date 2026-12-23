"use client";

import { useEffect, useState } from "react";
import {
  THEME_CHANGE_EVENT,
  THEME_LABELS,
  applyThemeMode,
  nextThemeMode,
  readStoredThemeMode,
  type ThemeMode,
} from "@/lib/theme";

export function ThemeToggle() {
  const [mode, setMode] = useState<ThemeMode>("system");

  useEffect(() => {
    setMode(readStoredThemeMode());
    const onChange = (ev: Event) => {
      const next = (ev as CustomEvent<ThemeMode>).detail;
      if (next === "system" || next === "light" || next === "dark") setMode(next);
    };
    window.addEventListener(THEME_CHANGE_EVENT, onChange);
    return () => window.removeEventListener(THEME_CHANGE_EVENT, onChange);
  }, []);

  const cycle = () => {
    const next = nextThemeMode(mode);
    setMode(next);
    applyThemeMode(next, true);
  };

  return (
    <button
      type="button"
      onClick={cycle}
      className="pb-hub-btn shrink-0"
      title={`当前主题：${THEME_LABELS[mode]}（点击切换 跟随系统 / 暖纸浅色 / 暖墨深色）`}
      aria-label={`切换主题，当前为${THEME_LABELS[mode]}`}
    >
      {mode === "dark" ? "☾ " : mode === "light" ? "☀ " : "◐ "}
      {THEME_LABELS[mode]}
    </button>
  );
}
