import { dump as dumpYaml, load as parseYaml } from "js-yaml";
import { assertPublicHttpUrl, type LookupFn } from "./url-security.ts";

export const MAX_SUBSCRIPTION_BYTES = 4 * 1024 * 1024;

/**
 * 管理 › 网络 › 导入节点: share links (vless / vmess / trojan / ss / hysteria2), Clash YAML, or a subscription
 * URL fetched once, turned into mihomo proxies and merged into config.yaml: appended to `proxies` and to one
 * select group. The merged text then goes through the same prepare → apply pipeline as a hand edit
 * (lib/mihomo-config.ts), so nothing is written before the preview is confirmed.
 */

type Json = Record<string, unknown>;

export interface ParsedNodes { nodes: Json[]; errors: string[] }

const b64 = (s: string) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/").replace(/\s+/g, ""), "base64").toString("utf8");
const looksBase64 = (s: string) => /^[A-Za-z0-9+/_=\-\s]+$/.test(s) && s.replace(/\s+/g, "").length >= 16;
const dec = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
const host = (h: string) => h.replace(/^\[|\]$/g, "");

function transport(node: Json, q: URLSearchParams) {
  const net = q.get("type") || q.get("net") || "tcp";
  if (net !== "tcp") node.network = net;
  if (net === "ws") node["ws-opts"] = { path: q.get("path") || "/", ...(q.get("host") ? { headers: { Host: q.get("host") } } : {}) };
  if (net === "grpc") node["grpc-opts"] = { "grpc-service-name": q.get("serviceName") || "" };
  if (net === "h2" || net === "http") node["h2-opts"] = { path: q.get("path") || "/", ...(q.get("host") ? { host: [q.get("host")] } : {}) };
}

export function parseLink(link: string): Json {
  const scheme = link.slice(0, link.indexOf("://")).toLowerCase();
  if (scheme === "vmess") {
    const v = JSON.parse(b64(link.slice(8).split("#")[0])) as Record<string, string>;
    const node: Json = { name: v.ps || `${v.add}:${v.port}`, type: "vmess", server: v.add, port: Number(v.port), uuid: v.id,
      alterId: Number(v.aid || 0), cipher: v.scy || "auto", udp: true };
    if (v.tls === "tls") { node.tls = true; if (v.sni) node.servername = v.sni; if (v.fp) node["client-fingerprint"] = v.fp; }
    transport(node, new URLSearchParams({ type: v.net || "tcp", path: v.path || "", host: v.host || "" }));
    return node;
  }
  if (scheme === "ss") {
    const body = link.slice(5);
    const name = dec(body.split("#")[1] ?? "");
    const main = body.split("#")[0].split("?")[0];
    let userinfo: string, hostport: string;
    if (main.includes("@")) {
      [userinfo, hostport] = [main.slice(0, main.lastIndexOf("@")), main.slice(main.lastIndexOf("@") + 1)];
      userinfo = dec(userinfo);
      if (!userinfo.includes(":")) userinfo = b64(userinfo);
    } else {
      const plain = b64(main);
      [userinfo, hostport] = [plain.slice(0, plain.lastIndexOf("@")), plain.slice(plain.lastIndexOf("@") + 1)];
    }
    const colon = userinfo.indexOf(":");
    const portAt = hostport.lastIndexOf(":");
    const server = host(hostport.slice(0, portAt));
    const port = Number(hostport.slice(portAt + 1).replace(/\/$/, ""));
    return { name: name || `${server}:${port}`, type: "ss", server, port, cipher: userinfo.slice(0, colon), password: userinfo.slice(colon + 1), udp: true };
  }
  if (!["vless", "trojan", "hysteria2", "hy2"].includes(scheme)) {
    const safeScheme = /^[a-z][a-z0-9+.-]{0,15}$/i.test(scheme) ? scheme : "?";
    throw new Error(`不认识的链接类型 ${safeScheme}`);
  }
  const url = new URL(link);
  const q = url.searchParams;
  const server = host(url.hostname);
  const port = Number(url.port || 443);
  const name = dec(url.hash.slice(1)) || `${server}:${port}`;
  const secret = dec(url.username);
  const insecure = ["1", "true"].includes(q.get("allowInsecure") ?? q.get("insecure") ?? "");
  if (scheme === "vless") {
    const security = q.get("security") || "none";
    const node: Json = { name, type: "vless", server, port, uuid: secret, udp: true };
    if (security === "tls" || security === "reality") node.tls = true;
    if (q.get("flow")) node.flow = q.get("flow");
    if (q.get("sni")) node.servername = q.get("sni");
    if (q.get("fp")) node["client-fingerprint"] = q.get("fp");
    if (security === "reality") node["reality-opts"] = { "public-key": q.get("pbk") ?? "", ...(q.get("sid") ? { "short-id": q.get("sid") } : {}) };
    if (insecure) node["skip-cert-verify"] = true;
    transport(node, q);
    return node;
  }
  if (scheme === "trojan") {
    const node: Json = { name, type: "trojan", server, port, password: secret, udp: true };
    if (q.get("sni") || q.get("peer")) node.sni = q.get("sni") || q.get("peer");
    if (q.get("fp")) node["client-fingerprint"] = q.get("fp");
    if (insecure) node["skip-cert-verify"] = true;
    transport(node, q);
    return node;
  }
  const node: Json = { name, type: "hysteria2", server, port, password: secret || dec(url.password) };
  if (q.get("sni")) node.sni = q.get("sni");
  if (q.get("obfs")) { node.obfs = q.get("obfs"); node["obfs-password"] = q.get("obfs-password") ?? ""; }
  if (insecure) node["skip-cert-verify"] = true;
  return node;
}

/** Share links one per line (or a base64 blob of them, as subscriptions send), or Clash YAML. */
export function parseNodes(input: string): ParsedNodes {
  let text = input.trim();
  const errors: string[] = [];
  if (!text) return { nodes: [], errors: ["没有内容"] };
  if (!text.includes("://") && looksBase64(text)) {
    const decoded = b64(text);
    if (decoded.includes("://")) text = decoded.trim();
  }
  if (!/^[a-z0-9]+:\/\//im.test(text.split("\n")[0]) || /^(proxies:|- )/m.test(text)) {
    try {
      const doc = parseYaml(text) as unknown;
      const raw = Array.isArray(doc) ? doc : Array.isArray((doc as Json | null)?.proxies) ? (doc as Json).proxies as unknown[]
        : doc && typeof doc === "object" && "type" in (doc as Json) ? [doc] : null;
      if (raw) {
        const nodes = raw.filter((n): n is Json => Boolean(n) && typeof n === "object");
        return { nodes, errors: nodes.length ? [] : ["YAML 里没有节点"] };
      }
    } catch (e) {
      if (!text.includes("://")) {
        const reason = e && typeof e === "object" && "reason" in e && typeof (e as { reason?: unknown }).reason === "string"
          ? (e as { reason: string }).reason
          : "格式不正确";
        return { nodes: [], errors: [`YAML 解析失败：${reason}`] };
      }
    }
  }
  const nodes: Json[] = [];
  let lineNo = 0;
  for (const line of text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
    lineNo += 1;
    if (!line.includes("://")) { errors.push(`第 ${lineNo} 行不是有效的节点链接`); continue; }
    const rawScheme = line.slice(0, line.indexOf("://"));
    const safeLabel = /^[a-z][a-z0-9+.-]{0,15}$/i.test(rawScheme) ? `${rawScheme}://` : `第 ${lineNo} 行`;
    try { nodes.push(parseLink(line)); } catch (e) {
      const msg = e instanceof Error && /^不认识的链接类型/.test(e.message) ? e.message : "链接格式不正确";
      errors.push(`${safeLabel}…：${msg}`);
    }
  }
  return { nodes, errors };
}

async function readResponseWithLimit(res: Response, maxBytes: number): Promise<string> {
  const declared = Number(res.headers?.get?.("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel?.().catch(() => {});
    throw new Error("订阅内容太大");
  }
  if (!res.body || typeof res.body.getReader !== "function") {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) throw new Error("订阅内容太大");
    return buf.toString("utf8");
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error("订阅内容太大");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total).toString("utf8");
}

/** A subscription fetched once; its nodes are imported as a snapshot. */
export async function fetchSubscription(
  url: string,
  fetchImpl: typeof fetch = fetch,
  lookupImpl?: LookupFn,
): Promise<string> {
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new Error("订阅链接不是有效的 URL"); }
  if (!["http:", "https:"].includes(parsed.protocol)) throw new Error("订阅链接只支持 http / https");
  await assertPublicHttpUrl(parsed, lookupImpl);
  const res = await fetchImpl(parsed, {
    headers: { "User-Agent": "clash.meta" },
    signal: AbortSignal.timeout(15_000),
    cache: "no-store",
    redirect: "error",
  });
  if (res.status >= 300 && res.status < 400) throw new Error("订阅链接不支持重定向");
  if (!res.ok) throw new Error(`订阅返回 HTTP ${res.status}`);
  return readResponseWithLimit(res, MAX_SUBSCRIPTION_BYTES);
}

export interface NodeRow { name: string; type: string; server: string; port: number; note?: string }
export interface Merged { text: string; added: NodeRow[]; skipped: NodeRow[]; notes: string[] }

const identity = (n: Json) => [n.type, n.server, n.port, n.uuid ?? n.password ?? ""].map(String).join("|");

/** Appends nodes to `proxies` and to `group`'s list. Same server + credential as an existing node is skipped;
 *  a name taken by another node or group gets a number. If every existing node pins the same
 *  interface-name (the NAS's wired NIC, so node traffic stays off the TUN), new nodes get it too. */
export function mergeNodes(currentText: string, nodes: Json[], group: string): Merged {
  const doc = parseYaml(currentText) as Json;
  if (!doc || typeof doc !== "object") throw new Error("现有配置解析不了");
  const proxies = Array.isArray(doc.proxies) ? doc.proxies as Json[] : [];
  const groups = Array.isArray(doc["proxy-groups"]) ? doc["proxy-groups"] as Json[] : [];
  const target = groups.find((g) => g.name === group);
  if (!target) throw new Error(`没有代理组 ${group}`);
  if (target.type !== "select") throw new Error(`代理组 ${group} 不是 select 组，不能往里加节点`);

  const taken = new Set([...proxies, ...groups].map((p) => String(p.name)));
  const seen = new Set(proxies.map(identity));
  const pinned = new Set(proxies.map((p) => p["interface-name"]));
  const iface = proxies.length && pinned.size === 1 && typeof [...pinned][0] === "string" ? String([...pinned][0]) : null;
  const added: NodeRow[] = [];
  const skipped: NodeRow[] = [];
  const notes: string[] = [];
  for (const raw of nodes) {
    const node: Json = { ...raw };
    const row: NodeRow = { name: String(node.name ?? ""), type: String(node.type ?? ""), server: String(node.server ?? ""), port: Number(node.port) };
    if (!row.name || !row.type || !row.server || !Number.isInteger(row.port) || row.port <= 0) { skipped.push({ ...row, note: "缺 name / type / server / port" }); continue; }
    if (seen.has(identity(node))) { skipped.push({ ...row, note: "已有同一个节点" }); continue; }
    let name = row.name;
    for (let n = 2; taken.has(name); n++) name = `${row.name} ${n}`;
    if (name !== row.name) { node.name = name; row.note = `重名，改叫 ${name}`; row.name = name; }
    if (iface && node["interface-name"] === undefined) node["interface-name"] = iface;
    taken.add(name);
    seen.add(identity(node));
    proxies.push(node);
    target.proxies = [...(Array.isArray(target.proxies) ? target.proxies as string[] : []), name];
    added.push(row);
  }
  if (iface && added.length) notes.push(`新节点沿用 interface-name: ${iface}`);
  if (/^\s*#|\s#\s/m.test(currentText)) notes.push("配置文件里的注释在合并后会丢失");
  doc.proxies = proxies;
  const text = dumpYaml(doc, { lineWidth: -1, noRefs: true, seqNoIndent: true });
  return { text, added, skipped, notes };
}
