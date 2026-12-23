import { NextResponse } from "next/server";
import { agentById } from "@/lib/agents";
import { gatewayConfig, gatewayFetch } from "@/lib/agent-gateway";

export const dynamic = "force-dynamic";

// 管理 › 保险柜 › 直接输入: the owner types into the agent's browser page without going through the chat.
//   GET  - { open, url, title, width, height, image (masked JPEG, base64), fields: [{ index, kind, label, filled, focused, box }], typed, errand?, desktopViewer? }
//   POST { action: "type", index, text } | { action: "done" }  (the text is passed on and never logged or echoed)
function resolveAgent(req: Request) {
  const id = new URL(req.url).searchParams.get("agent");
  if (!id) return undefined;
  return agentById(id);
}

export async function GET(req: Request) {
  const agent = resolveAgent(req);
  if (!agent && !gatewayConfig()) return NextResponse.json({ error: "没有配置代理网关" }, { status: 409 });
  try {
    const res = await gatewayFetch("/browser/direct", { agent, timeoutMs: 30000 });
    const data = await res.json().catch(() => ({})) as { error?: string };
    if (!res.ok) return NextResponse.json({ error: data.error ?? `网关 HTTP ${res.status}` }, { status: res.status });
    return NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 502 });
  }
}

export async function POST(req: Request) {
  const agent = resolveAgent(req);
  if (!agent && !gatewayConfig()) return NextResponse.json({ error: "没有配置代理网关" }, { status: 409 });
  const body = await req.json().catch(() => ({}));
  try {
    const res = await gatewayFetch("/browser/direct", {
      agent,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      timeoutMs: 30000,
    });
    const data = await res.json().catch(() => ({})) as { error?: string };
    if (!res.ok) return NextResponse.json({ error: data.error ?? `网关 HTTP ${res.status}` }, { status: res.status });
    return NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: "网关没接住：" + (error instanceof Error ? error.message : String(error)).slice(0, 120) }, { status: 502 });
  }
}
