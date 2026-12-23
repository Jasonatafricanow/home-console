import { NextResponse } from "next/server";
import { readSleepAudit, sendCorrection } from "@/lib/statebar-audit";

export const dynamic = "force-dynamic";

// 管理 › 审计: StateBar sleep records of the last 30 days.
//   GET  ?subject=  - records by day (read-only DB), the audit trail, the health-sync queue
//   POST { action: "supersede" | "restore", subjectId, episodeId, reason } - through StateBar's REST
export async function GET(req: Request) {
  try {
    const subject = new URL(req.url).searchParams.get("subject");
    return NextResponse.json(await readSleepAudit(subject), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  try {
    return NextResponse.json(await sendCorrection(body));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const local = /未知操作|缺少|必须填|最多/.test(message);
    return NextResponse.json({ error: message }, { status: local ? 400 : 502 });
  }
}
