import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";

globalThis.React = React;

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  jsx: true,
  interopDefault: true,
  moduleCache: false,
});

const { resolveDesktopHref, resolveServerGatewayMode } = await jiti.import("../../lib/gateway-mode.ts");

const { externalItemsForGateway, clampPaletteIndex } = await jiti.import("../../components/CommandPalette.tsx");
const { OverviewPanel } = await jiti.import("./OverviewPanel.tsx");
const { isMihomoEditorDirty } = await jiti.import("./MihomoOps.tsx");
const { performLogout, FNOS_LOGOUT_NOTICE } = await jiti.import("../../lib/logout.ts");

test("Wave D P0-1: server gateway mode detection distinguishes zhongshu (:8780), fnos (:8001), and direct", () => {
  const hdrs = (obj) => ({ get: (k) => obj[k.toLowerCase()] ?? null });
  assert.equal(resolveServerGatewayMode(hdrs({ "x-zhongshu-gateway": "1" }), "/app/piweb"), "zhongshu");
  assert.equal(resolveServerGatewayMode(hdrs({ "x-zhongshu-gateway": "1" }), ""), "zhongshu");
  assert.equal(resolveServerGatewayMode(hdrs({}), "/app/piweb"), "fnos");
  assert.equal(resolveServerGatewayMode(hdrs({}), ""), "direct");
});

test("Wave D P0-1: CommandPalette isolates external links by gateway capability and clamps ArrowDown cursor to <= 40", () => {
  const fnosItems = externalItemsForGateway("fnos");
  const fnosHrefs = fnosItems.map((i) => i.href);
  assert.ok(fnosHrefs.includes("/app/homehub-portal/"));
  assert.ok(fnosHrefs.includes("/app/workbench/"));
  assert.ok(fnosHrefs.includes("/app/nutrition/"));
  assert.ok(fnosHrefs.includes("/app/proxypanel/"));
  assert.ok(!fnosHrefs.includes("/"), "fnOS must not expose / (fnOS desktop)");
  assert.ok(!fnosHrefs.includes("/app/health/"));
  assert.ok(!fnosHrefs.includes("/app/fluxdown/"));
  assert.ok(!fnosHrefs.some((h) => h.startsWith("/app/desktop")));
  assert.ok(!fnosHrefs.some((h) => h.startsWith("/ow")));
  assert.ok(!fnosHrefs.includes("/app/atlas-me/"));

  const zhongshuHrefs = externalItemsForGateway("zhongshu").map((i) => i.href);
  assert.ok(zhongshuHrefs.includes("/"));
  assert.ok(zhongshuHrefs.includes("/ow/agent/"));
  assert.ok(zhongshuHrefs.some((h) => h.startsWith("/app/desktop/")));

  assert.deepEqual(externalItemsForGateway("direct"), []);

  // P2-3: cursor clamp when filtered.length > 40
  assert.equal(clampPaletteIndex(0, 0), 0);
  assert.equal(clampPaletteIndex(5, 10), 5);
  assert.equal(clampPaletteIndex(15, 10), 9);
  assert.equal(clampPaletteIndex(40, 120), 39);
  assert.equal(clampPaletteIndex(99, 120), 39);
  assert.equal(clampPaletteIndex(-1, 120), 0);
});

test("Wave D P0-1: OverviewPanel redirects desktop viewer link to :8780 when opened under fnOS (:8001)", () => {
  assert.deepEqual(
    resolveDesktopHref("/app/desktop/vnc.html?autoconnect=1", "zhongshu", "192.0.2.10"),
    { href: "/app/desktop/vnc.html?autoconnect=1", externalGateway: false },
  );
  assert.deepEqual(
    resolveDesktopHref("/app/desktop/vnc.html?autoconnect=1", "fnos", "198.51.100.20"),
    { href: "http://198.51.100.20:8780/app/desktop/vnc.html?autoconnect=1", externalGateway: true },
  );

  const sample = {
    errand: {
      online: true,
      model: "p/m",
      modelLabel: "M",
      thinkingLevel: "low",
      available: true,
      activeJob: null,
      tenants: [
        {
          scope: "t1",
          label: "租户 1",
          desktopConfigured: true,
          desktopReady: true,
          browserInitialized: true,
          browserReady: true,
          active: false,
          viewerPath: "/app/desktop/vnc.html?autoconnect=1",
          viewerAvailable: true,
        },
      ],
      error: null,
    },
    vault: { initialized: true, unlocked: false, count: 0, lockAt: null, error: null },
    companions: [],
  };
  const fnosHtml = renderToStaticMarkup(createElement(OverviewPanel, { initialData: sample, gatewayMode: "fnos" }));
  assert.match(fnosHtml, /前往中枢 \(:8780\) 打开桌面/);
  assert.match(fnosHtml, /http:\/\/hub\.local:8780\/app\/desktop\/vnc\.html/);
  assert.doesNotMatch(fnosHtml, /href="\/app\/desktop\//);
});

test("Wave D P1-4 & P2-4: logout hides in embed=1, shows notice on fnOS (:8001), and redirects straight to / on :8780", async () => {
  const chatSrc = fs.readFileSync(path.join(process.cwd(), "app/chat/ChatClient.tsx"), "utf8");
  assert.match(chatSrc, /\{!embed && <LogoutButton/);

  // fnOS (:8001) managed mode: clears local cookie, no redirect, notifies user
  const fnosNotices = [];
  let fnosRedirect = null;
  const fnosRes = await performLogout({
    basePath: "/app/piweb",
    origin: "https://192.0.2.10:8001",
    gatewayMode: "fnos",
    fetchImpl: async () => new Response(JSON.stringify({ ok: true, gatewayManaged: true }), { status: 200 }),
    redirect: (u) => { fnosRedirect = u; },
    onNotice: (m) => fnosNotices.push(m),
  });
  assert.equal(fnosRes.outcome, "fnos-managed");
  assert.equal(fnosRedirect, null);
  assert.equal(fnosNotices[0], FNOS_LOGOUT_NOTICE);

  // Zhongshu (:8780) mode: redirects directly to / (no redundant /app/piweb/login 307 hop)
  let hubRedirect = null;
  const hubRes = await performLogout({
    basePath: "/app/piweb",
    origin: "http://192.0.2.10:8780",
    gatewayMode: "zhongshu",
    fetchImpl: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
    redirect: (u) => { hubRedirect = u; },
  });
  assert.equal(hubRes.outcome, "zhongshu");
  assert.equal(hubRedirect, "/");
});

test("Wave D P1-5 & P2-2: MihomoOps dirty check covers importInput & prepared, NetworkPanel guards sub-tab switch", () => {
  assert.equal(isMihomoEditorDirty("a", "a", "", null), false);
  assert.equal(isMihomoEditorDirty("a", "b", "", null), true);
  assert.equal(isMihomoEditorDirty("a", "a", "vless://node", null), true);
  assert.equal(isMihomoEditorDirty("a", "a", "   ", null), false);
  assert.equal(isMihomoEditorDirty("a", "a", "", { id: "prep-1" }), true);

  const netSrc = fs.readFileSync(path.join(process.cwd(), "app/manage/NetworkPanel.tsx"), "utf8");
  assert.match(netSrc, /switchSubTab/);
  assert.match(netSrc, /subTab === "topology" && configDirty/);
});

test("Wave D P1-6 & P2-1: chat route maps .webm to audio/webm and caps transcribe file size before readFileSync", () => {
  const routeSrc = fs.readFileSync(path.join(process.cwd(), "app/api/chat/[action]/route.ts"), "utf8");
  assert.match(routeSrc, /"\.webm":\s*"audio\/webm"/);
  assert.match(routeSrc, /MAX_TRANSCRIBE_BYTES/);
  assert.match(routeSrc, /status:\s*413/);
});
