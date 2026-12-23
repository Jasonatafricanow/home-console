import { NextResponse } from "next/server";
import { NO_STORE, requestAgent } from "@/lib/agent-request";
import { forgetSessionMemory, MemoryForgetError } from "@/lib/memory-forget";
import { isApiRequestAllowed } from "@/lib/request-security";
import { deleteSessionFilesDetailed, findSession, listSessions, readSession, SESSION_ID, sessionFamily } from "@/lib/sessions";

export const dynamic = "force-dynamic";

// GET /api/sessions/[id]?agent=&before=&limit= - a session's conversation, paged back from the end.
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const agent = requestAgent(req);
  if (agent instanceof NextResponse) return agent;
  if (!SESSION_ID.test(id)) return NextResponse.json({ error: "不是会话 id" }, { status: 400 });
  const summary = findSession(agent.sessionsDir, id);
  if (!summary) return NextResponse.json({ error: "没有这个会话" }, { status: 404 });
  const url = new URL(req.url);
  const before = url.searchParams.has("before") ? Number(url.searchParams.get("before")) : undefined;
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 60, 1), 400);
  const { summary: { path: _path, ...rest }, ...view } = readSession(summary, { before, limit });
  return NextResponse.json({ ...view, summary: rest }, { headers: NO_STORE });
}

// DELETE /api/sessions/[id]?agent= - the session and the sessions below it, after their memories are forgotten.
// If the memory service is configured but cannot be reached, nothing is deleted.
export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isApiRequestAllowed(req)) return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  const { id } = await params;
  const agent = requestAgent(req);
  if (agent instanceof NextResponse) return agent;
  if (!SESSION_ID.test(id)) return NextResponse.json({ error: "不是会话 id" }, { status: 400 });
  const family = sessionFamily(listSessions(agent.sessionsDir), id);
  if (!family.length) return NextResponse.json({ error: "没有这个会话" }, { status: 404 });
  let memory;
  try {
    memory = await forgetSessionMemory(family.map((s) => s.id), { dryRun: false, scopes: agent.memoryScopes });
  } catch (error) {
    if (error instanceof MemoryForgetError) {
      const partial = error.partial;
      const anyDone = Boolean(
        partial?.scopeResults.some((s) => s.status === "done" || s.count > 0 || s.detachedCount > 0),
      );
      const prefix = anyDone ? "部分集合记忆已删，其余记忆集合失败，会话文件已保留" : "记忆没删掉，会话也没删";
      return NextResponse.json({ error: `${prefix}：${error.message}`, memoryPartial: partial }, { status: 502, headers: NO_STORE });
    }
    throw error;
  }
  const result = deleteSessionFilesDetailed(family);
  if (result.failed.length > 0) {
    const detail = result.failed.map((f) => `${f.fileName}: ${f.error}`).join("; ");
    return NextResponse.json(
      { error: `部分会话文件删除失败：${detail}`, deleted: result.deleted, failed: result.failed, memory },
      { status: 500, headers: NO_STORE },
    );
  }
  return NextResponse.json({ deleted: result.deleted, memory }, { headers: NO_STORE });
}
