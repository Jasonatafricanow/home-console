import { NextResponse } from "next/server";
import { requestAgent } from "@/lib/agent-request";
import { entryImage, findSession, SESSION_ID } from "@/lib/sessions";

export const dynamic = "force-dynamic";

const SAFE = /^image\/(png|jpeg|gif|webp)$/;

// GET /api/sessions/[id]/image?agent=&entry=&i= - a picture stored inside a transcript entry.
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const agent = requestAgent(req);
  if (agent instanceof NextResponse) return agent;
  const url = new URL(req.url);
  const summary = SESSION_ID.test(id) ? findSession(agent.sessionsDir, id) : undefined;
  const image = summary ? entryImage(summary, url.searchParams.get("entry") ?? "", Number(url.searchParams.get("i") ?? 0)) : null;
  if (!image) return NextResponse.json({ error: "没有这张图" }, { status: 404 });
  return new Response(new Uint8Array(image.data), {
    headers: {
      "Content-Type": SAFE.test(image.mimeType) ? image.mimeType : "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, max-age=86400, immutable",
    },
  });
}
