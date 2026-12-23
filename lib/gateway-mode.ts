import { BASE_PATH } from "@/lib/base-path";

export type GatewayMode = "zhongshu" | "fnos" | "direct";

export const ZHONGSHU_GATEWAY_HEADER = "x-zhongshu-gateway";

export function isGatewayMode(value: unknown): value is GatewayMode {
  return value === "zhongshu" || value === "fnos" || value === "direct";
}

/**
 * Determine which gateway is serving this request on the server:
 * - "zhongshu": HomeHub unified gateway (:8780), explicitly marked by `X-Zhongshu-Gateway: 1`
 * - "fnos": fnOS app gateway (:8001), mounted under BASE_PATH without the Zhongshu header
 * - "direct": standalone local / direct port without a gateway basePath
 */
export function resolveServerGatewayMode(
  headers: { get(name: string): string | null },
  basePath: string = BASE_PATH,
): GatewayMode {
  if (headers.get(ZHONGSHU_GATEWAY_HEADER)?.trim() === "1") return "zhongshu";
  return basePath ? "fnos" : "direct";
}

export function detectClientGatewayMode(basePath: string = BASE_PATH): GatewayMode {
  if (typeof document !== "undefined") {
    const raw = document.documentElement?.dataset?.gateway;
    if (isGatewayMode(raw)) return raw;
  }
  if (typeof window !== "undefined") {
    if (window.location.port === "8780") return "zhongshu";
    if (window.location.port === "8001") return "fnos";
  }
  return basePath ? "fnos" : "direct";
}

export function zhongshuOriginForHost(hostname?: string): string {
  const clean = (hostname || "").trim() || "hub.local";
  const bracketed = clean.includes(":") && !clean.startsWith("[") ? `[${clean}]` : clean;
  return `http://${bracketed}:8780`;
}

export function resolveDesktopHref(
  viewerPath: string,
  gatewayMode: GatewayMode,
  hostname?: string,
): { href: string; externalGateway: boolean } {
  if (gatewayMode === "fnos" && viewerPath.startsWith("/app/desktop")) {
    return {
      href: `${zhongshuOriginForHost(hostname)}${viewerPath}`,
      externalGateway: true,
    };
  }
  return { href: viewerPath, externalGateway: false };
}
