"use client";

import { useCallback, useEffect, useState } from "react";
import { useConfirm } from "@/components/ConfirmDialog";
import { showToast } from "@/lib/toast";
import { readJson } from "./ui";

/**
 * 管理 › 网络's writes to mihomo: the fuse (main group → DIRECT and back, controller only), and config edits /
 * node imports, which are always previewed (checks + diff) before they are applied. See lib/mihomo-config.ts.
 */

export interface FuseInfo { group: string | null; state: { group: string; previous: string; target: string; at: string } | null }
interface Group { name: string; type: string; now: string | null; all: string[] }
interface Prepared {
  id: string | null; label: string; errors: string[]; warnings: string[]; diff: string[]; unchanged: boolean;
  added?: { name: string; type: string; server: string; port: number; note?: string }[];
  skipped?: { name: string; type: string; server: string; port: number; note?: string }[];
  notes?: string[];
}
interface Applied { ok: boolean; stage?: string; error?: string; backup?: string; rolledBack?: boolean; rollbackError?: string }

const button = "min-h-8 rounded border border-[var(--mg-line)] px-2.5 text-sm disabled:opacity-40";

async function post<T = Record<string, unknown>>(url: string, body: object): Promise<T> {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await readJson(res) as Record<string, unknown> & { error?: string };
  if (!res.ok && !("ok" in data)) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data as T;
}

export function FuseBar({ fuse, groups, onChange }: { fuse: FuseInfo; groups: Group[]; onChange: () => void }) {
  const { ask, dialog } = useConfirm();
  const group = groups.find((g) => g.name === (fuse.state?.group ?? fuse.group));
  const [target, setTarget] = useState("DIRECT");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!group) return null;
  const options = group.all.filter((n) => n !== group.now);
  const chosen = options.includes(target) ? target : options[0] ?? "";
  const run = async (body: object, okText: string) => {
    setBusy(true); setError(null);
    try {
      await post("/api/manage/network", body);
      showToast(okText, "ok");
      onChange();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
      showToast(`熔断操作失败：${msg}`, "bad");
    } finally { setBusy(false); }
  };
  const s = fuse.state;
  return (
    <section className={`mg-card flex flex-wrap items-center gap-2 rounded-lg p-3 text-sm ${s ? "border border-[var(--mg-warn)]" : ""}`}>
      <b>熔断</b>
      {s ? (
        <>
          <span className="text-[var(--mg-warn)]">{s.group} 已切到 {s.target}（原 {s.previous}，{new Date(s.at).toLocaleString()}）</span>
          <button type="button" className={`${button} ml-auto`} disabled={busy} onClick={() => void run({ action: "unfuse" }, `已恢复「${s.group}」至 ${s.previous}`)}>恢复到 {s.previous}</button>
        </>
      ) : (
        <>
          <span className="mg-mute">{group.name}：{group.now ?? "—"} →</span>
          <select className="rounded border border-[var(--mg-line)] bg-[var(--mg-card)] px-1.5 py-0.5 text-[var(--mg-fg)]" value={chosen} onChange={(e) => setTarget(e.target.value)}>
            {options.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
          <button type="button" className={`${button} ml-auto`} disabled={busy || !chosen}
            onClick={async () => {
              const ok = await ask({
                title: "确认启动熔断？",
                message: `把「${group.name}」从 ${group.now} 切到 ${chosen}？原选择会记下，可一键恢复。`,
                confirmLabel: "一键熔断",
                danger: true,
              });
              if (ok) void run({ action: "fuse", group: group.name, target: chosen }, `已熔断「${group.name}」→ ${chosen}`);
            }}>
            一键熔断
          </button>
        </>
      )}
      {error && <span className="w-full text-[var(--mg-bad)]">{error}</span>}
      {dialog}
    </section>
  );
}

function PreparedView({ p, onApply, busy }: { p: Prepared; onApply: (ack: boolean) => void; busy: boolean }) {
  const [ack, setAck] = useState(false);
  return (
    <div className="mt-2 space-y-2 text-sm">
      {p.errors.map((e) => <p key={e} className="text-[var(--mg-bad)]">✗ {e}</p>)}
      {p.warnings.map((w) => <p key={w} className="text-[var(--mg-warn)]">! {w}</p>)}
      {p.notes?.map((n) => <p key={n} className="mg-mute">· {n}</p>)}
      {p.added && p.added.length > 0 && (
        <ul className="font-mono text-xs">{p.added.map((n) => <li key={n.name}>+ {n.name} · {n.type} · {n.server}:{n.port}{n.note ? ` · ${n.note}` : ""}</li>)}</ul>
      )}
      {p.skipped && p.skipped.length > 0 && (
        <ul className="mg-mute font-mono text-xs">{p.skipped.map((n, i) => <li key={i}>跳过 {n.name || "?"}：{n.note}</li>)}</ul>
      )}
      {p.unchanged && !p.errors.length && <p className="mg-mute">没有改动</p>}
      {p.diff.length > 0 && (
        <pre className="max-h-80 overflow-auto rounded bg-[var(--mg-bg)] p-2 text-xs">
          {p.diff.map((line, i) => (
            <div key={i} style={{ color: line.startsWith("+") ? "var(--mg-ok)" : line.startsWith("-") ? "var(--mg-bad)" : undefined }}>{line}</div>
          ))}
        </pre>
      )}
      {p.id && (
        <div className="flex flex-wrap items-center gap-2">
          {p.warnings.length > 0 && <label className="flex items-center gap-1"><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />我看过警告</label>}
          <button type="button" className={button} disabled={busy || (p.warnings.length > 0 && !ack)} onClick={() => onApply(ack)}>
            {busy ? "应用中…" : `应用：${p.label}`}
          </button>
        </div>
      )}
    </div>
  );
}

export function isMihomoEditorDirty(
  text: string | null,
  savedText: string | null,
  importInput: string,
  prepared: unknown,
): boolean {
  return (text !== null && savedText !== null && text !== savedText)
    || importInput.trim().length > 0
    || prepared !== null;
}

export function MihomoConfigEditor({
  groups,
  defaultGroup,
  onApplied,
  onDirtyChange,
}: {
  groups: Group[];
  defaultGroup: string | null;
  onApplied: () => void;
  onDirtyChange?: (source: string, dirty: boolean) => void;
}) {
  const [text, setText] = useState<string | null>(null);
  const [savedText, setSavedText] = useState<string | null>(null);
  const [backups, setBackups] = useState<{ name: string; at: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [result, setResult] = useState<Applied | null>(null);
  const [busy, setBusy] = useState(false);
  const [importInput, setImportInput] = useState("");
  const selects = groups.filter((g) => g.type === "Selector");
  const [importGroup, setImportGroup] = useState(defaultGroup ?? selects[0]?.name ?? "");
  const chosenGroup = selects.some((g) => g.name === importGroup)
    ? importGroup
    : (defaultGroup && selects.some((g) => g.name === defaultGroup) ? defaultGroup : selects[0]?.name ?? "");

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/manage/network/config", { cache: "no-store" });
      const data = await readJson(res) as { text?: string; backups?: { name: string; at: string }[]; error?: string };
      if (!res.ok) { setError(data.error ?? `HTTP ${res.status}`); return; }
      const raw = data.text ?? "";
      setText(raw);
      setSavedText(raw);
      setBackups(data.backups ?? []);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const configDirty = isMihomoEditorDirty(text, savedText, importInput, prepared);
  useEffect(() => {
    onDirtyChange?.("mihomo-config", configDirty);
    return () => onDirtyChange?.("mihomo-config", false);
  }, [configDirty, onDirtyChange]);

  const prepare = async (body: object) => {
    setBusy(true); setError(null); setResult(null); setPrepared(null);
    try { setPrepared(await post<Prepared>("/api/manage/network/config", body)); } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
      showToast(`预检失败：${msg}`, "bad");
    } finally { setBusy(false); }
  };
  const apply = async (acknowledge: boolean) => {
    if (!prepared?.id) return;
    setBusy(true); setError(null);
    try {
      const r = await post<Applied>("/api/manage/network/config", { action: "apply", id: prepared.id, acknowledge });
      setResult(r); setPrepared(null);
      if (r.ok) {
        setImportInput("");
        showToast(`配置已应用，旧配置已备份为 ${r.backup}`, "ok");
      } else showToast(`配置未生效：${r.error ?? r.stage ?? "校验失败"}`, "bad");
      await load(); onApplied();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
      showToast(`应用配置失败：${msg}`, "bad");
    } finally { setBusy(false); }
  };

  const isUrl = /^https?:\/\/\S+$/.test(importInput.trim());
  return (
    <section className="space-y-2">
      <h2 className="font-medium">配置</h2>
      {error && <p className="text-sm text-[var(--mg-bad)]">{error}</p>}
      {result && (
        <p className={`text-sm ${result.ok ? "text-[var(--mg-ok)]" : "text-[var(--mg-bad)]"}`}>
          {result.ok ? `已应用并写入，旧配置备份为 ${result.backup}` : `没有生效（${result.stage}）：${result.error}。${
            result.stage === "rejected" ? "mihomo 拒绝了，什么都没变。" : result.rolledBack ? "已回滚到原配置。" : `回滚失败：${result.rollbackError}；文件仍是旧配置，重启 mihomo 容器即恢复。`}`}
        </p>
      )}
      <details className="mg-card rounded-lg p-3 text-sm">
        <summary className="cursor-pointer">导入节点</summary>
        <textarea className="mt-2 h-28 w-full rounded border border-[var(--mg-line)] bg-transparent p-2 font-mono text-xs" value={importInput}
          onChange={(e) => setImportInput(e.target.value)} placeholder="vless:// vmess:// trojan:// ss:// hy2:// 每行一个，Clash YAML，或订阅链接" />
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <span className="mg-mute">加到</span>
          <select className="rounded border border-[var(--mg-line)] bg-[var(--mg-card)] px-1.5 py-0.5 text-[var(--mg-fg)]" value={chosenGroup} onChange={(e) => setImportGroup(e.target.value)}>
            {selects.map((g) => <option key={g.name} value={g.name}>{g.name}</option>)}
          </select>
          <button type="button" className={button} disabled={busy || !importInput.trim() || !chosenGroup}
            onClick={() => void prepare({ action: "prepareImport", group: chosenGroup, ...(isUrl ? { url: importInput.trim() } : { input: importInput }) })}>
            {isUrl ? "拉取订阅并预览" : "预览"}
          </button>
        </div>
      </details>
      <details className="mg-card rounded-lg p-3 text-sm">
        <summary className="cursor-pointer">编辑 config.yaml</summary>
        {text !== null && (
          <>
            <textarea className="mt-2 h-96 w-full rounded border border-[var(--mg-line)] bg-transparent p-2 font-mono text-xs" spellCheck={false}
              value={text} onChange={(e) => setText(e.target.value)} />
            <div className="mt-1 flex gap-2">
              <button type="button" className={button} disabled={busy} onClick={() => void prepare({ action: "prepare", text })}>预检</button>
              <button type="button" className={button} disabled={busy} onClick={() => { setPrepared(null); void load(); }}>还原编辑</button>
            </div>
          </>
        )}
      </details>
      {backups.length > 0 && (
        <details className="mg-card rounded-lg p-3 text-sm">
          <summary className="cursor-pointer">备份（{backups.length}）</summary>
          <ul className="mt-2 space-y-1">
            {backups.map((b) => (
              <li key={b.name} className="flex items-center gap-2">
                <span className="font-mono text-xs">{b.name}</span>
                <button type="button" className={`${button} ml-auto`} disabled={busy} onClick={() => void prepare({ action: "prepareRestore", backup: b.name })}>预检恢复</button>
              </li>
            ))}
          </ul>
        </details>
      )}
      {prepared && <div className="mg-card rounded-lg p-3"><b className="text-sm">{prepared.label}</b><PreparedView p={prepared} onApply={(a) => void apply(a)} busy={busy} /></div>}
    </section>
  );
}
