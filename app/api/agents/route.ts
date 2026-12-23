import { NextResponse } from "next/server";
import { agents, publicAgent } from "@/lib/agents";
import { NO_STORE } from "@/lib/agent-request";

export const dynamic = "force-dynamic";

// GET /api/agents - the identities this console shows, and which of them can be talked to.
export function GET() {
  return NextResponse.json({ agents: agents().map(publicAgent) }, { headers: NO_STORE });
}
