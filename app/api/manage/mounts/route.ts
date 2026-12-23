import { basename } from "path";
import { NextResponse } from "next/server";
import { countUsage, mountsFile, readMounts, readWorkflowCatalog } from "@/lib/mounts";
import { memoryView, nutritionView, statebarView, workbenchView } from "@/lib/kernel-services";
import { agents } from "@/lib/agents";
import { requestAgent } from "@/lib/agent-request";
import { listSessions } from "@/lib/sessions";

export const dynamic = "force-dynamic";

// GET /api/manage/mounts?agent=<id> - the agent's live mounts manifest and usage counted from transcripts.
export async function GET(req: Request) {
  const agent = requestAgent(req);
  if (agent instanceof NextResponse) return agent;
  const isPrimary = agent.id === agents()[0]?.id;
  const file = agent.mountsFile || (isPrimary ? mountsFile() : "");
  const { manifest, error, modified } = file
    ? readMounts(file)
    : { manifest: null, error: `${agent.name} 尚未配置运行清单路径`, modified: undefined };
  const sessions = listSessions(agent.sessionsDir);
  const usage = countUsage(sessions.map((session) => ({ id: session.id, path: session.path })));
  const [statebar, nutrition, workbench, memory] = await Promise.all([
    isPrimary ? statebarView() : Promise.resolve(null),
    isPrimary ? nutritionView() : Promise.resolve(null),
    isPrimary ? workbenchView() : Promise.resolve(null),
    memoryView(process.env, agent.memoryScopes),
  ]);
  return NextResponse.json({
    agent: { id: agent.id, name: agent.name },
    file: file ? basename(file) : "", manifest, manifestError: error ?? null, modified: modified ?? null, usage,
    workflows: isPrimary ? readWorkflowCatalog() : null,
    services: { statebar, nutrition, workbench, memory },
  }, { headers: { "Cache-Control": "no-store" } });
}
