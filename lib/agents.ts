/**
 * The agents this console looks after (e.g. primary agent, assistant agents, work bots).
 *
 * `CONSOLE_AGENTS` is a JSON array of
 *   { id, name, sessionsDir, lanUrl?, lanTokenFile?, lanTokenEnv?, ownerTokenFile?, ownerTokenEnv?, memoryScopes? }
 * Without it there is one agent, built from the default environment variables
 * (PI_CODING_AGENT_DIR, PI_WEB_AGENT_NAME, PRIMARY_AGENT_LAN_URL / _TOKEN, PI_WEB_MRMEM_SCOPES).
 *
 * Only an agent with a LAN channel can be talked to; the others are read-only transcripts.
 */

import { readFileSync } from "fs";
import { homedir } from "os";
import { join } from "path";

export interface Agent {
  id: string;
  name: string;
  sessionsDir: string;
  lanUrl?: string;
  lanToken?: string;
  /** Sent as X-Console-Owner on gateway calls; the gateway keeps only its hash, the agent's container never sees it. */
  ownerToken?: string;
  memoryScopes?: string[];
  modelsFile?: string;
  mountsFile?: string;
  artifactRoots?: string[];
}

interface AgentConfig {
  id?: unknown; name?: unknown; sessionsDir?: unknown; lanUrl?: unknown; lanTokenFile?: unknown; lanTokenEnv?: unknown; ownerTokenFile?: unknown; ownerTokenEnv?: unknown; memoryScopes?: unknown;
  modelsFile?: unknown; mountsFile?: unknown; artifactRoots?: unknown;
}

const ID = /^[a-z0-9][a-z0-9-]{0,31}$/;

function readToken(envName: unknown, file: unknown, env: NodeJS.ProcessEnv): string | undefined {
  if (typeof envName === "string" && env[envName]) return env[envName]!.trim();
  if (typeof file === "string") {
    try { return readFileSync(file, "utf8").trim() || undefined; } catch { return undefined; }
  }
  return undefined;
}

let cached: { key: string; agents: Agent[] } | undefined;

export function agents(env: NodeJS.ProcessEnv = process.env): Agent[] {
  const raw = env.CONSOLE_AGENTS;
  const key = raw?.trim()
    ? `cfg:${raw}`
    : `env:${env.PI_CODING_AGENT_DIR ?? ""}\0${env.PI_WEB_AGENT_NAME ?? ""}\0${env.PRIMARY_AGENT_LAN_URL ?? ""}\0${env.PRIMARY_AGENT_LAN_TOKEN ?? ""}\0${env.PRIMARY_AGENT_OWNER_TOKEN ?? ""}\0${env.PI_WEB_MRMEM_SCOPES ?? ""}`;
  if (cached && cached.key === key && env === process.env) return cached.agents;
  let list: Agent[];
  if (raw?.trim()) {
    const parsed = JSON.parse(raw) as AgentConfig[];
    list = parsed.map((config) => {
      if (typeof config.id !== "string" || !ID.test(config.id)) throw new Error(`CONSOLE_AGENTS: bad id ${String(config.id)}`);
      if (typeof config.sessionsDir !== "string") throw new Error(`CONSOLE_AGENTS: ${config.id} has no sessionsDir`);
      return {
        id: config.id,
        name: typeof config.name === "string" ? config.name : config.id,
        sessionsDir: config.sessionsDir,
        lanUrl: typeof config.lanUrl === "string" ? config.lanUrl.replace(/\/+$/, "") : undefined,
        lanToken: readToken(config.lanTokenEnv, config.lanTokenFile, env),
        ownerToken: readToken(config.ownerTokenEnv, config.ownerTokenFile, env),
        memoryScopes: Array.isArray(config.memoryScopes) ? config.memoryScopes.map(String) : undefined,
        modelsFile: typeof config.modelsFile === "string" && config.modelsFile.trim() ? config.modelsFile.trim() : undefined,
        mountsFile: typeof config.mountsFile === "string" && config.mountsFile.trim() ? config.mountsFile.trim() : undefined,
        artifactRoots: Array.isArray(config.artifactRoots) ? config.artifactRoots.map(String).filter(Boolean) : undefined,
      };
    });
  } else {
    const agentDir = env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
    list = [{
      id: "primary",
      name: env.PI_WEB_AGENT_NAME?.trim() || "Primary Agent",
      sessionsDir: join(agentDir, "sessions"),
      lanUrl: env.PRIMARY_AGENT_LAN_URL?.replace(/\/+$/, ""),
      lanToken: env.PRIMARY_AGENT_LAN_TOKEN?.trim(),
      ownerToken: env.PRIMARY_AGENT_OWNER_TOKEN?.trim() || undefined,
      memoryScopes: env.PI_WEB_MRMEM_SCOPES?.split(",").map((s) => s.trim()).filter(Boolean),
    }];
  }
  if (env === process.env) cached = { key, agents: list };
  return list;
}

export function defaultSessionsDir(env: NodeJS.ProcessEnv = process.env): string {
  return agents(env)[0]?.sessionsDir
    ?? join(env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent"), "sessions");
}

export function agentById(id: string | null | undefined): Agent | undefined {
  const list = agents();
  return id ? list.find((agent) => agent.id === id) : list[0];
}

/** What the browser may know about an agent (no token, no paths). */
export function publicAgent(agent: Agent) {
  return { id: agent.id, name: agent.name, live: Boolean(agent.lanUrl && agent.lanToken) };
}
