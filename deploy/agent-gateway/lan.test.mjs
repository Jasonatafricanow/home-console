import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createHash } from 'node:crypto';

const OWNER = 'o'.repeat(40);
const OWNER_SHA = createHash('sha256').update(OWNER).digest('hex');
import { createLan } from './lan.mjs';

test('files and a voice note go through the upload; notices land beside the transcript', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lan-'));
  const sessionFile = path.join(dir, 'x.jsonl');
  const listeners = [];
  const active = { incognito: false, manager: { getSessionId: () => 'sid', getSessionFile: () => sessionFile },
    session: { model: { provider: 'p', id: 'm', name: 'M' }, thinkingLevel: 'off', subscribe: (fn) => { listeners.push(fn); return () => {}; } } };
  const answered = [];
  const uploads = [];
  let done;
  const finished = new Promise((resolve) => { done = resolve; });
  const lan = createLan({
    port: 0, host: '127.0.0.1', token: 't'.repeat(32), getActive: () => active, isRunning: () => false,
    enqueue: (_ctx, work) => { Promise.resolve().then(work).then(() => done()); },
    answer: async (ctx, prompt, options, replyVoice, display) => { answered.push({ prompt, options, replyVoice, display }); await ctx.reply('一条提示，不是回答'); },
    upload: async (input) => { uploads.push(input); return { prompt: 'P', options: {}, display: 'D', replyVoice: true }; },
    workspace: dir, ownerSha256: OWNER_SHA,
  });
  lan.server.listen(0, '127.0.0.1');
  await new Promise((r) => lan.server.once('listening', r));
  const { port } = lan.server.address();
  const res = await fetch(`http://127.0.0.1:${port}/chat/send`, {
    method: 'POST', headers: { Authorization: `Bearer ${'t'.repeat(32)}`, 'X-Console-Owner': OWNER, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: '看看', clientId: 'c1', files: [{ name: 'a.txt', mimeType: 'text/plain', data: Buffer.from('hi').toString('base64') }],
      voice: { name: 'v.webm', mimeType: 'audio/webm', data: Buffer.from('ogg').toString('base64'), duration: 3 } }),
  });
  assert.equal(res.status, 202);
  await finished;
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].text, '看看');
  assert.equal(uploads[0].files[0].data.toString(), 'hi');
  assert.equal(uploads[0].voiceNote.duration, 3);
  assert.deepEqual(answered[0], { prompt: 'P', options: {}, replyVoice: true, display: 'D' });
  const kept = fs.readFileSync(path.join(dir, 'x.lan.ndjson'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(kept.length, 1);
  assert.equal(kept[0].type, 'notice');
  assert.equal(kept[0].text, '一条提示，不是回答');
  assert.ok(kept[0].at && kept[0].id === undefined);
  // plain text still goes straight to answer, no upload
  const again = await fetch(`http://127.0.0.1:${port}/chat/send`, {
    method: 'POST', headers: { Authorization: `Bearer ${'t'.repeat(32)}`, 'X-Console-Owner': OWNER }, body: JSON.stringify({ text: '只是文字', clientId: 'c2' }) });
  assert.equal(again.status, 202);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(uploads.length, 1);
  assert.equal(answered[1].prompt, '只是文字');
  lan.server.close();
});

test('the LAN token alone cannot approve: every POST needs the owner token', async () => {
  const decided = [];
  const vaultGate = { decideById: async (id, opts) => { decided.push({ id, ...opts }); return { ok: true }; } };
  const make = (ownerSha256) => createLan({ port: 0, host: '127.0.0.1', token: 't'.repeat(32), getActive: () => null, isRunning: () => false,
    enqueue: () => {}, answer: async () => {}, workspace: os.tmpdir(), vaultGate, ownerSha256 });
  for (const [sha, header, status] of [[OWNER_SHA, undefined, 403], [OWNER_SHA, 'x'.repeat(40), 403], [undefined, OWNER, 403], [OWNER_SHA, OWNER, 200]]) {
    const lan = make(sha);
    lan.server.listen(0, '127.0.0.1');
    await new Promise((r) => lan.server.once('listening', r));
    const headers = { Authorization: `Bearer ${'t'.repeat(32)}` };
    if (header) headers['X-Console-Owner'] = header;
    const res = await fetch(`http://127.0.0.1:${lan.server.address().port}/cards/action`, {
      method: 'POST', headers, body: JSON.stringify({ cardId: 'approval:abc', action: 'approve' }) });
    assert.equal(res.status, status);
    lan.server.close();
  }
  assert.equal(decided.length, 1);
});

test('HC-A4 & HC-B1: lan forwards StateBar bearer token, exposes /errand/{tenants,model}, and resolves wb_confirm: cards', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lan-hc-'));
  const sessionFile = path.join(dir, 'sess.jsonl');
  const active = {
    incognito: false,
    manager: { getSessionId: () => 'sid-1', getSessionFile: () => sessionFile },
    session: { model: { provider: 'p', id: 'm', name: 'M' }, thinkingLevel: 'low', subscribe: () => () => {} },
  };

  const statebarCalls = [];
  const statebarServer = (await import('node:http')).default.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    statebarCalls.push({
      url: req.url,
      auth: req.headers.authorization,
      body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'),
    });
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ changed: true, wake_date: '2026-12-29', daily_minutes: 420 }));
  });
  await new Promise((r) => statebarServer.listen(0, '127.0.0.1', r));
  const sbPort = statebarServer.address().port;

  const wbDecisions = [];
  const lan = createLan({
    port: 0,
    host: '127.0.0.1',
    token: 't'.repeat(32),
    ownerSha256: OWNER_SHA,
    getActive: () => active,
    isRunning: () => false,
    enqueue: () => {},
    answer: async () => {},
    workspace: dir,
    statebarUrl: `http://127.0.0.1:${sbPort}/`,
    statebarToken: 'sb-secret-token',
    errandTenants: async () => ({
      ok: true,
      errandModel: 'openai/gpt-5',
      desktop: { personal: { configured: true, ready: true, viewer: '/app/desktop/vnc.html' } },
      browser: { personal: { initialized: true, ready: true } },
      activeScopes: {},
    }),
    errandModel: async () => ({
      current: 'openai/gpt-5',
      label: 'GPT-5',
      thinkingLevel: 'medium',
      available: true,
    }),
    workbenchConfirm: async (payload) => {
      wbDecisions.push(payload);
      return { ok: true, resultText: '任务已派发至 WorkBench' };
    },
  });

  lan.server.listen(0, '127.0.0.1');
  await new Promise((r) => lan.server.once('listening', r));
  const base = `http://127.0.0.1:${lan.server.address().port}`;
  const authHeaders = {
    Authorization: `Bearer ${'t'.repeat(32)}`,
    'X-Console-Owner': OWNER,
    'Content-Type': 'application/json',
  };

  try {
    // 1. StateBar supersede/restore forwards AGENT_STATEBAR_TOKEN
    const supRes = await fetch(`${base}/statebar/v1/sleep/supersede`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ subject_id: 'primary-user', episode_id: 'ep-1', reason: '误记' }),
    });
    assert.equal(supRes.status, 200);
    assert.equal(statebarCalls.length, 1);
    assert.equal(statebarCalls[0].url, '/v1/sleep/supersede');
    assert.equal(statebarCalls[0].auth, 'Bearer sb-secret-token');

    // 2. GET /errand/tenants and GET /errand/model return 200 structured payloads
    const tenantsRes = await fetch(`${base}/errand/tenants`, { headers: { Authorization: authHeaders.Authorization } });
    assert.equal(tenantsRes.status, 200);
    const tenantsBody = await tenantsRes.json();
    assert.equal(tenantsBody.ok, true);
    assert.equal(tenantsBody.desktop.personal.ready, true);

    const modelRes = await fetch(`${base}/errand/model`, { headers: { Authorization: authHeaders.Authorization } });
    assert.equal(modelRes.status, 200);
    const modelBody = await modelRes.json();
    assert.equal(modelBody.current, 'openai/gpt-5');
    assert.equal(modelBody.available, true);

    // 3. POST /cards/action handles wb_confirm: confirm & duplicate guard
    lan.emitCard({
      cardId: 'wb_confirm:c-101',
      type: 'workbench_confirm',
      status: 'pending',
      action: 'dispatch',
      actionLabel: '派单',
      summary: '创建巡检任务',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });

    const confirmRes = await fetch(`${base}/cards/action`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ cardId: 'wb_confirm:c-101', action: 'confirm' }),
    });
    assert.equal(confirmRes.status, 200);
    const confirmBody = await confirmRes.json();
    assert.equal(confirmBody.ok, true);
    assert.equal(confirmBody.status, 'confirmed');
    assert.equal(confirmBody.card.resultText, '任务已派发至 WorkBench');
    assert.equal(wbDecisions.length, 1);
    assert.equal(wbDecisions[0].confirmId, 'c-101');

    // Second click on already-confirmed card returns 409
    const dupRes = await fetch(`${base}/cards/action`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ cardId: 'wb_confirm:c-101', action: 'confirm' }),
    });
    assert.equal(dupRes.status, 409);
  } finally {
    lan.stop();
    statebarServer.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
