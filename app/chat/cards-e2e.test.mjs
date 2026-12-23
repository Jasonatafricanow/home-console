import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import test from "node:test";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";
import { mergeHistoryCards, mergeTurnItemsWithExtras, patchCardExtra, upsertCardExtra } from "../../lib/chat-state.ts";

globalThis.React = React;

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  jsx: true,
  interopDefault: true,
  moduleCache: false,
});

const chatActionRoute = await jiti.import("../api/chat/[action]/route.ts");
const directRoute = await jiti.import("../api/manage/browser/direct/route.ts");
const vaultReqRoute = await jiti.import("../api/manage/vault/request/route.ts");
const { Transcript } = await jiti.import("../../components/chat/Transcript.tsx");

const GATEWAY_TOKEN = "e2e-home-console-lan-token-0123456789";

const upstreamLog = [];
let approvalState = "pending";
const upstream = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString("utf8");
  const body = raw ? JSON.parse(raw) : null;
  upstreamLog.push({ method: req.method, url: req.url, auth: req.headers.authorization, body });
  res.setHeader("Content-Type", "application/json");

  if (req.url === "/cards/action") {
    if (body?.cardId === "approval:ap1" && body?.action === "approve") {
      if (approvalState !== "pending") {
        res.statusCode = 409;
        return res.end(JSON.stringify({ ok: false, error: "已处理" }));
      }
      approvalState = "approved";
      return res.end(JSON.stringify({ ok: true, externalApprovalId: "wb_1", card: { cardId: "approval:ap1", status: "approved", resolvedBy: "web" } }));
    }
    return res.end(JSON.stringify({ ok: true }));
  }
  if (req.url === "/browser/direct") {
    if (req.method === "GET") {
      return res.end(JSON.stringify({
        open: true,
        url: "https://shop.test/pay",
        title: "结账",
        width: 1280,
        height: 900,
        image: "",
        fields: [{ index: 1, kind: "text", label: "验证码", filled: false, focused: true, box: { x: 10, y: 10, w: 200, h: 40 } }],
        typed: [],
        errand: { id: "e1", task: "下单", steps: 4, maxSteps: 20, cost: 0.35, maxUsd: 2.0 },
        desktopViewer: "http://127.0.0.1:6080/vnc.html",
      }));
    }
    if (body?.action === "done") return res.end(JSON.stringify({ ok: true, fields: [1] }));
    return res.end(JSON.stringify({ ok: true }));
  }
  if (req.url?.startsWith("/vault/request")) {
    if (req.method === "GET") return res.end(JSON.stringify({ id: "vr1", kind: "card", label: "招行卡", reason: "下单", host: "shop.test", owner: "self", can_save: true }));
    return res.end(JSON.stringify({ ok: true, kind: "card", label: "招行卡", tail: "4242", saved: true }));
  }
  if (req.url === "/chat/compact") {
    if (body?.sessionId === "stale") {
      res.statusCode = 409;
      return res.end(JSON.stringify({ ok: false, error: "会话已切换", code: "SESSION_CHANGED" }));
    }
    return res.end(JSON.stringify({
      ok: true,
      cancelled: false,
      notice: "会话上下文已压缩。",
      echoedInstructions: body?.instructions ?? "",
    }));
  }
  res.statusCode = 404;
  res.end(JSON.stringify({ error: "not found" }));
});
await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
const upstreamUrl = `http://127.0.0.1:${upstream.address().port}`;

const savedEnv = {
  PRIMARY_AGENT_LAN_URL: process.env.PRIMARY_AGENT_LAN_URL,
  PRIMARY_AGENT_LAN_TOKEN: process.env.PRIMARY_AGENT_LAN_TOKEN,
  CONSOLE_AGENTS: process.env.CONSOLE_AGENTS,
};

process.env.PRIMARY_AGENT_LAN_URL = upstreamUrl;
process.env.PRIMARY_AGENT_LAN_TOKEN = GATEWAY_TOKEN;
process.env.CONSOLE_AGENTS = JSON.stringify([
  { id: "primary", name: "Primary Agent", sessionsDir: os.tmpdir(), lanUrl: upstreamUrl, lanTokenEnv: "PRIMARY_AGENT_LAN_TOKEN" },
]);

test.after(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  upstream.close();
});

test("O52R-E2E: Next API routes proxy card-action, direct browser, and vault request without leaking gateway token", async () => {
  const cardRes = await chatActionRoute.POST(
    new Request("http://localhost/api/chat/card-action?agent=primary", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cardId: "approval:ap1", action: "approve" }),
    }),
    { params: Promise.resolve({ action: "card-action" }) },
  );
  const cardText = await cardRes.text();
  assert.equal(cardRes.status, 200);
  assert.ok(!cardText.includes(GATEWAY_TOKEN));
  assert.equal(JSON.parse(cardText).externalApprovalId, "wb_1");

  // Mutual exclusion 409 propagated cleanly
  const dupRes = await chatActionRoute.POST(
    new Request("http://localhost/api/chat/card-action?agent=primary", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cardId: "approval:ap1", action: "approve" }),
    }),
    { params: Promise.resolve({ action: "card-action" }) },
  );
  assert.equal(dupRes.status, 409);

  // DirectInput GET + handBack
  const dirGet = await directRoute.GET(new Request("http://localhost/api/manage/browser/direct?agent=primary"));
  assert.equal(dirGet.status, 200);
  const dirJson = await dirGet.json();
  assert.equal(dirJson.errand.id, "e1");
  assert.equal(dirJson.desktopViewer, "http://127.0.0.1:6080/vnc.html");

  const dirDone = await directRoute.POST(
    new Request("http://localhost/api/manage/browser/direct?agent=primary", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "done" }),
    }),
  );
  assert.deepEqual(await dirDone.json(), { ok: true, fields: [1] });

  // Vault request fulfill
  const vrPost = await vaultReqRoute.POST(
    new Request("http://localhost/api/manage/vault/request", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: "vr1", save: true, fields: { number: "4242424242424242", exp: "08/29", cvv: "888", holder: "A" } }),
    }),
  );
  const vrBody = await vrPost.json();
  assert.equal(vrBody.tail, "4242");
  assert.ok(!JSON.stringify(vrBody).includes("4242424242424242"));
  assert.ok(upstreamLog.every((c) => c.auth === `Bearer ${GATEWAY_TOKEN}`));
});

test("O52R-E2E: chat-state card merge + SSR Transcript renders all 4 structured cards cleanly", () => {
  const secretPending = {
    cardId: "secret:r1", kind: "secret_ask", requestId: "r1", askKind: "card",
    label: "招行全币卡", reason: "下单", host: "shop.test", can_save: true, status: "pending", at: "2026-12-03T10:00:00Z",
  };
  const approvalPayPending = {
    cardId: "approval:ap_pay", kind: "approval", approvalId: "ap_pay", approvalKind: "pay",
    label: "招行全币卡", tail: "4242", host: "shop.test", status: "pending", at: "2026-12-03T10:01:00Z",
    receipt: {
      button: "Place order $128.50",
      amount: "$128.50",
      moreCount: 2,
      items: Array.from({ length: 8 }, (_, idx) => ({ name: `Item ${idx + 1}`, amount: "$10.00" })),
    },
  };
  const errandRunning = {
    cardId: "errand:e1", kind: "errand", errandId: "e1", task: "抢购车票",
    status: "running", summary: "正在填写订单", at: "2026-12-03T10:02:00Z",
    usage: { calls: 3, tools: 4, cost: 0.12 },
  };
  const takeoverPending = {
    cardId: "takeover:tk1", kind: "computer_takeover", takeoverId: "tk1", tool: "agent_desktop",
    reason: "请过人机验证", status: "pending", at: "2026-12-03T10:03:00Z",
    viewerUrls: [{ label: "打开控制", url: "http://127.0.0.1:6080/vnc.html" }],
  };

  let seq = 0;
  const makeKey = () => `k_${++seq}`;
  let extras = [];
  for (const card of [secretPending, approvalPayPending, errandRunning, takeoverPending]) {
    extras = upsertCardExtra(extras, card, makeKey);
  }
  extras = patchCardExtra(extras, "secret:r1", { status: "fulfilled", tail: "4242", saved: true });
  extras = patchCardExtra(extras, "errand:e1", { status: "done", summary: "已购票完成" });
  // Reconnect replay dedupes cleanly
  const reconciled = mergeHistoryCards(extras, [
    { ...approvalPayPending, status: "approved", resolvedBy: "web" },
  ], makeKey);

  const mergedItems = mergeTurnItemsWithExtras([], reconciled);
  const html = renderToStaticMarkup(
    createElement(Transcript, {
      items: mergedItems,
      extras: [],
      pending: [],
      ctx: { agent: "primary", agentName: "Primary Agent", sessionId: "s1", onQuote: () => {} },
      onRetry: () => {},
    }),
  );
  assert.match(html, /✓ 已交给Primary Agent/);
  assert.match(html, /••••4242/);
  assert.match(html, /已存进保险柜/);
  assert.match(html, /✓ 已批准/);
  assert.match(html, /\$128\.50/);
  assert.match(html, /经 控制台/);
  assert.match(html, /抢购车票/);
  assert.match(html, /已完成/);
  assert.match(html, /需要你接管/);
  assert.match(html, /请过人机验证/);

  // Pending pay card renders 8 items + moreCount + disclaimer + approve/deny buttons
  const pendingPayHtml = renderToStaticMarkup(
    createElement(Transcript, {
      items: [{ id: "card:approval:ap_pay", kind: "card", at: "2026-12-03T10:01:00Z", card: approvalPayPending }],
      extras: [],
      pending: [],
      ctx: { agent: "primary", sessionId: "s1", onQuote: () => {} },
      onRetry: () => {},
    }),
  );
  assert.match(pendingPayHtml, /Item 8/);
  assert.match(pendingPayHtml, /另有 2 项（2 more）/);
  assert.match(pendingPayHtml, /按钮文案与明细从页面读取，未经模型核验/);
  assert.match(pendingPayHtml, /批准/);
  assert.match(pendingPayHtml, /拒绝/);

  // WorkBenchConfirmCard renders its own UI (must NOT fall through to TakeoverCard!)
  const wbPending = {
    cardId: "wb_confirm:wb1",
    kind: "workbench_confirm",
    confirmId: "wb1",
    action: "dispatch",
    actionLabel: "正式派单",
    summary: "派单给 agy 执行第一波改造",
    targetLabel: "中枢App与网关联动",
    executorLabel: "Antigravity (agy)",
    executorOnline: true,
    reason: "管理员确认",
    status: "pending",
    createdAt: "2026-12-03T10:04:00Z",
    updatedAt: "2026-12-03T10:04:00Z",
  };
  const wbHtml = renderToStaticMarkup(
    createElement(Transcript, {
      items: [{ id: "card:wb_confirm:wb1", kind: "card", at: "2026-12-03T10:04:00Z", card: wbPending }],
      extras: [],
      pending: [],
      ctx: { agent: "primary", sessionId: "s1", onQuote: () => {} },
      onRetry: () => {},
    }),
  );
  assert.match(wbHtml, /需管理员确认 · WorkBench 正式派单/);
  assert.match(wbHtml, /派单给 agy 执行第一波改造/);
  assert.match(wbHtml, /确认执行/);
  assert.doesNotMatch(wbHtml, /需要你接管/);

  // W5: SecretAskCard preserves embed=1 and agent= in manage link
  const secretEmbedHtml = renderToStaticMarkup(
    createElement(Transcript, {
      items: [{ id: "card:secret:r1", kind: "card", at: "2026-12-03T10:00:00Z", card: { ...secretPending, secretKind: "card" } }],
      extras: [],
      pending: [],
      ctx: { agent: "assistant", sessionId: "s1", embed: true, onQuote: () => {} },
      onRetry: () => {},
    }),
  );
  assert.match(secretEmbedHtml, /\/manage\?tab=vault&amp;request=r1&amp;agent=assistant&amp;embed=1/);

  // W6: Expired ApprovalCard & WorkBenchConfirmCard disable buttons and show expired copy
  const expiredApprovalHtml = renderToStaticMarkup(
    createElement(Transcript, {
      items: [{
        id: "card:approval:exp",
        kind: "card",
        at: "2026-12-03T10:01:00Z",
        card: { ...approvalPayPending, cardId: "approval:exp", expiresAt: "2020-01-01T00:00:00Z" },
      }],
      extras: [],
      pending: [],
      ctx: { agent: "primary", sessionId: "s1", onQuote: () => {}, onCardAction: async () => ({ ok: true }) },
      onRetry: () => {},
    }),
  );
  assert.match(expiredApprovalHtml, /已过期，操作已锁定/);
  assert.match(expiredApprovalHtml, /disabled=""[^>]*>批准<\/button>/);

  const expiredWbHtml = renderToStaticMarkup(
    createElement(Transcript, {
      items: [{
        id: "card:wb:exp",
        kind: "card",
        at: "2026-12-03T10:04:00Z",
        card: { ...wbPending, cardId: "wb_confirm:exp", expiresAt: "2020-01-01T00:00:00Z" },
      }],
      extras: [],
      pending: [],
      ctx: { agent: "primary", sessionId: "s1", onQuote: () => {}, onCardAction: async () => ({ ok: true }) },
      onRetry: () => {},
    }),
  );
  assert.match(expiredWbHtml, /确认卡片已过期，按钮已锁定/);
  assert.match(expiredWbHtml, /disabled=""[^>]*>确认执行<\/button>/);

  // W6: TakeoverCard with side panel renders separate external link rather than opening both on single click
  const takeoverSideHtml = renderToStaticMarkup(
    createElement(Transcript, {
      items: [{ id: "card:takeover:tk1", kind: "card", at: "2026-12-03T10:03:00Z", card: takeoverPending }],
      extras: [],
      pending: [],
      ctx: { agent: "primary", sessionId: "s1", onQuote: () => {}, onOpenSidePanel: () => {} },
      onRetry: () => {},
    }),
  );
  assert.match(takeoverSideHtml, /打开实时控制/);
  assert.match(takeoverSideHtml, /新窗口打开 ↗/);
});

test("POST /api/chat/compact proxies to gateway /chat/compact and propagates 409", async () => {
  const okRes = await chatActionRoute.POST(
    new Request("http://localhost/api/chat/compact?agent=primary", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ instructions: "保留结论", sessionId: "s1" }),
    }),
    { params: Promise.resolve({ action: "compact" }) },
  );
  const okText = await okRes.text();
  assert.equal(okRes.status, 200);
  assert.ok(!okText.includes(GATEWAY_TOKEN));
  const okJson = JSON.parse(okText);
  assert.equal(okJson.ok, true);
  assert.equal(okJson.echoedInstructions, "保留结论");

  const staleRes = await chatActionRoute.POST(
    new Request("http://localhost/api/chat/compact?agent=primary", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "stale" }),
    }),
    { params: Promise.resolve({ action: "compact" }) },
  );
  assert.equal(staleRes.status, 409);
  const staleJson = await staleRes.json();
  assert.equal(staleJson.code, "SESSION_CHANGED");
});
