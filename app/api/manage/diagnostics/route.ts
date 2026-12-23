import { NextResponse } from "next/server";
import { requestAgent } from "@/lib/agent-request";
import { toolErrorReport } from "@/lib/tool-errors";

export const dynamic = "force-dynamic";

// GET /api/manage/diagnostics?agent=<id> - failed tool calls grouped by tool and cause, from session records.
export async function GET(req: Request) {
  const agent = requestAgent(req);
  if (agent instanceof NextResponse) return agent;
  return NextResponse.json(toolErrorReport(agent.sessionsDir), { headers: { "Cache-Control": "no-store" } });
}
