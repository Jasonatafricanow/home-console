import { NextResponse } from "next/server";
import { requestAgent } from "@/lib/agent-request";
import { StateIdValidationError, stateHistory, type StatebarView } from "@/lib/statebar-view";
import { gatewayJson } from "@/lib/agent-gateway";

export const dynamic = "force-dynamic";

function scrubConfiguredDbPath(message: string): string {
  const configured = process.env.PI_WEB_STATEBAR_DB?.trim();
  return configured ? message.split(configured).join("<path>") : message;
}

export async function GET(req: Request) {
  const agent = requestAgent(req);
  if (agent instanceof NextResponse) return agent;
  const searchParams = new URL(req.url).searchParams;
  const hasStateParam = searchParams.has("state");
  const id = searchParams.get("state");
  try {
    const body = hasStateParam
      ? await stateHistory(id ?? "")
      : await gatewayJson<StatebarView>("/statebar/view", undefined, 10000, agent);
    return NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error);
    const status = error instanceof StateIdValidationError ? 400 : hasStateParam ? 503 : 502;
    return NextResponse.json(
      { error: scrubConfiguredDbPath(raw) },
      { status, headers: { "Cache-Control": "no-store" } },
    );
  }
}
