import { NextResponse } from "next/server";
import { requestAgent } from "@/lib/agent-request";
import { gatewayJson } from "@/lib/agent-gateway";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const agent = requestAgent(req);
  if (agent instanceof NextResponse) return agent;
  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  try {
    return NextResponse.json(await gatewayJson("/skills/edit", body, body.action === "read" ? 30000 : 600000, agent));
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 502 });
  }
}
