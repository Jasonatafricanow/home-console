import { createReadStream, realpathSync, statSync } from "fs";
import { basename, extname, isAbsolute, relative, sep } from "path";
import { Readable } from "stream";
import { NextResponse } from "next/server";
import { artifactConfig } from "@/lib/artifacts";
import { requestAgent } from "@/lib/agent-request";
import { GatewayUnavailable, gatewayFetch } from "@/lib/agent-gateway";

export const dynamic = "force-dynamic";

// Talking to an agent (?agent=, the first one by default). Every call goes to its gateway's LAN channel, which runs the turn in
// Telegram's live session and on its queue; the browser never sees the gateway token.
//   GET  history | events (SSE, resumes from Last-Event-ID / ?since) | models | file?path= (a file a reply sent)
//   POST send | stop | new | compact | model | thinking | card-action | transcribe

const POSTS = new Set(["send", "stop", "new", "compact", "model", "thinking", "card-action", "transcribe"]);

const FILE_TYPES: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
  ".ogg": "audio/ogg", ".oga": "audio/ogg", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4", ".webm": "audio/webm",
};

const MAX_TRANSCRIBE_BYTES = 25 * 1024 * 1024;

function unavailable(error: unknown) {
  const status = error instanceof GatewayUnavailable ? 503 : 502;
  return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status });
}

function resolveSafeMediaFile(path: string): { real: string; mime: string } | null {
  if (!path) return null;
  let real: string;
  try {
    real = realpathSync(path);
    if (!statSync(real).isFile()) return null;
  } catch {
    return null;
  }
  const inside = artifactConfig().mediaRoots.some((root) => {
    let realRoot: string;
    try { realRoot = realpathSync(root); } catch { return false; }
    const rel = relative(realRoot, real);
    return Boolean(rel) && !isAbsolute(rel) && rel.split(sep)[0] !== ".." && !rel.split(sep).some((part) => part.startsWith("."));
  });
  if (!inside) return null;
  return { real, mime: FILE_TYPES[extname(real).toLowerCase()] ?? "application/octet-stream" };
}

// A file a reply delivered, from inside the media roots only (the gateway's workspace).
function sentFile(path: string): Response {
  const found = resolveSafeMediaFile(path);
  if (!found) return NextResponse.json({ error: "File not found" }, { status: 404 });
  const { real, mime } = found;
  const type = FILE_TYPES[extname(real).toLowerCase()];
  return new Response(Readable.toWeb(createReadStream(real)) as ReadableStream, {
    headers: {
      "Content-Type": mime,
      "Content-Length": String(statSync(real).size),
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, max-age=300",
      ...(type ? {} : { "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(basename(real))}` }),
    },
  });
}

export async function GET(req: Request, { params }: { params: Promise<{ action: string }> }) {
  const { action } = await params;
  const url = new URL(req.url);
  if (action === "file") return sentFile(url.searchParams.get("path") ?? "");
  const agent = requestAgent(req);
  if (agent instanceof NextResponse) return agent;
  try {
    if (action === "history") {
      const res = await gatewayFetch(`/chat/history?limit=${encodeURIComponent(url.searchParams.get("limit") ?? "80")}`, { agent });
      return new Response(res.body, { status: res.status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
    }
    if (action === "models") {
      const res = await gatewayFetch("/models/state", { agent });
      const data = await res.json().catch(() => null);
      if (!res.ok) return NextResponse.json(data ?? { error: `网关 HTTP ${res.status}` }, { status: res.status });
      return NextResponse.json({ gateway: data }, { headers: { "Cache-Control": "no-store" } });
    }
    if (action === "events") {
      const since = req.headers.get("last-event-id") ?? url.searchParams.get("since") ?? "0";
      // No timeout: the stream lives until the browser leaves; its abort closes the upstream too.
      const res = await gatewayFetch(`/chat/events?since=${encodeURIComponent(since)}`, { signal: req.signal, timeoutMs: 0, agent });
      if (!res.ok || !res.body) return NextResponse.json({ error: `网关 HTTP ${res.status}` }, { status: 502 });
      return new Response(res.body, {
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        },
      });
    }
  } catch (error) {
    if (req.signal.aborted) return new Response(null, { status: 204 });
    return unavailable(error);
  }
  return NextResponse.json({ error: "Not found" }, { status: 404 });
}

export async function POST(req: Request, { params }: { params: Promise<{ action: string }> }) {
  const { action } = await params;
  if (!POSTS.has(action)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const agent = requestAgent(req);
  if (agent instanceof NextResponse) return agent;
  try {
    if (action === "transcribe") {
      const parsed = await req.json().catch(() => ({})) as { path?: string; data?: string; mimeType?: string };
      let payload: Record<string, unknown>;
      if (parsed.path) {
        const found = resolveSafeMediaFile(parsed.path);
        if (!found) return NextResponse.json({ error: "语音文件不存在或不在允许目录内" }, { status: 404 });
        const size = statSync(found.real).size;
        if (size > MAX_TRANSCRIBE_BYTES) {
          return NextResponse.json({ error: "语音文件过大（上限 25 MB）" }, { status: 413 });
        }
        const { readFileSync } = await import("fs");
        const bytes = readFileSync(found.real);
        payload = { path: found.real, mimeType: found.mime, data: bytes.toString("base64") };
      } else if (parsed.data) {
        if (Buffer.byteLength(parsed.data, "utf8") > Math.ceil(MAX_TRANSCRIBE_BYTES * 1.4)) {
          return NextResponse.json({ error: "语音数据过大（上限 25 MB）" }, { status: 413 });
        }
        payload = { data: parsed.data, mimeType: parsed.mimeType ?? "audio/ogg" };
      } else {
        return NextResponse.json({ error: "缺少语音路径或音频数据" }, { status: 400 });
      }
      const res = await gatewayFetch("/chat/transcribe", {
        agent,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        timeoutMs: 120000,
      });
      return new Response(res.body, { status: res.status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
    }
    const body = await req.text();
    const upstreamPath = action === "card-action" ? "/cards/action" : `/chat/${action}`;
    // A new session or a model switch waits for the reply queue: give it the length of a long turn.
    const res = await gatewayFetch(upstreamPath, {
      agent,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body || "{}",
      timeoutMs: action === "send" || action === "stop" || action === "card-action" ? 30000 : 600000,
    });
    return new Response(res.body, { status: res.status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
  } catch (error) {
    return unavailable(error);
  }
}
