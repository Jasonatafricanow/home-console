import { BASE_PATH } from "@/lib/base-path";
import type { GatewayMode } from "@/lib/gateway-mode";

export const FNOS_LOGOUT_NOTICE = "当前登录态由飞牛网关 (:8001) 统一托管，请在飞牛 NAS 桌面右上角退出账号。";

export interface LogoutResult {
  outcome: "fnos-managed" | "zhongshu" | "direct";
  message?: string;
}

export interface LogoutOptions {
  fetchImpl?: typeof fetch;
  redirect?: (url: string) => void;
  onNotice?: (message: string) => void;
  basePath?: string;
  origin?: string;
  gatewayMode?: GatewayMode;
}

function prefixed(basePath: string, path: string): string {
  const clean = basePath.replace(/\/+$/, "");
  return clean ? `${clean}${path}` : path;
}

/**
 * Clears the console's own web-auth session cookie and (when under Zhongshu :8780) the hub gateway session:
 * - fnOS (:8001) gateway-managed: clears local cookie and surfaces a clear notice instead of bouncing into a 307 loop.
 * - Zhongshu (:8780): revokes /_hub/logout and redirects directly to `/` (avoiding an extra 307 via /app/piweb/login).
 * - Direct standalone password auth: clears local cookie and redirects to `/login`.
 */
export async function performLogout(options: LogoutOptions = {}): Promise<LogoutResult> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const basePath = options.basePath ?? BASE_PATH;
  const origin = options.origin ?? (typeof window !== "undefined" ? window.location.origin : "");
  const redirect = options.redirect ?? ((url: string) => {
    if (typeof window !== "undefined") window.location.assign(url);
  });

  const authUrl = prefixed(basePath, "/api/web-auth");
  const hubLogoutUrl = origin ? `${origin.replace(/\/+$/, "")}/_hub/logout` : "/_hub/logout";
  const loginUrl = prefixed(basePath, "/login");

  const withTimeout = (ms: number): AbortSignal | undefined =>
    typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
      ? AbortSignal.timeout(ms)
      : undefined;

  if (options.gatewayMode === "fnos") {
    await Promise.allSettled([
      fetchImpl(authUrl, {
        method: "DELETE",
        credentials: "same-origin",
        signal: withTimeout(4000),
      }),
    ]);
    options.onNotice?.(FNOS_LOGOUT_NOTICE);
    return { outcome: "fnos-managed", message: FNOS_LOGOUT_NOTICE };
  }

  const [authRes, hubRes] = await Promise.allSettled([
    fetchImpl(authUrl, {
      method: "DELETE",
      credentials: "same-origin",
      signal: withTimeout(4000),
    }),
    fetchImpl(hubLogoutUrl, {
      method: "POST",
      credentials: "same-origin",
      signal: withTimeout(3000),
    }),
  ]);

  let gatewayManaged = false;
  if (authRes.status === "fulfilled" && authRes.value.ok) {
    const body = await authRes.value.json().catch(() => null) as { gatewayManaged?: boolean } | null;
    if (body?.gatewayManaged === true) gatewayManaged = true;
  }

  if (gatewayManaged) {
    options.onNotice?.(FNOS_LOGOUT_NOTICE);
    return { outcome: "fnos-managed", message: FNOS_LOGOUT_NOTICE };
  }

  const hubLoggedOut = options.gatewayMode === "zhongshu"
    || (hubRes.status === "fulfilled" && hubRes.value.ok);

  if (hubLoggedOut) {
    redirect("/");
    return { outcome: "zhongshu" };
  }

  redirect(loginUrl);
  return { outcome: "direct" };
}
