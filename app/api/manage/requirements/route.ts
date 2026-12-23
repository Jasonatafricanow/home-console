import { NextResponse } from "next/server";
import { DEFAULT_PROJECT, readRequirements } from "@/lib/requirements";

export const dynamic = "force-dynamic";

// GET /api/manage/requirements - the workbench 需求 project's open tasks (and the last few finished), read-only.
// PI_WEB_WORKBENCH_DB: the workbench SQLite file; PI_WEB_REQUIREMENTS_PROJECT: the project id.
export async function GET() {
  const projectId = process.env.PI_WEB_REQUIREMENTS_PROJECT?.trim() || DEFAULT_PROJECT;
  const path = process.env.PI_WEB_WORKBENCH_DB?.trim();
  if (!path) return NextResponse.json({ requirements: null, projectId }, { headers: { "Cache-Control": "no-store" } });
  try {
    const requirements = await readRequirements(path, projectId);
    return NextResponse.json({ requirements, projectId }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error);
    const safe = raw.replace(/(?:[A-Za-z]:\\|\/)[^\s'"`),;]+/g, "<path>");
    return NextResponse.json({ error: safe, projectId }, { status: 502 });
  }
}
