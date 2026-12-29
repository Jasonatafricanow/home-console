import { NextResponse } from "next/server";
import { AuditValidationError, readSleepAudit, sendCorrection } from "@/lib/statebar-audit";

export const dynamic = "force-dynamic";

function scrubConfiguredDbPath(message: string): string {
  const configured = process.env.PI_WEB_STATEBAR_DB?.trim();
  return configured ? message.split(configured).join("<path>") : message;
}

// 管理 › 审计: StateBar sleep records of the last 30 days.
//   GET  ?subject=  - records by day (read-only DB), the audit trail, the health-sync queue
//   POST { action: "supersede" | "restore", subjectId, episodeId, reason } - through StateBar's REST
export async function GET(req: Request) {
  try {
    const subject = new URL(req.url).searchParams.get("subject");
    return NextResponse.json(await readSleepAudit(subject), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error);
    return NextResponse.json(
      { error: scrubConfiguredDbPath(raw) },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  try {
    return NextResponse.json(await sendCorrection(body), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const isValidation = error instanceof AuditValidationError;
    return NextResponse.json({ error: message }, { status: isValidation ? 400 : 502, headers: { "Cache-Control": "no-store" } });
  }
}
