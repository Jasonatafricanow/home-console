import { NextResponse } from "next/server";
import { agentById, type Agent } from "./agents";

/** The agent a request names with `?agent=` (the first one when it names none), or a 404 answer. */
export function requestAgent(req: Request): Agent | NextResponse {
  const id = new URL(req.url).searchParams.get("agent");
  return agentById(id) ?? NextResponse.json({ error: "没有这个身份" }, { status: 404 });
}

export const NO_STORE = { "Cache-Control": "no-store" };
