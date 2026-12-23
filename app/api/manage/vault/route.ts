import { NextResponse } from "next/server";
import { requestAgent } from "@/lib/agent-request";
import { GatewayUnavailable, gatewayJson, hasGateway } from "@/lib/agent-gateway";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const agent = requestAgent(req);
  if (agent instanceof NextResponse) return agent;
  if (!hasGateway(agent)) return NextResponse.json({ error: `没有配置${agent.name}网关` }, { status: 409 });
  try {
    return NextResponse.json(await gatewayJson("/vault", undefined, 15000, agent), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 502 });
  }
}

export async function POST(req: Request) {
  const agent = requestAgent(req);
  if (agent instanceof NextResponse) return agent;
  if (!hasGateway(agent)) return NextResponse.json({ error: `没有配置${agent.name}网关` }, { status: 409 });
  const body = await req.json().catch(() => ({}));
  try {
    return NextResponse.json(await gatewayJson("/vault", body, 30000, agent), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const status = error instanceof GatewayUnavailable ? 503 : 400;
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status });
  }
}
