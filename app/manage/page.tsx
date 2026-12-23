import { headers } from "next/headers";
import { BASE_PATH } from "@/lib/base-path";
import { resolveServerGatewayMode } from "@/lib/gateway-mode";
import { ManageClient, type ManageTab } from "./ManageClient";

export const dynamic = "force-dynamic";

const VALID_TABS: ReadonlySet<string> = new Set([
  "overview", "artifacts", "sessions", "mounts", "models", "usage", "diagnostics", "audit", "network", "vault", "atlas", "direct",
]);

function firstParam(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return typeof value === "string" ? value : null;
}

export default async function ManagePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [params, hdrs] = await Promise.all([searchParams, headers()]);
  const rawTab = firstParam(params.tab);
  const initialTab: ManageTab = rawTab && VALID_TABS.has(rawTab) ? (rawTab as ManageTab) : "overview";
  const initialEmbed = firstParam(params.embed) === "1";
  const initialAgent = firstParam(params.agent) ?? "";
  const initialVaultRequest = initialTab === "vault" ? firstParam(params.request) : null;
  const gatewayMode = resolveServerGatewayMode(hdrs, BASE_PATH);
  return (
    <ManageClient
      initialEmbed={initialEmbed}
      initialTab={initialTab}
      initialAgent={initialAgent}
      initialVaultRequest={initialVaultRequest}
      gatewayMode={gatewayMode}
    />
  );
}
