"use client";

import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import { matchSlashCommands, parseSlashCommand, SLASH_COMMANDS, type SlashCommand } from "@/lib/chat-commands";

export interface Outgoing {
  text: string;
  /** Pictures, shrunk in the browser (the model sees them). */
  images: { data: string; mimeType: string; preview: string }[];
  /** Any other file, as it is: the gateway saves it to the inbox and describes it (text files inlined, audio transcribed). */
  files: { name: string; mimeType: string; data: string; size: number }[];
  /** A voice message recorded here: the gateway transcribes it and answers by voice. */
  voice?: { name: string; mimeType: string; data: string; duration: number };
}

const MAX_IMAGES = 4;
const MAX_FILES = 6;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
// Match deploy/agent-gateway/lan.mjs MAX_BODY (30 MiB JSON) with headroom for JSON framing and text.
const MAX_ENCODED_TOTAL_BYTES = 28 * 1024 * 1024;
const MAX_VOICE_SECONDS = 600;
const SHRINKABLE = /^image\/(jpeg|png|webp|gif|bmp|heic|heif)$/;

const encodedAttachmentBytes = (
  imgs: readonly Outgoing["images"][number][],
  fls: readonly Outgoing["files"][number][],
) => imgs.reduce((n, img) => n + img.data.length, 0) + fls.reduce((n, f) => n + f.data.length, 0);

async function shrinkImage(file: File): Promise<Outgoing["images"][number]> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const preview = canvas.toDataURL("image/jpeg", 0.85);
  return { data: preview.split(",")[1], mimeType: "image/jpeg", preview };
}

function base64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function quoted(text: string): string {
  const lines = text.trim().split("\n");
  const cut = lines.length > 6 ? [...lines.slice(0, 6), "…"] : lines;
  return cut.map((line) => `> ${line}`).join("\n") + "\n\n";
}

const size = (n: number) => (n >= 1 << 20 ? `${(n / (1 << 20)).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** The message box: text (a draft kept per agent), pictures and files (picked, pasted or dropped), a recorded voice message. */
export function Composer({
  draftKey,
  placeholder,
  running,
  queued,
  quote,
  onQuoteUsed,
  onSend,
  onStop,
  stopping,
  onCommand,
  commands = SLASH_COMMANDS,
}: {
  draftKey: string;
  placeholder: string;
  running: boolean;
  queued: number;
  quote: string | null;
  onQuoteUsed: () => void;
  onSend: (outgoing: Outgoing) => void;
  onStop: () => void;
  stopping: boolean;
  onCommand?: (name: string, args: string) => void;
  commands?: readonly SlashCommand[];
}) {
  const [draft, setDraft] = useState("");
  const [images, setImages] = useState<Outgoing["images"]>([]);
  const [files, setFiles] = useState<Outgoing["files"]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [recording, setRecording] = useState<{ started: number; seconds: number } | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const recorder = useRef<MediaRecorder | null>(null);
  const cancelled = useRef(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const canRecord = typeof window !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia) && typeof MediaRecorder !== "undefined";

  const slashMatches = useMemo(
    () => (slashDismissed || recording ? [] : matchSlashCommands(draft, commands)),
    [draft, slashDismissed, recording, commands],
  );
  const activeSlashIndex = slashMatches.length > 0 ? slashIndex % slashMatches.length : 0;

  useEffect(() => { try { setDraft(localStorage.getItem(draftKey) ?? ""); } catch { /* no storage */ } }, [draftKey]);
  // Fallback auto-resize for browsers/WebViews that do not support CSS `field-sizing: content`.
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    if (typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("field-sizing", "content")) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [draft]);
  const save = (value: string) => {
    setDraft(value);
    setSlashDismissed(false);
    setSlashIndex(0);
    try { if (value) localStorage.setItem(draftKey, value); else localStorage.removeItem(draftKey); } catch { /* no storage */ }
  };

  useEffect(() => {
    if (quote === null) return;
    save(quoted(quote) + draft);
    onQuoteUsed();
    inputRef.current?.focus();
  }, [quote]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!recording) return;
    const timer = setInterval(() => {
      const seconds = (Date.now() - recording.started) / 1000;
      if (seconds >= MAX_VOICE_SECONDS) recorder.current?.stop();
      setRecording((r) => (r ? { ...r, seconds } : r));
    }, 250);
    return () => clearInterval(timer);
  }, [recording?.started]); // eslint-disable-line react-hooks/exhaustive-deps

  const addFiles = async (list: FileList | File[]) => {
    setProblem(null);
    const problems: string[] = [];
    const pictures: File[] = [];
    const others: File[] = [];
    for (const file of list) (SHRINKABLE.test(file.type) ? pictures : others).push(file);
    const imageRoom = Math.max(0, MAX_IMAGES - images.length);
    if (pictures.length > imageRoom) problems.push(`最多附带 ${MAX_IMAGES} 张图片，多出的没加上`);
    const shrunk = await Promise.all(pictures.slice(0, imageRoom).map(async (file) => {
      try { return { ok: true as const, image: await shrinkImage(file) }; }
      catch { return { ok: false as const, file }; }
    }));
    let encodedTotal = encodedAttachmentBytes(images, files);
    const validImages: Outgoing["images"][number][] = [];
    for (const item of shrunk) {
      if (!item.ok) { others.push(item.file); continue; }
      if (encodedTotal + item.image.data.length > MAX_ENCODED_TOTAL_BYTES) {
        problems.push("附件总大小超过网关限制（编码后约 28 MB），多出的图片没加上");
        continue;
      }
      encodedTotal += item.image.data.length;
      validImages.push(item.image);
    }
    if (validImages.length) setImages((prev) => [...prev, ...validImages].slice(0, MAX_IMAGES));
    const tooBig = others.filter((file) => file.size > MAX_FILE_BYTES);
    if (tooBig.length) problems.push(`${tooBig.map((f) => f.name).join("、")} 超过 20 MB，没加上`);
    const withinLimit = others.filter((file) => file.size <= MAX_FILE_BYTES);
    const fileRoom = Math.max(0, MAX_FILES - files.length);
    if (withinLimit.length > fileRoom) problems.push(`最多附带 ${MAX_FILES} 个文件，多出的没加上`);
    const read = await Promise.all(withinLimit.slice(0, fileRoom).map(async (file) => ({
      name: file.name, mimeType: file.type || "application/octet-stream", data: await base64(file), size: file.size })));
    const fitFiles: Outgoing["files"] = [];
    for (const item of read) {
      if (encodedTotal + item.data.length > MAX_ENCODED_TOTAL_BYTES) {
        problems.push(`${item.name} 加上后超过网关总大小限制（编码后约 28 MB），没加上`);
        continue;
      }
      encodedTotal += item.data.length;
      fitFiles.push(item);
    }
    if (fitFiles.length) setFiles((prev) => [...prev, ...fitFiles].slice(0, MAX_FILES));
    if (problems.length) setProblem(problems.join("；"));
  };

  const runSlashCommand = (cmd: SlashCommand, args = "") => {
    save("");
    setProblem(null);
    if (onCommand) {
      onCommand(cmd.name, args);
    } else {
      onSend({ text: args ? `${cmd.name} ${args}` : cmd.name, images: [], files: [] });
    }
  };

  const send = () => {
    const text = draft.trim();
    if (!text && !images.length && !files.length) return;
    if (!images.length && !files.length && onCommand) {
      const parsed = parseSlashCommand(text, commands);
      if (parsed) {
        runSlashCommand(parsed.command, parsed.args);
        return;
      }
    }
    onSend({ text, images, files });
    save("");
    setImages([]);
    setFiles([]);
    setProblem(null);
  };

  const record = async () => {
    if (recording) { recorder.current?.stop(); return; }
    setProblem(null);
    let stream: MediaStream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch {
      setProblem("用不了麦克风（浏览器没给权限，或者不是 https 打开的）");
      return;
    }
    const type = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4"].find((t) => MediaRecorder.isTypeSupported(t));
    const rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
    const chunks: Blob[] = [];
    const started = Date.now();
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    rec.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      setRecording(null);
      const duration = (Date.now() - started) / 1000;
      if (cancelled.current || duration < 0.8) return;
      const blob = new Blob(chunks, { type: rec.mimeType || "audio/webm" });
      const mimeType = blob.type.split(";")[0];
      const ext = mimeType.includes("mp4") ? "m4a" : mimeType.includes("ogg") ? "ogg" : "webm";
      const voiceData = await base64(blob);
      if (encodedAttachmentBytes(images, files) + voiceData.length > MAX_ENCODED_TOTAL_BYTES) {
        setProblem("语音和当前附件加起来超过网关总大小限制（约 28 MB），请先去掉部分附件");
        return;
      }
      onSend({ text: draft.trim(), images, files, voice: { name: `voice.${ext}`, mimeType, data: voiceData, duration } });
      save("");
      setImages([]);
      setFiles([]);
    };
    recorder.current = rec;
    cancelled.current = false;
    rec.start(1000);
    setRecording({ started, seconds: 0 });
  };
  const cancelRecording = () => {
    cancelled.current = true;
    recorder.current?.stop();
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    if (event.clipboardData.files.length) { event.preventDefault(); void addFiles(event.clipboardData.files); }
  };
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (slashMatches.length > 0 && !event.nativeEvent.isComposing) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setSlashIndex((i) => (i + 1) % slashMatches.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setSlashIndex((i) => (i - 1 + slashMatches.length) % slashMatches.length);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setSlashDismissed(true);
        return;
      }
      if (event.key === "Tab") {
        event.preventDefault();
        const chosen = slashMatches[activeSlashIndex];
        if (chosen) {
          save(chosen.takesArgs ? `${chosen.name} ` : chosen.name);
        }
        return;
      }
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        const chosen = slashMatches[activeSlashIndex];
        if (chosen) runSlashCommand(chosen);
        return;
      }
    }
    // Enter sends on a keyboard; on a phone Enter is a new line and the button sends.
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && window.matchMedia("(pointer: fine)").matches) {
      event.preventDefault();
      send();
    }
  };

  const empty = !draft.trim() && !images.length && !files.length;

  return (
    <footer className="shrink-0 border-t border-[var(--pb-line)] px-3 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-2"
      onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void addFiles(e.dataTransfer.files); }}>
      <div className="mx-auto max-w-3xl">
        {(images.length > 0 || files.length > 0) && (
          <div className="mb-2 flex flex-wrap gap-2">
            {images.map((image, i) => (
              <button key={`i${i}`} type="button" title="移除" onClick={() => setImages((prev) => prev.filter((_, j) => j !== i))}
                className="relative h-14 w-14 overflow-hidden rounded border border-[var(--pb-line)]">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={image.preview} alt="" className="h-full w-full object-cover" />
                <span className="absolute right-0 top-0 bg-black/60 px-1 text-xs text-white">×</span>
              </button>
            ))}
            {files.map((file, i) => (
              <button key={`f${i}`} type="button" title="移除" onClick={() => setFiles((prev) => prev.filter((_, j) => j !== i))}
                className="flex h-14 max-w-[12rem] items-center gap-1 rounded border border-[var(--pb-line)] px-2 text-left text-xs">
                <span>📎</span><span className="min-w-0 flex-1"><span className="block truncate">{file.name}</span><span className="text-[var(--pb-muted)]">{size(file.size)}</span></span><span>×</span>
              </button>
            ))}
          </div>
        )}
        {problem && <p className="mb-1 text-xs text-[var(--pb-bad)]">{problem}</p>}
        {recording ? (
          <div className="flex items-center gap-2">
            <span className="inline-block h-3 w-3 animate-pulse rounded-full bg-[var(--pb-bad)]" />
            <span className="pb-num flex-1 text-sm">录音中 {clock(recording.seconds)}（最长 10 分钟）</span>
            <button type="button" onClick={cancelRecording} className="h-10 rounded-full border border-[var(--pb-line)] px-4 text-sm">取消</button>
            <button type="button" onClick={() => void record()} className="h-10 rounded-full bg-[var(--pb-accent)] px-4 text-sm text-[var(--pb-accent-ink)]">发送语音</button>
          </div>
        ) : (
          <div className="relative">
            {slashMatches.length > 0 && (
              <div
                role="listbox"
                aria-label="快捷命令"
                className="absolute bottom-full left-0 right-0 z-30 mb-1.5 max-h-60 overflow-y-auto rounded-xl border border-[var(--pb-line)] bg-[var(--pb-panel)] p-1 shadow-lg"
              >
                {slashMatches.map((cmd, index) => {
                  const selected = index === activeSlashIndex;
                  return (
                    <button
                      key={cmd.name}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseEnter={() => setSlashIndex(index)}
                      onClick={() => runSlashCommand(cmd)}
                      className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs ${
                        selected ? "bg-[var(--pb-hover)] text-[var(--pb-ink)]" : "text-[var(--pb-ink)] hover:bg-[var(--pb-hover)]"
                      }`}
                    >
                      <span className="shrink-0 font-mono font-semibold">{cmd.name}</span>
                      <span className="shrink-0 font-medium">{cmd.label}</span>
                      <span className="min-w-0 flex-1 truncate text-[var(--pb-muted)]">{cmd.description}</span>
                    </button>
                  );
                })}
              </div>
            )}
            <div className="flex items-end gap-2">
              <button type="button" aria-label="添加图片或文件" onClick={() => fileRef.current?.click()}
                className="h-10 w-10 shrink-0 rounded-full border border-[var(--pb-line)] text-lg leading-none">＋</button>
              <input ref={fileRef} type="file" multiple hidden
                onChange={(e) => { if (e.target.files) void addFiles(e.target.files); e.target.value = ""; }} />
              <textarea ref={inputRef} value={draft} rows={1} placeholder={placeholder}
                onChange={(e) => save(e.target.value)} onKeyDown={onKey} onPaste={onPaste}
                className="max-h-40 min-h-10 flex-1 resize-none rounded-2xl border border-[var(--pb-line)] bg-[var(--pb-field)] px-3 py-2 text-[15px] outline-none [field-sizing:content]" />
              {running && (
                <button type="button" onClick={onStop} disabled={stopping}
                  className="h-10 shrink-0 rounded-full bg-[var(--pb-bad)] px-4 text-sm text-white disabled:opacity-50">停止</button>
              )}
              {empty && canRecord ? (
                <button type="button" aria-label="录语音" onClick={() => void record()}
                  className="h-10 shrink-0 rounded-full border border-[var(--pb-line)] px-3 text-sm">🎤</button>
              ) : (
                <button type="button" onClick={send} disabled={empty}
                  className="h-10 shrink-0 rounded-full bg-[var(--pb-accent)] px-4 text-sm text-[var(--pb-accent-ink)] disabled:opacity-40">发送</button>
              )}
            </div>
          </div>
        )}
        {queued > 0 && <p className="mt-1 text-xs text-[var(--pb-muted)]">排队中 {queued} 条（和 Telegram 共用一个队列）</p>}
      </div>
    </footer>
  );
}
