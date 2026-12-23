import { NextResponse } from "next/server";
import { NO_STORE, requestAgent } from "@/lib/agent-request";
import { entryText, findSession, SESSION_ID } from "@/lib/sessions";

export const dynamic = "force-dynamic";

// GET /api/sessions/[id]/text?agent=&entry= - the whole text of a tool result the view cut short.
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const agent = requestAgent(req);
  if (agent instanceof NextResponse) return agent;
  const summary = SESSION_ID.test(id) ? findSession(agent.sessionsDir, id) : undefined;
  const text = summary ? entryText(summary, new URL(req.url).searchParams.get("entry") ?? "") : null;
  if (text === null) return NextResponse.json({ error: "没有这条" }, { status: 404 });
  return NextResponse.json({ text }, { headers: NO_STORE });
}
