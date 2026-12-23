"use client";

import { useState } from "react";
import { MarkdownBody } from "@/components/MarkdownBody";
import { withBase } from "@/lib/base-path";
import { mergeTurnItemsWithExtras, type LiveExtra } from "@/lib/chat-state";
import { imagePathsInResult, mediaUrl } from "@/lib/result-media";
import type { ChatCard, SentFile, StepPart, TurnItem } from "@/lib/session-types";
import { formatStepSecs, sliceLiveSteps, summarizeSteps, unwrapToolCall } from "@/lib/steps-view";
import { ChatCardItem } from "./ChatCardItem";
import type { Outgoing } from "./Composer";

export type { LiveExtra };

/** A message on its way to the gateway (shown until the transcript has it). */
export interface PendingSend {
  clientId: string;
  agentId?: string;
  sessionId?: string | null;
  text: string;
  images: string[];
  /** Files and a voice note, in a word. */
  note?: string;
  state: "sending" | "failed";
  error?: string;
  at: string;
  /** What was sent, for a retry. */
  outgoing: Outgoing;
}

type Turn =
  | { kind: "user"; item: Extract<TurnItem, { kind: "user" }> }
  | { kind: "answer"; key: string; items: Extract<TurnItem, { kind: "assistant" }>[] }
  | { kind: "notice"; key: string; at: string; text: string }
  | { kind: "file"; key: string; at: string; file: SentFile }
  | { kind: "card"; key: string; at: string; card: ChatCard };

export function hhmm(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const time = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const today = new Date();
  return d.toDateString() === today.toDateString() ? time : `${d.getMonth() + 1}/${d.getDate()} ${time}`;
}

const tok = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));

/** Messages and the answers between them: an answer is every assistant step until the next thing someone said. */
function toTurns(items: TurnItem[], extras: LiveExtra[]): Turn[] {
  const turns: Turn[] = [];
  for (const item of mergeTurnItemsWithExtras(items, extras)) {
    if (item.kind === "user") turns.push({ kind: "user", item });
    else if (item.kind === "notice") turns.push({ kind: "notice", key: item.id, at: item.at, text: item.text });
    else if (item.kind === "file") turns.push({ kind: "file", key: item.id, at: item.at, file: item.file });
    else if (item.kind === "card") turns.push({ kind: "card", key: item.id, at: item.at, card: item.card });
    else {
      const last = turns[turns.length - 1];
      if (last?.kind === "answer") last.items.push(item);
      else turns.push({ kind: "answer", key: item.id, items: [item] });
    }
  }
  return turns;
}

interface Ctx {
  agent: string;
  agentName?: string;
  sessionId: string;
  embed?: boolean;
  onQuote: (text: string) => void;
  onCardAction?: (cardId: string, action: string) => Promise<{ ok: boolean; error?: string }>;
  onSecretFulfilled?: (cardId: string, patch: { status: string; tail?: string; saved?: boolean; label?: string }) => void;
  onOpenSidePanel?: () => void;
}

export function Transcript({ items, extras, pending, ctx, canRetry, onRetry }: {
  items: TurnItem[]; extras: LiveExtra[]; pending: PendingSend[]; ctx: Ctx;
  canRetry?: (send: PendingSend) => boolean; onRetry: (send: PendingSend) => void;
}) {
  return (
    <>
      {toTurns(items, extras).map((turn) => {
        if (turn.kind === "user") return <UserBubble key={turn.item.id} item={turn.item} ctx={ctx} />;
        if (turn.kind === "answer") return <Answer key={turn.key} items={turn.items} ctx={ctx} />;
        if (turn.kind === "file") return <FileBubble key={turn.key} at={turn.at} file={turn.file} ctx={ctx} />;
        if (turn.kind === "card") {
          return (
            <ChatCardItem
              key={turn.key}
              card={turn.card}
              agentId={ctx.agent}
              agentName={ctx.agentName}
              embed={ctx.embed}
              onAction={ctx.onCardAction}
              onSecretFulfilled={ctx.onSecretFulfilled}
              onOpenSidePanel={ctx.onOpenSidePanel}
            />
          );
        }
        return (
          <p key={turn.key} className="self-center whitespace-pre-wrap text-center text-xs text-[var(--pb-muted)]">
            {turn.text}
          </p>
        );
      })}
      {pending.map((send) => {
        const retryAllowed = canRetry ? canRetry(send) : true;
        return (
        <div key={send.clientId} className="flex max-w-[88%] flex-col items-end self-end">
          <div className="whitespace-pre-wrap break-words rounded-2xl rounded-br-sm bg-[var(--pb-accent-soft)] px-3 py-2 text-[15px] opacity-60">
            {send.images.length > 0 && (
              <div className="mb-1 flex gap-1">{send.images.map((src, i) => (
                // eslint-disable-next-line @next/next/no-img-element
                <img key={i} src={src} alt="" className="h-16 w-16 rounded object-cover" />))}</div>
            )}
            {send.note && <div className="text-sm text-[var(--pb-muted)]">{send.note}</div>}
            {send.text}
          </div>
          <span className="mt-0.5 text-[11px] text-[var(--pb-muted)]">
            {send.state === "sending" ? "发送中…"
              : retryAllowed
                ? <button type="button" className="text-[var(--pb-bad)] underline" onClick={() => onRetry(send)}>{send.error ? `${send.error} · 点此重发` : "没发出去，点此重发"}</button>
                : <span className="text-[var(--pb-bad)]">{send.error ? `${send.error} · ` : ""}没发出去（已不在当前会话，不能直接重发）</span>}
          </span>
        </div>
        );
      })}
    </>
  );
}

/** A result that is JSON (often an MCP envelope holding JSON text) shown indented; anything else as it is. */
function prettyResult(text: string): string {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return text; }
  const content = (value as { content?: { type?: string; text?: string }[] })?.content;
  if (Array.isArray(content) && content.every((c) => c?.type === "text")) {
    const inner = content.map((c) => c.text ?? "").join("\n");
    try { value = JSON.parse(inner); } catch { return inner; }
  }
  return JSON.stringify(value, null, 2);
}

function imageUrl(ctx: Ctx, entry: string, i: number) {
  return withBase(`/api/sessions/${encodeURIComponent(ctx.sessionId)}/image?agent=${encodeURIComponent(ctx.agent)}&entry=${encodeURIComponent(entry)}&i=${i}`);
}

function MessageActions({ text, ctx }: { text: string; ctx: Ctx }) {
  const [copied, setCopied] = useState(false);
  if (!text) return null;
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); } catch {
      // Not a secure context (plain http on the LAN): fall back to a hidden textarea.
      const area = document.createElement("textarea");
      area.value = text; document.body.appendChild(area); area.select(); document.execCommand("copy"); area.remove();
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };
  return (
    <span className="ml-2 inline-flex gap-2 opacity-0 transition-opacity group-hover:opacity-100 [@media(pointer:coarse)]:opacity-100">
      <button type="button" onClick={copy} className="hover:underline">{copied ? "已复制" : "复制"}</button>
      <button type="button" onClick={() => ctx.onQuote(text)} className="hover:underline">引用</button>
    </span>
  );
}

// The gateway's note of what it saved ("[用户发来 1 张图片，已保存：…]"): the picture itself is shown above.
const SAVED_NOTE = /\n*\[用户发来 \d+ 张图片，已保存：[^\]]*\]\s*$/;

function UserBubble({ item, ctx }: { item: Extract<TurnItem, { kind: "user" }>; ctx: Ctx }) {
  if (item.system) {
    return (
      <div className="group w-full max-w-[94%] self-center rounded-lg border border-dashed border-[var(--pb-line)] px-3 py-2 text-sm text-[var(--pb-muted)]">
        <div className="mb-0.5 text-[11px]">系统 · {hhmm(item.at)}<MessageActions text={item.text} ctx={ctx} /></div>
        <div className="whitespace-pre-wrap break-words">{item.text}</div>
      </div>
    );
  }
  const text = item.images > 0 ? item.text.replace(SAVED_NOTE, "") : item.text;
  return (
    <div className="group flex max-w-[88%] flex-col items-end self-end">
      <div className="whitespace-pre-wrap break-words rounded-2xl rounded-br-sm bg-[var(--pb-accent-soft)] px-3 py-2 text-[15px]">
        {item.images > 0 && (
          <div className="mb-1 flex flex-wrap justify-end gap-1">
            {Array.from({ length: item.images }, (_, i) => (
              <a key={i} href={imageUrl(ctx, item.id, i)} target="_blank" rel="noreferrer">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={imageUrl(ctx, item.id, i)} alt="" loading="lazy" className="max-h-48 max-w-full rounded" />
              </a>
            ))}
          </div>
        )}
        {item.images === 0 && imagePathsInResult(item.text).map((path) => (
          <a key={path} href={mediaUrl(path)} target="_blank" rel="noreferrer" className="mb-1 block">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={mediaUrl(path)} alt="" loading="lazy" className="max-h-48 max-w-full rounded" onError={(e) => { e.currentTarget.parentElement!.style.display = "none"; }} />
          </a>
        ))}
        {text}
      </div>
      <span className="mt-0.5 text-[11px] text-[var(--pb-muted)]">{hhmm(item.at)}<MessageActions text={text} ctx={ctx} /></span>
    </div>
  );
}

/** Consecutive thinking and tool calls: expanded with a 6-step window while live, auto-collapsed summary when done. */
function Steps({ parts, ctx }: { parts: StepPart[]; ctx: Ctx }) {
  const summary = summarizeSteps(parts);
  return (
    <StepsPhase
      key={summary.live ? "working" : "done"}
      defaultOpen={summary.live}
      summary={summary}
      parts={parts}
      ctx={ctx}
    />
  );
}

function StepsPhase({
  parts,
  ctx,
  summary,
  defaultOpen,
}: {
  parts: StepPart[];
  ctx: Ctx;
  summary: ReturnType<typeof summarizeSteps>;
  defaultOpen: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [showAllEarlier, setShowAllEarlier] = useState(false);
  const tools = parts.filter((p): p is Extract<StepPart, { kind: "tool" }> => p.kind === "tool");
  const counts = new Map<string, number>();
  for (const t of tools) {
    const name = unwrapToolCall(t).name;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const { visible, hiddenCount } = sliceLiveSteps(parts, {
    live: summary.live,
    showAll: showAllEarlier,
  });
  const pictures = tools.flatMap((t) => [...imagePathsInResult(JSON.stringify(t.args)), ...imagePathsInResult(t.result?.text)]);
  return (
    <div className="my-1">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="flex w-full flex-wrap items-center gap-1.5 rounded px-1 py-0.5 text-left text-xs text-[var(--pb-muted)] hover:bg-[var(--pb-hover)]"
      >
        <span className="w-3">{open ? "▾" : "▸"}</span>
        {summary.live ? (
          <>
            {summary.hasThought && <span>思考</span>}
            {[...counts].map(([name, n]) => (
              <span key={name} className="animate-pulse rounded bg-[var(--pb-hover)] px-1.5 font-mono text-[11px]">
                {name}{n > 1 ? ` ×${n}` : ""}
              </span>
            ))}
            {summary.failedCount > 0 && <span className="text-[var(--pb-bad)]">{summary.failedCount} 个出错</span>}
          </>
        ) : (
          <span className={summary.failedCount > 0 ? "text-[var(--pb-bad)]" : undefined}>{summary.summaryText}</span>
        )}
      </button>
      {open && (
        <div className="mt-1 space-y-1 border-l-2 border-[var(--pb-line)] pl-2">
          {hiddenCount > 0 && (
            <button
              type="button"
              onClick={() => setShowAllEarlier(true)}
              className="text-[11px] text-[var(--pb-muted)] underline hover:text-[var(--pb-ink)]"
            >
              +{hiddenCount} 步更早操作
            </button>
          )}
          {showAllEarlier && summary.live && parts.length > visible.length && (
            <button
              type="button"
              onClick={() => setShowAllEarlier(false)}
              className="text-[11px] text-[var(--pb-muted)] underline hover:text-[var(--pb-ink)]"
            >
              仅看最近 {visible.length} 步
            </button>
          )}
          {visible.map((part, i) =>
            part.kind === "thinking" ? (
              <p key={i} className="whitespace-pre-wrap text-xs italic text-[var(--pb-muted)]">{part.text}</p>
            ) : part.kind === "tool" ? (
              <ToolCall key={part.result?.entryId ?? `${i}-${unwrapToolCall(part).name}`} part={part} ctx={ctx} />
            ) : null,
          )}
        </div>
      )}
      {pictures.length > 0 && (
        <div className="mt-1 flex flex-wrap gap-1">
          {[...new Set(pictures)].map((path) => (
            <a key={path} href={mediaUrl(path)} target="_blank" rel="noreferrer" title={path}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={mediaUrl(path)} alt="" loading="lazy" className="max-h-60 max-w-full rounded" onError={(e) => { e.currentTarget.parentElement!.style.display = "none"; }} />
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

function ToolCall({ part, ctx }: { part: Extract<StepPart, { kind: "tool" }>; ctx: Ctx }) {
  const [open, setOpen] = useState(false);
  const [full, setFull] = useState<string | null>(null);
  const result = part.result;
  const call = unwrapToolCall(part);
  const args = JSON.stringify(call.args, null, 2);
  const brief = JSON.stringify(call.args);
  const cut = result?.text.includes("\n…（共 ");
  const loadFull = async () => {
    if (!result) return;
    const res = await fetch(`/api/sessions/${encodeURIComponent(ctx.sessionId)}/text?agent=${encodeURIComponent(ctx.agent)}&entry=${encodeURIComponent(result.entryId)}`, { cache: "no-store" });
    if (res.ok) setFull((await res.json()).text);
  };
  return (
    <div className="text-xs">
      <button type="button" onClick={() => setOpen(!open)} className="flex w-full items-baseline gap-1 text-left">
        <span className={result ? (result.isError ? "text-[var(--pb-bad)]" : "text-[var(--pb-ok)]") : "animate-pulse text-[var(--pb-muted)]"}>{result ? (result.isError ? "✗" : "✓") : "…"}</span>
        <span className="font-mono font-medium">{call.name}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-[var(--pb-muted)]">{brief === "{}" ? "" : brief}</span>
        <span className="shrink-0 text-[var(--pb-muted)]">{formatStepSecs(result?.durationMs)}</span>
      </button>
      {open && (
        <div className="mt-1 space-y-1">
          {brief !== "{}" && <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-all rounded bg-[var(--pb-hover)] p-2 font-mono text-[11px]">{args}</pre>}
          {result && (
            <>
              <pre className={`max-h-80 overflow-auto whitespace-pre-wrap break-all rounded p-2 font-mono text-[11px] ${result.isError ? "bg-[color-mix(in_srgb,var(--pb-bad)_12%,transparent)]" : "bg-[var(--pb-hover)]"}`}>{prettyResult(full ?? result.text) || "（没有文字输出）"}</pre>
              {cut && full === null && <button type="button" onClick={() => void loadFull()} className="text-[var(--pb-accent)] underline">看全文</button>}
              {result.images > 0 && (
                <div className="flex flex-wrap gap-1">
                  {Array.from({ length: result.images }, (_, i) => (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img key={i} src={imageUrl(ctx, result.entryId, i)} alt="" loading="lazy" className="max-h-60 rounded" />
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function Answer({ items, ctx }: { items: Extract<TurnItem, { kind: "assistant" }>[]; ctx: Ctx }) {
  // Text in the order it came, with the steps between texts folded.
  const blocks: ({ kind: "text"; text: string } | { kind: "steps"; parts: StepPart[] })[] = [];
  for (const item of items) for (const part of item.parts) {
    if (part.kind === "text") { if (part.text.trim()) blocks.push({ kind: "text", text: part.text }); continue; }
    const last = blocks[blocks.length - 1];
    if (last?.kind === "steps") last.parts.push(part);
    else blocks.push({ kind: "steps", parts: [part] });
  }
  const errors = items.map((i) => i.error).filter(Boolean);
  const last = items[items.length - 1];
  const cost = items.reduce((sum, i) => sum + (i.usage?.cost ?? 0), 0);
  const output = items.reduce((sum, i) => sum + (i.usage?.output ?? 0), 0);
  const context = last.usage ? last.usage.input + last.usage.cacheRead : 0;
  const text = blocks.filter((b) => b.kind === "text").map((b) => (b as { text: string }).text).join("\n\n");
  const pureSteps = !text.trim() && errors.length === 0 && blocks.length > 0;
  const renderedBlocks = blocks.map((block, i) =>
    block.kind === "text" ? (
      <div key={i} className="text-[15px] leading-relaxed"><MarkdownBody>{block.text}</MarkdownBody></div>
    ) : (
      <Steps key={i} parts={block.parts} ctx={ctx} />
    ),
  );
  return (
    <div className="group flex max-w-[94%] flex-col self-start">
      {pureSteps ? (
        <div className="px-1 py-0.5">{renderedBlocks}</div>
      ) : (
        <div className="rounded-2xl rounded-bl-sm bg-[var(--pb-panel)] px-3 py-2">
          {renderedBlocks}
          {errors.map((error, i) => <p key={i} className="mt-1 text-xs text-[var(--pb-bad)]">模型出错：{error}</p>)}
        </div>
      )}
      <span className="mt-0.5 text-[11px] text-[var(--pb-muted)]">
        {hhmm(last.at)}
        {last.model && <> · {last.model}</>}
        {context > 0 && <> · 上下文 {tok(context)} · 输出 {tok(output)}</>}
        {cost > 0 && <> · ${cost < 0.01 ? cost.toFixed(4) : cost.toFixed(3)}</>}
        <MessageActions text={text} ctx={ctx} />
      </span>
    </div>
  );
}

function FileBubble({ at, file, ctx }: { at: string; file: SentFile; ctx: Ctx }) {
  const { kind, path, name, caption } = file;
  const url = withBase(`/api/chat/file?path=${encodeURIComponent(path)}`);
  const isImage = /\.(png|jpe?g|gif|webp)$/i.test(path);
  const isVoice = !isImage && (kind === "voice" || /\.(ogg|oga|mp3|wav|m4a|webm)$/i.test(path));
  const [transcribing, setTranscribing] = useState(false);
  const [transcriptText, setTranscriptText] = useState<string | null>(null);
  const [transcribeError, setTranscribeError] = useState<string | null>(null);

  const transcribe = async () => {
    if (transcribing) return;
    setTranscribing(true);
    setTranscribeError(null);
    try {
      const q = ctx.agent ? `?agent=${encodeURIComponent(ctx.agent)}` : "";
      const res = await fetch(withBase(`/api/chat/transcribe${q}`), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path }),
      });
      const body = await res.json().catch(() => ({})) as { ok?: boolean; text?: string; error?: string };
      if (!res.ok || body.ok === false) {
        throw new Error(body.error ?? `转写失败（HTTP ${res.status}）`);
      }
      setTranscriptText(typeof body.text === "string" ? body.text.trim() : "");
    } catch (e) {
      setTranscribeError(e instanceof Error ? e.message : String(e));
    } finally {
      setTranscribing(false);
    }
  };

  return (
    <div className="group max-w-[85%] self-start">
      {isImage ? (
        // eslint-disable-next-line @next/next/no-img-element
        <a href={url} target="_blank" rel="noreferrer"><img src={url} alt={name} className="max-h-80 rounded-lg" /></a>
      ) : isVoice ? (
        <div className="space-y-1.5 rounded-2xl rounded-bl-sm border border-[var(--pb-line)] bg-[var(--pb-panel)] px-3 py-2">
          <div className="flex flex-wrap items-center gap-2">
            <audio controls src={url} className="max-w-full" />
            <button
              type="button"
              disabled={transcribing}
              onClick={() => void transcribe()}
              className="min-h-8 shrink-0 rounded-full border border-[var(--pb-line)] bg-[var(--pb-bg)] px-2.5 py-1 text-xs font-medium text-[var(--pb-ink)] hover:bg-[var(--pb-hover)] disabled:opacity-40"
            >
              {transcribing ? "转写中…" : transcribeError ? "重试转文字" : transcriptText !== null ? "重新转文字" : "转文字"}
            </button>
          </div>
          {transcribeError && (
            <p className="text-xs text-[var(--pb-bad)]">{transcribeError}</p>
          )}
          {transcriptText !== null && (
            <div className="rounded-lg border border-[var(--pb-line)] bg-[var(--pb-bg)] px-2.5 py-1.5 text-sm leading-relaxed text-[var(--pb-ink)]">
              <div className="whitespace-pre-wrap break-words">{transcriptText || "（未识别到语音内容）"}</div>
              {transcriptText && (
                <div className="mt-1 text-[11px] text-[var(--pb-muted)]">
                  语音转文字<MessageActions text={transcriptText} ctx={ctx} />
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        <a href={url} className="block rounded-lg border border-[var(--pb-line)] px-3 py-2 text-sm underline">📎 {name}</a>
      )}
      {caption && <p className="mt-1 text-sm">{caption}</p>}
      <span className="text-[11px] text-[var(--pb-muted)]">{hhmm(at)}</span>
    </div>
  );
}
