import { NextResponse } from "next/server";
import {
  listContainers, listNetworks, mihomo, mihomoConfig, splitProxies, summarizeConnections,
} from "@/lib/network-console";
import { configFile } from "@/lib/mihomo-config";
import { defaultFuseGroup, fuse, readFuse, unfuse } from "@/lib/mihomo-fuse";

export const dynamic = "force-dynamic";

const settle = async <T,>(work: Promise<T>): Promise<{ data?: T; error?: string }> => {
  try { return { data: await work }; } catch (error) { return { error: error instanceof Error ? error.message : String(error) }; }
};

// GET /api/manage/network[?part=connections] - proxy gateway state, live connections, containers and networks.
export async function GET(req: Request) {
  const config = mihomoConfig();
  if (new URL(req.url).searchParams.get("part") === "connections") {
    const connections = await settle(mihomo("/connections").then(summarizeConnections));
    return NextResponse.json({ connections }, { headers: { "Cache-Control": "no-store" } });
  }
  const [version, configs, proxies, connections, rules, containers, networks] = await Promise.all([
    settle(mihomo<{ version: string; meta?: boolean }>("/version")),
    settle(mihomo<Record<string, unknown>>("/configs")),
    settle(mihomo<{ proxies: Record<string, Record<string, unknown>> }>("/proxies").then((d) => splitProxies(d.proxies))),
    settle(mihomo("/connections").then(summarizeConnections)),
    settle(mihomo<{ rules: { type: string; payload: string; proxy: string }[] }>("/rules").then((d) => d.rules)),
    settle(listContainers()),
    settle(listNetworks()),
  ]);
  const c = configs.data as Record<string, unknown> | undefined;
  const fuseGroup = defaultFuseGroup(proxies.data?.groups ?? [], rules.data ?? []);
  const tun = (c?.tun ?? {}) as Record<string, unknown>;
  return NextResponse.json({
    dashboard: config?.dashboard ?? null,
    lanPanel: config?.lanPanel ?? null,
    gateway: config ? {
      version: version.data?.version ?? null,
      error: version.error ?? configs.error ?? null,
      mode: c?.mode ?? null,
      mixedPort: c?.["mixed-port"] ?? null,
      allowLan: c?.["allow-lan"] ?? null,
      tun: c ? { enable: Boolean(tun.enable), device: tun.device ?? null, stack: tun.stack ?? null,
        excludeInterface: tun["exclude-interface"] ?? null, routeExclude: tun["route-exclude-address"] ?? null } : null,
    } : { error: "未配置 mihomo 网关地址" },
    proxies, connections, rules, containers, networks,
    fuse: { group: fuseGroup, state: readFuse() },
    configEditable: Boolean(configFile()),
  },{ headers: { "Cache-Control": "no-store" } });
}

// POST { action: "select", group, name } | { action: "delay", name } | { action: "groupDelay", group }
//      | { action: "mode", mode } | { action: "close", id } | { action: "closeAll" }
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({})) as Record<string, string>;
  const name = (value: unknown) => encodeURIComponent(String(value ?? ""));
  const testUrl = encodeURIComponent(process.env.PI_WEB_MIHOMO_TEST_URL || "https://www.gstatic.com/generate_204");
  try {
    switch (body.action) {
      case "select":
        if (!body.group || !body.name) return NextResponse.json({ error: "缺少代理组或节点名" }, { status: 400 });
        await mihomo(`/proxies/${name(body.group)}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: body.name }) });
        return NextResponse.json({ ok: true });
      case "delay":
        if (!body.name) return NextResponse.json({ error: "缺少节点名" }, { status: 400 });
        return NextResponse.json(await mihomo(`/proxies/${name(body.name)}/delay?url=${testUrl}&timeout=6000`, { signal: AbortSignal.timeout(10000) }));
      case "groupDelay":
        if (!body.group) return NextResponse.json({ error: "缺少代理组名" }, { status: 400 });
        return NextResponse.json(await mihomo(`/group/${name(body.group)}/delay?url=${testUrl}&timeout=6000`, { signal: AbortSignal.timeout(15000) }));
      case "mode":
        if (!["rule", "global", "direct"].includes(body.mode)) return NextResponse.json({ error: "未知模式" }, { status: 400 });
        await mihomo("/configs", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode: body.mode }) });
        return NextResponse.json({ ok: true });
      case "fuse":
        if (!body.group) return NextResponse.json({ error: "没有指定代理组" }, { status: 400 });
        return NextResponse.json({ ok: true, state: await fuse(mihomo, body.group, body.target || "DIRECT") });
      case "unfuse":
        return NextResponse.json({ ok: true, state: await unfuse(mihomo) });
      case "close":
        if (!body.id) return NextResponse.json({ error: "缺少连接 ID" }, { status: 400 });
        await mihomo(`/connections/${name(body.id)}`, { method: "DELETE" });
        return NextResponse.json({ ok: true });
      case "closeAll":
        await mihomo("/connections", { method: "DELETE" });
        return NextResponse.json({ ok: true });
      default:
        return NextResponse.json({ error: "未知操作" }, { status: 400 });
    }
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 502 });
  }
}
