"use client";

import { withBase } from "@/lib/base-path";
import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import { useConfirm } from "@/components/ConfirmDialog";
import { showToast } from "@/lib/toast";
import type { MountedTool, MountsManifest, Usage, UsageCount, WorkflowRow } from "@/lib/mounts";
import type { MemoryView, NutritionView, StatebarView, WorkbenchStatus } from "@/lib/kernel-services";
import { Pager, readJson, Table, usePage } from "./ui";
import { SkillDoc } from "./SkillDoc";

type Row = Record<string, string | number | null>;
type Loaded<T> = { data?: T; error?: string; url?: string } | null;

interface KernelData {
  file: string;
  manifest: MountsManifest | null;
  manifestError: string | null;
  usage: Usage;
  workflows: { rows: WorkflowRow[]; error?: string } | null;
  services: { statebar: Loaded<StatebarView>; nutrition: Loaded<NutritionView>; workbench: Loaded<WorkbenchStatus>; memory: Loaded<MemoryView[]> };
}

const SECTIONS = [
  ["overview", "概览"], ["prompt", "人设与提示词"], ["models", "模型"], ["tools", "工具"],
  ["skills", "Skill 与入口"], ["services", "服务"], ["extensions", "扩展"],
] as const;
type SectionId = typeof SECTIONS[number][0];

const when = (iso?: string | number | null) => {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
const base = (path: string) => path.split(/[\\/]/).pop() ?? path;

function sourceLabel(source?: string, path?: string): string {
  if (source === "builtin") return "内置";
  if (source === "sdk") return "网关自带";
  if (path) return `扩展 ${path.split(/[\\/]/).slice(-2).join("/")}`;
  return source ?? "—";
}

function usageText(count?: UsageCount): string {
  if (!count) return "从未调用";
  return `${count.calls} 次${count.errors ? `，出错 ${count.errors}` : ""} · 最近 ${when(count.lastAt)}`;
}

function Card({ title, note, children, right }: { title: ReactNode; note?: ReactNode; children?: ReactNode; right?: ReactNode }) {
  return (
    <section className="mg-card mt-3 rounded p-3">
      <div className="flex flex-wrap items-baseline gap-2">
        <h3 className="font-semibold">{title}</h3>
        {note && <span className="mg-mute text-xs">{note}</span>}
        {right && <span className="ml-auto text-xs">{right}</span>}
      </div>
      {children && <div className="mt-2">{children}</div>}
    </section>
  );
}

function Fold({ label, children, open: initial = false }: { label: ReactNode; children: ReactNode; open?: boolean }) {
  const [open, setOpen] = useState(initial);
  return (
    <div className="mt-1">
      <button type="button" className="text-left text-xs underline decoration-dotted" onClick={() => setOpen(!open)}>{open ? "▾ " : "▸ "}{label}</button>
      {open && <div className="mt-1">{children}</div>}
    </div>
  );
}

const Pre = ({ children }: { children: ReactNode }) => (
  <pre className="mt-1 max-h-[60vh] overflow-auto whitespace-pre-wrap break-words rounded border border-[var(--mg-line)] p-2 text-xs leading-5">{children}</pre>
);

// ── Tool parameters, as rows rather than a JSON schema ──
type Schema = { type?: string | string[]; description?: string; properties?: Record<string, Schema>; required?: string[]; items?: Schema;
  anyOf?: Schema[]; enum?: unknown[]; const?: unknown; minLength?: number; maxLength?: number; minimum?: number; maximum?: number; pattern?: string };

function typeOf(schema: Schema): string {
  if (schema.anyOf) {
    const consts = schema.anyOf.filter((s) => s.const !== undefined).map((s) => JSON.stringify(s.const));
    return consts.length === schema.anyOf.length ? consts.join(" | ") : schema.anyOf.map(typeOf).join(" | ");
  }
  if (schema.enum) return schema.enum.map((v) => JSON.stringify(v)).join(" | ");
  if (schema.type === "array") return `${schema.items ? typeOf(schema.items) : "any"}[]`;
  return Array.isArray(schema.type) ? schema.type.join(" | ") : schema.type ?? "any";
}

function limits(schema: Schema): string {
  const out: string[] = [];
  if (schema.minLength !== undefined || schema.maxLength !== undefined) out.push(`长度 ${schema.minLength ?? 0}–${schema.maxLength ?? "∞"}`);
  if (schema.minimum !== undefined || schema.maximum !== undefined) out.push(`范围 ${schema.minimum ?? "−∞"}–${schema.maximum ?? "∞"}`);
  if (schema.pattern) out.push(`格式 ${schema.pattern}`);
  return out.join("，");
}

function ParamRows({ schema, prefix = "" }: { schema: Schema; prefix?: string }) {
  return (
    <>
      {Object.entries(schema.properties ?? {}).map(([name, child]) => (
        <Fragment key={prefix + name}>
          <tr>
            <td className="px-2 py-1 align-top font-mono whitespace-nowrap">{prefix}{name}</td>
            <td className="px-2 py-1 align-top font-mono break-all">{typeOf(child)}</td>
            <td className="px-2 py-1 align-top whitespace-nowrap">{schema.required?.includes(name) ? "必填" : <span className="mg-mute">可选</span>}</td>
            <td className="px-2 py-1 align-top">{child.description}{limits(child) && <span className="mg-mute">{child.description ? "；" : ""}{limits(child)}</span>}</td>
          </tr>
          {child.type === "object" && child.properties && <ParamRows schema={child} prefix={`${prefix}${name}.`} />}
        </Fragment>
      ))}
    </>
  );
}

function ToolDetail({ tool, usage, onClose }: { tool: MountedTool; usage?: UsageCount; onClose: () => void }) {
  const schema = (tool.parameters ?? {}) as Schema;
  const hasParams = Object.keys(schema.properties ?? {}).length > 0;
  return (
    <div className="mg-card rounded p-3 text-sm">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="break-all font-mono font-semibold">{tool.name}</div>
          <div className="mg-mute text-xs">{sourceLabel(tool.source, tool.path)} · {tool.active ? "启用" : "已挂未启用"} · {usageText(usage)}</div>
        </div>
        <button type="button" className="mg-mute px-1 text-lg leading-none" aria-label="关闭" onClick={onClose}>×</button>
      </div>
      <p className="mt-2 whitespace-pre-wrap text-xs leading-5">{tool.description || "（没有说明）"}</p>
      <h4 className="mg-mute mt-3 text-xs">参数</h4>
      {hasParams ? (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead><tr>{["名称", "类型", "", "说明"].map((h, i) => <th key={i} className="mg-mute px-2 py-1 text-left font-normal">{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-[var(--mg-line)]"><ParamRows schema={schema} /></tbody>
          </table>
        </div>
      ) : <p className="mg-mute text-xs">没有参数。</p>}
      {tool.path && <p className="mg-mute mt-2 break-all font-mono text-xs">{tool.path}</p>}
    </div>
  );
}

// ── Sections ──

function Overview({ d }: { d: KernelData }) {
  const m = d.manifest;
  const u = d.usage;
  if (!m) return null;
  const failing = m.tools.map((t) => [t.name, u.tools[t.name]] as const).filter(([, c]) => c && c.errors >= 2 && c.errors / c.calls >= 0.2);
  const failingMcp = Object.entries(u.mcp).filter(([, c]) => c.errors >= 2 && c.errors / c.calls >= 0.2);
  const noAuth = (m.providers ?? []).filter((p) => !p.auth);
  return (
    <>
      <Card title="当前会话" note={`快照 ${when(m.at)}`}>
        <div className="text-sm">模型 <span className="font-mono">{m.model?.provider}/{m.model?.id}</span>{m.thinkingLevel ? ` · 思考 ${m.thinkingLevel}` : ""}{m.incognito ? " · 无痕" : ""}</div>
        <div className="mg-mute mt-1 text-xs">
          {m.tools.filter((t) => t.active).length} 个工具启用 · {m.skills.mounted.length} 个 skill 入口（{d.workflows?.rows.length ?? "?"} 个专项工作流，另 {m.skills.hidden.length} 个 skill 被过滤）
          · {m.mcp.length} 个 MCP 服务 · {m.extensions.length} 个扩展 · 调用统计自 {u.scannedSessions} 个会话
        </div>
      </Card>
      {(m.extensionErrors.length > 0 || noAuth.length > 0 || failing.length > 0 || failingMcp.length > 0) && (
        <Card title="需要留意">
          <ul className="list-disc pl-5 text-xs leading-6">
            {m.extensionErrors.map((e) => <li key={e.path} className="text-[var(--mg-bad)]">扩展加载失败：{e.path}：{e.error}</li>)}
            {noAuth.map((p) => <li key={p.id}>provider {p.id} 没有凭据，切到它的模型会失败</li>)}
            {failing.map(([name, c]) => <li key={name}><span className="font-mono">{name}</span>：{c!.calls} 次调用出错 {c!.errors} 次</li>)}
            {failingMcp.map(([key, c]) => <li key={key}><span className="font-mono">mcp {key}</span>：{c.calls} 次调用出错 {c.errors} 次</li>)}
          </ul>
        </Card>
      )}
    </>
  );
}

function PromptSection({ m }: { m: MountsManifest }) {
  const eff = m.effectivePrompt;
  const segments = useMemo(() => {
    if (!eff) return [];
    const placed = eff.parts.filter((p) => p.start >= 0).sort((a, b) => a.start - b.start);
    const out: { label: string; text: string }[] = [];
    let at = 0;
    for (const part of placed) {
      if (part.start > at) out.push({ label: at === 0 ? "Pi 基础提示词与工具说明" : "之间的内容", text: eff.text.slice(at, part.start) });
      out.push({ label: base(part.path), text: eff.text.slice(part.start, part.start + part.length) });
      at = part.start + part.length;
    }
    if (at < eff.text.length) out.push({ label: placed.length ? "之后注入的内容（记忆说明、状态快照等）" : "全文", text: eff.text.slice(at) });
    return out;
  }, [eff]);
  return (
    <>
      <Card title="实际发给模型的系统提示词" note={eff ? `最近一轮 ${when(eff.at)} · ${eff.text.length} 字` : undefined}>
        {eff ? (
          <>
            <p className="mg-mute text-xs">按来源分段；人设文件是每轮开始时由扩展拼进去的。</p>
            {segments.map((seg, i) => <Fold key={i} label={`${seg.label}（${seg.text.length} 字）`}><Pre>{seg.text}</Pre></Fold>)}
          </>
        ) : <p className="text-xs text-[var(--mg-warn)]">还没有记录：网关从下一轮回复开始记录实际提示词。下面的“基础提示词”不含人设。</p>}
      </Card>
      {eff && (
        <Card title="人设与说明文件" note="agent 目录里的 .md，是否出现在最近一轮的提示词里">
          <Table head={["文件", "大小", "修改", "最近一轮"]} rows={eff.parts.map((p) => [
            <span key="f" className="font-mono">{base(p.path)}</span>, `${p.chars} 字`, when(p.modified),
            p.start >= 0 ? "已注入" : <span key="n" className="mg-mute">未注入</span>,
          ])} />
        </Card>
      )}
      <Card title="上下文文件（AGENTS.md 等）" note={m.contextFiles ? `${m.contextFiles.length} 个` : undefined}>
        {!m.contextFiles ? <p className="mg-mute text-xs">网关第三版上线后显示。</p>
          : m.contextFiles.length === 0 ? <p className="mg-mute text-xs">Pi 没有加载任何 AGENTS.md / CLAUDE.md。</p>
          : m.contextFiles.map((f) => <Fold key={f.path} label={`${f.path}（${f.content.length} 字）`}><Pre>{f.content}</Pre></Fold>)}
        {m.systemPromptSource && <p className="mg-mute mt-1 text-xs">SYSTEM.md 替换了基础提示词：{m.systemPromptSource}</p>}
        {(m.appendSystemPromptSources ?? []).length > 0 && <p className="mg-mute mt-1 text-xs">追加：{m.appendSystemPromptSources!.join("、")}</p>}
      </Card>
      {m.systemPrompt !== undefined && (
        <Card title="基础提示词" note={`建会话时 · ${m.systemPrompt.length} 字 · 不含每轮注入的人设和状态`}>
          <Fold label="展开"><Pre>{m.systemPrompt}</Pre></Fold>
        </Card>
      )}
    </>
  );
}

function ModelsSection({ m, agentId, embed }: { m: MountsManifest; agentId?: string; embed?: boolean }) {
  // The provider list and their credentials live in 管理 › 模型; here only what this session runs on.
  if (!m.providers) return <Card title="模型"><p className="mg-mute text-xs">网关第二版以上才有。</p></Card>;
  const params = new URLSearchParams({ tab: "models" });
  if (agentId) params.set("agent", agentId);
  if (embed) params.set("embed", "1");
  return (
    <Card title="模型">
      <p className="text-sm">当前 <b className="font-mono">{m.model?.provider}/{m.model?.id}</b>{m.thinkingLevel ? ` · 思考 ${m.thinkingLevel}` : ""}
        <span className="mg-mute"> · 默认 {m.defaultModel?.provider}/{m.defaultModel?.id} · 后台任务 {m.taskModel ?? "—"}</span></p>
      <a href={withBase(`/manage?${params.toString()}`)} className="mt-1 inline-block text-sm underline">全部供应商和模型 →</a>
    </Card>
  );
}

function ToolsSection({ d }: { d: KernelData }) {
  const m = d.manifest;
  const u = d.usage;
  const [selected, setSelected] = useState<string | null>(null);
  const tools = m?.tools ?? [];
  const past = Object.keys(u.tools).filter((name) => !tools.some((t) => t.name === name));
  const current = tools.find((t) => t.name === selected);
  return (
    <div className="mt-3 grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="mg-card self-start overflow-hidden rounded">
        <div className="mg-mute flex gap-2 border-b border-[var(--mg-line)] px-3 py-1 text-xs"><span className="flex-1">工具</span><span className="w-16 text-right">调用</span><span className="w-10 text-right">出错</span></div>
        <ul className="divide-y divide-[var(--mg-line)] text-xs">
          {tools.map((t) => {
            const c = u.tools[t.name];
            return (
              <li key={t.name}>
                <button type="button" onClick={() => setSelected(t.name === selected ? null : t.name)}
                  className={`flex w-full items-center gap-2 px-3 py-1.5 text-left ${t.name === selected ? "bg-[var(--mg-line)]" : ""}`}>
                  <span className="min-w-0 flex-1 truncate font-mono">{t.name}</span>
                  <span className="mg-mute hidden whitespace-nowrap sm:inline">{sourceLabel(t.source, t.path)}</span>
                  {!t.active && <span className="mg-mute whitespace-nowrap">未启用</span>}
                  <span className="w-16 text-right tabular-nums">{c ? c.calls : <span className="mg-mute">0</span>}</span>
                  <span className={`w-10 text-right tabular-nums ${c?.errors ? "text-[var(--mg-bad)]" : "mg-mute"}`}>{c?.errors || ""}</span>
                </button>
              </li>
            );
          })}
          {past.map((name) => (
            <li key={name} className="flex items-center gap-2 px-3 py-1.5">
              <span className="min-w-0 flex-1 truncate font-mono">{name}</span>
              <span className="whitespace-nowrap text-[var(--mg-warn)]">{m ? "现在没挂" : "未知"}</span>
              <span className="w-16 text-right tabular-nums">{u.tools[name].calls}</span>
              <span className={`w-10 text-right tabular-nums ${u.tools[name].errors ? "text-[var(--mg-bad)]" : "mg-mute"}`}>{u.tools[name].errors || ""}</span>
            </li>
          ))}
        </ul>
      </div>
      <div className="hidden lg:block">
        <div className="sticky top-[calc(var(--mg-header)+0.75rem)] max-h-[calc(100dvh-var(--mg-header)-1.5rem)] overflow-auto">
          {current ? <ToolDetail tool={current} usage={u.tools[current.name]} onClose={() => setSelected(null)} />
            : <p className="mg-mute p-3 text-xs">点左边的工具，看它给模型的说明和参数。</p>}
        </div>
      </div>
      {current && (
        <div className="fixed inset-0 z-30 flex items-end bg-black/40 lg:hidden" onClick={() => setSelected(null)}>
          <div className="max-h-[85vh] w-full overflow-auto" onClick={(e) => e.stopPropagation()}>
            <ToolDetail tool={current} usage={u.tools[current.name]} onClose={() => setSelected(null)} />
          </div>
        </div>
      )}
    </div>
  );
}

const DISPOSITION: Record<string, string> = { shared: "共用规则", adapter: "适配", reference: "参考", project: "项目", history: "历史案例" };

const ENTRY_LABEL: Record<string, string> = { image: "生图", engineering: "工程", character: "角色卡", daily: "日常", trading: "交易", research: "调研" };

function SkillsSection({ d, reload, agentId, agentName }: { d: KernelData; reload: () => Promise<unknown>; agentId?: string; agentName?: string }) {
  const { ask, dialog } = useConfirm();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [doc, setDoc] = useState<{ title: string; path: string } | null>(null);
  const docLink = (title: string, path: string | undefined, label = title) => path
    ? <button type="button" className="font-mono underline-offset-2 hover:underline" title={path} onClick={() => setDoc({ title, path })}>{label}</button>
    : <span className="font-mono">{label}</span>;
  // O21: edits go to the gateway, which re-activates the session; then the manifest is read again.
  async function edit(body: Record<string, unknown>, okToast?: string) {
    setBusy(true); setMessage("");
    try {
      const q = agentId ? `?agent=${encodeURIComponent(agentId)}` : "";
      const res = await fetch(`/api/manage/skills${q}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const out = await readJson(res) as { error?: string };
      if (!res.ok || out.error) {
        const msg = out.error ?? `HTTP ${res.status}`;
        setMessage(msg);
        showToast(msg, "bad");
      } else if (okToast) {
        showToast(okToast, "ok");
      }
      await reload();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setMessage(msg);
      showToast(msg, "bad");
    } finally { setBusy(false); }
  }
  const m = d.manifest;
  const u = d.usage;
  const rows = d.workflows?.rows ?? [];
  const mounted = m?.skills.mounted ?? [];
  const readNotMounted = Object.keys(u.skills).filter((name) => !mounted.some((s) => s.name === name));
  const actor = agentName || "当前助手";
  return (
    <>
      <p className="mg-mute mt-3 text-xs">模型直接看到的是下面这些入口 skill；每个入口下的专项工作流由 agent_skill_reference 按需调出（按编号打开，或按关键词列出候选）。</p>
      {d.workflows?.error && <p className="text-xs text-[var(--mg-bad)]">工作流目录读不出：{d.workflows.error}</p>}
      {message && <p className="text-xs text-[var(--mg-bad)]">{message}</p>}
      {busy && <p className="mg-mute text-xs">正在应用…（{actor}在回复时会排在这条回复之后）</p>}
      {mounted.map((skill) => {
        const entry = skill.name.replace(/^agent-/, "");
        const list = rows.filter((r) => r.entry === entry);
        const queries = u.entries[entry];
        return (
          <Card key={skill.name} title={docLink(skill.name, skill.path)}
            note={skill.description}
            right={<span className="mg-mute">SKILL.md 读过 {u.skills[skill.name]?.calls ?? 0} 次 · 按入口检索 {queries?.calls ?? 0} 次 · {list.length} 个工作流
              {" · "}<button type="button" disabled={busy} className="underline disabled:opacity-40"
                onClick={async () => {
                  const ok = await ask({
                    title: `卸下技能 ${skill.name}？`,
                    message: "卸下后模型将看不到该技能入口，可随时重新挂载。",
                    confirmLabel: "卸下",
                    danger: true,
                  });
                  if (ok) void edit({ action: "mount", name: skill.name, mounted: false }, `已卸下 ${skill.name}`);
                }}>卸下</button></span>}>
            {list.length > 0 && (
              <Fold label={`专项工作流（${list.length}）`}>
                <Table head={["编号", "名称", "归入", "类型", "保留了什么", "打开", "列为候选", "最近"]} rows={list.map((r) => {
                  const w = u.workflows[r.id];
                  return [
                    <span key="i" className="font-mono">{r.id}</span>, <Fragment key="n">{docLink(`${r.id} ${r.name}`, r.source, r.name)}</Fragment>,
                    <select key="e" value={r.entry} disabled={busy} title="改归到哪个入口"
                      onChange={(e) => edit({ action: "entry", id: r.id, entry: e.target.value })}
                      className="rounded border border-[var(--mg-line)] bg-[var(--mg-card)] px-1 py-0.5 text-xs text-[var(--mg-fg)]">
                      {Object.entries(ENTRY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </select>,
                    DISPOSITION[r.disposition ?? ""] ?? r.disposition ?? "—", <span key="r" className="mg-mute">{r.retained}</span>,
                    w?.opened || <span key="o" className="mg-mute">0</span>, w?.matched || <span key="m" className="mg-mute">0</span>, when(w?.lastAt),
                  ];
                })} />
              </Fold>
            )}
          </Card>
        );
      })}
      {readNotMounted.length > 0 && (
        <Card title="读过但现在没挂的 skill">
          <Table head={["skill", "读 SKILL.md", "最近"]} rows={readNotMounted.map((name) => [<Fragment key="n">{docLink(name, u.skills[name].path)}</Fragment>, u.skills[name].calls, when(u.skills[name].lastAt)])} />
        </Card>
      )}
      {m && m.skills.hidden.length > 0 && (
        <Card title={`被过滤的 skill（${m.skills.hidden.length}）`} note="在磁盘上，但 loadout 没给模型">
          <Fold label="展开（点名字挂上）"><div className="flex flex-wrap gap-1">{m.skills.hidden.map((s) => (
            <button key={s.name} type="button" disabled={busy} className="mg-mute rounded border border-[var(--mg-line)] px-1 font-mono text-xs disabled:opacity-40"
              onClick={async () => {
                const ok = await ask({
                  title: `挂载技能 ${s.name}？`,
                  message: "挂上后模型会常驻看到它的说明（会占用少量上下文）。",
                  confirmLabel: "挂载",
                });
                if (ok) void edit({ action: "mount", name: s.name, mounted: true }, `已挂载 ${s.name}`);
              }}>{s.name}</button>
          ))}</div></Fold>
        </Card>
      )}
      {doc && <SkillDoc title={doc.title} path={doc.path} agentId={agentId} onClose={() => setDoc(null)} onSaved={() => void reload()} />}
      {dialog}
    </>
  );
}

function ToolUsageLine({ names, u }: { names: string[]; u: Usage }) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
      {names.map((name) => <span key={name}><span className="font-mono">{name}</span> <span className="mg-mute">{usageText(u.tools[name])}</span></span>)}
    </div>
  );
}

function ServicesSection({ d, agentId, embed }: { d: KernelData; agentId?: string; embed?: boolean }) {
  const m = d.manifest;
  const u = d.usage;
  const { statebar, nutrition, workbench } = d.services;
  const wb = workbench?.data;
  const toolNames = m?.tools.map((t) => t.name) ?? Object.keys(u.tools);
  const statebarTools = toolNames.filter((n) => n.startsWith("statebar_"));
  const memoryTools = toolNames.filter((n) => /^(mr_mem_|memory_)/.test(n));
  const nutritionMcp = m?.mcp.find((s) => s.name === "nutrition");
  const sb = statebar?.data;
  const nu = nutrition?.data;
  const otherMcp = (m?.mcp ?? []).filter((s) => s.name !== "nutrition");
  return (
    <>
      <Card title="StateBar（状态）" note={sb ? `${sb.totals.states} 条状态 · ${sb.totals.observations} 条观察 · 最近收到 ${when(sb.totals.last_event as string)}` : undefined}>
        <ToolUsageLine names={statebarTools} u={u} />
        {!statebar && <p className="mg-mute mt-2 text-xs">暂未接入 StateBar 状态库。</p>}
        {statebar?.error && <p className="mt-2 text-xs text-[var(--mg-bad)]">{statebar.error}</p>}
        {sb && (
          <>
            <Fold label="当前记着的状态" open>
              <Table head={["类别", "项", "值", "状态", "确定度", "有效期", "最近观察"]} rows={sb.states.map((s: Row) => [
                s.category, <span key="k" className="font-mono">{s.key}</span>, s.value,
                <span key="s" className={s.status === "active" ? "text-[var(--mg-ok)]" : s.status === "expired" || s.status === "superseded" ? "mg-mute" : ""}>{s.status}</span>,
                s.certainty, `${when(s.valid_from as string)} → ${when(s.valid_until as string)}`, when(s.last_observed_at as string),
              ])} />
            </Fold>
            <Fold label="最近的状态变化">
              <Table head={["时间", "项", "变化", "原因"]} rows={sb.transitions.map((t: Row) => [when(t.created_at as string), `${t.category ?? ""}/${t.key ?? ""}`, `${t.from_status ?? "—"} → ${t.to_status}`, t.reason])} />
            </Fold>
            <Fold label="每天收到的观察">
              <Table head={["日期", "观察", "事件"]} rows={sb.observationsByDay.map((r: Row) => [r.day, r.observations, r.events])} />
            </Fold>
          </>
        )}
      </Card>

      <Card title="营养" note={nu ? `${nu.totals.meals} 条进食记录 · ${nu.totals.days} 天 · ${nu.totals.foods} 种食物 · 最近工具事件 ${when(nu.totals.last_event as string)}` : undefined}
        right={nutrition?.url && <a href={nutrition.url} target="_blank" rel="noreferrer" className="underline">打开营养观察窗 ↗</a>}>
        {nutritionMcp && (
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
            {nutritionMcp.allowed.map((tool) => (
              <span key={tool}><span className="font-mono">mcp nutrition/{tool}</span> <span className="mg-mute">{usageText(u.mcp[`nutrition/${tool}`])}</span></span>
            ))}
          </div>
        )}
        {!nutrition && <p className="mg-mute mt-2 text-xs">暂未接入营养记录库。</p>}
        {nutrition?.error && <p className="mt-2 text-xs text-[var(--mg-bad)]">{nutrition.error}</p>}
        {nu && (
          <>
            <Fold label="最近每天" open>
              <Table head={["日期", "训练", "摄入(kcal)", "完整", "蛋白 / 碳水 / 脂肪 (g)", "目标热量", "体重(kg)", "睡眠(h)", "步数"]} rows={nu.days.map((r: Row) => [
                r.date, r.is_training_day ? (r.workout_focus || "是") : "", r.intake_kcal, r.intake_complete ? "✓" : "",
                [r.p_g, r.c_g, r.f_g].map((v) => v ?? "—").join(" / "), r.target_tdee, r.scale_weight_kg, r.sleep_hours, r.steps,
              ])} />
            </Fold>
            <Fold label="最近的进食记录">
              <Table head={["日期", "餐次", "名称", "克重", "蛋白 / 碳水 / 脂肪 (g)", "来源"]} rows={nu.meals.map((r: Row) => [r.date, r.slot, r.name, r.weight_g, [r.p, r.c, r.f].join(" / "), r.source_kind])} />
            </Fold>
            <Fold label="工具事件（谁通过 MCP 改了什么）">
              <Table head={["时间", "来源", "工具", "摘要"]} rows={nu.journal.map((r: Row) => [when(r.created_at as string), r.source, <span key="t" className="font-mono">{r.tool_name}</span>, r.summary])} />
            </Fold>
          </>
        )}
      </Card>

      <Card title="WorkBench（工作台）" note={wb ? `状态 ${when(wb.generated_at)}` : "工作 agent 的任务看板"}
        right={workbench?.url && <a href={workbench.url} target="_blank" rel="noreferrer" className="underline">打开工作台看板 ↗</a>}>
        {!workbench && <p className="mg-mute text-xs">暂未接入 WorkBench 状态接口。</p>}
        {workbench?.error && <p className="text-xs text-[var(--mg-bad)]">{workbench.error}</p>}
        {wb && (
          <>
            <div className="text-sm">现在：{wb.now || <span className="mg-mute">无焦点</span>}</div>
            <div className="mt-1 flex flex-wrap gap-x-4 text-xs">
              {([["待审批", wb.approvals], ["要我处理", wb.human_actions], ["逾期", wb.overdue], ["结果未知", wb.unknown], ["等待中", wb.waiting], ["收件箱", wb.inbox]] as const).map(([label, n]) => (
                <span key={label} className={n ? (label === "逾期" || label === "结果未知" ? "text-[var(--mg-bad)]" : "") : "mg-mute"}>{label} {n ?? 0}</span>
              ))}
              <span className={wb.host_state ? "text-[var(--mg-warn)]" : "mg-mute"}>工作 bot {wb.host_state === 0 ? "在线" : wb.host_state === 1 ? "迟到" : "离线"}{wb.host_age_seconds != null ? `（${Math.round(wb.host_age_seconds / 60)} 分钟前）` : ""}</span>
            </div>
          </>
        )}
      </Card>

      <MemoryCard loaded={d.services.memory} tools={memoryTools} u={u} agentId={agentId} embed={embed} />

      {otherMcp.map((s) => (
        <Card key={s.name} title={`MCP ${s.name}`}>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
            {s.allowed.map((tool) => <span key={tool}><span className="font-mono">{tool}</span> <span className="mg-mute">{usageText(u.mcp[`${s.name}/${tool}`])}</span></span>)}
          </div>
        </Card>
      ))}
    </>
  );
}

function MemoryList({ view, agentId, embed }: { view: MemoryView; agentId?: string; embed?: boolean }) {
  const [query, setQuery] = useState("");
  const matching = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? view.entries.filter((e) => `${e.text} ${e.note ?? ""}`.toLowerCase().includes(q)) : view.entries;
  }, [view.entries, query]);
  const paged = usePage(matching, 10, query);
  const sessionHref = (sid: string) => {
    const params = new URLSearchParams({ session: sid });
    if (agentId) params.set("agent", agentId);
    if (embed) params.set("embed", "1");
    return withBase(`/chat?${params.toString()}`);
  };
  return (
    <div className="mt-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-xs">{view.scope}</span>
        <span className="mg-mute text-xs">{view.entries.length} 条</span>
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="在记忆里找…"
          className="mg-card ml-auto min-h-9 w-full rounded px-2 text-sm sm:w-56" />
      </div>
      <ul className="mt-2 space-y-2">
        {paged.items.map((e) => (
          <li key={e.id} className="rounded border border-[var(--mg-line)] px-3 py-2">
            <p className="whitespace-pre-wrap break-words text-sm leading-6">{e.text || <span className="mg-mute">（没有正文）</span>}</p>
            {e.note && <p className="mg-mute mt-1 text-xs">备注：{e.note}</p>}
            <div className="mg-mute mt-1 flex flex-wrap gap-x-3 text-xs">
              <span>{when(e.occurred_at)}</span>
              {e.sources.map((s, i) => s.session_id && (
                <a key={i} href={sessionHref(s.session_id)} className="underline" title={s.record_id}>来源会话 {s.session_id.slice(0, 8)}</a>
              ))}
            </div>
          </li>
        ))}
      </ul>
      {matching.length === 0 && <p className="mg-mute mt-2 text-xs">没有找到。</p>}
      <Pager {...paged} />
    </div>
  );
}

function MemoryCard({ loaded, tools, u, agentId, embed }: { loaded: Loaded<MemoryView[]>; tools: string[]; u: Usage; agentId?: string; embed?: boolean }) {
  const views = loaded?.data ?? [];
  const total = views.reduce((n, v) => n + v.entries.length, 0);
  const latest = views.flatMap((v) => v.entries).map((e) => e.occurred_at ?? "").sort().pop();
  return (
    <Card title="MR-Mem（长期记忆）" note={loaded?.data ? `${total} 条 · 最近 ${when(latest)} · 删会话时连带删除见“删除会话”` : "写入和召回"}>
      <ToolUsageLine names={tools} u={u} />
      {!loaded && <p className="mg-mute mt-2 text-xs">暂未接入 MR-Mem 记忆库。</p>}
      {loaded?.error && <p className="mt-2 text-xs text-[var(--mg-bad)]">{loaded.error}</p>}
      {views.map((v) => <MemoryList key={v.scope} view={v} agentId={agentId} embed={embed} />)}
    </Card>
  );
}

function ExtensionsSection({ m }: { m: MountsManifest }) {
  return (
    <Card title="扩展（插件）" note={m.conditional ? `条件工具：${Object.entries(m.conditional).map(([k, v]) => `${k} ${v ? "✓" : "✗"}`).join(" ")}` : undefined}>
      {m.extensionErrors.map((e) => <p key={e.path} className="text-xs text-[var(--mg-bad)]">加载失败：{e.path}：{e.error}</p>)}
      <Table head={["扩展", "注册的工具", "命令"]} rows={m.extensions.map((e) => [
        <span key="p" className="break-all font-mono">{e.path}</span>, <span key="t" className="font-mono">{e.tools.join("、") || "—"}</span>, e.commands.map((c) => `/${c}`).join(" ") || "—",
      ])} />
    </Card>
  );
}

export function MountsPanel({ agentId, agentName, embed = false }: { agentId?: string; agentName?: string; embed?: boolean } = {}) {
  const [data, setData] = useState<KernelData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [section, setSection] = useState<SectionId>("overview");

  const load = () => {
    const q = agentId ? `?agent=${encodeURIComponent(agentId)}` : "";
    return fetch(`/api/manage/mounts${q}`, { cache: "no-store" })
      .then(async (res) => {
        const body = await readJson(res) as KernelData & { error?: string };
        if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
        return body;
      })
      .then(setData)
      .catch((e: Error) => setError(e.message));
  };
  useEffect(() => { void load(); }, [agentId]);

  if (error) return <p className="px-4 py-3 text-sm text-[var(--mg-bad)]">{error}</p>;
  if (!data) return <p className="mg-mute px-4 py-6">加载中…</p>;
  const m = data.manifest;

  return (
    <div className="flex flex-col gap-2 px-4 pb-16 pt-2 text-sm md:flex-row md:gap-3">
      <nav className="no-scrollbar sticky top-[var(--mg-header)] z-[5] -mx-4 flex shrink-0 gap-1 overflow-x-auto bg-[var(--mg-bg)] px-4 py-1 md:top-[calc(var(--mg-header)+0.75rem)] md:mx-0 md:w-36 md:flex-col md:self-start md:px-0">
        {SECTIONS.map(([id, label]) => (
          <button key={id} type="button" onClick={() => setSection(id)}
            className={`min-h-10 whitespace-nowrap rounded px-3 py-1.5 text-left text-sm md:min-h-8 ${section === id ? "bg-[var(--mg-line)] font-medium" : ""}`}>{label}</button>
        ))}
      </nav>
      <main className="min-w-0 flex-1">
        {!m && (
          <div className="mg-card rounded px-3 py-2 text-[var(--mg-warn)]">
            没有运行时清单（{data.manifestError === "missing" ? "网关尚未生成" : data.manifestError}）。
            只显示从会话记录统计的调用和服务数据；挂载情况要等网关写入清单，这里不按配置文件猜。
          </div>
        )}
        {section === "overview" && <Overview d={data} />}
        {section === "prompt" && m && <PromptSection m={m} />}
        {section === "models" && m && <ModelsSection m={m} agentId={agentId} embed={embed} />}
        {section === "tools" && <ToolsSection d={data} />}
        {section === "skills" && <SkillsSection d={data} reload={load} agentId={agentId} agentName={agentName} />}
        {section === "services" && <ServicesSection d={data} agentId={agentId} embed={embed} />}
        {section === "extensions" && m && <ExtensionsSection m={m} />}
      </main>
    </div>
  );
}
