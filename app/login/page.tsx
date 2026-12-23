"use client";

import { useState, type FormEvent } from "react";
import { withBase } from "@/lib/base-path";
import { safeLoginPath } from "@/lib/login-destination";

export default function LoginPage() {
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/web-auth", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password }) });
      if (res.ok) {
        const next = new URLSearchParams(window.location.search).get("next");
        window.location.replace(withBase(safeLoginPath(next, window.location.origin)));
        return;
      }
      const seconds = Number(res.headers.get("retry-after"));
      setError(res.status === 401 ? "密码不对" : res.status === 429 ? `试错太多次，${seconds > 0 ? seconds : 1} 秒后再试` : "登录失败");
    } catch {
      setError("登录失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="flex min-h-dvh items-center justify-center bg-[var(--pb-bg)] p-4 text-[var(--pb-ink)]">
      <form onSubmit={submit} className="w-full max-w-xs space-y-3 rounded-lg border border-[var(--pb-line)] bg-[var(--pb-panel)] p-5">
        <h1 className="text-lg font-semibold">家里的控制台</h1>
        <div className="relative flex items-center">
          <input
            type={showPassword ? "text" : "password"}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="密码"
            autoComplete="current-password"
            autoFocus
            required
            disabled={busy}
            className="w-full rounded border border-[var(--pb-line)] bg-[var(--pb-field)] py-2 pl-3 pr-14"
          />
          <button
            type="button"
            onClick={() => setShowPassword((v) => !v)}
            aria-label={showPassword ? "隐藏密码" : "显示密码"}
            aria-pressed={showPassword}
            className="absolute right-1.5 rounded px-2 py-1 text-xs text-[var(--pb-muted)] hover:bg-[var(--pb-hover)] hover:text-[var(--pb-ink)]"
          >
            {showPassword ? "隐藏" : "显示"}
          </button>
        </div>
        <button type="submit" disabled={busy || !password}
          className="w-full rounded bg-[var(--pb-accent)] py-2 text-[var(--pb-accent-ink)] disabled:opacity-50">{busy ? "登录中…" : "登录"}</button>
        <p className="min-h-5 text-sm text-[var(--pb-bad)]" role="alert">{error}</p>
      </form>
    </main>
  );
}
