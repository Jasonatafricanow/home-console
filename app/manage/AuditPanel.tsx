"use client";

import { useCallback, useEffect, useState } from "react";
import type { SleepAuditView, SleepRow } from "@/lib/statebar-audit";
import { StatebarNow } from "./StatebarNow";
import { readJson } from "./ui";

type Loaded = SleepAuditView | { error: string };
const hours = (m: number | null) => (m == null ? "时长未知" : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}`);
const when = (iso: string) => new Date(iso).toLocaleString("zh-CN", { hour12: false, timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
const ACTION = { supersede: "标为作废", restore: "恢复" } as const;

/** 管理 › 审计: StateBar's sleep records of the last 30 days; mark one wrong, or bring it back. */
export function AuditPanel() {
  const [subject, setSubject] = useState<string | null>(null);
  const [data, setData] = useState<Loaded | undefined>(undefined);
  const [editing, setEditing] = useState<{ row: SleepRow; action: "supersede" | "restore"; reason: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async (who: string | null) => {
    try {
      const res = await fetch(`/api/manage/audit${who ? `?subject=${encodeURIComponent(who)}` : ""}`, { cache: "no-store" });
      const body = await readJson(res) as SleepAuditView & { error?: string };
      setData(res.ok ? body : { error: body.error ?? `HTTP ${res.status}` });
    } catch (error) {
      setData({ error: error instanceof Error ? error.message : String(error) });
    }
  }, []);
  useEffect(() => { void load(subject); }, [load, subject]);

  async function submit() {
    if (!editing || busy) return;
    if (editing.action === "supersede" && !editing.reason.trim()) return;
    setBusy(true);
    try {
      const res = await fetch("/api/manage/audit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: editing.action, subjectId: editing.row.subjectId, episodeId: editing.row.episodeId, reason: editing.reason }),
      });
      const out = await readJson(res) as {
        error?: string; changed?: boolean; wake_date?: string; daily_minutes?: number;
        health_queued?: boolean; health_note?: string; overlaps_active?: unknown[];
      };
      if (!res.ok) throw new Error(out.error ?? `HTTP ${res.status}`);
      const parts = [out.changed ? `已${ACTION[editing.action]}` : "状态没变（之前已经是这样）",
        `${out.wake_date} 合计 ${hours(out.daily_minutes ?? 0)}`,
        out.health_queued ? "已重新发给健康插件" : out.health_note ? `健康插件：${out.health_note}` : ""];
      if (out.overlaps_active?.length) parts.push(`注意：和 ${out.overlaps_active.length} 条有效记录重叠，当天会重复计入，请检查`);
      setNotice({ ok: true, text: parts.filter(Boolean).join("；") });
      setEditing(null);
      await load(subject);
    } catch (error) {
      setNotice({ ok: false, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  }

  if (data === undefined) return <p className="mg-mute px-4 py-6">加载中…</p>;
  if ("error" in data) return <p className="px-4 py-6 text-sm text-[var(--mg-bad)]">读不出 StateBar 睡眠记录：{data.error}</p>;
  const button = "min-h-8 rounded border border-[var(--mg-line)] px-2 text-xs disabled:opacity-30";
  return (
    <main className="space-y-4 px-4 pb-16 pt-3">
      <StatebarNow />
      <section className="flex flex-wrap items-baseline gap-2">
        <h2 className="font-semibold">睡眠记录</h2>
        <span className="mg-mute text-xs">{data.since} 起 · 按醒来那天</span>
        {data.subjects.length > 1 && (
          <select className="ml-auto rounded border border-[var(--mg-line)] bg-[var(--mg-card)] px-2 py-1 text-sm text-[var(--mg-fg)]" value={data.subject}
            onChange={(e) => setSubject(e.target.value)} aria-label="谁的睡眠">
            {data.subjects.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        )}
      </section>
      {!data.writable && <p className="mg-mute text-xs">未配置状态写入接口：当前为只读模式。</p>}
      {notice && <p className={`text-sm ${notice.ok ? "" : "text-[var(--mg-bad)]"}`}>{notice.text}</p>}

      <ul className="space-y-2">
        {data.days.map((day) => (
          <li key={day.wakeDate} className="mg-card rounded px-3 py-2">
            <div className="flex items-baseline gap-2 text-sm">
              <span className="font-semibold tabular-nums">{day.wakeDate}</span>
              <span className="mg-mute">合计 {hours(day.activeMinutes)}</span>
            </div>
            <ul className="mt-1 space-y-1">
              {day.episodes.map((row) => {
                const dead = row.status !== "active";
                return (
                  <li key={row.episodeId} className={`border-t border-[var(--mg-line)] pt-1 text-sm ${dead ? "opacity-60" : ""}`}>
                    <div className="flex flex-wrap items-baseline gap-2">
                      <span className={`tabular-nums ${dead ? "line-through" : ""}`}>{row.start ?? "?"} → {row.end ?? "?"}</span>
                      <span>{hours(row.minutes)}</span>
                      <span className="rounded bg-[var(--mg-line)] px-1 text-xs">{row.basis}</span>
                      <span className={`text-xs ${dead ? "text-[var(--mg-bad)]" : "mg-mute"}`}>{dead ? `作废（${row.supersededBy || "未注明"}）` : "有效"}</span>
                      {data.writable && (
                        <button type="button" className={`${button} ml-auto`} disabled={busy}
                          onClick={() => setEditing({ row, action: dead ? "restore" : "supersede", reason: "" })}>
                          {dead ? "恢复" : "标为作废"}
                        </button>
                      )}
                    </div>
                    {row.sourceText && <p className="mg-mute mt-0.5 break-words text-xs">{row.sourceText}</p>}
                    {editing?.row.episodeId === row.episodeId && (
                      <div className="mt-1 flex flex-wrap items-center gap-2">
                        <input autoFocus className="min-w-0 flex-1 rounded border border-[var(--mg-line)] bg-transparent px-2 py-1 text-sm" maxLength={300}
                          placeholder={editing.action === "supersede" ? "为什么作废（必填）" : "为什么恢复（可不填）"}
                          value={editing.reason} onChange={(e) => setEditing({ ...editing, reason: e.target.value })}
                          onKeyDown={(e) => { if (e.key === "Enter") void submit(); }} />
                        <button type="button" className={button} disabled={busy || (editing.action === "supersede" && !editing.reason.trim())}
                          onClick={() => void submit()}>确认{ACTION[editing.action]}</button>
                        <button type="button" className={button} disabled={busy} onClick={() => setEditing(null)}>取消</button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </li>
        ))}
      </ul>
      {data.available === false ? (
        <p className="mg-mute text-sm">暂未接入 StateBar 睡眠记录库。</p>
      ) : (
        data.days.length === 0 && <p className="mg-mute text-sm">近 30 天没有睡眠记录。</p>
      )}

      {data.sync.length > 0 && (
        <section>
          <h2 className="mb-1 font-semibold">健康插件同步</h2>
          <ul className="space-y-1">
            {data.sync.map((row, i) => (
              <li key={`${String(row.wake_date)}-${i}`} className="mg-card flex flex-wrap items-baseline gap-2 rounded px-3 py-1.5 text-xs">
                <span className="tabular-nums">{String(row.wake_date ?? "")}</span>
                <span className={row.last_error ? "text-[var(--mg-bad)]" : "mg-mute"}>{String(row.status ?? "")}</span>
                {Number(row.attempts ?? 0) > 0 && <span className="mg-mute">尝试 {String(row.attempts)} 次</span>}
                {row.updated_at && <span className="mg-mute tabular-nums">{when(String(row.updated_at))}</span>}
                {row.last_error && <span className="w-full break-words text-[var(--mg-bad)]">{String(row.last_error)}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <h2 className="mb-1 font-semibold">改动记录</h2>
        {!data.auditTable && <p className="mg-mute text-xs">StateBar 还没有审计表（新版本部署后第一次改动时建立）。</p>}
        <ul className="space-y-1">
          {data.audit.map((a) => (
            <li key={a.id} className="mg-card rounded px-3 py-1.5 text-xs">
              <span className="tabular-nums">{when(a.at)}</span> · {a.actor} · {ACTION[a.action as keyof typeof ACTION] ?? a.action} {a.wakeDate}
              <span className="mg-mute"> · {a.before} → {a.after}</span>
              {a.reason && <p className="mt-0.5 break-words">原因：{a.reason}</p>}
            </li>
          ))}
        </ul>
        {data.auditTable && data.audit.length === 0 && <p className="mg-mute text-sm">近 30 天没有手工改动。</p>}
        <p className="mg-mute mt-2 text-xs">作废不删除记录，随时可以恢复；每次改动都留一条记录，并把当天的合计重新发给健康插件。</p>
      </section>
    </main>
  );
}
