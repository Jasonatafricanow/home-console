import { basename } from "path";
import { NextResponse } from "next/server";
import { agents } from "@/lib/agents";
import { requestAgent } from "@/lib/agent-request";
import { assertPublicHttpUrl } from "@/lib/url-security";
import { gatewayJson, hasGateway } from "@/lib/agent-gateway";
import { checkModels, isAllowedEnvKeyRef, MASK, maskModels, modelsFile, readModels, unmaskModels, writeModels } from "@/lib/agent-models";

export const dynamic = "force-dynamic";

function resolveModelsFile(agent: { id: string; modelsFile?: string }): string | null {
  if (agent.modelsFile) return agent.modelsFile;
  return agent.id === agents()[0]?.id ? modelsFile() : null;
}

function sameOrigin(a: unknown, b: unknown): boolean {
  if (typeof a !== "string" || typeof b !== "string" || !a.trim() || !b.trim()) return false;
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

// 管理 › 模型: agent's providers and models (?agent=<id>).
export async function GET(req: Request) {
  const agent = requestAgent(req);
  if (agent instanceof NextResponse) return agent;
  const file = resolveModelsFile(agent);
  let config: Record<string, unknown> | null = null;
  let fileError: string | null = null;
  if (!file) fileError = `没有配置 ${agent.name} 的 models.json 路径`;
  else {
    try { config = maskModels(readModels(file)); } catch (error) { fileError = error instanceof Error ? error.message : String(error); }
  }
  let gateway: unknown = null;
  let gatewayError: string | null = null;
  if (hasGateway(agent)) {
    try { gateway = await gatewayJson("/models/state", undefined, 15000, agent); } catch (error) { gatewayError = error instanceof Error ? error.message : String(error); }
  } else gatewayError = `没有配置${agent.name}网关`;
  return NextResponse.json({ agent: { id: agent.id, name: agent.name }, config, fileError, gateway, gatewayError }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
  const agent = requestAgent(req);
  if (agent instanceof NextResponse) return agent;
  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  try {
    if (body.action === "save") {
      const file = resolveModelsFile(agent);
      if (!file) return NextResponse.json({ error: `没有配置 ${agent.name} 的 models.json 路径` }, { status: 409 });
      const draft = body.config as Record<string, unknown>;
      if (typeof draft !== "object" || draft === null) return NextResponse.json({ error: "缺少 config" }, { status: 400 });
      const saved = readModels(file);
      let next: Record<string, unknown>;
      try {
        next = unmaskModels(draft, saved);
        checkModels(next);
      } catch (error) {
        return NextResponse.json({ error: (error as Error).message }, { status: 400 });
      }
      const backup = basename(writeModels(file, next));
      let reload: unknown = null;
      let reloadError: string | null = null;
      if (hasGateway(agent)) {
        try { reload = await gatewayJson("/models/reload", {}, 60000, agent); } catch (error) { reloadError = (error as Error).message; }
      }
      return NextResponse.json({ ok: true, backup, reload, reloadError });
    }
    if (body.action === "test") return NextResponse.json(await gatewayJson("/models/test", { provider: body.provider, id: body.id }, 60000, agent));
    if (body.action === "discover") {
      const providerId = typeof body.provider === "string" ? body.provider : "";
      let savedProvider: Record<string, unknown> | undefined;
      const file = resolveModelsFile(agent);
      if (file && providerId) {
        try {
          const saved = readModels(file);
          const providers = saved.providers;
          if (providers && typeof providers === "object" && !Array.isArray(providers)) {
            const candidate = (providers as Record<string, unknown>)[providerId];
            if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
              savedProvider = candidate as Record<string, unknown>;
            }
          }
        } catch {
          savedProvider = undefined;
        }
      }
      const base = String(body.baseUrl || savedProvider?.baseUrl || "").replace(/\/+$/, "");
      try {
        await assertPublicHttpUrl(base);
      } catch (error) {
        return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : "Base URL 不合法" }, { status: 400 });
      }
      const originMatchesSaved = sameOrigin(base, savedProvider?.baseUrl);
      const rawKey = typeof body.apiKey === "string" ? body.apiKey : "";
      const trimmedKey = rawKey.trimStart();
      if (trimmedKey.startsWith("!")) {
        return NextResponse.json({ ok: false, error: "不允许使用 ! 命令形式的 API Key" }, { status: 400 });
      }
      if (trimmedKey.startsWith("$")) {
        const matchesSavedEnv = originMatchesSaved
          && typeof savedProvider?.apiKey === "string"
          && rawKey.trim() === savedProvider.apiKey.trim()
          && isAllowedEnvKeyRef(rawKey.trim());
        if (!matchesSavedEnv) {
          return NextResponse.json({ ok: false, error: "拉取模型不支持解析任意环境变量，请填写具体 API Key 或使用已保存的同源供应商" }, { status: 400 });
        }
      }
      if ((rawKey.startsWith(MASK) || rawKey.startsWith("••")) && !originMatchesSaved) {
        return NextResponse.json({ ok: false, error: "修改 Base URL 源站后不能沿用已保存的 API Key，请重新填写" }, { status: 400 });
      }
      const forwardKey = trimmedKey.startsWith("$") ? "" : rawKey;
      const forwardProvider = originMatchesSaved ? providerId : "";
      return NextResponse.json(await gatewayJson("/models/discover",
        { provider: forwardProvider, baseUrl: base, apiKey: forwardKey, api: body.api }, 30000, agent));
    }
    if (body.action === "reload") return NextResponse.json(await gatewayJson("/models/reload", {}, 60000, agent));
    return NextResponse.json({ error: "未知操作" }, { status: 400 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 502 });
  }
}
