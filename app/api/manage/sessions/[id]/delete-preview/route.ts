import { NextResponse } from "next/server";
import { artifactConfig, listArtifacts, sessionOnlyArtifacts } from "@/lib/artifacts";
import { forgetSessionMemory, MemoryForgetError } from "@/lib/memory-forget";
import { agents } from "@/lib/agents";
import { requestAgent } from "@/lib/agent-request";
import { listSessions, SESSION_ID, sessionFamily } from "@/lib/sessions";

export const dynamic = "force-dynamic";

// GET /api/manage/sessions/[id]/delete-preview - what deleting this session takes with it, nothing changed:
// the sessions (it and the subagent/side sessions below it), the MR-Mem entries citing them (a dry run),
// and the files only they mention that are not kept.
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const agent = requestAgent(req);
  if (agent instanceof NextResponse) return agent;
  if (!SESSION_ID.test(id)) return NextResponse.json({ error: "不是会话 id" }, { status: 400 });
  const familyList = sessionFamily(listSessions(agent.sessionsDir), id);
  if (!familyList.length) return NextResponse.json({ error: "没有这个会话" }, { status: 404 });
  const family = new Set(familyList.map((session) => session.id));
  const sessions = agents().flatMap((a) => listSessions(a.sessionsDir));
  let memory;
  let memoryError: string | undefined;
  let memoryPartial;
  try {
    memory = await forgetSessionMemory(family, { dryRun: true, scopes: agent.memoryScopes });
  } catch (error) {
    if (!(error instanceof MemoryForgetError)) throw error;
    memoryError = error.message;
    memoryPartial = error.partial;
  }
  const artifacts = sessionOnlyArtifacts([...family], listArtifacts(sessions.map((s) => ({ id: s.id, path: s.path })), artifactConfig()));
  return NextResponse.json({ sessions: [...family], memory, memoryError, memoryPartial, artifacts }, { headers: { "Cache-Control": "no-store" } });
}
