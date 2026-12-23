"use client";

import { openCommandPalette } from "@/components/CommandPalette";

export function CommandPaletteTrigger() {
  return (
    <button
      type="button"
      onClick={openCommandPalette}
      className="pb-hub-btn shrink-0"
      title="打开全局命令面板（Ctrl/Cmd + K）"
      aria-label="打开全局命令面板"
    >
      ⌘K 快捷跳转
    </button>
  );
}
