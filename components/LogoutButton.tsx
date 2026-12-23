"use client";

import { useState } from "react";
import type { GatewayMode } from "@/lib/gateway-mode";
import { performLogout } from "@/lib/logout";
import { showToast } from "@/lib/toast";

export function LogoutButton({
  variant = "header",
  basePath,
  gatewayMode,
  className = "",
}: {
  variant?: "hub" | "header";
  basePath?: string;
  gatewayMode?: GatewayMode;
  className?: string;
}) {
  const [busy, setBusy] = useState(false);

  const handleClick = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await performLogout({
        basePath,
        gatewayMode,
        onNotice: (msg) => showToast(msg, "info"),
      });
    } finally {
      setBusy(false);
    }
  };

  const baseClass =
    variant === "hub"
      ? "ml-auto shrink-0 whitespace-nowrap rounded px-2 py-1 text-xs opacity-75 transition-opacity hover:bg-[var(--pb-hub-on)] hover:opacity-100 disabled:opacity-40"
      : "shrink-0 whitespace-nowrap rounded border border-[var(--pb-line)] px-2 py-1 text-xs text-[var(--pb-muted)] hover:bg-[var(--pb-hover)] hover:text-[var(--pb-ink)] disabled:opacity-40";

  return (
    <button
      type="button"
      onClick={() => void handleClick()}
      disabled={busy}
      aria-label="退出登录"
      title={gatewayMode === "fnos" ? "登录态由飞牛网关统一托管" : "退出当前登录会话"}
      className={`${baseClass}${className ? ` ${className}` : ""}`}
    >
      {busy ? "退出中…" : "退出登录"}
    </button>
  );
}
