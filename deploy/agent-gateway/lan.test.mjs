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
