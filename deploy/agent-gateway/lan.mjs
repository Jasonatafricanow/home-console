// LAN channel: the same agent the Telegram bot talks to, reachable from the console on the local network.
// It shares the gateway's live session and its one reply queue, so a turn sent here and a turn sent from Telegram
// never run at once and both land in the same transcript. Everything the session does (Telegram turns included)
// is mirrored as numbered events; a client that drops reconnects with the last number it saw and gets the rest,
// or a `reset` when the gap is gone from the buffer (then it reloads the history).
// What only this channel sees (notices, progress lines, files a reply sent) is also appended to a file beside the
// session's transcript, `<transcript>.lan.ndjson`, so the console still shows it after a reload.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createHash, timingSafeEqual } from 'node:crypto';
import { redactInbound } from './redact.mjs';

const PRIVATE = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|::1$|::ffff:(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.))/;
const BUFFER = 800;
const MAX_BODY = 30 * 1024 * 1024;
const MAX_IMAGES = 4;
const MAX_FILES = 8;
const KEPT = new Set(['notice', 'progress', 'file', 'card', 'card_update']);
const MAX_CARDS = 200;

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter(part => part?.type === 'text').map(part => part.text).join('\n');
}

function trimEndSlash(url) {
  let s = String(url || '');
  while (s.endsWith('/')) s = s.slice(0, -1);
  return s;
}

export function createLan({ port, host = '0.0.0.0', token, statusToken = process.env.AGENT_STATUS_TOKEN, getActive, isRunning, enqueue, answer, workspace, clean = text => text,
  newSession, selectModel, setThinking, stop, modelState, upload, transcribe, balance = async () => null, editSkills, statebarView,
  statebarUrl = trimEndSlash(process.env.AGENT_STATEBAR_URL || 'http://127.0.0.1:8765'),
  statebarToken = process.env.AGENT_STATEBAR_TOKEN || '',
  reloadModels, testModel, discoverModels, gemini, keys,
  vault, vaultGate, errands, errandTenants, errandModel, watchLink, onErrandStop, onTakeoverAction,
  workbenchConfirm, onWorkbenchConfirm, direct, onHandBack,
  ownerSha256 = process.env.AGENT_LAN_OWNER_SHA256 }) {
  let seq = 0;
  const events = [];
  const clients = new Set();
  const recentSends = new Map(); // clientId -> accepted at, so a retried POST after a dropped answer is not sent twice
  const webTexts = []; // texts the web just queued, to tell its user messages from Telegram's
  const cards = new Map(); // cardId -> { ...card, _sessionId }
  let attached = null;
  let unsubscribe = null;
  let streamText = '';
  let lastAssistant = '';
  let queued = 0;
  let lastErrorAt = null; // when a reply last ended in a model error; for the desktop indicator, never its text

  function emit(event) {
    const item = { id: ++seq, at: new Date().toISOString(), ...event };
    events.push(item);
    if (events.length > BUFFER) events.splice(0, events.length - BUFFER);
    const line = `id: ${item.id}\ndata: ${JSON.stringify(item)}\n\n`;
    for (const res of clients) res.write(line);
    if (KEPT.has(item.type)) keep(item);
    return item;
  }

  function keep(item) {
    try {
      const active = getActive();
      const file = active && !active.incognito ? active.manager.getSessionFile?.() : null;
      if (!file) return;
      const { id: _id, ...rest } = item; // ids restart with the gateway; the time is what places it
      fs.appendFileSync(file.replace(/\.jsonl$/, '') + '.lan.ndjson', JSON.stringify(rest) + '\n');
    } catch (error) { console.error('lan keep:', error.message); }
  }

  function currentSessionId() {
    const active = getActive();
    if (!active || active.incognito) return null;
    return active.manager?.getSessionId?.() || null;
  }

  function emitCard(card) {
    if (!card?.cardId) return null;
    const at = card.createdAt || new Date().toISOString();
    const cleanCard = { ...card, createdAt: at, updatedAt: card.updatedAt || at };
    cards.set(cleanCard.cardId, { card: cleanCard, sessionId: currentSessionId() });
    if (cards.size > MAX_CARDS) cards.delete(cards.keys().next().value);
    emit({ type: 'card', card: cleanCard });
    return cleanCard;
  }

  function updateCard(cardId, patch) {
    if (!cardId) return null;
    const updatedAt = patch?.updatedAt || new Date().toISOString();
    const cleanPatch = { ...patch, updatedAt };
    const existing = cards.get(cardId);
    if (existing) {
      existing.card = { ...existing.card, ...cleanPatch };
    }
    emit({ type: 'card_update', cardId, patch: cleanPatch });
    return existing?.card || null;
  }

  function applyCardOp(ev) {
    if (!ev) return null;
    if (ev.op === 'emit' && ev.card) return emitCard(ev.card);
    if (ev.op === 'update' && ev.cardId) return updateCard(ev.cardId, ev.patch || {});
    return null;
  }

  function listCards() {
    const folded = new Map();
    const sid = currentSessionId();
    try {
      const active = getActive();
      const file = active && !active.incognito ? active.manager?.getSessionFile?.() : null;
      if (file) {
        const sidecar = file.replace(/\.jsonl$/, '') + '.lan.ndjson';
        if (fs.existsSync(sidecar)) {
          for (const line of fs.readFileSync(sidecar, 'utf8').split('\n')) {
            if (!line.trim()) continue;
            let ev;
            try { ev = JSON.parse(line); } catch { continue; }
            if (ev.type === 'card' && ev.card?.cardId) folded.set(ev.card.cardId, ev.card);
            else if (ev.type === 'card_update' && ev.cardId && ev.patch) {
              const cur = folded.get(ev.cardId);
              if (cur) folded.set(ev.cardId, { ...cur, ...ev.patch });
            }
          }
        }
      }
    } catch {}
    for (const [id, entry] of cards) {
      if (sid && entry.sessionId && entry.sessionId !== sid) continue;
      const prev = folded.get(id);
      folded.set(id, prev ? { ...prev, ...entry.card } : entry.card);
    }
    return [...folded.values()];
  }

  function sessionInfo() {
    const active = getActive();
    if (!active) return null;
    const model = active.session.model;
    return {
      id: active.incognito ? null : active.manager.getSessionId(),
      incognito: Boolean(active.incognito),
      model: { provider: model.provider, id: model.id, name: model.name },
      thinkingLevel: active.session.thinkingLevel,
    };
  }

  // Follow whichever session is active: /new, /resume and model switches from Telegram replace it.
  function attach() {
    const active = getActive();
    if (!active || active.session === attached) return;
    unsubscribe?.();
    attached = active.session;
    streamText = '';
    unsubscribe = attached.subscribe(event => {
      try { onEvent(event); } catch (error) { console.error('lan event:', error.message); }
    });
    emit({ type: 'session', session: sessionInfo() });
  }

  function onEvent(event) {
    if (event.type === 'agent_start') emit({ type: 'status', running: true, queued });
    else if (event.type === 'agent_settled' || event.type === 'agent_end') emit({ type: 'status', running: isRunning(), queued });
    else if (event.type === 'message_start' && event.message?.role === 'user') {
      const text = textOf(event.message.content);
      const images = Array.isArray(event.message.content) ? event.message.content.filter(part => part?.type === 'image').length : 0;
      const index = webTexts.indexOf(text);
      const source = index >= 0 ? 'web' : /^\[系统：/.test(text) ? 'system' : 'telegram';
      if (index >= 0) webTexts.splice(index, 1);
      emit({ type: 'user', text, images, source });
    } else if (event.type === 'message_start' && event.message?.role === 'assistant') {
      streamText = '';
    } else if (event.type === 'message_update' && event.message?.role === 'assistant') {
      const delta = event.assistantMessageEvent;
      if (delta?.type === 'text_delta' && delta.delta) {
        streamText += delta.delta;
        emit({ type: 'delta', text: delta.delta });
      }
    } else if (event.type === 'message_end' && event.message?.role === 'assistant') {
      const text = clean(textOf(event.message.content)).trim();
      streamText = '';
      if (text) lastAssistant = text;
      if (event.message.errorMessage) lastErrorAt = Date.now();
      emit({ type: 'assistant', text, error: event.message.errorMessage ? String(event.message.errorMessage).slice(0, 400) : undefined,
        model: event.message.model });
    } else if (event.type === 'tool_execution_start') {
      emit({ type: 'tool', phase: 'start', name: event.toolName, callId: event.toolCallId });
    } else if (event.type === 'tool_execution_end') {
      emit({ type: 'tool', phase: 'end', name: event.toolName, callId: event.toolCallId, error: Boolean(event.isError) });
    } else if (event.type === 'compaction_start') {
      emit({ type: 'notice', text: '正在压缩旧上下文…' });
    }
  }

  function fileEvent(input, kind, other) {
    const data = input?.fileData;
    let file = typeof data === 'string' ? data : null;
    if (!file && Buffer.isBuffer(data)) {
      const dir = path.join(workspace, 'generated', 'web-chat');
      fs.mkdirSync(dir, { recursive: true });
      const ext = kind === 'voice' ? '.ogg' : path.extname(input.filename || '') || '.bin';
      file = path.join(dir, `${Date.now()}-${kind}${ext}`);
      fs.writeFileSync(file, data);
    }
    if (!file) throw Error('unsupported attachment');
    emit({ type: 'file', kind, path: file, name: input.filename || path.basename(file), caption: other?.caption });
    return { message_id: seq };
  }

  // A reply target with the Telegram context's shape: answer() and the progress tool write through it.
  // Formatted model text is skipped: the same text already arrived as the assistant message.
  const webCtx = {
    lan: true,
    reply(text, other) {
      const plain = String(text || '');
      if (other?.parse_mode === 'HTML' || (plain.length > 20 && lastAssistant.includes(plain.trim()))) return Promise.resolve({ message_id: seq });
      return Promise.resolve({ message_id: emit({ type: 'notice', text: plain }).id });
    },
    replyWithChatAction: () => Promise.resolve(true),
    replyWithPhoto: (file, other) => Promise.resolve(fileEvent(file, 'photo', other)),
    replyWithDocument: (file, other) => Promise.resolve(fileEvent(file, 'document', other)),
    replyWithVoice: (file, other) => Promise.resolve(fileEvent(file, 'voice', other)),
    editMessageTextById: (id, text) => Promise.resolve(emit({ type: 'progress', ref: id, text: String(text || '') })),
  };

  function history(limit) {
    const active = getActive();
    if (!active) return [];
    const rows = [];
    for (const entry of active.manager.getBranch()) {
      if (entry.type === 'compaction') { rows.push({ role: 'notice', text: '（更早的内容已压缩）', at: entry.timestamp }); continue; }
      if (entry.type !== 'message') continue;
      const message = entry.message;
      if (message.role === 'user') {
        const images = Array.isArray(message.content) ? message.content.filter(part => part?.type === 'image').length : 0;
        rows.push({ role: 'user', text: textOf(message.content), images, at: entry.timestamp });
      } else if (message.role === 'assistant') {
        const tools = Array.isArray(message.content) ? message.content.filter(part => part?.type === 'toolCall').map(part => part.name) : [];
        const text = clean(textOf(message.content)).trim();
        const last = rows[rows.length - 1];
        if (!text && tools.length && last?.role === 'assistant' && !last.text) { last.tools.push(...tools); continue; }
        rows.push({ role: 'assistant', text, tools, at: entry.timestamp, error: message.errorMessage ? String(message.errorMessage).slice(0, 400) : undefined });
      }
    }
    return rows.slice(-limit);
  }

  function matches(req, secret) {
    if (!secret) return false;
    const header = String(req.headers.authorization || '');
    const given = Buffer.from(header.replace(/^Bearer\s+/i, ''));
    const expected = Buffer.from(secret);
    return given.length === expected.length && timingSafeEqual(given, expected);
  }
  const authorized = req => matches(req, token);
  // Owner actions (every POST: approvals, vault, 直接输入, keys, models, skills, chat) also need the console's owner
  // token in X-Console-Owner. The gateway keeps only its SHA-256, so a reader of this container's files or environment
  // (the model's own bash/read tools) has the LAN token but cannot act as the owner. Not configured: POSTs are refused.
  const ownerHash = /^[0-9a-f]{64}$/i.test(String(ownerSha256 || '').trim()) ? Buffer.from(String(ownerSha256).trim().toLowerCase(), 'hex') : null;
  function isOwner(req) {
    const given = String(req.headers['x-console-owner'] || '');
    if (!ownerHash || given.length < 32) return false;
    return timingSafeEqual(createHash('sha256').update(given).digest(), ownerHash);
  }

  // agent.status.v1: what the desktop indicator shows. Its own token reads only this; no chat text, no session id.
  const ERROR_RECENT_MS = 60 * 60 * 1000;
  function status() {
    const running = isRunning();
    const model = getActive()?.session.model;
    const errorAge = lastErrorAt === null ? null : Math.round((Date.now() - lastErrorAt) / 1000);
    const recentError = errorAge !== null && errorAge * 1000 <= ERROR_RECENT_MS;
    const parts = [running ? '执行中' : '空闲'];
    if (queued) parts.push(`排队${queued}`);
    if (recentError) parts.push(errorAge < 60 ? '刚报错' : `${Math.round(errorAge / 60)}分钟前报错`);
    return { contract: 'agent.status.v1', running, queued, model: model?.name || model?.id || '',
      last_error_age_seconds: errorAge, level: recentError ? 1 : 0, line: parts.join(' · ') };
  }

  async function body(req) {
    const chunks = [];
    let bytes = 0;
    for await (const chunk of req) {
      bytes += chunk.length;
      if (bytes > MAX_BODY) throw Object.assign(Error('请求太大'), { status: 413 });
      chunks.push(chunk);
    }
    return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
  }

  function json(res, status, value) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(value));
  }

  // Runs on the reply queue, like a Telegram command; its result or error goes to the caller and the event stream.
  function queuedWork(work) {
    queued += 1;
    emit({ type: 'status', running: isRunning(), queued });
    return new Promise((resolve, reject) => enqueue(webCtx, async () => {
      queued -= 1;
      try { resolve(await work()); } catch (error) { reject(error); throw error; }
      finally { emit({ type: 'status', running: isRunning(), queued }); }
    }));
  }

  // A file the browser sent: { name, mimeType, data (base64) }.
  function decodeFile(file, fallbackName) {
    if (typeof file?.data !== 'string' || !file.data) return null;
    const mimeType = String(file.mimeType || 'application/octet-stream').slice(0, 100);
    return { name: String(file.name || fallbackName).slice(0, 200), mimeType, data: Buffer.from(file.data, 'base64') };
  }

  async function send(req, res) {
    const input = await body(req);
    const text = String(input.text || '').trim();
    const images = Array.isArray(input.images) ? input.images.slice(0, MAX_IMAGES).filter(image =>
      typeof image?.data === 'string' && /^image\/(png|jpeg|webp|gif)$/.test(image.mimeType || '')) : [];
    const files = (Array.isArray(input.files) ? input.files.slice(0, MAX_FILES) : []).map((f, i) => decodeFile(f, `file-${i + 1}`)).filter(Boolean);
    const voiceNote = input.voice ? decodeFile(input.voice, 'voice.webm') : null;
    if (voiceNote) voiceNote.duration = Math.max(0, Math.min(Number(input.voice.duration) || 0, 600));
    if (!text && !images.length && !files.length && !voiceNote) return json(res, 400, { error: '空消息' });
    if ((files.length || voiceNote) && !upload) return json(res, 400, { error: '网关不收文件和语音' });
    const clientId = String(input.clientId || '');
    if (clientId && recentSends.has(clientId)) return json(res, 200, { ok: true, duplicate: true });
    const wantedSession = typeof input.sessionId === 'string' ? input.sessionId.trim() : '';
    const currentSession = sessionInfo()?.id || '';
    if (wantedSession && currentSession && wantedSession !== currentSession) {
      return json(res, 409, { error: '会话已切换，未重发到新会话', code: 'SESSION_CHANGED' });
    }
    if (clientId) {
      recentSends.set(clientId, Date.now());
      if (recentSends.size > 500) recentSends.delete(recentSends.keys().next().value);
    }
    queued += 1;
    emit({ type: 'status', running: isRunning(), queued });
    enqueue(webCtx, async () => {
      queued -= 1;
      try {
        let prompt = text || '（发来图片）';
        let options = images.length ? { images: images.map(image => ({ type: 'image', data: image.data, mimeType: image.mimeType })) } : {};
        let display = text || '（发来图片）';
        let replyVoice = false;
        // Files and a recorded voice message are saved and described the way Telegram's are (the gateway's upload).
        if (files.length || voiceNote) {
          const all = [...images.map((image, i) => ({ name: `photo-${i + 1}.jpg`, mimeType: image.mimeType, data: Buffer.from(image.data, 'base64') })), ...files];
          try {
            ({ prompt, options, display, replyVoice } = await upload({ text, files: all, voiceNote }));
          } catch (error) {
            emit({ type: 'notice', text: `附件没处理好：${String(error?.message || error).slice(0, 200)}` });
            return;
          }
        }
        webTexts.push(redactInbound(prompt).text); // the session stores the masked text (O52); match against that
        if (webTexts.length > 50) webTexts.shift();
        await answer(webCtx, prompt, options, replyVoice, display);
      } finally { emit({ type: 'status', running: isRunning(), queued }); }
    });
    json(res, 202, { ok: true, queued });
  }

  function stream(req, res, url) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 2000\n\n');
    const since = Number(req.headers['last-event-id'] || url.searchParams.get('since') || 0);
    if (since > 0) {
      const oldest = events[0]?.id ?? seq + 1;
      if (since < oldest - 1 || since > seq) res.write(`data: ${JSON.stringify({ type: 'reset', id: seq })}\n\n`);
      else for (const item of events) if (item.id > since) res.write(`id: ${item.id}\ndata: ${JSON.stringify(item)}\n\n`);
    }
    res.write(`data: ${JSON.stringify({ type: 'hello', id: seq, session: sessionInfo(), running: isRunning(), queued, partial: streamText,
      cards: listCards(), errand: errands?.status?.() || null, desktopViewer: watchLink?.() || '' })}\n\n`);
    clients.add(res);
    // A named event the browser can see (comments are invisible to EventSource): its silence watchdog relies on it.
    const ping = setInterval(() => res.write('event: ping\ndata: {}\n\n'), 15000);
    req.on('close', () => { clearInterval(ping); clients.delete(res); });
  }

  const server = http.createServer(async (req, res) => {
    const remote = req.socket.remoteAddress || '';
    if (!PRIVATE.test(remote)) return json(res, 401, { error: 'unauthorized' });
    const url = new URL(req.url, 'http://lan');
    if (req.method === 'GET' && url.pathname === '/status/v1' && (matches(req, statusToken) || authorized(req))) {
      return json(res, 200, status());
    }
    if (!authorized(req)) return json(res, 401, { error: 'unauthorized' });
    if (req.method !== 'GET' && !isOwner(req)) return json(res, 403, { error: ownerHash ? 'owner token required' : 'owner token not configured' });
    try {
      attach();
      const route = `${req.method} ${url.pathname}`;
      if (route === 'GET /chat/events') return stream(req, res, url);
      if (route === 'GET /chat/history') {
        const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 80, 1), 400);
        return json(res, 200, { id: seq, session: sessionInfo(), running: isRunning(), queued, messages: history(limit),
          cards: listCards(), errand: errands?.status?.() || null, desktopViewer: watchLink?.() || '' });
      }
      if (route === 'POST /chat/send') return await send(req, res);
      if (route === 'POST /chat/stop') return json(res, 200, { stopped: await stop() });
      if (route === 'POST /chat/new') {
        const notice = await queuedWork(() => newSession());
        attach();
        emit({ type: 'notice', text: notice });
        return json(res, 200, { ok: true, session: sessionInfo() });
      }
      if (route === 'POST /chat/model') {
        const input = await body(req);
        const notice = await queuedWork(() => selectModel(String(input.provider || ''), String(input.id || '')));
        emit({ type: 'session', session: sessionInfo() });
        if (notice) emit({ type: 'notice', text: notice });
        return json(res, 200, { ok: true, session: sessionInfo() });
      }
      if (route === 'POST /chat/thinking') {
        const input = await body(req);
        await queuedWork(() => setThinking(String(input.level || '')));
        emit({ type: 'session', session: sessionInfo() });
        return json(res, 200, { ok: true, session: sessionInfo() });
      }
      if (route === 'GET /models/state') return json(res, 200, modelState());
      // 管理 › 用量: the paid provider's balance (DeepSeek), as the model picker shows it.
      // 管理 › 内核 › Skill: move a workflow to another entry, change which skills the model sees (O21),
      // or read / save a skill's SKILL.md (action read | write).
      if (route === 'POST /skills/edit' && editSkills) {
        const input = await body(req);
        // A read changes nothing: it does not wait behind a reply.
        if (input.action === 'read') return json(res, 200, await editSkills(input));
        return json(res, 200, await queuedWork(() => editSkills(input)));
      }
      // 管理 › 审计 (O41): the console (bridge network) cannot reach statebar on host loopback; forward
      // only the two correction calls. statebar checks the body; the LAN token already guards this route.
      // 管理 › 审计: the state block the agent is given now, and what the last turn injected.
      if (route === 'GET /statebar/view' && statebarView) return json(res, 200, await statebarView());
      if (route === 'POST /statebar/v1/sleep/supersede' || route === 'POST /statebar/v1/sleep/restore') {
        const input = await body(req);
        const upstreamHeaders = { 'Content-Type': 'application/json' };
        if (statebarToken) upstreamHeaders.Authorization = `Bearer ${statebarToken}`;
        const r = await fetch(trimEndSlash(statebarUrl) + route.slice('POST /statebar'.length), { method: 'POST',
          headers: upstreamHeaders, body: JSON.stringify(input), signal: AbortSignal.timeout(10000) });
        return json(res, r.status, await r.json().catch(() => ({ error: 'statebar HTTP ' + r.status })));
      }
      if (route === 'GET /errand/tenants') {
        if (typeof errandTenants === 'function') return json(res, 200, await errandTenants());
        if (typeof errands?.tenants === 'function') return json(res, 200, await errands.tenants());
        const viewer = watchLink?.() || '';
        const activeJob = errands?.status?.() || null;
        if (!errands && !viewer) {
          return json(res, 200, { ok: false, desktop: {}, browser: {}, activeScopes: {} });
        }
        return json(res, 200, {
          ok: true,
          errandModel: (typeof errands?.model === 'function' ? (await errands.model())?.current : '') || '',
          desktop: viewer ? { personal: { configured: true, ready: true, viewer } } : {},
          browser: {},
          activeScopes: activeJob ? { personal: activeJob } : {},
        });
      }
      if (route === 'GET /errand/model') {
        if (typeof errandModel === 'function') return json(res, 200, await errandModel());
        if (typeof errands?.model === 'function') return json(res, 200, await errands.model());
        return json(res, 200, {
          current: '',
          label: '',
          thinkingLevel: '',
          available: Boolean(errands),
        });
      }
      if (route === 'GET /usage/balance') return json(res, 200, { text: await balance() });
      if (route === 'POST /chat/transcribe') {
        if (!transcribe) return json(res, 501, { ok: false, error: '当前网关尚未挂载语音转文字服务' });
        const input = await body(req);
        const b64 = String(input.data || '').trim();
        if (!b64) return json(res, 400, { ok: false, error: '缺少音频数据' });
        const buf = Buffer.from(b64, 'base64');
        const out = await transcribe(buf, String(input.mimeType || 'audio/ogg'), Number(input.duration || 0));
        const text = typeof out === 'string' ? out : String(out?.text || '');
        return json(res, 200, { ok: true, text });
      }
      if (route === 'POST /models/reload') return json(res, 200, await reloadModels());
      if (route === 'POST /models/test') {
        const input = await body(req);
        return json(res, 200, await testModel(String(input.provider || ''), String(input.id || '')));
      }
      // 管理 › 模型 › Gemini key (11-22): which key each Gemini model calls with, a check per key, the credit ledger.
      if (route === 'GET /gemini/keys' && gemini) return json(res, 200, gemini.view());
      if (route === 'POST /gemini/keys' && gemini) {
        const input = await body(req);
        const s = value => String(value || '');
        if (input.action === 'select') return json(res, 200, gemini.select(s(input.model), s(input.tier), s(input.account)));
        if (input.action === 'check') return json(res, 200, await gemini.check(s(input.account), s(input.tier), s(input.model)));
        if (input.action === 'say') return json(res, 200, await gemini.say(s(input.model)));
        if (input.action === 'ledger') return json(res, 200, gemini.setLedger(s(input.account), input.fields || {}));
        return json(res, 400, { error: 'unknown action' });
      }
      // 管理 › 模型 › API Key (11-24): values go in, never come out (views carry the last 4 characters).
      if (route === 'GET /keys' && keys) return json(res, 200, keys.view());
      if (route === 'POST /keys' && keys) {
        const input = await body(req);
        if (input.action === 'put') return json(res, 200, await keys.put(input.key || {}));
        if (input.action === 'enable') return json(res, 200, await keys.setEnabled(String(input.name || ''), Boolean(input.enabled)));
        if (input.action === 'remove') return json(res, 200, await keys.remove(String(input.name || '')));
        if (input.action === 'test') return json(res, 200, await keys.test(input.key || {}));
        if (input.action === 'budget') return json(res, 200, keys.setBudget(String(input.name || ''), { limit: input.limit, currency: String(input.currency || '') }));
        if (input.action === 'order') return json(res, 200, keys.setOrder(String(input.provider || ''), Array.isArray(input.names) ? input.names : []));
        if (input.action === 'rate') return json(res, 200, keys.setRate(input.usdCny));
        if (input.action === 'restore') return json(res, 200, keys.restore(String(input.name || '')));
        return json(res, 400, { error: 'unknown action' });
      }
      if (route === 'POST /models/discover') return json(res, 200, await discoverModels(await body(req)));
      // O52 保险柜: metadata and controls only; no route ever returns a stored value.
      if (route === 'GET /vault' && vault) return json(res, 200, { ...vault.status(), items: vault.list() });
      if (route === 'POST /vault' && vault) {
        const input = await body(req);
        if (input.action === 'init') return json(res, 200, await vault.init(input.passphrase));
        if (input.action === 'unlock') return json(res, 200, await vault.unlock(input.passphrase, input.hours));
        if (input.action === 'lock') return json(res, 200, vault.lock());
        if (input.action === 'passphrase') return json(res, 200, await vault.changePassphrase(input.old, input.new));
        if (input.action === 'put') return json(res, 200, vault.put(input.item || {}));
        if (input.action === 'rename') return json(res, 200, vault.rename(String(input.id || ''), input));
        if (input.action === 'remove') return json(res, 200, vault.remove(String(input.id || '')));
        return json(res, 400, { error: 'unknown action' });
      }
      if (route === 'GET /vault/request' && vault) return json(res, 200, vault.pending(url.searchParams.get('id')));
      if (route === 'POST /vault/request' && vault) {
        const input = await body(req);
        if (input.action === 'cancel') return json(res, 200, vault.cancelRequest(input.id));
        const handle = vault.fulfill(input.id, { fields: input.fields, save: Boolean(input.save), label: input.label, owner: input.owner });
        return json(res, 200, { ok: true, kind: handle.kind, label: handle.label, tail: handle.tail, saved: handle.saved });
      }
      // O52R-03: interactive card actions from the web console (LAN token required).
      if (route === 'POST /cards/action') {
        const input = await body(req);
        const cardId = String(input.cardId || '').trim();
        const action = String(input.action || '').trim();
        if (!cardId || !action) return json(res, 400, { ok: false, error: '缺少 cardId 或 action' });
        if (cardId.startsWith('approval:')) {
          if (!vaultGate) return json(res, 503, { ok: false, error: '审批服务未就绪' });
          if (action !== 'approve' && action !== 'deny') return json(res, 400, { ok: false, error: '未知审批动作' });
          const approvalId = cardId.slice('approval:'.length);
          const result = await vaultGate.decideById(approvalId, { decision: action, actor: 'web' });
          return json(res, result.httpStatus || (result.ok ? 200 : 400), result);
        }
        if (cardId.startsWith('errand:')) {
          if (action !== 'stop' && action !== 'cancel') return json(res, 400, { ok: false, error: '未知差事动作' });
          const errandId = cardId.slice('errand:'.length);
          const activeErrand = errands?.status?.();
          if (!activeErrand || (errandId && activeErrand.id !== errandId)) {
            const existing = cards.get(cardId)?.card || listCards().find(c => c.cardId === cardId);
            if (existing && ['running', 'starting', 'waiting', 'question', 'blocked'].includes(existing.status)) {
              updateCard(cardId, { status: 'done', endedAt: new Date().toISOString() });
            }
            return json(res, 409, { ok: false, error: '这个差事已经不在运行了' });
          }
          const stopped = onErrandStop ? await onErrandStop(errandId) : await errands.cancel();
          return json(res, stopped ? 200 : 409, stopped ? { ok: true, status: 'cancelled' } : { ok: false, error: '停止失败' });
        }
        if (cardId.startsWith('secret:')) {
          if (action !== 'cancel') return json(res, 400, { ok: false, error: '请通过安全表单接口提交' });
          if (!vault) return json(res, 503, { ok: false, error: '保险柜未就绪' });
          const reqId = cardId.slice('secret:'.length);
          return json(res, 200, { ok: true, ...vault.cancelRequest(reqId) });
        }
        if (cardId.startsWith('takeover:')) {
          if (action !== 'done' && action !== 'skip') return json(res, 400, { ok: false, error: '未知接管动作' });
          const existing = cards.get(cardId)?.card || listCards().find(c => c.cardId === cardId);
          if (!existing || existing.status !== 'pending') {
            return json(res, 409, { ok: false, error: '这个接管请求已处理或已过期' });
          }
          await onTakeoverAction?.({ cardId, card: existing, action });
          const updated = updateCard(cardId, {
            status: action === 'skip' ? 'skipped' : 'done',
            resolvedBy: 'web',
            resolvedAt: new Date().toISOString(),
          });
          return json(res, 200, { ok: true, card: updated });
        }
        if (cardId.startsWith('wb_confirm:')) {
          if (action !== 'confirm' && action !== 'cancel') {
            return json(res, 400, { ok: false, error: '未知确认动作' });
          }
          const wbHandler = workbenchConfirm || onWorkbenchConfirm;
          if (!wbHandler) {
            return json(res, 503, { ok: false, error: 'WorkBench 确认执行服务未就绪' });
          }
          const existing = cards.get(cardId)?.card || listCards().find(c => c.cardId === cardId);
          if (!existing || existing.status !== 'pending') {
            return json(res, 409, { ok: false, error: '这个确认请求已处理或不存在' });
          }
          if (existing.expiresAt) {
            const expMs = Date.parse(String(existing.expiresAt));
            if (!Number.isNaN(expMs) && expMs <= Date.now()) {
              updateCard(cardId, { status: 'expired', resolvedAt: new Date().toISOString() });
              return json(res, 409, { ok: false, error: '确认卡片已过期' });
            }
          }
          const confirmId = cardId.slice('wb_confirm:'.length);
          const payload = { cardId, confirmId, card: existing, action, actor: 'web' };
          const invoke = typeof wbHandler === 'function'
            ? wbHandler
            : typeof wbHandler.decide === 'function'
              ? wbHandler.decide.bind(wbHandler)
              : null;
          if (!invoke) {
            return json(res, 503, { ok: false, error: 'WorkBench 确认执行服务未就绪' });
          }
          const out = await invoke(payload);
          const nowIso = new Date().toISOString();
          if (out && out.ok === false) {
            const updated = out.terminal === false
              ? existing
              : updateCard(cardId, {
                  status: 'failed',
                  resolvedBy: 'web',
                  resolvedAt: nowIso,
                  resultText: String(out.error || out.resultText || '执行失败'),
                });
            return json(res, out.httpStatus || 502, {
              ok: false,
              error: String(out.error || '执行失败'),
              card: updated,
            });
          }
          const nextStatus = action === 'cancel' ? 'cancelled' : 'confirmed';
          const patch = {
            status: nextStatus,
            resolvedBy: 'web',
            resolvedAt: nowIso,
          };
          if (out && typeof out.resultText === 'string' && out.resultText) {
            patch.resultText = out.resultText;
          }
          const updated = updateCard(cardId, patch);
          return json(res, 200, { ok: true, status: nextStatus, card: updated });
        }
        return json(res, 404, { ok: false, error: '未知卡片类型' });
      }
      // 直接输入: the owner types into the agent's browser page. The text is never logged, echoed or put in the chat.
      if (route === 'GET /browser/direct' && direct) {
        const view = await direct.view();
        return json(res, 200, { ...view, errand: errands?.status?.() || null, desktopViewer: watchLink?.() || '' });
      }
      if (route === 'POST /browser/direct' && direct) {
        const input = await body(req);
        if (input.action === 'type') return json(res, 200, await direct.type({ index: Number(input.index), text: input.text }));
        if (input.action === 'done') {
          const fields = direct.handBack();
          if (fields.length) onHandBack?.(fields);
          return json(res, 200, { ok: true, fields });
        }
        return json(res, 400, { error: 'unknown action' });
      }
      return json(res, 404, { error: 'not found' });
    } catch (error) {
      if (!res.headersSent) json(res, error.status || 500, { error: String(error?.message || error).slice(0, 500) });
      else res.end();
    }
  });

  let follow;
  return {
    webCtx,
    server,
    start() {
      if (!token) { console.error('Agent LAN channel off: AGENT_LAN_TOKEN not set.'); return; }
      server.on('error', error => console.error('Agent LAN channel unavailable:', error.code || error.message));
      server.listen(port, host, () => console.info(`Agent LAN channel on ${host}:${port}`));
      follow = setInterval(attach, 1000);
      attach();
    },
    stop() { clearInterval(follow); unsubscribe?.(); for (const res of clients) res.end(); server.close(); },
    emit,
    emitCard,
    updateCard,
    applyCardOp,
  };
}
