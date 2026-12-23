"use client";

import { useCallback, useEffect, useState } from "react";
import { useConfirm } from "@/components/ConfirmDialog";
import { MarkdownBody } from "@/components/MarkdownBody";
import { FrontmatterCard } from "@/components/FrontmatterCard";
import { parseFrontmatter } from "@/lib/frontmatter";
import { showToast } from "@/lib/toast";
import { readJson } from "./ui";

async function skillsApi(body: Record<string, unknown>, agentId?: string) {
  const q = agentId ? `?agent=${encodeURIComponent(agentId)}` : "";
  const res = await fetch(`/api/manage/skills${q}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const out = await readJson(res) as { path?: string; content?: string; unchanged?: boolean; error?: string };
  if (!res.ok || out.error) throw new Error(out.error ?? `HTTP ${res.status}`);
  return out as { path: string; content?: string; unchanged?: boolean };
}

/**
 * A skill's SKILL.md, read and saved through the gateway (it owns the files and re-activates the
 * session after a save). `path`: the absolute path or one relative to the skills folder.
 */
export function SkillDoc({ title, path, agentId, onClose, onSaved }: { title: string; path: string; agentId?: string; onClose: () => void; onSaved?: () => void }) {
  const { ask, dialog } = useConfirm();
  const [content, setContent] = useState<string | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    skillsApi({ action: "read", path }, agentId)
      .then((out) => { if (!cancelled) setContent(out.content ?? ""); })
      .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : String(e)); });
    return () => { cancelled = true; };
  }, [path, agentId]);

  async function save() {
    if (draft === null) return;
    setSaving(true); setError("");
    try {
      await skillsApi({ action: "write", path, content: draft }, agentId);
      setContent(draft); setDraft(null);
      showToast(`已保存 ${title}`, "ok");
      onSaved?.();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
      showToast(`保存失败：${msg}`, "bad");
    } finally { setSaving(false); }
  }

  const close = useCallback(async () => {
    if (draft === null || draft === content) {
      onClose();
      return;
    }
    const ok = await ask({
      title: "放弃未保存的修改？",
      message: "关闭文档后，刚才编辑的内容将不会被保存。",
      confirmLabel: "放弃并关闭",
      danger: true,
    });
    if (ok) onClose();
  }, [draft, content, ask, onClose]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        void close();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);

  const doc = content === null ? null : parseFrontmatter(content);
  const button = "rounded border border-[var(--mg-line)] px-3 py-1 text-sm disabled:opacity-40";
  return (
    <div className="fixed inset-0 z-30 flex items-center justify-center bg-black/40 p-2 sm:p-4" onClick={() => void close()}>
      <div role="dialog" aria-modal="true" aria-label={title} className="mg-card flex max-h-[92dvh] w-full max-w-3xl flex-col rounded-lg" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2 border-b border-[var(--mg-line)] px-4 py-2">
          <span className="min-w-0 flex-1 truncate font-mono text-sm" title={path}>{title}</span>
          {content !== null && draft === null && <button type="button" className={button} onClick={() => setDraft(content)}>编辑</button>}
          {draft !== null && <>
            <button type="button" className={button} disabled={saving} onClick={() => setDraft(null)}>取消</button>
            <button type="button" className="rounded bg-[var(--mg-fg)] px-3 py-1 text-sm text-[var(--mg-bg)] disabled:opacity-40"
              disabled={saving || draft === content || !draft.trim()} onClick={save}>{saving ? "保存中…" : "保存"}</button>
          </>}
          <button type="button" className="mg-mute px-1 text-lg leading-none" aria-label="关闭" onClick={() => void close()}>×</button>
        </div>
        {error && <p className="px-4 pt-2 text-xs text-[var(--mg-bad)]">{error}</p>}
        <div className="min-h-0 flex-1 overflow-auto px-4 py-3">
          {content === null && !error && <p className="mg-mute text-sm">加载中…</p>}
          {draft !== null
            ? <textarea value={draft} onChange={(e) => setDraft(e.target.value)} spellCheck={false} aria-label="SKILL.md"
                className="h-[70dvh] w-full resize-none rounded border border-[var(--mg-line)] bg-transparent p-2 font-mono text-xs outline-none" />
            : doc && <>
                {doc.data && <FrontmatterCard data={doc.data} />}
                <MarkdownBody>{doc.rest}</MarkdownBody>
              </>}
        </div>
      </div>
      {dialog}
    </div>
  );
}
