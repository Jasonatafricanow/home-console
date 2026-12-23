import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { homedir } from "os";
import { dirname, join } from "path";

/**
 * 管理 › 网络 › 熔断: one click puts the main select group on DIRECT (or another of its members) and keeps
 * what it was on; one more click puts it back. Only the controller's PUT /proxies/{group} is used, the
 * config file is never touched. The previous choice is saved before the switch, so a crash in between
 * never loses it.
 */

type Json = Record<string, unknown>;
export type MihomoCall = <T = Json>(path: string, init?: RequestInit) => Promise<T>;

export interface FuseState { group: string; previous: string; target: string; at: string }

export function fuseStateFile(env: NodeJS.ProcessEnv = process.env): string {
  return env.PI_WEB_MIHOMO_FUSE_STATE?.trim() || join(homedir(), ".pi-web", "mihomo-fuse.json");
}

export function readFuse(env: NodeJS.ProcessEnv = process.env): FuseState | null {
  const file = fuseStateFile(env);
  if (!existsSync(file)) return null;
  try { return JSON.parse(readFileSync(file, "utf8")) as FuseState; } catch { return null; }
}

/** PI_WEB_MIHOMO_FUSE_GROUP, else the select group the MATCH rule sends everything to, else the first one. */
export function defaultFuseGroup(groups: { name: string; type: string }[], rules: { type: string; proxy: string }[], env: NodeJS.ProcessEnv = process.env): string | null {
  const selectors = groups.filter((g) => g.type === "Selector");
  const configured = env.PI_WEB_MIHOMO_FUSE_GROUP?.trim();
  if (configured) return configured;
  const match = rules.find((r) => r.type === "Match" || r.type === "MATCH");
  return selectors.find((g) => g.name === match?.proxy)?.name ?? selectors[0]?.name ?? null;
}

const enc = encodeURIComponent;
const select = (call: MihomoCall, group: string, name: string) =>
  call(`/proxies/${enc(group)}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) });

async function selector(call: MihomoCall, group: string) {
  const g = await call<{ type?: string; now?: string; all?: string[] }>(`/proxies/${enc(group)}`);
  if (g.type !== "Selector") throw new Error(`${group} 不是手选组，不能熔断`);
  return { now: String(g.now ?? ""), all: (g.all ?? []).map(String) };
}

export async function fuse(call: MihomoCall, group: string, target = "DIRECT", env: NodeJS.ProcessEnv = process.env, now = new Date()): Promise<FuseState> {
  if (readFuse(env)) throw new Error("已经在熔断中，先恢复");
  const g = await selector(call, group);
  if (!g.all.includes(target)) throw new Error(`${group} 里没有 ${target}`);
  if (g.now === target) throw new Error(`${group} 现在就是 ${target}`);
  const state: FuseState = { group, previous: g.now, target, at: now.toISOString() };
  const file = fuseStateFile(env);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  try {
    await select(call, group, target);
  } catch (e) {
    rmSync(file, { force: true });
    throw e;
  }
  return state;
}

export async function unfuse(call: MihomoCall, env: NodeJS.ProcessEnv = process.env): Promise<FuseState> {
  const state = readFuse(env);
  if (!state) throw new Error("没有在熔断中");
  const g = await selector(call, state.group);
  if (!g.all.includes(state.previous)) throw new Error(`原来的 ${state.previous} 已不在 ${state.group} 里，请手选`);
  await select(call, state.group, state.previous);
  rmSync(fuseStateFile(env), { force: true });
  return state;
}
