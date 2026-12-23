import { NextResponse } from "next/server";
import { GATEWAY_VIEWS, GatewayError, modelGatewayJson, type GatewayView } from "@/lib/model-gateway";

export const dynamic = "force-dynamic";

// 管理 › 用量 › 网关 (11-29): the model gateway's admin API, read-only, the admin token kept here.
//   GET ?view=usage&group_by=consumer|provider|model|credential|day|status&month=YYYY-MM|days=N&consumer=&model=&provider=&credential=&errors=1
//   GET ?view=logs&limit=&offset=&(filters as above) | ?view=switches&limit= | ?view=keys | ?view=consumers
export async function GET(req: Request) {
  const query = new URL(req.url).searchParams;
  const view = query.get("view") as GatewayView;
  if (!GATEWAY_VIEWS.includes(view)) return NextResponse.json({ error: `view 只能是 ${GATEWAY_VIEWS.join(" / ")}` }, { status: 400 });
  try {
    return NextResponse.json(await modelGatewayJson(view, query), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const status = error instanceof GatewayError ? error.status : 502;
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status, headers: { "Cache-Control": "no-store" } });
  }
}
