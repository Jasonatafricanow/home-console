/**
 * Pictures a tool made or sent but only named in its result text, e.g. an image
 * generator answering `{"status":"ok","file":"/data/agent/workspace/generated/x.png"}`
 * or a send-file tool answering `{"queued":true,"kind":"photo","file":...}`.
 * The transcript holds no image block for them, so the chat shows them by path
 * through `/api/manage/media`, which serves only images inside the media roots.
 */

// Absolute paths (POSIX, or with a drive letter where pi-web runs on Windows).
const IMAGE_PATH = /(?:^|[\s"'`(=:])((?:[A-Za-z]:)?\/[^\s"'`<>()]+?\.(?:png|jpe?g|gif|webp|bmp))(?=$|[\s"'`<>),;])/gi;

export function imagePathsInResult(text: string | null | undefined): string[] {
  if (!text) return [];
  const found = new Set<string>();
  for (const match of text.matchAll(IMAGE_PATH)) {
    const path = match[1];
    if (!path.split("/").includes("..")) found.add(path);
  }
  return [...found].slice(0, 12);
}

export function mediaUrl(path: string): string {
  // Under the fnOS gateway prefix (no import, so this file stays loadable on its own in tests).
  return `${(process.env.NEXT_PUBLIC_BASE_PATH ?? "").replace(/\/+$/, "")}/api/manage/media?path=${encodeURIComponent(path)}`;
}
