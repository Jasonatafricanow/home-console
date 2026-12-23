import { createHash, createHmac, randomBytes, randomUUID } from "crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "fs";
import { load as parseYaml } from "js-yaml";
import { homedir } from "os";
import { join } from "path";

/**
 * 管理 › 网络 › 配置: edits mihomo's config.yaml. mihomo is the NAS's TUN gateway, so a bad config takes the
 * whole home network down, SSH included. Every write therefore goes through one pipeline:
 *
 *   prepare  local checks (the br-stock bypass, route excludes, controller address and secret, references)
 *            and a diff; the draft is kept server side under an id, the browser only sees it masked.
 *   apply    backup the file → PUT /configs { payload } (mihomo parses the whole config first; a config it
 *            rejects changes nothing) → health check → only then rewrite the file in place.
 *            If mihomo fails after accepting it, the old text is applied again; the file was never touched,
 *            so a container restart also comes back on the old config.
 *
 * mihomo has no validate-only endpoint, so "mihomo accepted the payload" is the validation; the file is
 * written only after it. Imports and restores from a backup are drafts of the same kind.
 */

type Json = Record<string, unknown>;
export type MihomoCall = <T = Json>(path: string, init?: RequestInit) => Promise<T>;

export function configFile(env: NodeJS.ProcessEnv = process.env): string | null {
  return env.PI_WEB_MIHOMO_CONFIG_FILE?.trim() || null;
}

export function backupDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.PI_WEB_MIHOMO_BACKUPS?.trim() || join(homedir(), ".pi-web", "mihomo-backups");
}

/** Interfaces that must stay in tun.exclude-interface: br-stock is the stock containers' direct path. */
export function requiredExcludes(env: NodeJS.ProcessEnv = process.env): string[] {
  return (env.PI_WEB_MIHOMO_REQUIRED_EXCLUDE ?? "br-stock").split(",").map((s) => s.trim()).filter(Boolean);
}

export const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

// ---------------------------------------------------------------------------------------------- masking

const SECRET_KEYS = "secret|uuid|password|passwd|private-key|public-key|short-id|pre-shared-key|psk|token|auth-str|auth|obfs-password";
const BLOCK_RE = new RegExp(`^(\\s*(?:-\\s+)?)(${SECRET_KEYS}|url)(\\s*:[ \\t]+)(.*)$`);
const FLOW_LINE_RE = /^\s*(?:-\s*)?(?:\{|[^:#\n]+:\s*(?:\{|\[[^\]]*\{))/;
const FLOW_RE = new RegExp(`(^|[\\s{,])(${SECRET_KEYS}|url)(\\s*:[ \\t]*)("(?:[^"\\\\]|\\\\.)*"|'(?:[^']|'')*'|[^\\s,{}#][^,{}#]*?)(?=[ \\t]*(?:[,}]|#|$))`, "g");
const PLACEHOLDER_SINGLE_RE = /^<hidden:([0-9a-f]{12})>$/;
const PLACEHOLDER_ANY_RE = /<hidden:[0-9a-f]{12}>/;
const PLACEHOLDER_SPLIT_RE = /(<hidden:[0-9a-f]{12}>)/g;
const KEY = randomBytes(32); // per process: a placeholder says nothing about the value it stands for

function splitFlowComment(line: string): [string, string] {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inDouble) {
      if (ch === "\\") { i += 1; continue; }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      if (ch === "'" && line[i + 1] === "'") { i += 1; continue; }
      if (ch === "'") inSingle = false;
      continue;
    }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
      return [line.slice(0, i), line.slice(i)];
    }
  }
  return [line, ""];
}

function splitBlockValue(rest: string): [string, string] {
  const trimmed = rest.trimStart();
  const quote = trimmed[0];
  if (quote === '"' || quote === "'") {
    for (let i = 1; i < trimmed.length; i++) {
      if (quote === '"' && trimmed[i] === "\\") { i += 1; continue; }
      if (quote === "'" && trimmed[i] === "'" && trimmed[i + 1] === "'") { i += 1; continue; }
      if (trimmed[i] === quote) return [trimmed.slice(0, i + 1), trimmed.slice(i + 1)];
    }
  }
  const comment = /\s+#.*$/.exec(rest);
  return comment ? [rest.slice(0, comment.index), comment[0]] : [rest, ""];
}

const shouldMask = (key: string, value: string, maskBareUrl = false) => {
  const v = value.trim();
  if (!v || /^(true|false|null|~|\||>|[|>][-+]?\d*)$/i.test(v) || v.startsWith("&") || v.startsWith("*")) return false;
  if (key === "url") return maskBareUrl || v.includes("?"); // subscription link (query or provider path token), not health-check URL
  return true;
};

/** YAML text with secret values replaced by placeholders, and the map that puts them back. */
export function maskYaml(text: string): { text: string; secrets: Map<string, string> } {
  const secrets = new Map<string, string>();
  const hide = (value: string) => {
    const id = createHmac("sha256", KEY).update(value).digest("hex").slice(0, 12);
    secrets.set(id, value);
    return `<hidden:${id}>`;
  };
  let inProviderSection = false;
  let healthCheckIndent: number | null = null;
  const lines = text.split("\n").map((line) => {
    if (/^\s*(?:#.*)?$/.test(line)) return line;
    const indent = line.search(/\S/);
    const trimmed = line.slice(indent);
    if (indent === 0 && !trimmed.startsWith("-")) {
      inProviderSection = /^(?:proxy|rule)-providers\s*:/.test(trimmed);
      healthCheckIndent = null;
    } else if (healthCheckIndent !== null && (indent < healthCheckIndent || (indent === healthCheckIndent && !trimmed.startsWith("-")))) {
      healthCheckIndent = null;
    }
    if (inProviderSection && /^health-check\s*:\s*(?:#.*)?$/.test(trimmed)) healthCheckIndent = indent;
    const inProviderUrl = inProviderSection && healthCheckIndent === null;
    if (FLOW_LINE_RE.test(line)) {
      return line.replace(FLOW_RE, (all, lead: string, key: string, sep: string, value: string, offset: number) => {
        const before = line.slice(0, offset);
        const insideInlineHealthCheck = /\bhealth-check\s*:\s*\{[^{}]*$/.test(before);
        return shouldMask(key, value, inProviderUrl && !insideInlineHealthCheck) ? `${lead}${key}${sep}${hide(value)}` : all;
      });
    }
    const m = BLOCK_RE.exec(line);
    if (!m) return line;
    const [val, comment] = splitBlockValue(m[4]);
    if (!shouldMask(m[2], val, inProviderUrl)) return line;
    return `${m[1]}${m[2]}${m[3]}${hide(val)}${comment}`;
  });
  return { text: lines.join("\n"), secrets };
}

/**
 * Puts the saved values back ONLY on non-comment lines at the exact secret-value positions
 * masked by maskYaml. Any placeholder in comments, non-secret keys, or partial values is rejected.
 */
export function unmaskYaml(text: string, secrets: Map<string, string>): string {
  const resolveToken = (rawToken: string, key: string, maskBareUrl: boolean): string | null => {
    const trimmed = rawToken.trim();
    const match = PLACEHOLDER_SINGLE_RE.exec(trimmed);
    if (!match) {
      if (PLACEHOLDER_ANY_RE.test(rawToken)) {
        throw new Error("隐藏值占位符必须独占受保护密钥的值，不能拼接到其他文本中");
      }
      return null;
    }
    const id = match[1];
    const value = secrets.get(id);
    if (value === undefined) throw new Error(`未知的隐藏值 <hidden:${id}>：页面过期了，刷新后再改`);
    if (!shouldMask(key, value, maskBareUrl)) {
      throw new Error("隐藏值占位符不能放到不会被脱敏的字段中");
    }
    const start = rawToken.indexOf(trimmed);
    return rawToken.slice(0, start) + value + rawToken.slice(start + trimmed.length);
  };

  let inProviderSection = false;
  let healthCheckIndent: number | null = null;
  const lines = text.split("\n").map((line) => {
    if (/^\s*(?:#.*)?$/.test(line)) {
      if (PLACEHOLDER_ANY_RE.test(line)) throw new Error("隐藏值占位符不能出现在注释中");
      return line;
    }
    const indent = line.search(/\S/);
    const trimmed = line.slice(indent);
    if (indent === 0 && !trimmed.startsWith("-")) {
      inProviderSection = /^(?:proxy|rule)-providers\s*:/.test(trimmed);
      healthCheckIndent = null;
    } else if (healthCheckIndent !== null && (indent < healthCheckIndent || (indent === healthCheckIndent && !trimmed.startsWith("-")))) {
      healthCheckIndent = null;
    }
    if (inProviderSection && /^health-check\s*:\s*(?:#.*)?$/.test(trimmed)) healthCheckIndent = indent;
    const inProviderUrl = inProviderSection && healthCheckIndent === null;

    if (FLOW_LINE_RE.test(line)) {
      const [codePart, commentPart] = splitFlowComment(line);
      if (PLACEHOLDER_ANY_RE.test(commentPart)) throw new Error("隐藏值占位符不能出现在注释中");
      let lastIdx = 0;
      let rebuilt = "";
      FLOW_RE.lastIndex = 0;
      let fm: RegExpExecArray | null;
      while ((fm = FLOW_RE.exec(codePart)) !== null) {
        const gap = codePart.slice(lastIdx, fm.index);
        if (PLACEHOLDER_ANY_RE.test(gap)) throw new Error("隐藏值占位符不能出现在非密钥字段中");
        const [all, lead, key, sep, value] = fm;
        const before = codePart.slice(0, fm.index);
        const insideInlineHealthCheck = /\bhealth-check\s*:\s*\{[^{}]*$/.test(before);
        const replaced = resolveToken(value, key, inProviderUrl && !insideInlineHealthCheck);
        rebuilt += gap + (replaced !== null ? `${lead}${key}${sep}${replaced}` : all);
        lastIdx = fm.index + all.length;
      }
      const tail = codePart.slice(lastIdx);
      if (PLACEHOLDER_ANY_RE.test(tail)) throw new Error("隐藏值占位符不能出现在非密钥字段中");
      return rebuilt + tail + commentPart;
    }

    const m = BLOCK_RE.exec(line);
    if (!m) {
      if (PLACEHOLDER_ANY_RE.test(line)) throw new Error("隐藏值占位符不能出现在非密钥字段中");
      return line;
    }
    const [val, comment] = splitBlockValue(m[4]);
    if (PLACEHOLDER_ANY_RE.test(comment)) throw new Error("隐藏值占位符不能出现在注释中");
    const replaced = resolveToken(val, m[2], inProviderUrl);
    return replaced !== null ? `${m[1]}${m[2]}${m[3]}${replaced}${comment}` : line;
  });
  return lines.join("\n");
}

// ---------------------------------------------------------------------------------------------- checks

const BUILTIN_TARGETS = new Set(["DIRECT", "REJECT", "REJECT-DROP", "PASS", "COMPATIBLE", "GLOBAL"]);

function parse(text: string): Json {
  const doc = parseYaml(text);
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw new Error("顶层必须是映射（key: value）");
  return doc as Json;
}

const list = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : []);
const obj = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? value as Json : {});

/** A rule's target: the field after the payload, with parenthesised/braced/bracketed payloads (e.g. regex `{1,3}`) kept whole. */
export function ruleTarget(rule: string): string | null {
  const fields: string[] = [];
  let paren = 0;
  let brace = 0;
  let bracket = 0;
  let escape = false;
  let current = "";
  for (const ch of rule) {
    if (escape) { current += ch; escape = false; continue; }
    if (ch === "\\") { current += ch; escape = true; continue; }
    if (ch === "(") paren += 1;
    else if (ch === ")" && paren > 0) paren -= 1;
    else if (ch === "{") brace += 1;
    else if (ch === "}" && brace > 0) brace -= 1;
    else if (ch === "[") bracket += 1;
    else if (ch === "]" && bracket > 0) bracket -= 1;
    if (ch === "," && paren === 0 && brace === 0 && bracket === 0) {
      fields.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  fields.push(current.trim());
  if (fields[0] === "MATCH" || fields[0] === "FINAL") return fields[1] ?? null;
  return fields[2] ?? null;
}

export interface CheckResult { errors: string[]; warnings: string[] }

/** What must not change by accident: the TUN bypass for br-stock, the route excludes that keep LAN / tailscale
 *  / SSH off the tunnel, and the controller this console talks through. */
export function checkConfig(nextText: string, currentText: string | null, env: NodeJS.ProcessEnv = process.env): CheckResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  let next: Json;
  try { next = parse(nextText); } catch (e) { return { errors: [`YAML 解析失败：${e instanceof Error ? e.message : String(e)}`], warnings }; }
  let current: Json | null = null;
  if (currentText !== null) { try { current = parse(currentText); } catch { warnings.push("现有配置本身解析不了，只做了新配置的检查"); } }

  const tun = obj(next.tun);
  const curTun = obj(current?.tun);
  const excludes = new Set(list(tun["exclude-interface"]));
  const mustExclude = new Set([...requiredExcludes(env), ...list(curTun["exclude-interface"])]);
  if (tun.enable) {
    for (const name of mustExclude) {
      if (!excludes.has(name)) {
        errors.push(name === "br-stock"
          ? "tun.exclude-interface 丢了 br-stock：股票容器会被 TUN 接管，行情直连会断"
          : `tun.exclude-interface 丢了 ${name}`);
      }
    }
  }
  const routeExclude = new Set(list(tun["route-exclude-address"]));
  for (const cidr of list(curTun["route-exclude-address"])) {
    if (tun.enable && !routeExclude.has(cidr)) errors.push(`tun.route-exclude-address 丢了 ${cidr}（局域网 / tailscale / SSH 的直连通路）`);
  }
  if (current) {
    if (String(next["external-controller"] ?? "") !== String(current["external-controller"] ?? "")) {
      errors.push("改了 external-controller：应用后管理台就连不上 mihomo 了，这项请在 NAS 上手改");
    }
    if (String(next.secret ?? "") !== String(current.secret ?? "")) {
      errors.push("改了 secret：应用后管理台的控制器密钥会失效，这项请在 NAS 上手改");
    }
    if (Boolean(tun.enable) !== Boolean(curTun.enable)) warnings.push(`TUN 会${tun.enable ? "打开" : "关闭"}：全屋走 NAS 的流量都会变`);
    if (next.mode !== current.mode) warnings.push(`模式从 ${String(current.mode)} 变成 ${String(next.mode)}`);
    if (next["allow-lan"] !== current["allow-lan"]) warnings.push("allow-lan 变了：局域网设备可能连不上代理端口");
    if (obj(next.dns).listen !== obj(current.dns).listen || obj(next.dns).enable !== obj(current.dns).enable) warnings.push("DNS 监听变了：全屋 DNS 可能受影响");
    if (next["interface-name"] !== current["interface-name"]) warnings.push("全局 interface-name 变了");
  }

  const proxies = Array.isArray(next.proxies) ? next.proxies as Json[] : [];
  const groups = Array.isArray(next["proxy-groups"]) ? next["proxy-groups"] as Json[] : [];
  const providers = new Set(Object.keys(obj(next["proxy-providers"])));
  const subRules = new Set(Object.keys(obj(next["sub-rules"])));
  const names = new Set<string>();
  for (const p of [...proxies, ...groups]) {
    const name = String(p?.name ?? "");
    if (!name) { errors.push("有节点或代理组没有 name"); continue; }
    if (names.has(name)) errors.push(`名字重复：${name}`);
    names.add(name);
  }
  for (const g of groups) {
    for (const ref of list(g.proxies)) if (!names.has(ref) && !BUILTIN_TARGETS.has(ref)) errors.push(`代理组「${String(g.name)}」引用了不存在的 ${ref}`);
    for (const ref of list(g.use)) if (!providers.has(ref)) errors.push(`代理组「${String(g.name)}」用了不存在的 provider ${ref}`);
  }
  const rules = list(next.rules);
  for (const rule of rules) {
    const target = ruleTarget(rule);
    if (!target) { errors.push(`规则格式不对：${rule}`); continue; }
    if (!names.has(target) && !BUILTIN_TARGETS.has(target) && !subRules.has(target)) errors.push(`规则指向不存在的 ${target}：${rule}`);
  }
  if (rules.length && !rules.some((r) => /^(MATCH|FINAL),/.test(r.trim()))) warnings.push("规则末尾没有 MATCH 兜底");
  return { errors, warnings };
}

// ---------------------------------------------------------------------------------------------- diff

/** Line diff with three lines of context; files here are a few hundred lines, so plain LCS is fine. */
export function diffLines(before: string, after: string, context = 3): string[] {
  const a = before.split("\n");
  const b = after.split("\n");
  if (a.length * b.length > 4_000_000) return ["（文件太大，不显示差异）"];
  const dp = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) {
    dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  }
  const ops: { op: " " | "-" | "+"; text: string }[] = [];
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { ops.push({ op: " ", text: a[i] }); i++; j++; }
    else if (j < b.length && (i >= a.length || dp[i][j + 1] >= dp[i + 1][j])) { ops.push({ op: "+", text: b[j] }); j++; }
    else { ops.push({ op: "-", text: a[i] }); i++; }
  }
  const keep = ops.map((o, k) => o.op !== " " || ops.slice(Math.max(0, k - context), k + context + 1).some((n) => n.op !== " "));
  const out: string[] = [];
  ops.forEach((o, k) => {
    if (keep[k]) out.push(`${o.op} ${o.text}`);
    else if (keep[k - 1]) out.push("…");
  });
  return out;
}

// ---------------------------------------------------------------------------------------------- backups

export interface BackupRow { name: string; size: number; at: string }
const BACKUP_NAME = /^config-\d{8}-\d{6}(-\d+)?\.yaml$/;
const KEEP_BACKUPS = 30;

export function writeBackup(text: string, env: NodeJS.ProcessEnv = process.env, now = new Date()): string {
  const dir = backupDir(env);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stamp = now.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  let name = `config-${stamp}.yaml`;
  for (let n = 2; existsSync(join(dir, name)); n++) name = `config-${stamp}-${n}.yaml`;
  writeFileSync(join(dir, name), text, { mode: 0o600 });
  const old = listBackups(env).slice(KEEP_BACKUPS);
  for (const row of old) rmSync(join(dir, row.name), { force: true });
  return name;
}

export function listBackups(env: NodeJS.ProcessEnv = process.env): BackupRow[] {
  const dir = backupDir(env);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((name) => BACKUP_NAME.test(name)).map((name) => {
    const stat = statSync(join(dir, name));
    return { name, size: stat.size, at: stat.mtime.toISOString() };
  }).sort((x, y) => y.name.localeCompare(x.name));
}

export function readBackup(name: string, env: NodeJS.ProcessEnv = process.env): string {
  if (!BACKUP_NAME.test(name)) throw new Error("备份名不对");
  return readFileSync(join(backupDir(env), name), "utf8");
}

// ---------------------------------------------------------------------------------------------- drafts

interface Draft { text: string; baseHash: string; warnings: string[]; label: string; at: number }
const DRAFT_TTL = 15 * 60_000;
const store = globalThis as typeof globalThis & { __piWebMihomoDrafts?: Map<string, Draft>; __piWebMihomoLock?: Promise<unknown> };
const drafts = () => (store.__piWebMihomoDrafts ??= new Map());

export function readCurrent(env: NodeJS.ProcessEnv = process.env): string {
  const file = configFile(env);
  if (!file) throw new Error("未配置 mihomo 配置文件路径");
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") throw new Error("mihomo 配置文件未找到");
    if (code === "EACCES") throw new Error("无权读取 mihomo 配置文件");
    throw new Error("读取 mihomo 配置文件失败");
  }
}

export interface Prepared { id: string | null; label: string; errors: string[]; warnings: string[]; diff: string[]; unchanged: boolean }

function collectSecretLiterals(maps: Map<string, string>[]): Array<{ literal: string; placeholder: string }> {
  const seen = new Map<string, string>();
  for (const map of maps) {
    for (const [id, raw] of map) {
      const placeholder = `<hidden:${id}>`;
      const trimmed = raw.trim();
      if (trimmed) seen.set(trimmed, placeholder);
      if (trimmed.length >= 2 && ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))) {
        const inner = trimmed.slice(1, -1);
        if (inner) seen.set(inner, placeholder);
      }
    }
  }
  return [...seen.entries()]
    .map(([literal, placeholder]) => ({ literal, placeholder }))
    .sort((a, b) => b.literal.length - a.literal.length);
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function scrubSecrets(line: string, entries: Array<{ literal: string; placeholder: string }>): string {
  if (!entries.length) return line;
  const parts = line.split(PLACEHOLDER_SPLIT_RE);
  for (let i = 0; i < parts.length; i += 2) {
    let chunk = parts[i];
    if (!chunk) continue;
    for (const { literal, placeholder } of entries) {
      if (!chunk.includes(literal)) continue;
      if (literal.length >= 4) {
        chunk = chunk.split(literal).join(placeholder);
      } else {
        const re = new RegExp(`(^|[\\s:,{\\[("'#])${escapeRegExp(literal)}(?=$|[\\s:,}\\]"'#])`, "g");
        chunk = chunk.replace(re, `$1${placeholder}`);
      }
    }
    parts[i] = chunk;
  }
  return parts.join("");
}

/** Checks a full new config text (secrets already put back) against the file as it is now. */
export function prepareDraft(text: string, label: string, env: NodeJS.ProcessEnv = process.env): Prepared {
  const current = readCurrent(env);
  const { errors, warnings } = checkConfig(text, current, env);
  const currentMasked = maskYaml(current);
  const nextMasked = maskYaml(text);
  const secretEntries = collectSecretLiterals([currentMasked.secrets, nextMasked.secrets]);
  const unchanged = text === current;
  const rawDiff = unchanged ? [] : diffLines(currentMasked.text, nextMasked.text);
  const diff = rawDiff.map((line) => scrubSecrets(line, secretEntries));
  const safeErrors = errors.map((e) => scrubSecrets(e, secretEntries));
  const safeWarnings = warnings.map((w) => scrubSecrets(w, secretEntries));
  const now = Date.now();
  for (const [id, d] of drafts()) if (now - d.at > DRAFT_TTL) drafts().delete(id);
  let id: string | null = null;
  if (!safeErrors.length && !unchanged) {
    id = randomUUID();
    drafts().set(id, { text, baseHash: sha256(current), warnings: safeWarnings, label, at: now });
  }
  return { id, label, errors: safeErrors, warnings: safeWarnings, diff, unchanged };
}

export interface ApplyResult {
  ok: boolean;
  stage?: "rejected" | "unhealthy" | "write-failed" | "request-failed";
  error?: string;
  backup?: string;
  rolledBack?: boolean;
  rollbackError?: string;
}

interface ApplyDeps { call: MihomoCall; env?: NodeJS.ProcessEnv; sleep?: (ms: number) => Promise<void>; healthTries?: number }

const putPayload = (call: MihomoCall, payload: string) =>
  call("/configs", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ payload }), signal: AbortSignal.timeout(30_000) });

/** mihomo answers and still has the bypass interfaces in its running TUN config. */
async function healthy(deps: ApplyDeps): Promise<string | null> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const tries = deps.healthTries ?? 6;
  let last = "mihomo 没有回应";
  for (let n = 0; n < tries; n++) {
    if (n) await sleep(1500);
    try {
      await deps.call("/version", { signal: AbortSignal.timeout(4000) });
      const configs = await deps.call<Json>("/configs", { signal: AbortSignal.timeout(4000) });
      const tun = obj(configs.tun);
      if (tun.enable) {
        const running = new Set(list(tun["exclude-interface"]));
        const missing = requiredExcludes(deps.env).filter((name) => !running.has(name));
        if (missing.length) return `应用后运行中的 TUN 没有排除 ${missing.join("、")}`;
      }
      return null;
    } catch (e) {
      last = e instanceof Error ? e.message : String(e);
    }
  }
  return last;
}

async function rollback(old: string, deps: ApplyDeps): Promise<{ rolledBack: boolean; rollbackError?: string }> {
  try {
    await putPayload(deps.call, old);
    const problem = await healthy(deps);
    return problem ? { rolledBack: false, rollbackError: problem } : { rolledBack: true };
  } catch (e) {
    return { rolledBack: false, rollbackError: e instanceof Error ? e.message : String(e) };
  }
}

async function locked<T>(work: () => Promise<T>): Promise<T> {
  const previous = store.__piWebMihomoLock ?? Promise.resolve();
  const run = previous.then(work, work);
  store.__piWebMihomoLock = run.catch(() => undefined);
  return run;
}

export class DraftError extends Error {
  readonly status: number;
  constructor(message: string, status: number) { super(message); this.status = status; }
}

export function applyDraft(id: string, acknowledge: boolean, deps: ApplyDeps): Promise<ApplyResult> {
  return locked(async () => {
    const env = deps.env ?? process.env;
    const draft = drafts().get(id);
    if (!draft || Date.now() - draft.at > DRAFT_TTL) throw new DraftError("预检结果已过期，请重新预检", 410);
    const file = configFile(env)!;
    const current = readCurrent(env);
    if (sha256(current) !== draft.baseHash) throw new DraftError("配置文件在预检之后被改过了，请重新预检", 409);
    if (draft.warnings.length && !acknowledge) throw new DraftError("这次改动有警告，需要确认后再应用", 400);
    drafts().delete(id);

    try {
      await putPayload(deps.call, draft.text);
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      // mihomo parses the whole payload before applying anything: a 4xx means nothing changed.
      if (/mihomo HTTP 4\d\d/.test(error)) return { ok: false, stage: "rejected", error };
      const backup = writeBackup(current, env);
      return { ok: false, stage: "request-failed", error, backup, ...await rollback(current, deps) };
    }
    const backup = writeBackup(current, env);
    const problem = await healthy(deps);
    if (problem) return { ok: false, stage: "unhealthy", error: problem, backup, ...await rollback(current, deps) };
    try {
      writeFileSync(file, draft.text, "utf8"); // in place: the file is bind-mounted on its own
    } catch (e) {
      return { ok: false, stage: "write-failed", error: e instanceof Error ? e.message : String(e), backup, ...await rollback(current, deps) };
    }
    return { ok: true, backup };
  });
}
