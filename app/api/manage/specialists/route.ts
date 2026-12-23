import { NextResponse } from "next/server";
import { agents } from "@/lib/agents";
import { gatewayJson, hasGateway } from "@/lib/agent-gateway";

export const dynamic = "force-dynamic";

const SCOPE_LABELS: Record<string, string> = {
  personal: "个人（主代理）",
  work: "工作代理",
  shared: "协作租户",
};

interface ErrandTenantsPayload {
  ok?: boolean;
  errandModel?: string;
  desktop?: Record<string, { configured?: boolean; ready?: boolean; viewer?: string }>;
  browser?: Record<string, { initialized?: boolean; ready?: boolean }>;
  activeScopes?: Record<string, unknown>;
  dispatchScopes?: string[];
}

interface ErrandModelPayload {
  current?: string;
  label?: string;
  thinkingLevel?: string;
  available?: boolean;
}

interface ChatHistoryPayload {
  errand?: Record<string, unknown> | null;
}

interface VaultPayload {
  initialized?: boolean;
  unlocked?: boolean;
  count?: number;
  lock_at?: string | null;
}

interface StatusV1Payload {
  running?: boolean;
  queued?: number;
  model?: string;
  line?: string;
  level?: number;
  last_error_age_seconds?: number | null;
}

async function safeGet<T>(path: string, agent: ReturnType<typeof agents>[number] | undefined): Promise<{ data?: T; error?: string }> {
  if (!agent) return { error: "无主代理" };
  if (!hasGateway(agent)) return { error: "未配置网关" };
  try {
    return { data: await gatewayJson<T>(path, undefined, 6000, agent) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * GET /api/manage/specialists
 * Unified live telemetry for the errand specialist (multi-tenant desktop/browser + vault + active job)
 * and configured companion agent runtimes without leaking any secrets.
 */
export async function GET(req?: Request) {
  const list = agents();
  const requestedAgent = req ? new URL(req.url).searchParams.get("agent")?.trim() : "";
  const primary = (requestedAgent ? list.find((a) => a.id === requestedAgent) : undefined) ?? list[0];

  const [tenantsRes, errandModelRes, historyRes, vaultRes, companions] = await Promise.all([
    safeGet<ErrandTenantsPayload>("/errand/tenants", primary),
    safeGet<ErrandModelPayload>("/errand/model", primary),
    safeGet<ChatHistoryPayload>("/chat/history?limit=1", primary),
    safeGet<VaultPayload>("/vault", primary),
    Promise.all(list.map(async (ag) => {
      const st = await safeGet<StatusV1Payload>("/status/v1", ag);
      return {
        id: ag.id,
        name: ag.name,
        live: Boolean(ag.lanUrl && ag.lanToken) && !st.error,
        running: Boolean(st.data?.running),
        queued: st.data?.queued ?? 0,
        model: st.data?.model ?? "",
        line: st.data?.line ?? (st.error ? "离线" : "待命"),
        error: st.error ?? null,
      };
    })),
  ]);

const DEFAULT_GATEWAY_DESKTOP_PATH = "/app/desktop/vnc.html?path=app/desktop/websockify&autoconnect=1&resize=scale";

function normalizeTenantViewer(scope: string, rawViewer: string | undefined, ready: boolean): { viewerPath: string | null; viewerAvailable: boolean } {
  const raw = String(rawViewer ?? "").trim();
  if (!raw) {
    if (scope === "personal" && ready) {
      return { viewerPath: DEFAULT_GATEWAY_DESKTOP_PATH, viewerAvailable: true };
    }
    return { viewerPath: null, viewerAvailable: false };
  }
  try {
    const isRel = raw.startsWith("/");
    const u = new URL(raw, isRel ? "http://hub.local" : undefined);
    u.searchParams.delete("password");
    const isGatewayDesktop = u.pathname.startsWith("/app/desktop") || u.port === "6080";
    if (isGatewayDesktop) {
      return { viewerPath: DEFAULT_GATEWAY_DESKTOP_PATH, viewerAvailable: true };
    }
    if (isRel) {
      return { viewerPath: `${u.pathname}${u.search}`, viewerAvailable: true };
    }
    return { viewerPath: u.toString(), viewerAvailable: true };
  } catch {
    return { viewerPath: scope === "personal" ? DEFAULT_GATEWAY_DESKTOP_PATH : null, viewerAvailable: scope === "personal" };
  }
}

  const td = tenantsRes.data;
  const scopeKeys = Array.from(new Set([
    "personal",
    "work",
    ...Object.keys(td?.desktop ?? {}),
    ...Object.keys(td?.browser ?? {}),
  ]));
  const tenants = scopeKeys.map((scope) => {
    const desk = td?.desktop?.[scope];
    const br = td?.browser?.[scope];
    const activeObj = td?.activeScopes?.[scope];
    const desktopReady = Boolean(desk?.ready);
    const { viewerPath, viewerAvailable } = normalizeTenantViewer(scope, desk?.viewer, desktopReady);
    return {
      scope,
      label: SCOPE_LABELS[scope] ?? scope,
      desktopConfigured: Boolean(desk?.configured),
      desktopReady,
      browserInitialized: Boolean(br?.initialized),
      browserReady: Boolean(br?.ready),
      active: Boolean(activeObj),
      viewerPath,
      viewerAvailable,
    };
  });

  const activeErrand = historyRes.data?.errand ?? null;
  const errObj = activeErrand && typeof activeErrand === "object"
    ? {
        id: String(activeErrand.errandId ?? activeErrand.id ?? ""),
        task: String(activeErrand.task ?? ""),
        status: String(activeErrand.status ?? ""),
        summary: String(activeErrand.summary ?? activeErrand.detail ?? ""),
      }
    : null;

  return NextResponse.json({
    errand: {
      online: !tenantsRes.error && Boolean(td?.ok !== false),
      model: errandModelRes.data?.current || td?.errandModel || "",
      modelLabel: errandModelRes.data?.label || "",
      thinkingLevel: errandModelRes.data?.thinkingLevel || "",
      available: errandModelRes.data?.available ?? Boolean(td?.ok),
      activeJob: errObj,
      tenants,
      error: tenantsRes.error ?? null,
    },
    vault: {
      initialized: Boolean(vaultRes.data?.initialized),
      unlocked: Boolean(vaultRes.data?.unlocked),
      count: vaultRes.data?.count ?? 0,
      lockAt: vaultRes.data?.lock_at ?? null,
      error: vaultRes.error ?? null,
    },
    companions,
  }, { headers: { "Cache-Control": "no-store" } });
}
