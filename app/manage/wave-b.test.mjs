import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";
import { matchSlashCommands, parseSlashCommand, SLASH_COMMANDS } from "../../lib/chat-commands.ts";
import {
  delayTone,
  filterConnections,
  filterRules,
  formatDelay,
  groupTypeLabel,
  resolveLeafNode,
} from "../../lib/network-helpers.ts";

globalThis.React = React;

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  jsx: true,
  interopDefault: true,
  moduleCache: false,
});

const { performLogout } = await jiti.import("../../lib/logout.ts");
const { OverviewPanel } = await jiti.import("./OverviewPanel.tsx");
const { NetworkPanel } = await jiti.import("./NetworkPanel.tsx");
const { PanelHub } = await jiti.import("../../components/PanelHub.tsx");
const { Transcript } = await jiti.import("../../components/chat/Transcript.tsx");
const networkRoute = await jiti.import("../api/manage/network/route.ts");

test("B4-1: /manage defaults to overview tab and respects explicit ?tab= params", async () => {
  const pageSrc = await readFile(path.join(process.cwd(), "app", "manage", "page.tsx"), "utf8");
  assert.match(pageSrc, /"overview"/);
  assert.match(pageSrc, /:\s*"overview"/, "ManagePage should default initialTab to overview");

  const clientSrc = await readFile(path.join(process.cwd(), "app", "manage", "ManageClient.tsx"), "utf8");
  assert.match(clientSrc, /label:\s*"总览与专员",\s*tabs:\s*\["overview"\]/);
  assert.match(clientSrc, /initialTab\s*=\s*"overview"/);
});

test("B4-1: OverviewPanel renders multi-tenant errand runner, noVNC link, active job stop, vault, and companions", () => {
  const sampleData = {
    errand: {
      online: true,
      model: "provider-a/model-1",
      modelLabel: "Model One",
      thinkingLevel: "medium",
      available: true,
      activeJob: {
        id: "job-42",
        task: "Check delivery schedule",
        status: "running",
        summary: "Step 2 of 5",
      },
      tenants: [
        {
          scope: "tenant_a",
          label: "租户 A",
          desktopConfigured: true,
          desktopReady: true,
          browserInitialized: true,
          browserReady: true,
          active: true,
          viewerPath: "/app/desktop/vnc.html?path=app/desktop/websockify&autoconnect=1&resize=scale",
          viewerAvailable: true,
        },
        {
          scope: "tenant_b",
          label: "租户 B",
          desktopConfigured: true,
          desktopReady: false,
          browserInitialized: false,
          browserReady: false,
          active: false,
          viewerPath: null,
          viewerAvailable: false,
        },
        {
          scope: "tenant_c",
          label: "租户 C",
          desktopConfigured: false,
          desktopReady: false,
          browserInitialized: true,
          browserReady: false,
          active: false,
          viewerPath: "/app/desktop/tenant-c/vnc.html",
          viewerAvailable: true,
        },
      ],
      error: null,
    },
    vault: {
      initialized: true,
      unlocked: false,
      count: 12,
      lockAt: null,
      error: null,
    },
    companions: [
      {
        id: "alpha",
        name: "Alpha",
        live: true,
        running: false,
        queued: 0,
        model: "provider-a/model-1",
        line: "待命",
        error: null,
      },
      {
        id: "beta",
        name: "Beta",
        live: true,
        running: true,
        queued: 2,
        model: "provider-b/model-2",
        line: "回复中",
        error: null,
      },
    ],
  };

  const html = renderToStaticMarkup(createElement(OverviewPanel, { initialData: sampleData }));
  assert.match(html, /总览与专员/);
  assert.match(html, /跑腿专员/);
  assert.match(html, /Model One/);
  assert.match(html, /思考：medium/);
  assert.match(html, /差事 #job-42/);
  assert.match(html, /停止差事/);
  assert.match(html, /租户 A/);
  assert.match(html, /租户 B/);
  assert.match(html, /租户 C/);
  assert.match(html, /href="\/app\/desktop\/vnc\.html\?path=app\/desktop\/websockify&amp;autoconnect=1&amp;resize=scale"/);
  assert.match(html, /打开桌面 \(noVNC\)/);
  assert.match(html, /密钥保险柜/);
  assert.match(html, /已锁定/);
  assert.match(html, /12 项/);
  assert.match(html, /管理保险柜/);
  assert.match(html, /Alpha/);
  assert.match(html, /Beta/);
  assert.match(html, /排队 2 条/);
  assert.match(html, /href="\/chat\?agent=alpha"/);
  assert.match(html, /href="\/chat\?agent=beta"/);
});

test("B4-2: network helpers resolve nested leaves, delay tones, connection and rule filters", () => {
  const groups = new Map([
    ["Main", { name: "Main", type: "Selector", now: "Auto", all: ["Auto", "DIRECT"] }],
    ["Auto", { name: "Auto", type: "URLTest", now: "Node-JP-1", all: ["Node-JP-1", "Node-US-2"] }],
    ["LoopA", { name: "LoopA", type: "Selector", now: "LoopB", all: ["LoopB"] }],
    ["LoopB", { name: "LoopB", type: "Selector", now: "LoopA", all: ["LoopA"] }],
  ]);

  assert.equal(resolveLeafNode("Main", groups), "Node-JP-1");
  assert.equal(resolveLeafNode("DIRECT", groups), "DIRECT");
  assert.equal(resolveLeafNode("LoopA", groups), "LoopA");
  assert.equal(groupTypeLabel("Selector"), "手动");
  assert.equal(groupTypeLabel("URLTest"), "测速优选");

  assert.equal(delayTone(120), "ok");
  assert.equal(delayTone(400), "warn");
  assert.equal(delayTone(900), "bad");
  assert.equal(delayTone("timeout"), "bad");
  assert.equal(delayTone(null), "muted");
  assert.equal(formatDelay(123.6), "124 ms");
  assert.equal(formatDelay("timeout"), "超时");
  assert.equal(formatDelay(null), "—");

  const conns = [
    { id: "c1", start: "2026-12-23T01:00:00Z", source: "192.0.2.10", host: "api.example.com", port: "443", network: "tcp", chain: "Main → Node-JP-1", rule: "DOMAIN-SUFFIX,example.com", up: 100, down: 200 },
    { id: "c2", start: "2026-12-23T01:01:00Z", source: "198.18.0.1", host: "cdn.test.org", port: "80", network: "udp", chain: "DIRECT", rule: "MATCH", up: 50, down: 60 },
  ];
  assert.equal(filterConnections(conns, "").length, 2);
  assert.equal(filterConnections(conns, "example.com").length, 1);
  assert.equal(filterConnections(conns, "Node-JP-1")[0].id, "c1");
  assert.equal(filterConnections(conns, "198.18.0.1")[0].id, "c2");

  const rules = [
    { type: "DOMAIN-SUFFIX", payload: "example.com", proxy: "Main" },
    { type: "GEOIP", payload: "CN", proxy: "DIRECT" },
    { type: "MATCH", payload: "", proxy: "Main" },
  ];
  assert.equal(filterRules(rules, "", "all").length, 3);
  assert.equal(filterRules(rules, "", "GEOIP").length, 1);
  assert.equal(filterRules(rules, "example", "all")[0].payload, "example.com");
  assert.equal(filterRules(rules, "direct", "GEOIP").length, 1);
});

test("B4-2: NetworkPanel renders proxy groups, active connections, and rules sub-tabs cleanly", () => {
  const overview = {
    dashboard: null,
    lanPanel: null,
    gateway: { version: "v1.19.0", error: null, mode: "rule", mixedPort: 7890, allowLan: true, tun: { enable: true, device: "utun", stack: "mixed", excludeInterface: [], routeExclude: [] } },
    proxies: {
      data: {
        groups: [
          { name: "Main-Select", type: "Selector", now: "Node-JP-1", all: ["Node-JP-1", "Node-US-2", "DIRECT"] },
        ],
        nodes: [
          { name: "Node-JP-1", type: "vless", delay: 88, alive: true, udp: true },
          { name: "Node-US-2", type: "trojan", delay: 320, alive: true, udp: false },
        ],
      },
    },
    connections: {
      data: {
        total: 1,
        uploadTotal: 1024,
        downloadTotal: 4096,
        sources: [{ ip: "192.0.2.10", count: 1, up: 1024, down: 4096, chains: [{ chain: "Main-Select → Node-JP-1", count: 1 }] }],
        chains: [{ chain: "Main-Select → Node-JP-1", count: 1, up: 1024, down: 4096 }],
        hosts: [{ host: "api.example.com", count: 1, chain: "Main-Select → Node-JP-1", down: 4096 }],
        recent: [
          { id: "conn-1", start: "2026-12-23T01:00:00Z", source: "192.0.2.10", host: "api.example.com", port: "443", network: "tcp", chain: "Main-Select → Node-JP-1", rule: "DOMAIN-SUFFIX,example.com", up: 1024, down: 4096 },
        ],
      },
    },
    rules: {
      data: [
        { type: "DOMAIN-SUFFIX", payload: "example.com", proxy: "Main-Select" },
        { type: "MATCH", payload: "", proxy: "DIRECT" },
      ],
    },
    containers: { data: [] },
    networks: { data: [] },
    fuse: { group: "Main-Select", state: null },
    configEditable: false,
  };

  const proxiesHtml = renderToStaticMarkup(createElement(NetworkPanel, { initialData: overview, initialSubTab: "proxies" }));
  assert.match(proxiesHtml, /Main-Select/);
  assert.match(proxiesHtml, /Node-JP-1/);
  assert.match(proxiesHtml, /88 ms/);
  assert.match(proxiesHtml, /组测速/);

  const connsHtml = renderToStaticMarkup(createElement(NetworkPanel, { initialData: overview, initialSubTab: "connections" }));
  assert.match(connsHtml, /全部断开/);
  assert.match(connsHtml, /api\.example\.com:443/);
  assert.match(connsHtml, /断开/);

  const rulesHtml = renderToStaticMarkup(createElement(NetworkPanel, { initialData: overview, initialSubTab: "rules" }));
  assert.match(rulesHtml, /DOMAIN-SUFFIX/);
  assert.match(rulesHtml, /example\.com/);
  assert.match(rulesHtml, /匹配 2 \/ 共 2 条规则/);
});

test("B4-2: POST /api/manage/network supports closeAll and validates required action fields", async () => {
  const prevUrl = process.env.PI_WEB_MIHOMO_URL;
  const prevSecret = process.env.PI_WEB_MIHOMO_SECRET;
  const prevFetch = globalThis.fetch;
  const calls = [];

  process.env.PI_WEB_MIHOMO_URL = "http://mihomo.local:9090";
  process.env.PI_WEB_MIHOMO_SECRET = "test-secret";
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method ?? "GET" });
    return new Response(null, { status: 204 });
  };

  try {
    const resCloseAll = await networkRoute.POST(
      new Request("http://localhost/api/manage/network", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "closeAll" }),
      }),
    );
    assert.equal(resCloseAll.status, 200);
    assert.deepEqual(calls[0], { url: "http://mihomo.local:9090/connections", method: "DELETE" });

    const resMissingId = await networkRoute.POST(
      new Request("http://localhost/api/manage/network", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "close" }),
      }),
    );
    assert.equal(resMissingId.status, 400);
  } finally {
    globalThis.fetch = prevFetch;
    if (prevUrl === undefined) delete process.env.PI_WEB_MIHOMO_URL; else process.env.PI_WEB_MIHOMO_URL = prevUrl;
    if (prevSecret === undefined) delete process.env.PI_WEB_MIHOMO_SECRET; else process.env.PI_WEB_MIHOMO_SECRET = prevSecret;
  }
});

test("B4-3: slash command matching & parsing work for /compact, /new, /status, /model, /stop, /clear", () => {
  assert.equal(matchSlashCommands("").length, 0);
  assert.equal(matchSlashCommands("hello /compact").length, 0);
  assert.equal(matchSlashCommands("/").length, SLASH_COMMANDS.length);
  assert.deepEqual(matchSlashCommands("/comp").map((c) => c.name), ["/compact"]);
  assert.deepEqual(matchSlashCommands("/c").map((c) => c.name), ["/compact", "/clear"]);
  assert.equal(matchSlashCommands("/compact keep summary").length, 0, "menu closes once typing arguments after space");

  const parsedWithArgs = parseSlashCommand("/compact 保留关键决定");
  assert.equal(parsedWithArgs?.command.name, "/compact");
  assert.equal(parsedWithArgs?.args, "保留关键决定");

  const parsedNoArgs = parseSlashCommand("/STATUS");
  assert.equal(parsedNoArgs?.command.name, "/status");
  assert.equal(parsedNoArgs?.args, "");

  assert.equal(parseSlashCommand("/unknown-cmd"), null);
  assert.equal(parseSlashCommand("normal text"), null);
});

test("B4-3: Transcript voice bubble renders audio player and one-click 转文字 button", () => {
  const html = renderToStaticMarkup(
    createElement(Transcript, {
      items: [],
      extras: [
        {
          key: "voice-1",
          at: "2026-12-23T02:00:00Z",
          kind: "file",
          text: "",
          file: { kind: "voice", path: "/tmp/sample-voice.ogg", name: "sample-voice.ogg" },
        },
      ],
      pending: [],
      ctx: { agent: "alpha", sessionId: "s1", onQuote: () => {} },
      onRetry: () => {},
    }),
  );
  assert.match(html, /<audio/);
  assert.match(html, /转文字/);
});

test("B4-3: ChatClient keeps mobile thinking selector visible, includes floating scroll-to-latest, compact banner, and logout", async () => {
  const chatSrc = await readFile(path.join(process.cwd(), "app", "chat", "ChatClient.tsx"), "utf8");
  const thinkingBlock = chatSrc.match(/aria-label="思考等级"[\s\S]{0,350}/)?.[0] ?? "";
  assert.ok(thinkingBlock.length > 0, "ChatClient should render thinking level selector");
  assert.ok(!/\bhidden\b[\s\S]*\bsm:block\b/.test(thinkingBlock), "thinking level selector must remain visible on <640px mobile");
  assert.match(chatSrc, /↓ 回到最新/);
  assert.match(chatSrc, /\/api\/chat\/compact/);
  assert.match(chatSrc, /正在压缩会话上下文/);
  assert.match(chatSrc, /<LogoutButton/);

  const panelHubHtml = renderToStaticMarkup(createElement(PanelHub, { active: "chat", basePath: "/app/piweb" }));
  assert.match(panelHubHtml, /退出登录/);
});

test("B4-3: performLogout calls DELETE /api/web-auth and best-effort POST /_hub/logout then redirects to login", async () => {
  const calls = [];
  let redirectedTo = null;

  await performLogout({
    basePath: "/app/piweb",
    origin: "https://console.example",
    fetchImpl: async (url, init = {}) => {
      calls.push({ url: String(url), method: init.method });
      if (String(url).endsWith("/_hub/logout")) {
        throw new Error("404 not configured");
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
    redirect: (url) => {
      redirectedTo = url;
    },
  });

  assert.deepEqual(calls, [
    { url: "/app/piweb/api/web-auth", method: "DELETE" },
    { url: "https://console.example/_hub/logout", method: "POST" },
  ]);
  assert.equal(redirectedTo, "/app/piweb/login");
});
