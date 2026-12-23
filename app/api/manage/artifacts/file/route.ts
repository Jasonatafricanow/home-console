import { createReadStream, statSync } from "fs";
import { basename, extname, resolve } from "path";
import { Readable } from "stream";
import { NextResponse } from "next/server";
import { agents } from "@/lib/agents";
import { artifactConfig, resolveArtifact } from "@/lib/artifacts";

export const dynamic = "force-dynamic";

const INLINE: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".bmp": "image/bmp",
  ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime",
  ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".m4a": "audio/mp4", ".opus": "audio/ogg",
  ".pdf": "application/pdf", ".txt": "text/plain; charset=utf-8", ".md": "text/plain; charset=utf-8", ".csv": "text/plain; charset=utf-8",
};

// GET /api/manage/artifacts/file?key=<absolute path> - one file inside any configured agent artifact roots.
export async function GET(req: Request) {
  const base = artifactConfig();
  const extraRoots = agents().flatMap((a) => (a.artifactRoots ?? []).map((r) => resolve(r)));
  const allRoots = Array.from(new Set([...base.roots, ...extraRoots]));
  const real = resolveArtifact(new URL(req.url).searchParams.get("key") ?? "", { ...base, roots: allRoots });
  if (!real) return NextResponse.json({ error: "Not an artifact" }, { status: 404 });
  const type = INLINE[extname(real).toLowerCase()];
  const name = encodeURIComponent(basename(real) || "file");
  return new Response(Readable.toWeb(createReadStream(real)) as ReadableStream, {
    headers: {
      "Content-Type": type ?? "application/octet-stream",
      "Content-Length": String(statSync(real).size),
      "Content-Disposition": `${type ? "inline" : "attachment"}; filename*=UTF-8''${name}`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, max-age=60",
    },
  });
}
