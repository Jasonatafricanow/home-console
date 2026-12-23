import { NextResponse } from "next/server";
import { requestAgent } from "@/lib/agent-request";
import { gatewayJson, hasGateway } from "@/lib/agent-gateway";
import { usageReport } from "@/lib/usage-stats";

export const dynamic = "force-dynamic";

// GET /api/manage/usage?agent=<id> - tokens and cost by day and model (last 30 days) + balance.
export async function GET(req: Request) {
  const agent = requestAgent(req);
  if (agent instanceof NextResponse) return agent;
  const report = usageReport(30, agent.sessionsDir);
  let balance: string | null = null;
  if (hasGateway(agent)) {
    try { balance = (await gatewayJson<{ text: string | null }>("/usage/balance", undefined, 15000, agent)).text; }
    catch (error) { balance = `余额：查询失败（${error instanceof Error ? error.message : String(error)}）`; }
  }
  return NextResponse.json({ agent: { id: agent.id, name: agent.name }, report, balance }, { headers: { "Cache-Control": "no-store" } });
}
