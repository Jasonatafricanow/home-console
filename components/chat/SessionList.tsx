"use client";

import { useState } from "react";
import { MemoryScopeList } from "@/components/MemoryScopeList";
import { agentAccentColor } from "@/lib/agent-colors";
import type { MemoryPartialResult } from "@/lib/memory-forget-types";
import type { SessionSummary } from "@/lib/session-types";
import { hhmm } from "./Transcript";

interface Agent { id: string; name: string; live: boolean }
interface DeleteFailure { id: string; fileName: string; error: string }
interface MemorySummary { configured: boolean; count: number; detached?: unknown[]; scopes?: string[] }
interface Preview {
  id: string;
  data?: {
    sessions: string[];
    memory?: MemorySummary;
    memoryError?: string;
    memoryPartial?: MemoryPartialResult;
    artifacts: { key: string }[];
  };
  error?: string;
  deleteResult?: {
    deleted: string[];
    failed: DeleteFailure[];
    memory?: MemorySummary;
    memoryPartial?: MemoryPartialResult;
  };
}

const size = (n: number) => (n >= 1 << 20 ? `${(n / (1 << 20)).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** The agents, and the chosen one's sessions: search, open, delete (with what goes with it shown first). */
export function SessionList({ agents, agentId, onAgent, sessions, liveId, openId, query, onQuery, onOpen, onDeleted }: {
  agents: Agent[]; agentId: string | null; onAgent: (id: string) => void;
  sessions: Omit<SessionSummary, "path">[]; liveId: string | null; openId: string | null;
  query: string; onQuery: (q: string) => void; onOpen: (id: string) => void; onDeleted: (id: string) => void;
}) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [deleting, setDeleting] = useState(false);

  const ask = async (id: string) => {
    setPreview({ id });
    try {
      const res = await fetch(`/api/manage/sessions/${encodeURIComponent(id)}/delete-preview?agent=${encodeURIComponent(agentId ?? "")}`, { cache: "no-store" });
      const data = await res.json().catch(() => ({})) as Preview["data"] & { error?: string };
      setPreview(res.ok ? { id, data } : { id, error: data.error ?? `HTTP ${res.status}` });
    } catch (err) {
      setPreview({ id, error: `请求失败：${err instanceof Error ? err.message : String(err)}` });
    }
  };
  const remove = async () => {
    if (!preview) return;
    setDeleting(true);
    try {
      const q = agentId ? `?agent=${encodeURIComponent(agentId)}` : "";
      const targets = preview.deleteResult?.failed.length
        ? [...new Set(preview.deleteResult.failed.map((f) => f.id))]
        : [preview.id];
      const newlyDeleted = new Set<string>(preview.deleteResult?.deleted ?? []);
      const attempted = new Set<string>();
      const remainingFailed: DeleteFailure[] = [];
      let rememberedMemory = preview.deleteResult?.memory;
      let lastMemoryPartial: MemoryPartialResult | undefined;
      let genericError: string | undefined;

      try {
        for (const targetId of targets) {
          const res = await fetch(`/api/sessions/${encodeURIComponent(targetId)}${q}`, { method: "DELETE" });
          attempted.add(targetId);
          const data = await res.json().catch(() => ({})) as {
            error?: string; deleted?: string[]; failed?: DeleteFailure[]; memory?: MemorySummary; memoryPartial?: MemoryPartialResult;
          };
          if (!rememberedMemory && data.memory) rememberedMemory = data.memory;
          if (data.memoryPartial) lastMemoryPartial = data.memoryPartial;
          for (const id of data.deleted ?? []) newlyDeleted.add(id);
          if (!res.ok) {
            if (Array.isArray(data.failed) && data.failed.length > 0) {
              remainingFailed.push(...data.failed);
            } else if (res.status !== 404 || targets.length === 1) {
              genericError = data.error ?? `HTTP ${res.status}`;
              break;
            }
          }
        }
      } catch (err) {
        genericError = `请求失败：${err instanceof Error ? err.message : String(err)}`;
      }

      const carriedFailed = (preview.deleteResult?.failed ?? []).filter((f) => !attempted.has(f.id) && !newlyDeleted.has(f.id));
      const allFailed = [...remainingFailed, ...carriedFailed];
      if (allFailed.length > 0 || genericError || lastMemoryPartial) {
        setPreview({
          ...preview,
          error: genericError,
          deleteResult: {
            deleted: [...newlyDeleted],
            failed: allFailed,
            memory: rememberedMemory,
            memoryPartial: lastMemoryPartial,
          },
        });
        if (newlyDeleted.size > 0) onDeleted(preview.id);
        return;
      }
      setPreview(null);
      onDeleted(preview.id);
    } finally {
      setDeleting(false);
    }
  };

  const previewInList = preview ? sessions.some((s) => s.id === preview.id) : false;
  const previewCard = preview && (
    <div className="mx-3 mb-2 space-y-1 rounded border border-[var(--pb-bad)] p-2 text-xs">
      {!preview.data && !preview.error && <p>看看会连带删掉什么…</p>}
      {preview.data && !preview.deleteResult && (
        <>
          <p>删掉这个会话{preview.data.sessions.length > 1 ? `和它下面的 ${preview.data.sessions.length - 1} 个子会话` : ""}，不能恢复。</p>
          <p>{preview.data.memoryError
            ? `记忆服务出错：${preview.data.memoryError}`
            : preview.data.memory?.configured === false
              ? "没配置记忆服务，记忆不会删。"
              : `连带删掉 ${preview.data.memory?.count ?? 0} 条记忆${preview.data.memory?.scopes?.length ? `（集合：${preview.data.memory.scopes.join("、")}）` : ""}。`}</p>
          {preview.data.memoryPartial && <MemoryScopeList partial={preview.data.memoryPartial} dryRun />}
          {preview.data.artifacts.length > 0 && <p>只有它提到的产物有 {preview.data.artifacts.length} 个，不会自动删，去「管理 › 会话与产物」处理。</p>}
        </>
      )}
      {preview.deleteResult && (
        <div className="space-y-1 text-[var(--pb-bad)]">
          {preview.deleteResult.memory?.configured && (
            <p className="text-[var(--pb-muted)]">
              已执行记忆遗忘（{preview.deleteResult.memory.count} 条删除{preview.deleteResult.memory.detached?.length ? `，${preview.deleteResult.memory.detached.length} 条去来源` : ""}{preview.deleteResult.memory.scopes?.length ? `；集合：${preview.deleteResult.memory.scopes.join("、")}` : ""}）。
            </p>
          )}
          {preview.deleteResult.memoryPartial && (
            <div className="space-y-0.5">
              <p className="text-[var(--pb-muted)]">
                各记忆集合执行情况（已删除 {preview.deleteResult.memoryPartial.count} 条
                {preview.deleteResult.memoryPartial.detached.length > 0 ? `，去来源 ${preview.deleteResult.memoryPartial.detached.length} 条` : ""}）：
              </p>
              <MemoryScopeList partial={preview.deleteResult.memoryPartial} />
            </div>
          )}
          {preview.deleteResult.deleted.length > 0 && <p className="text-[var(--pb-muted)]">已删 {preview.deleteResult.deleted.length} 个会话文件。</p>}
          {preview.deleteResult.failed.length > 0 && (
            <>
              <p>以下文件没删掉：</p>
              <ul className="list-disc pl-4">
                {preview.deleteResult.failed.map((f) => <li key={`${f.id}:${f.fileName}`}>{f.fileName}：{f.error}</li>)}
              </ul>
            </>
          )}
        </div>
      )}
      {preview.error && <p className="text-[var(--pb-bad)]">{preview.error}</p>}
      <div className="flex gap-2 pt-1">
        <button type="button" disabled={!preview.data || Boolean(preview.data.memoryError) || deleting} onClick={() => void remove()}
          className="rounded bg-[var(--pb-bad)] px-2 py-0.5 text-white disabled:opacity-40">
          {deleting ? "删除中…" : preview.deleteResult?.failed.length ? "重试删除剩余文件" : preview.deleteResult || preview.error ? "重试删除" : "确认删除"}
        </button>
        <button type="button" onClick={() => setPreview(null)} className="rounded border border-[var(--pb-line)] px-2 py-0.5">取消</button>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {agents.length > 1 && (
        <div className="no-scrollbar flex gap-1 overflow-x-auto border-b border-[var(--pb-line)] p-2">
          {agents.map((agent) => (
            <button key={agent.id} type="button" onClick={() => { setPreview(null); onAgent(agent.id); }}
              className={`inline-flex min-h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-1 text-sm ${agent.id === agentId ? "bg-[var(--pb-ink)] text-[var(--pb-bg)]" : "border border-[var(--pb-line)]"}`}>
              <span className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: agentAccentColor(agent.id) }} aria-hidden="true" />
              {agent.name}
            </button>
          ))}
        </div>
      )}
      <div className="p-2">
        <input value={query} onChange={(e) => onQuery(e.target.value)} placeholder="搜索会话里说过的话"
          className="w-full rounded border border-[var(--pb-line)] bg-[var(--pb-field)] px-2 py-1.5 text-sm" />
      </div>
      {preview && !previewInList && <div className="shrink-0">{previewCard}</div>}
      <ul className="min-h-0 flex-1 overflow-y-auto">
        {sessions.map((session) => (
          <li key={session.id} className={`group border-b border-[var(--pb-line)] ${session.id === openId ? "bg-[var(--pb-accent-soft)]" : "hover:bg-[var(--pb-hover)]"}`}>
            <div className="flex items-start gap-1 px-3 py-2">
              <button type="button" onClick={() => onOpen(session.id)} className="min-w-0 flex-1 text-left">
                <div className="line-clamp-2 text-sm">{session.id === liveId && <span className="mr-1 rounded bg-[var(--pb-ok)] px-1 text-[11px] text-white">当前</span>}{session.title}</div>
                <div className="mt-0.5 text-[11px] text-[var(--pb-muted)]">{hhmm(session.modified)} · {session.messages} 条 · {size(session.bytes)}</div>
              </button>
              {session.id !== liveId && (
                <button type="button" onClick={() => void ask(session.id)} title="删除"
                  className="shrink-0 px-1 text-xs text-[var(--pb-muted)] opacity-0 hover:text-[var(--pb-bad)] group-hover:opacity-100 [@media(pointer:coarse)]:opacity-100">删除</button>
              )}
            </div>
            {preview?.id === session.id && previewCard}
          </li>
        ))}
        {sessions.length === 0 && <li className="p-3 text-sm text-[var(--pb-muted)]">{query ? "没搜到" : "没有会话"}</li>}
      </ul>
    </div>
  );
}
