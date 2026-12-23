import { headers } from "next/headers";
import { BASE_PATH } from "@/lib/base-path";
import { resolveServerGatewayMode } from "@/lib/gateway-mode";
import { ChatClient } from "./ChatClient";

export const dynamic = "force-dynamic";

function firstParam(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return typeof value === "string" ? value : null;
}

export default async function ChatPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [params, hdrs] = await Promise.all([searchParams, headers()]);
  const initialEmbed = firstParam(params.embed) === "1";
  const initialAgent = firstParam(params.agent);
  const initialSession = firstParam(params.session);
  const gatewayMode = resolveServerGatewayMode(hdrs, BASE_PATH);
  return (
    <ChatClient
      initialEmbed={initialEmbed}
      initialAgent={initialAgent}
      initialSession={initialSession}
      gatewayMode={gatewayMode}
    />
  );
}
