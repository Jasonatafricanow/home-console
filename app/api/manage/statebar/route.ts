import { NextResponse } from "next/server";
import { requestAgent } from "@/lib/agent-request";
import { stateHistory, type StatebarView } from "@/lib/statebar-view";
import { gatewayJson } from "@/lib/agent-gateway";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const agent = requestAgent(req);
  if (agent instanceof NextResponse) return agent;
  const id = new URL(req.url).searchParams.get("state");
  try {
    const body = id ? await stateHistory(id) : await gatewayJson<StatebarView>("/statebar/view", undefined, 10000, agent);
    return NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: id ? 400 : 502 });
  }
}
