import { readFileSync } from "fs";
import { NextResponse } from "next/server";
import { NO_STORE, requestAgent } from "@/lib/agent-request";
import { listSessions } from "@/lib/sessions";

export const dynamic = "force-dynamic";

// GET /api/sessions?agent=&q= - an agent's sessions, newest first; q filters by words anywhere in the transcript.
export function GET(req: Request) {
  const agent = requestAgent(req);
  if (agent instanceof NextResponse) return agent;
  const q = new URL(req.url).searchParams.get("q")?.trim().toLowerCase();
  let sessions = listSessions(agent.sessionsDir);
  if (q) sessions = sessions.filter((session) => session.title.toLowerCase().includes(q) || transcriptHas(session.path, q));
  return NextResponse.json({
    sessions: sessions.map(({ path: _path, ...rest }) => rest),
  }, { headers: NO_STORE });
}

function transcriptHas(path: string, q: string): boolean {
  try {
    // Only what people said and the answers' text, not tool output or pictures.
    for (const line of readFileSync(path, "utf8").split("\n")) {
      if (!line.includes('"role":"user"') && !line.includes('"role":"assistant"')) continue;
      const entry = JSON.parse(line);
      const content = entry.message?.content;
      const text = typeof content === "string" ? content
        : Array.isArray(content) ? content.filter((p: { type?: string }) => p?.type === "text").map((p: { text?: string }) => p.text ?? "").join("") : "";
      if (text.toLowerCase().includes(q)) return true;
    }
  } catch { /* unreadable: no match */ }
  return false;
}
