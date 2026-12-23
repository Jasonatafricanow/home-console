"use client";

import { useEffect, useState, type ReactNode } from "react";

/**
 * Shared pieces of the manage pages. The page is its own scroll container (the app
 * shell keeps html/body at one screen with overflow hidden), long lists are paged,
 * and tables turn into one small card per row on a phone instead of growing wider
 * than the screen, so nothing has to be zoomed out to be read.
 */

/**
 * A console API answer as JSON. Something else (the fnOS gateway answers "invalid token" once its login
 * lapses, a proxy error page) becomes an error that says so, instead of an empty result read as "failed".
 */
export async function readJson(res: Response): Promise<unknown> {
  const text = await res.text();
  try { return JSON.parse(text); }
  catch {
    if (/invalid token/i.test(text)) throw new Error("NAS 登录已失效：刷新页面重新登录 fnOS 后再试");
    throw new Error(`返回的不是数据（HTTP ${res.status}）：${text.trim().slice(0, 80) || "空"}`);
  }
}

export function usePage<T>(items: readonly T[], size: number, resetKey?: unknown) {
  const [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(items.length / size));
  // A new filter or grouping starts at the first page; a shrinking list never leaves us past its end.
  useEffect(() => setPage(0), [resetKey]);
  const current = Math.min(page, pages - 1);
  return { items: items.slice(current * size, current * size + size), page: current, pages, total: items.length, setPage };
}

export function Pager({ page, pages, total, setPage, unit = "条" }: { page: number; pages: number; total: number; setPage: (page: number) => void; unit?: string }) {
  if (pages <= 1) return null;
  const button = "min-h-9 min-w-9 rounded border border-[var(--mg-line)] px-3 text-sm disabled:opacity-30";
  return (
    <div className="mt-3 flex items-center justify-center gap-2 text-sm">
      <button type="button" className={button} disabled={page === 0} onClick={() => setPage(0)} aria-label="第一页">«</button>
      <button type="button" className={button} disabled={page === 0} onClick={() => setPage(page - 1)}>上一页</button>
      <span className="mg-mute tabular-nums">{page + 1} / {pages} 页 · 共 {total} {unit}</span>
      <button type="button" className={button} disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>下一页</button>
      <button type="button" className={button} disabled={page >= pages - 1} onClick={() => setPage(pages - 1)} aria-label="最后一页">»</button>
    </div>
  );
}

/**
 * A table on a wide screen; on a phone each row becomes a small card of "label: value" lines
 * at a readable size. The first column is the card's title. More than `pageSize` rows are paged.
 */
export function Table({ head, rows, pageSize = 15 }: { head: string[]; rows: ReactNode[][]; pageSize?: number }) {
  const paged = usePage(rows, pageSize, rows.length);
  return (
    <>
      <div className="hidden overflow-x-auto sm:block">
        <table className="w-full text-xs">
          <thead><tr>{head.map((h, i) => <th key={i} className="mg-mute whitespace-nowrap px-2 py-1 text-left font-normal">{h}</th>)}</tr></thead>
          <tbody className="divide-y divide-[var(--mg-line)]">
            {paged.items.map((cells, i) => <tr key={i}>{cells.map((cell, j) => <td key={j} className="px-2 py-1 align-top">{cell}</td>)}</tr>)}
          </tbody>
        </table>
      </div>
      <ul className="space-y-2 sm:hidden">
        {paged.items.map((cells, i) => (
          <li key={i} className="rounded border border-[var(--mg-line)] px-3 py-2 text-sm">
            <div className="break-words font-medium">{cells[0]}</div>
            <dl className="mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5">
              {cells.slice(1).map((cell, j) => (cell === null || cell === undefined || cell === "") ? null : (
                <div key={j} className="contents">
                  <dt className="mg-mute whitespace-nowrap">{head[j + 1] || "　"}</dt>
                  <dd className="min-w-0 break-words">{cell}</dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
      <Pager {...paged} />
    </>
  );
}
