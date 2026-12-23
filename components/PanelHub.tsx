import { BASE_PATH } from "@/lib/base-path";
import type { GatewayMode } from "@/lib/gateway-mode";
import { LogoutButton } from "@/components/LogoutButton";
import { ThemeToggle } from "@/components/ThemeToggle";
import { CommandPaletteTrigger } from "@/components/CommandPaletteTrigger";

export interface PanelEntry {
  readonly key: string;
  readonly href: string;
  readonly label: string;
  /** External gateway app routed outside this console's basePath. */
  readonly external: boolean;
  /** Only mounted on Zhongshu (:8780), NOT available on fnOS (:8001). */
  readonly zhongshuOnly?: boolean;
}

// The bar back to the other home panels (shared look, panel-base). External entries are filtered by gateway
// capabilities so fnOS (:8001) never renders 404 routes that only exist on Zhongshu (:8780).
export const PANELS = [
  { key: "chat", href: "/chat", label: "对话", external: false },
  { key: "manage", href: "/manage", label: "管理", external: false },
  { key: "atlas", href: "/app/atlas-me/", label: "记忆图谱", external: true, zhongshuOnly: true },
  { key: "workbench", href: "/app/workbench/", label: "工作台", external: true },
  { key: "health", href: "/app/health/", label: "健康", external: true, zhongshuOnly: true },
  { key: "nutrition", href: "/app/nutrition/", label: "家庭营养", external: true },
  { key: "desktop", href: "/app/desktop/vnc.html?path=app/desktop/websockify&autoconnect=1&resize=scale", label: "远程桌面", external: true, zhongshuOnly: true },
  { key: "fluxdown", href: "/app/fluxdown/", label: "下载", external: true, zhongshuOnly: true },
  { key: "ow", href: "/ow/agent/", label: "观察窗", external: true, zhongshuOnly: true },
  { key: "proxy", href: "/app/proxypanel/", label: "旁路代理", external: true },
] as const satisfies readonly PanelEntry[];

export type PanelKey = (typeof PANELS)[number]["key"];

/** Height of the bar; pages that fill the screen take it off their own height. */
export const PANEL_HUB_HEIGHT = "40px";

export function visiblePanels(
  basePath: string = BASE_PATH,
  gatewayMode?: GatewayMode,
): { key: PanelKey; href: string; label: string }[] {
  const mode: GatewayMode = gatewayMode ?? (basePath ? "fnos" : "direct");
  return PANELS
    .filter((entry) => {
      if (!entry.external) return true;
      if (mode === "direct" || !basePath) return false;
      if (mode === "fnos") return !("zhongshuOnly" in entry && entry.zhongshuOnly);
      return true;
    })
    .map((entry) => ({
      key: entry.key,
      href: entry.external ? entry.href : `${basePath}${entry.href}`,
      label: entry.label,
    }));
}

export function PanelHub({
  active,
  basePath = BASE_PATH,
  gatewayMode,
}: {
  active: PanelKey;
  basePath?: string;
  gatewayMode?: GatewayMode;
}) {
  const mode: GatewayMode = gatewayMode ?? (basePath ? "fnos" : "direct");
  return (
    <nav className="pb-hub" aria-label="家里的面板">
      <b>家里的面板</b>
      {visiblePanels(basePath, mode).map((entry) => (
        <a key={entry.key} href={entry.href} aria-current={entry.key === active ? "page" : undefined}>{entry.label}</a>
      ))}
      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        <CommandPaletteTrigger />
        <ThemeToggle />
        <LogoutButton variant="hub" basePath={basePath} gatewayMode={mode} className="!ml-0" />
      </div>
    </nav>
  );
}
