import type { MemoryPartialResult } from "@/lib/memory-forget-types";

/** Per-collection outcome breakdown when deleting or previewing session memories. */
export function MemoryScopeList({
  partial,
  dryRun = false,
  tone = "pb",
}: {
  partial: MemoryPartialResult;
  dryRun?: boolean;
  tone?: "pb" | "mg";
}) {
  if (!partial.scopeResults.length) return null;
  const badClass = tone === "mg" ? "text-[var(--mg-bad)]" : "text-[var(--pb-bad)]";
  const muteClass = tone === "mg" ? "mg-mute" : "text-[var(--pb-muted)]";
  return (
    <ul className={tone === "mg" ? "mt-1 list-disc space-y-0.5 pl-5 text-xs" : "list-disc space-y-0.5 pl-4"}>
      {partial.scopeResults.map((s) => {
        if (s.status === "done") {
          const verb = dryRun ? "已预览" : "已执行";
          const detail = `${s.count} 条${dryRun ? "将删除" : "已删除"}${s.detachedCount > 0 ? `，${s.detachedCount} 条去来源` : ""}`;
          return <li key={s.scope} className={muteClass}>{s.scope}：{verb}（{detail}）</li>;
        }
        if (s.status === "failed") {
          const partialWork = s.count > 0 || s.detachedCount > 0
            ? `（同集合前序会话${dryRun ? "已预览" : "已处理"} ${s.count} 条${s.detachedCount > 0 ? `，去来源 ${s.detachedCount} 条` : ""}）`
            : "";
          return <li key={s.scope} className={badClass}>{s.scope}：失败{partialWork}{s.error ? ` — ${s.error}` : ""}</li>;
        }
        return <li key={s.scope} className={muteClass}>{s.scope}：{dryRun ? "未检查" : "未执行"}</li>;
      })}
    </ul>
  );
}
