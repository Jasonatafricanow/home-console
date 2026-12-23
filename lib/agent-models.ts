import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { homedir } from "os";
import { join } from "path";

/**
 * Primary agent's models.json (the gateway's agent dir), edited from 管理 › 模型. It is mounted into the console as a
 * single file, so a save rewrites it in place (a rename cannot replace a bind-mounted file); the gateway
 * reloads it when it changes. A literal API key never goes back to the browser: it is shown masked, and a
 * masked value coming back means "keep what is saved".
 */

export const MASK = "••••";
const APIS = new Set(["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"]);
const ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

export function modelsFile(env: NodeJS.ProcessEnv = process.env): string | null {
  return env.PRIMARY_AGENT_MODELS_FILE?.trim() || null;
}

function backupDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.PRIMARY_AGENT_MODELS_BACKUPS?.trim() || join(homedir(), ".pi-web", "models-backups");
}

export function readModels(file: string): Json {
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") throw new Error("models.json 文件未找到");
    if (code === "EACCES") throw new Error("无权读取 models.json");
    throw new Error("读取 models.json 失败");
  }
  const data = JSON.parse(raw) as unknown;
  if (!isRecord(data)) throw new Error("models.json 不是对象");
  return data;
}

/** An env reference (`$NAME`) is not a secret and is shown as is. */
function maskKey(value: unknown): unknown {
  if (typeof value !== "string" || !value || value.startsWith("$") || value.startsWith("!")) return value;
  return MASK + value.slice(-4);
}

const ENV_REF_RE = /^\$([A-Z][A-Z0-9_]{1,63})$/;
const SAFE_ENV_NAME_RE = /^(?:[A-Z][A-Z0-9_]*_API_KEY(?:_[A-Z0-9_]+)?|GEMINI_KEY_[A-Z0-9_]+)$/;
const BLOCKED_ENV_PREFIXES = ["PI_WEB_", "PRIMARY_AGENT_", "AGENT_LAN_", "AGENT_STATUS_", "TELEGRAM_", "MIHOMO_", "AWS_"];

/** Only allow `$ENV` references pointing to model API key variables (never `!cmd` or host secrets). */
export function isAllowedEnvKeyRef(value: string, extraAllowed?: ReadonlySet<string>): boolean {
  const match = ENV_REF_RE.exec(value);
  if (!match) return false;
  const name = match[1];
  if (BLOCKED_ENV_PREFIXES.some((prefix) => name.startsWith(prefix))) return false;
  if (extraAllowed?.has(name)) return true;
  return SAFE_ENV_NAME_RE.test(name);
}

export function maskModels(data: Json): Json {
  const copy = structuredClone(data);
  if (!isRecord(copy.providers)) return copy;
  for (const provider of Object.values(copy.providers)) {
    if (isRecord(provider) && "apiKey" in provider) provider.apiKey = maskKey(provider.apiKey);
  }
  return copy;
}

/** Put the saved key back wherever the draft still holds its mask and baseUrl is unchanged. */
export function unmaskModels(draft: Json, saved: Json): Json {
  const copy = structuredClone(draft);
  if (!isRecord(copy.providers)) return copy;
  const savedProviders = isRecord(saved.providers) ? saved.providers : {};
  for (const [id, provider] of Object.entries(copy.providers)) {
    if (!isRecord(provider) || typeof provider.apiKey !== "string" || !provider.apiKey.startsWith(MASK)) continue;
    const before = savedProviders[id];
    if (isRecord(before) && typeof before.apiKey === "string") {
      if (typeof provider.baseUrl !== "string" || typeof before.baseUrl !== "string" || provider.baseUrl !== before.baseUrl) {
        throw new Error(`${id}：修改 Base URL 后不能沿用已保存的 API Key，请重新填写`);
      }
      provider.apiKey = before.apiKey;
    } else {
      delete provider.apiKey;
    }
  }
  return copy;
}

/**
 * pi drops the whole file on a schema error, which would take every configured model away from the chat,
 * so only entries pi accepts get written.
 */
export function checkModels(data: Json, allowedEnvNames?: ReadonlySet<string>): void {
  if (!isRecord(data.providers)) throw new Error("缺少 providers");
  for (const [id, provider] of Object.entries(data.providers)) {
    if (!ID.test(id) || id.includes("/")) throw new Error(`供应商 ID 不合法：${id}`);
    if (!isRecord(provider)) throw new Error(`供应商 ${id} 不是对象`);
    if (typeof provider.baseUrl !== "string" || !/^https?:\/\/\S+$/.test(provider.baseUrl)) throw new Error(`${id}：Base URL 要以 http(s):// 开头`);
    if (provider.api !== undefined && (typeof provider.api !== "string" || !APIS.has(provider.api))) throw new Error(`${id}：API 类型不支持`);
    if (provider.apiKey !== undefined) {
      if (typeof provider.apiKey !== "string") throw new Error(`${id}：API Key 必须是文本`);
      const trimmedKey = provider.apiKey.trimStart();
      if (trimmedKey.startsWith("!")) throw new Error(`${id}：不允许使用 ! 命令形式的 API Key`);
      if (trimmedKey.startsWith("$") && !isAllowedEnvKeyRef(provider.apiKey.trim(), allowedEnvNames)) {
        throw new Error(`${id}：不允许引用未授权的环境变量 ${provider.apiKey.trim()}`);
      }
    }
    if (!Array.isArray(provider.models)) throw new Error(`${id}：models 必须是列表`);
    const seen = new Set<string>();
    for (const model of provider.models) {
      if (!isRecord(model) || typeof model.id !== "string" || !model.id.trim()) throw new Error(`${id}：有模型缺 ID`);
      if (seen.has(model.id)) throw new Error(`${id}：模型 ${model.id} 重复`);
      seen.add(model.id);
      for (const key of ["contextWindow", "maxTokens"] as const) {
        const value = model[key];
        if (value !== undefined && (typeof value !== "number" || !Number.isInteger(value) || value <= 0)) {
          throw new Error(`${id}/${model.id}：${key} 要是正整数`);
        }
      }
      if (model.input !== undefined && (!Array.isArray(model.input) || model.input.some((x) => x !== "text" && x !== "image"))) {
        throw new Error(`${id}/${model.id}：输入类型只能是 text / image`);
      }
      if (isRecord(model.cost)) {
        for (const [key, value] of Object.entries(model.cost)) {
          if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new Error(`${id}/${model.id}：价格 ${key} 不合法`);
        }
      }
    }
  }
}

/** Keeps the last 30 versions before each save, outside the mounted file. */
export function writeModels(file: string, data: Json, now = new Date()): string {
  const dir = backupDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  const backup = join(dir, `models-${stamp}.json`);
  if (existsSync(file)) writeFileSync(backup, readFileSync(file), { mode: 0o600 });
  const old = readdirSync(dir).filter((name) => /^models-.*\.json$/.test(name)).sort();
  for (const name of old.slice(0, Math.max(0, old.length - 30))) rmSync(join(dir, name), { force: true });
  writeFileSync(file, JSON.stringify(data, null, 2) + "\n", { encoding: "utf8" });
  return backup;
}
