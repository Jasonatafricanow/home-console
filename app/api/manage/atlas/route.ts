import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

// GET /api/manage/atlas - where 记忆图谱 (the read-only Atlas over MR-Mem + WeChat) is served, for 管理's embed.
// PI_WEB_ATLAS_URL, e.g. /app/atlas-me/ behind the fnOS gateway; unset = the tab says so.
export async function GET() {
  return NextResponse.json({ url: process.env.PI_WEB_ATLAS_URL?.trim() || null }, { headers: { "Cache-Control": "no-store" } });
}
