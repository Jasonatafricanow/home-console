import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";

export interface LookupAddress {
  address: string;
  family?: number;
}

export type LookupFn = (hostname: string) => Promise<LookupAddress[]>;

const defaultLookup: LookupFn = async (hostname) => {
  const results = await dnsLookup(hostname, { all: true, verbatim: true });
  return Array.isArray(results) ? results : [results];
};

function stripBracketsAndZone(raw: string): string {
  let s = raw.trim();
  if (s.startsWith("[") && s.endsWith("]")) s = s.slice(1, -1);
  const zone = s.indexOf("%");
  if (zone >= 0) s = s.slice(0, zone);
  return s.toLowerCase();
}

function isNonPublicIpv4(ip: string): boolean {
  const parts = ip.split(".");
  if (parts.length !== 4) return true;
  const nums = parts.map((p) => (/^\d+$/.test(p) ? Number(p) : -1));
  if (nums.some((n) => n < 0 || n > 255)) return true;
  const [a, b, c] = nums;
  if (a === 0) return true; // 0.0.0.0/8 unspecified / current network
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT / Tailscale
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF protocol assignments
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast
  return false;
}

function parseIpv6Segments(ip: string): number[] | null {
  let normalized = ip;
  const lastColon = normalized.lastIndexOf(":");
  if (lastColon >= 0 && normalized.slice(lastColon + 1).includes(".")) {
    const v4Part = normalized.slice(lastColon + 1);
    const octets = v4Part.split(".").map((p) => (/^\d+$/.test(p) ? Number(p) : -1));
    if (octets.length !== 4 || octets.some((n) => n < 0 || n > 255)) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = normalized.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0;
  if (missing < 0 || (halves.length === 1 && left.length !== 8)) return null;
  const full = [...left, ...Array<string>(missing).fill("0"), ...right];
  if (full.length !== 8) return null;
  const out: number[] = [];
  for (const seg of full) {
    if (!/^[0-9a-f]{1,4}$/i.test(seg)) return null;
    out.push(parseInt(seg, 16));
  }
  return out;
}

function embeddedIpv4(hi: number, lo: number): string {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

function isNonPublicIpv6(ip: string): boolean {
  const g = parseIpv6Segments(ip);
  if (!g) return true;
  // Unspecified ::/128, loopback ::1/128, deprecated IPv4-compatible ::/96
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) return true;
  // IPv4-mapped ::ffff:0:0/96
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) {
    return isNonPublicIpv4(embeddedIpv4(g[6], g[7]));
  }
  // NAT64 well-known 64:ff9b::/96 and local-use 64:ff9b:1::/48
  if (g[0] === 0x0064 && g[1] === 0xff9b) {
    if (g[2] === 0x0001) return true;
    if (g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) return isNonPublicIpv4(embeddedIpv4(g[6], g[7]));
  }
  // 6to4 2002::/16
  if (g[0] === 0x2002) return isNonPublicIpv4(embeddedIpv4(g[1], g[2]));
  // Teredo 2001:0000::/32 and discard 0100::/64
  if (g[0] === 0x2001 && g[1] === 0) return true;
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true;
  // ULA fc00::/7 (includes Tailscale fd7a::/48)
  if ((g[0] & 0xfe00) === 0xfc00) return true;
  // Link-local fe80::/10 and deprecated site-local fec0::/10
  if ((g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0) return true;
  // Multicast ff00::/8
  if ((g[0] & 0xff00) === 0xff00) return true;
  return false;
}

export function isNonPublicIp(rawIp: string): boolean {
  const ip = stripBracketsAndZone(rawIp);
  const family = isIP(ip);
  if (family === 4) return isNonPublicIpv4(ip);
  if (family === 6) return isNonPublicIpv6(ip);
  return true;
}

/**
 * Validates that a URL uses http/https and resolves exclusively to public IPv4/IPv6 addresses.
 * Rejects loopback, RFC1918, link-local, CGNAT 100.64.0.0/10, metadata 169.254.169.254,
 * IPv6 ULA/link-local/loopback/IPv4-mapped private addresses, and local hostnames.
 */
export async function assertPublicHttpUrl(input: string | URL, lookupFn: LookupFn = defaultLookup): Promise<URL> {
  let parsed: URL;
  try {
    parsed = input instanceof URL ? input : new URL(input);
  } catch {
    throw new Error("无效的 URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("只支持 http / https URL");
  }
  if (parsed.username || parsed.password) {
    throw new Error("URL 不能包含内嵌凭据");
  }
  const host = stripBracketsAndZone(parsed.hostname).replace(/\.$/, "");
  if (!host) throw new Error("URL 缺少主机名");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new Error("禁止访问本地或内网地址");
  }
  if (isIP(host)) {
    if (isNonPublicIp(host)) throw new Error("禁止访问内网、回环或保留 IP 地址");
    return parsed;
  }
  let records: LookupAddress[];
  try {
    records = await lookupFn(host);
  } catch {
    throw new Error("域名解析失败");
  }
  if (!records.length) throw new Error("域名未解析到可用地址");
  for (const record of records) {
    if (!record?.address || isNonPublicIp(record.address)) {
      throw new Error("禁止访问解析到内网、回环或保留地址的目标");
    }
  }
  return parsed;
}
