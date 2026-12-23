import { NextResponse } from "next/server";
import { resolve } from "path";
import { artifactConfig, deleteArtifacts, listArtifactsResult, setKept, type ArtifactConfig } from "@/lib/artifacts";
import { checkpointConfig, purgeCheckpoints, workspacePath } from "@/lib/checkpoint-purge";
import { memoryConfig } from "@/lib/memory-forget";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { agents, agentById } from "@/lib/agents";
import { listSessions } from "@/lib/sessions";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

function configForRequest(req: Request): { config: ArtifactConfig; scopedAgent: ReturnType<typeof agentById> | null } {
  const base = artifactConfig();
  const id = new URL(req.url).searchParams.get("agent");
  if (!id) return { config: base, scopedAgent: null };
  const ag = agentById(id);
  if (!ag) return { config: base, scopedAgent: undefined };
  const isPrimary = ag.id === agents()[0]?.id;
  const roots = ag.artifactRoots && ag.artifactRoots.length > 0
    ? ag.artifactRoots.map((r) => resolve(r))
    : (isPrimary ? base.roots : []);
  return {
    config: { ...base, roots, mediaRoots: roots.length > 0 ? roots : base.mediaRoots },
    scopedAgent: ag,
  };
}

// GET /api/manage/artifacts?agent=<id> - every file under artifact roots with its keep mark, linked sessions, cleanup reason.
export async function GET(req: Request) {
  const { config, scopedAgent } = configForRequest(req);
  if (scopedAgent === undefined) return NextResponse.json({ error: "没有这个身份" }, { status: 404 });
  const targetAgents = scopedAgent ? [scopedAgent] : agents();
  const sessions = targetAgents.flatMap((agent) =>
    listSessions(agent.sessionsDir).map((session) => ({ ...session, agentId: agent.id, agentName: agent.name })));
  const { artifacts, truncated } = listArtifactsResult(sessions.map((session) => ({ id: session.id, path: session.path })), config);
  return NextResponse.json({
    roots: config.roots,
    staleDays: config.staleDays,
    memoryConfigured: memoryConfig() !== null,
    checkpointsConfigured: checkpointConfig(process.env, config.indexPath) !== null,
    truncated,
    sessions: sessions.map((session) => ({
      id: session.id,
      agentId: session.agentId,
      agentName: session.agentName,
      name: session.title,
      firstMessage: session.title,
      modified: session.modified,
    })),
    artifacts,
  }, { headers: NO_STORE });
}

// POST /api/manage/artifacts?agent=<id> - { action: "keep" | "unkeep" | "delete", keys: string[] }. Kept files are never deleted.
export async function POST(req: Request) {
  if (!isApiRequestAllowed(req)) return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  if (!hasJsonContentType(req)) return NextResponse.json({ error: "Content-Type must be application/json" }, { status: 415 });
  let body: { action?: unknown; keys?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 }); }
  const keys = body.keys;
  if (!Array.isArray(keys) || keys.length === 0 || keys.length > 1000 || !keys.every((key) => typeof key === "string")) {
    return NextResponse.json({ error: "keys must be a non-empty array of paths" }, { status: 400 });
  }
  const { config, scopedAgent } = configForRequest(req);
  if (scopedAgent === undefined) return NextResponse.json({ error: "没有这个身份" }, { status: 404 });
  switch (body.action) {
    case "keep": return NextResponse.json({ changed: setKept(keys, true, config) }, { headers: NO_STORE });
    case "unkeep": return NextResponse.json({ changed: setKept(keys, false, config) }, { headers: NO_STORE });
    case "delete": {
      const result = deleteArtifacts(keys, config);
      const checkpoints = checkpointConfig(process.env, config.indexPath);
      const paths = checkpoints ? result.deleted.map((key) => workspacePath(checkpoints, key)).filter((p): p is string => p !== null) : [];
      const checkpoint = await purgeCheckpoints(paths, checkpoints);
      return NextResponse.json({ ...result, checkpoint }, { headers: NO_STORE });
    }
    default: return NextResponse.json({ error: "action must be keep, unkeep or delete" }, { status: 400 });
  }
}
