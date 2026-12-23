import { createReadStream, statSync } from "fs";
import { extname } from "path";
import { Readable } from "stream";
import { NextResponse } from "next/server";
import { resolveMedia } from "@/lib/artifacts";

export const dynamic = "force-dynamic";

const TYPES: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".bmp": "image/bmp",
};

// GET /api/manage/media?path=<absolute path> - an image a session names (a generated or sent picture),
// so the chat can show it. Only raster images inside PI_WEB_MEDIA_ROOTS (default: the artifact roots).
export async function GET(req: Request) {
  const real = resolveMedia(new URL(req.url).searchParams.get("path") ?? "");
  if (!real) return NextResponse.json({ error: "Not a viewable image" }, { status: 404 });
  return new Response(Readable.toWeb(createReadStream(real)) as ReadableStream, {
    headers: {
      "Content-Type": TYPES[extname(real).toLowerCase()],
      "Content-Length": String(statSync(real).size),
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, max-age=300",
    },
  });
}
