import sys

path = sys.argv[1]
src = open(path, encoding='utf-8').read()


def replace_once(old, new):
    global src
    count = src.count(old)
    if count != 1:
        raise SystemExit(f'anchor found {count} times: {old[:80]!r}')
    src = src.replace(old, new)


replace_once(
    "import { createWorkbench } from './workbench.mjs';\n",
    "import { createWorkbench } from './workbench.mjs';\nimport { createLan } from './lan.mjs';\n",
)

replace_once(
    "const maxMediaBytes = 20 * 1024 * 1024; // Telegram Bot API download limit\n",
    r"""// models.json is edited from pi-web (管理 › 模型), in place. The configured providers are reloaded without a
// restart: an unreadable file keeps the previous catalog; subscription and Gemini entries are left alone.
const modelsPath = '/data/agent/home/.pi/agent/models.json';
let configuredIds = new Set(Object.keys(modelConfig.providers || {}));
let currentModelConfig = modelConfig;
let modelsReload = { at: new Date().toISOString(), error: null, missing: [] };
async function reloadModels() {
  const at = new Date().toISOString();
  let fresh;
  try { fresh = JSON.parse(fs.readFileSync(modelsPath, 'utf8')); }
  catch (error) {
    modelsReload = { ...modelsReload, at, error: 'models.json 读取失败，沿用上一版：' + error.message };
    return modelsReload;
  }
  await runtime.refresh({ allowNetwork: false });
  const added = [];
  const missing = [];
  for (const [providerId, provider] of Object.entries(fresh.providers || {})) {
    for (const definition of provider.models || []) {
      const model = runtime.getModel(providerId, definition.id);
      if (!model) { missing.push(providerId + '/' + definition.id); continue; }
      if (added.some(item => item.provider === providerId && item.model.id === model.id)) continue;
      const key = providerId + '/' + definition.id;
      added.push({ alias: preferredAliases[key] || definition.id, provider: providerId, model });
    }
  }
  const kept = modelCatalog.filter(item => !configuredIds.has(item.provider));
  modelCatalog.splice(0, modelCatalog.length, ...added, ...kept);
  models.clear();
  for (const entry of modelCatalog) {
    addModelLookup(entry.alias, entry);
    addModelLookup(entry.model.id, entry);
    addModelLookup(entry.provider + '/' + entry.model.id, entry);
    addModelLookup(entry.provider + ':' + entry.model.id, entry);
  }
  configuredIds = new Set(Object.keys(fresh.providers || {}));
  currentModelConfig = fresh;
  refreshPrices();
  modelsReload = { at, error: runtime.getError() || null, missing, count: added.length };
  refreshMounts();
  console.info(`models.json reloaded: ${added.length} configured models` + (missing.length ? `, not loaded: ${missing.join(', ')}` : ''));
  return modelsReload;
}
function modelState() {
  const current = active?.session.model;
  return {
    reload: modelsReload,
    current: current ? { provider: current.provider, id: current.id } : null,
    defaultModel: { provider: defaultModel.provider, id: defaultModel.id },
    taskModel: process.env.AGENT_TASK_MODEL || 'qwen',
    thinkingLevel: active?.session.thinkingLevel,
    thinkingLevels: THINKING_LEVEL_LABELS,
    providers: [...new Set(modelCatalog.map(item => item.provider))].map(id => ({
      id, title: providerTitle(id), configured: configuredIds.has(id), auth: runtime.hasConfiguredAuth(id),
      subscription: subscriptionProviders.has(id),
      models: modelCatalog.filter(item => item.provider === id).map(item => ({ alias: item.alias, id: item.model.id, name: item.model.name,
        reasoning: Boolean(item.model.reasoning), input: item.model.input, contextWindow: item.model.contextWindow })),
    })),
  };
}
async function testModel(provider, id) {
  const model = runtime.getModel(provider, id) || modelCatalog.find(item => item.provider === provider && item.model.id === id)?.model;
  if (!model) return { ok: false, error: '运行时里没有这个模型（保存后会自动载入；仍没有就检查 Base URL / API 类型）' };
  const started = Date.now();
  const timeout = AbortSignal.timeout(45000);
  try {
    const message = await runtime.completeSimple(model, { messages: [{ role: 'user', content: '只回复一个字：好', timestamp: Date.now() }] }, { signal: timeout });
    const text = (message.content || []).filter(part => part.type === 'text').map(part => part.text).join('').trim();
    if (message.stopReason === 'error' || message.errorMessage) return { ok: false, ms: Date.now() - started, error: String(message.errorMessage || 'error').slice(0, 400) };
    return { ok: true, ms: Date.now() - started, text: text.slice(0, 200), usage: message.usage };
  } catch (error) {
    return { ok: false, ms: Date.now() - started, error: String(error?.message || error).slice(0, 400) };
  }
}
function _isNonPublicDiscoverIp(rawIp) {
  const net = require('node:net');
  let ip = String(rawIp || '').trim().toLowerCase();
  if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1);
  const zone = ip.indexOf('%');
  if (zone >= 0) ip = ip.slice(0, zone);
  const fam = net.isIP(ip);
  const checkV4 = (v4) => {
    const p = v4.split('.').map(x => (/^\d+$/.test(x) ? Number(x) : -1));
    if (p.length !== 4 || p.some(n => n < 0 || n > 255)) return true;
    const [a, b, c] = p;
    return a === 0 || a === 10 || (a === 100 && b >= 64 && b <= 127) || a === 127
      || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 0 && c === 0) || (a === 192 && b === 168)
      || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  };
  if (fam === 4) return checkV4(ip);
  if (fam !== 6) return true;
  let norm = ip;
  const lc = norm.lastIndexOf(':');
  if (lc >= 0 && norm.slice(lc + 1).includes('.')) {
    const o = norm.slice(lc + 1).split('.').map(x => (/^\d+$/.test(x) ? Number(x) : -1));
    if (o.length !== 4 || o.some(n => n < 0 || n > 255)) return true;
    norm = norm.slice(0, lc + 1) + ((o[0] << 8) | o[1]).toString(16) + ':' + ((o[2] << 8) | o[3]).toString(16);
  }
  const halves = norm.split('::');
  if (halves.length > 2) return true;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const miss = halves.length === 2 ? 8 - (left.length + right.length) : 0;
  if (miss < 0 || (halves.length === 1 && left.length !== 8)) return true;
  const segs = [...left, ...Array(miss).fill('0'), ...right].map(s => (/^[0-9a-f]{1,4}$/.test(s) ? parseInt(s, 16) : -1));
  if (segs.length !== 8 || segs.some(n => n < 0)) return true;
  const v4From = (hi, lo) => `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
  if (segs.slice(0, 6).every(x => x === 0)) return true;
  if (segs.slice(0, 5).every(x => x === 0) && segs[5] === 0xffff) return checkV4(v4From(segs[6], segs[7]));
  if (segs[0] === 0x0064 && segs[1] === 0xff9b) {
    if (segs[2] === 1) return true;
    if (segs.slice(2, 6).every(x => x === 0)) return checkV4(v4From(segs[6], segs[7]));
  }
  if (segs[0] === 0x2002) return checkV4(v4From(segs[1], segs[2]));
  if ((segs[0] === 0x2001 && segs[1] === 0) || (segs[0] === 0x0100 && segs[1] === 0 && segs[2] === 0 && segs[3] === 0)) return true;
  return (segs[0] & 0xfe00) === 0xfc00 || (segs[0] & 0xffc0) === 0xfe80 || (segs[0] & 0xffc0) === 0xfec0 || (segs[0] & 0xff00) === 0xff00;
}
async function _assertSafeDiscoverUrl(base) {
  const parsed = new URL(base);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw Error('只支持 http / https Base URL');
  if (parsed.username || parsed.password) throw Error('Base URL 不能包含内嵌凭据');
  let host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw Error('禁止访问本地或内网地址');
  }
  const net = require('node:net');
  if (net.isIP(host)) {
    if (_isNonPublicDiscoverIp(host)) throw Error('禁止访问内网、回环或保留 IP 地址');
    return parsed;
  }
  const dns = require('node:dns/promises');
  const records = await dns.lookup(host, { all: true, verbatim: true });
  if (!Array.isArray(records) || !records.length) throw Error('域名解析失败');
  for (const rec of records) {
    if (!rec?.address || _isNonPublicDiscoverIp(rec.address)) throw Error('禁止访问解析到内网、回环或保留地址的目标');
  }
  return parsed;
}
async function discoverModels({ provider, baseUrl, apiKey, api }) {
  const saved = currentModelConfig.providers?.[provider] || {};
  const base = String(baseUrl || saved.baseUrl || '').replace(/\/+$/, '');
  if (!/^https?:\/\//.test(base)) return { ok: false, error: '需要 Base URL' };
  let parsedBase;
  try { parsedBase = await _assertSafeDiscoverUrl(base); }
  catch (error) { return { ok: false, error: String(error?.message || error).slice(0, 200) }; }
  let sameSavedOrigin = false;
  if (typeof saved.baseUrl === 'string' && saved.baseUrl) {
    try { sameSavedOrigin = parsedBase.origin === new URL(saved.baseUrl).origin; } catch { sameSavedOrigin = false; }
  }
  const rawKey = typeof apiKey === 'string' ? apiKey : '';
  const trimmedKey = rawKey.trimStart();
  if (trimmedKey.startsWith('!')) return { ok: false, error: '不允许使用命令形式的 API Key' };
  if (trimmedKey.startsWith('$')) {
    if (!sameSavedOrigin || rawKey.trim() !== String(saved.apiKey || '').trim()) {
      return { ok: false, error: '不支持直接解析环境变量，请填写具体 API Key 或使用已保存的同源供应商' };
    }
  }
  if (rawKey.startsWith('••') && !sameSavedOrigin) {
    return { ok: false, error: '修改 Base URL 源站后不能沿用已保存的 API Key，请重新填写' };
  }
  let key = rawKey && !rawKey.startsWith('••') && !trimmedKey.startsWith('$') ? rawKey : '';
  if (!key && sameSavedOrigin) {
    if (provider) key = (await runtime.getAuth(provider).catch(() => undefined))?.apiKey || '';
    if (!key && typeof saved.apiKey === 'string' && !saved.apiKey.trimStart().startsWith('$') && !saved.apiKey.trimStart().startsWith('!')) {
      key = saved.apiKey;
    }
  }
  const anthropic = (api || saved.api) === 'anthropic-messages';
  const headers = anthropic ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' } : key ? { Authorization: 'Bearer ' + key } : {};
  try {
    const res = await require('undici').fetch(base + '/models', { headers, redirect: 'error', signal: AbortSignal.timeout(20000) });
    const body = await res.json().catch(() => null);
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const list = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : Array.isArray(body) ? body : [];
    const ids = [...new Set(list.map(item => String(item?.id || item?.name || '').replace(/^models\//, '')).filter(Boolean))].sort();
    return { ok: true, ids };
  } catch (error) {
    return { ok: false, error: String(error?.message || error).slice(0, 300) };
  }
}
const maxMediaBytes = 20 * 1024 * 1024; // Telegram Bot API download limit
""",
)

replace_once(
    "// Not awaited: on a slow proxy this took 2 minutes and delayed polling (11-16 01:57).\n",
    r"""// LAN channel for the pi-web console: same session, same queue as Telegram (lan.mjs).
const lan = createLan({
  port: Number(process.env.AGENT_LAN_PORT || 8892),
  host: process.env.AGENT_LAN_HOST || '0.0.0.0',
  token: process.env.AGENT_LAN_TOKEN,
  getActive: () => active,
  isRunning: () => running,
  enqueue, answer, workspace: cwd, clean: stripMemoryBlocks,
  newSession: async () => {
    await activate(SessionManager.create(cwd), active.session.model.id);
    return sessionNotice(false);
  },
  selectModel: async (provider, id) => {
    const entry = modelCatalog.find(item => item.provider === provider && item.model.id === id);
    if (!entry) throw Error('没有这个已配置模型：' + provider + '/' + id);
    return (await applyCatalogModel(entry)).notice;
  },
  setThinking: async level => {
    if (!Object.hasOwn(THINKING_LEVEL_LABELS, level)) throw Error('未知思考等级：' + level);
    active.session.setThinkingLevel(level);
    refreshMounts();
  },
  stop: async () => {
    if (!running) return false;
    await active.session.abort();
    return true;
  },
  modelState, reloadModels, testModel, discoverModels,
});
lan.start();
{
  let pending;
  fs.watchFile(modelsPath, { interval: 2000 }, (current, previous) => {
    if (current.mtimeMs === previous.mtimeMs && current.size === previous.size) return;
    clearTimeout(pending);
    pending = setTimeout(() => reloadModels().catch(error => console.error('models.json reload failed:', error.message)), 1500);
  });
}
process.once('SIGTERM', () => { lan.stop(); fs.unwatchFile(modelsPath); });
// Not awaited: on a slow proxy this took 2 minutes and delayed polling (11-16 01:57).
""",
)

open(path, 'w', encoding='utf-8', newline='\n').write(src)
print('patched')
