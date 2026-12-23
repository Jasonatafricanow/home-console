import { formatFrontmatterValue } from "@/lib/frontmatter";

/** A skill file's front matter as a small key/value table. */
export function FrontmatterCard({ data }: { data: Record<string, unknown> | null }) {
  const rows = Object.entries(data ?? {}).map(([key, value]) => [key, formatFrontmatterValue(value)] as const).filter(([, text]) => text);
  if (!rows.length) return null;
  return (
    <dl className="mb-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded border border-[var(--pb-line)] p-2 text-sm">
      {rows.map(([key, text]) => (
        <div key={key} className="contents"><dt className="text-[var(--pb-muted)]">{key}</dt><dd className="break-words">{text}</dd></div>
      ))}
    </dl>
  );
}
