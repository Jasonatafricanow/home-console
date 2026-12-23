"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { BASE_PATH } from "@/lib/base-path";
import type { Requirement, Requirements } from "@/lib/requirements";
import { readJson } from "./ui";

const NOTE = "border-[#e9d58a] bg-[#fffbe6] text-[#3d3410] dark:border-[#6b5a10] dark:bg-[#2b2712] dark:text-[#f3e7b5]";
const PRIORITY = ["紧急", "高", "中", "低", "很低"];
const STATE: Record<string, string> = { INBOX: "新进", READY: "待做", DOING: "进行中", WAITING: "等待", BLOCKED: "卡住", DONE: "已完成" };

/** 📌 需求 in the header: a pinned note that opens on the page, listing what is still open. Edits stay in the workbench. */
export function RequirementsNote({ boardUrl }: { boardUrl: string }) {
  const [data, setData] = useState<Requirements | null | undefined>(undefined);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  const load = useCallback(() => {
    fetch("/api/manage/requirements", { cache: "no-store" })
      .then(async (res) => {
        const body = await readJson(res) as { requirements?: Requirements | null; projectId?: string; error?: string };
        if (body.projectId) setProjectId(body.projectId);
        if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
        setData(body.requirements ?? null);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!open) return;
    load();
    const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open, load]);

  const effectiveProject = data?.projectId ?? projectId;
  const targetUrl = effectiveProject
    ? `/app/workbench/projects?project=${encodeURIComponent(effectiveProject)}`
    : boardUrl;

  if (data === null) return BASE_PATH ? <a href={targetUrl} className="ml-auto shrink-0 whitespace-nowrap rounded px-3 py-1.5 text-sm">需求 ↗</a> : null;
  const items = data?.items ?? [];
  const pending = items.filter((i) => i.state !== "DONE");
  const done = items.filter((i) => i.state === "DONE");
  const openCount = data?.openCount ?? pending.length;

  return (
    <div ref={box} className="relative ml-auto shrink-0">
      <button type="button" onClick={() => setOpen((v) => !v)} title="需求清单（工作台「需求」项目）"
        className={`rounded-md border px-2 py-1 text-xs shadow-sm ${NOTE}`}>
        📌 需求{data ? ` ${openCount}` : ""}
      </button>
      {open && (
        <div className={`absolute right-0 top-full z-30 mt-2 max-h-[70vh] w-[min(26rem,calc(100vw-2rem))] overflow-y-auto rounded-lg border p-3 shadow-lg ${NOTE}`}>
          <div className="flex items-baseline gap-2">
            <h2 className="font-semibold">📌 {data?.project ?? "需求"}</h2>
            <span className="text-xs opacity-70">没做完 {openCount}</span>
            {BASE_PATH && <a href={targetUrl} className="ml-auto text-xs underline">去工作台改 ↗</a>}
          </div>
          {data && openCount > pending.length && (
            <p className="mt-1 text-xs opacity-70">仅列出前 {pending.length} 条（共 {openCount} 条未完成）</p>
          )}
          {error && <p className="mt-2 text-xs text-[var(--mg-bad)]">读不出需求：{error}</p>}
          {!data && !error && <p className="mt-2 text-xs opacity-70">加载中…</p>}
          <ul className="mt-2 space-y-1.5">
            {pending.map((item) => <Row key={item.id} item={item} />)}
            {data && pending.length === 0 && <li className="text-xs opacity-70">都做完了。</li>}
          </ul>
          {done.length > 0 && (
            <>
              <button type="button" onClick={() => setShowDone((v) => !v)} className="mt-2 text-xs underline opacity-70">
                {showDone ? "收起最近完成的" : `最近完成的 ${done.length} 条`}
              </button>
              {showDone && <ul className="mt-1.5 space-y-1.5 opacity-60">{done.map((item) => <Row key={item.id} item={item} />)}</ul>}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function Row({ item }: { item: Requirement }) {
  return (
    <li className="rounded border border-[#eadfae] bg-white/70 px-2 py-1.5 dark:border-[#4a4220] dark:bg-black/20">
      <div className="flex items-baseline gap-2">
        <span className="min-w-0 flex-1 break-words text-sm">{item.title}</span>
        {item.state !== "DONE" && item.priority <= 1 && <span className="shrink-0 rounded bg-[#b91c1c] px-1.5 text-[11px] text-white">{PRIORITY[item.priority]}</span>}
        {item.state !== "READY" && <span className="shrink-0 text-[11px] opacity-70">{STATE[item.state] ?? item.state}</span>}
      </div>
      {item.nextAction && <div className="mt-0.5 text-xs opacity-70">下一步：{item.nextAction}</div>}
    </li>
  );
}
