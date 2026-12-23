import assert from "node:assert/strict";
import test, { after, beforeEach } from "node:test";
import { createJiti } from "jiti";
import { NextRequest } from "next/server.js";

const saved = {
  password: process.env.PI_WEB_PASSWORD,
  gateway: process.env.PI_WEB_GATEWAY_TOKEN,
  basePath: process.env.NEXT_PUBLIC_BASE_PATH,
  hostname: process.env.HOSTNAME,
};

async function loadProxy(basePath = "") {
  if (basePath) process.env.NEXT_PUBLIC_BASE_PATH = basePath;
  else delete process.env.NEXT_PUBLIC_BASE_PATH;
  const fresh = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true, moduleCache: false });
  return fresh.import("../proxy.ts");
}

beforeEach(() => {
  delete process.env.PI_WEB_PASSWORD;
  delete process.env.PI_WEB_GATEWAY_TOKEN;
  delete process.env.NEXT_PUBLIC_BASE_PATH;
  delete process.env.HOSTNAME;
});

after(() => {
  if (saved.password === undefined) delete process.env.PI_WEB_PASSWORD; else process.env.PI_WEB_PASSWORD = saved.password;
  if (saved.gateway === undefined) delete process.env.PI_WEB_GATEWAY_TOKEN; else process.env.PI_WEB_GATEWAY_TOKEN = saved.gateway;
  if (saved.basePath === undefined) delete process.env.NEXT_PUBLIC_BASE_PATH; else process.env.NEXT_PUBLIC_BASE_PATH = saved.basePath;
  if (saved.hostname === undefined) delete process.env.HOSTNAME; else process.env.HOSTNAME = saved.hostname;
});

test("proxy ignores spoofed x-forwarded-host and invalid x-forwarded-proto on redirects", async () => {
  const { proxy } = await loadProxy("/app/piweb");
  process.env.PI_WEB_PASSWORD = "secret";
  const req = new NextRequest("http://127.0.0.1:30141/app/piweb/manage?tab=atlas", {
    nextConfig: { basePath: "/app/piweb" },
    headers: {
      host: "127.0.0.1:30141",
      "x-forwarded-host": "evil.example",
      "x-forwarded-proto": "javascript",
    },
  });
  const res = proxy(req);
  assert.equal(res.status, 307);
  const location = new URL(res.headers.get("location"));
  assert.notEqual(location.host, "evil.example");
  assert.equal(location.host, "localhost:30141");
  assert.equal(location.protocol, "http:");
  assert.equal(location.pathname, "/app/piweb/login");
  assert.equal(location.searchParams.get("next"), "/manage?tab=atlas");

  const allowedForward = proxy(new NextRequest("http://127.0.0.1:30141/app/piweb/manage", {
    nextConfig: { basePath: "/app/piweb" },
    headers: {
      host: "127.0.0.1:30141",
      "x-forwarded-host": "192.168.1.10:8001",
      "x-forwarded-proto": "https",
    },
  }));
  const allowedLoc = new URL(allowedForward.headers.get("location"));
  assert.equal(allowedLoc.origin, "https://192.168.1.10:8001");
  assert.equal(allowedLoc.pathname, "/app/piweb/login");
  assert.equal(allowedLoc.searchParams.get("next"), "/manage");
});

test("W6: proxy preserves ?next= even when original URL has no query string", async () => {
  const { proxy } = await loadProxy("");
  process.env.PI_WEB_PASSWORD = "secret";

  const manageRes = proxy(new NextRequest("http://127.0.0.1:30141/manage", {
    headers: { host: "127.0.0.1:30141" },
  }));
  assert.equal(manageRes.status, 307);
  assert.equal(new URL(manageRes.headers.get("location")).searchParams.get("next"), "/manage");

  const chatRes = proxy(new NextRequest("http://127.0.0.1:30141/chat", {
    headers: { host: "127.0.0.1:30141" },
  }));
  assert.equal(chatRes.status, 307);
  assert.equal(new URL(chatRes.headers.get("location")).searchParams.get("next"), "/chat");

  const rootRes = proxy(new NextRequest("http://127.0.0.1:30141/", {
    headers: { host: "127.0.0.1:30141" },
  }));
  assert.equal(rootRes.status, 307);
  assert.equal(new URL(rootRes.headers.get("location")).searchParams.get("next"), null);
});

test("proxy enforces gateway token even when PI_WEB_PASSWORD is unset", async () => {
  const { proxy } = await loadProxy("");
  process.env.PI_WEB_GATEWAY_TOKEN = "g".repeat(40);
  const unauthed = proxy(new NextRequest("http://127.0.0.1:30141/manage", {
    headers: { host: "127.0.0.1:30141" },
  }));
  assert.equal(unauthed.status, 401);

  const authed = proxy(new NextRequest("http://127.0.0.1:30141/manage", {
    headers: { host: "127.0.0.1:30141", "x-pi-web-gateway": "g".repeat(40) },
  }));
  assert.equal(authed.status, 200);
});

test("P3: proxy fails closed (503) on non-loopback HOSTNAME without PI_WEB_PASSWORD or >=32-char PI_WEB_GATEWAY_TOKEN", async () => {
  const { proxy } = await loadProxy("");
  for (const host of ["0.0.0.0", "::", "192.0.2.10", "container-id"]) {
    process.env.HOSTNAME = host;
    const pageRes = proxy(new NextRequest("http://127.0.0.1:30141/manage", {
      headers: { host: "127.0.0.1:30141" },
    }));
    assert.equal(pageRes.status, 503, `expected 503 for HOSTNAME=${host}`);
    const loginRes = proxy(new NextRequest("http://127.0.0.1:30141/login", {
      headers: { host: "127.0.0.1:30141" },
    }));
    assert.equal(loginRes.status, 503);
    const apiRes = proxy(new NextRequest("http://127.0.0.1:30141/api/sessions", {
      headers: { host: "127.0.0.1:30141" },
    }));
    assert.equal(apiRes.status, 503);
  }

  // Short (<32 char) gateway token still fails closed on non-loopback
  process.env.HOSTNAME = "0.0.0.0";
  process.env.PI_WEB_GATEWAY_TOKEN = "short-token";
  assert.equal(
    proxy(new NextRequest("http://127.0.0.1:30141/manage", { headers: { host: "127.0.0.1:30141" } })).status,
    503,
  );

  // >=32 char gateway token enables auth on non-loopback
  process.env.PI_WEB_GATEWAY_TOKEN = "g".repeat(32);
  assert.equal(
    proxy(new NextRequest("http://127.0.0.1:30141/manage", { headers: { host: "127.0.0.1:30141" } })).status,
    401,
  );
  assert.equal(
    proxy(new NextRequest("http://127.0.0.1:30141/manage", {
      headers: { host: "127.0.0.1:30141", "x-pi-web-gateway": "g".repeat(32) },
    })).status,
    200,
  );

  // Loopback HOSTNAME still allows passwordless local development
  delete process.env.PI_WEB_GATEWAY_TOKEN;
  for (const lb of ["127.0.0.1", "localhost", "::1"]) {
    process.env.HOSTNAME = lb;
    assert.equal(
      proxy(new NextRequest("http://127.0.0.1:30141/manage", { headers: { host: "127.0.0.1:30141" } })).status,
      200,
      `expected 200 on loopback HOSTNAME=${lb}`,
    );
  }
});
