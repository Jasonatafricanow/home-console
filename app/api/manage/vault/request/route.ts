import { NextResponse } from "next/server";
import { requestAgent } from "@/lib/agent-request";
import { gatewayJson, hasGateway } from "@/lib/agent-gateway";

export const dynamic = "force-dynamic";

// 管理 › 保险柜 › 安全表单 (O52): what the agent asked for (from the one-time link), and the owner's answer.
//   GET  ?id=[&agent=]  - { kind, label, reason, host, owner, expires_at, can_save }
//   POST [?agent=] { id, fields, save, label?, owner? } | { action: "cancel", id }
export async function GET(req: Request) {
  const agent = requestAgent(req);
  if (agent instanceof NextResponse) return agent;
  if (!hasGateway(agent)) return NextResponse.json({ error: `没有配置${agent.name}网关` }, { status: 409 });
  const id = new URL(req.url).searchParams.get("id") ?? "";
  try {
    return NextResponse.json(await gatewayJson(`/vault/request?id=${encodeURIComponent(id)}`, undefined, 15000, agent), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 404 });
  }
}

export async function POST(req: Request) {
  const agent = requestAgent(req);
  if (agent instanceof NextResponse) return agent;
  if (!hasGateway(agent)) return NextResponse.json({ error: `没有配置${agent.name}网关` }, { status: 409 });
  const body = await req.json().catch(() => ({}));
  try {
    return NextResponse.json(await gatewayJson("/vault/request", body, 30000, agent), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 });
  }
}
