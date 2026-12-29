import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

// 管理 › 用量 › 网关: the route is the browser's only way to the gateway's admin API.
// Contract: the admin token goes upstream and never comes back; a gateway that is down or refuses gives a clear message.

const TOKEN = "admin-token-for-test-0123456789";
const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true, moduleCache: false });
const { GET } = await jiti.import("./route.ts");

const seen = [];
const server = http.createServer((req, res) => {
  seen.push({ url: req.url, auth: req.headers.authorization });
  res.setHeader("Content-Type", "application/json");
  if (req.url.startsWith("/admin/keys")) {
    // A gateway that misbehaves and echoes the token in its error text still must not leak it.
    res.statusCode = 401;
    res.end(JSON.stringify({ error: { message: `admin token required (got ${TOKEN})` } }));
    return;
  }
  res.end(JSON.stringify({ group_by: "consumer", usd_cny: 7.2, rows: [{ key: "assistant", requests: 3, cost_usd: 0.01 }] }));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;

const saved = { url: process.env.PI_WEB_MODEL_GATEWAY_URL, token: process.env.PI_WEB_MODEL_GATEWAY_ADMIN_TOKEN };
function setEnv(url, token) {
  if (url === undefined) delete process.env.PI_WEB_MODEL_GATEWAY_URL; else process.env.PI_WEB_MODEL_GATEWAY_URL = url;
  if (token === undefined) delete process.env.PI_WEB_MODEL_GATEWAY_ADMIN_TOKEN; else process.env.PI_WEB_MODEL_GATEWAY_ADMIN_TOKEN = token;
}
test.after(() => { setEnv(saved.url, saved.token); server.close(); });

const call = async (qs) => {
  const res = await GET(new Request(`http://localhost/api/manage/gateway?${qs}`));
  const text = await res.text();
  return { status: res.status, text, body: JSON.parse(text) };
};

test("the admin token goes upstream, never back to the browser", async () => {
  setEnv(base + "/", TOKEN);
  const ok = await call("view=usage&group_by=consumer&month=2026-11&evil=x&consumer=assistant");
  assert.equal(ok.status, 200);
  assert.equal(ok.body.rows[0].key, "assistant");
  assert.ok(!ok.text.includes(TOKEN));
  const last = seen.at(-1);
  assert.equal(last.auth, `Bearer ${TOKEN}`);
  assert.equal(last.url, "/admin/usage?group_by=consumer&month=2026-11&consumer=assistant");

  const refused = await call("view=keys");
  assert.equal(refused.status, 502);
  assert.match(refused.body.error, /HTTP 401.*管理员令牌不对/);
  assert.ok(!refused.text.includes(TOKEN));
});

test("only the known read-only views are passed through", async () => {
  setEnv(base, TOKEN);
  const before = seen.length;
  for (const view of ["", "budgets", "../keys", "keys/x/enabled"]) assert.equal((await call(`view=${encodeURIComponent(view)}`)).status, 400);
  assert.equal(seen.length, before);
});

test("a gateway that is not configured or not reachable says so", async () => {
  setEnv(undefined, undefined);
  const unset = await call("view=consumers");
  assert.equal(unset.status, 409);
  assert.match(unset.body.error, /没有配置模型网关/);

  setEnv("http://127.0.0.1:1", TOKEN);
  const down = await call("view=consumers");
  assert.equal(down.status, 502);
  assert.match(down.body.error, /连不上模型网关/);
  assert.ok(!down.text.includes(TOKEN));
});

test("AutoRoute-Gateway read-only endpoints return live topology and structured unsupported_by_gateway degradation", async () => {
  const arServer = http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url.startsWith("/admin/")) {
      res.statusCode = 404;
      res.end(JSON.stringify({ detail: "Not Found" }));
      return;
    }
    if (req.url === "/health") {
      res.end(JSON.stringify({ status: "ok" }));
      return;
    }
    if (req.url === "/ready") {
      res.end(JSON.stringify({ status: "ready" }));
      return;
    }
    if (req.url === "/providers") {
      res.end(JSON.stringify({
        deepseek: {
          type: "openai",
          base_url: "https://api.deepseek.com/v1",
          enabled: true,
          models: [{ id: "deepseek-chat", capabilities: ["chat"] }],
          keys: [
            { id: "ds-primary", env: "DEEPSEEK_KEY_1", priority: 1, reserve: false, state: "active" },
            { id: "ds-backup", env: "DEEPSEEK_KEY_2", priority: 2, reserve: true, state: "cooldown" },
          ],
        },
      }));
      return;
    }
    if (req.url === "/routes") {
      res.end(JSON.stringify({ default: [{ provider: "deepseek", model: "deepseek-chat" }] }));
      return;
    }
    if (req.url === "/v1/models") {
      res.end(JSON.stringify({ object: "list", data: [{ id: "default", object: "model", owned_by: "gateway" }] }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ detail: "Not Found" }));
  });
  await new Promise((resolve) => arServer.listen(0, "127.0.0.1", resolve));
  const arBase = `http://127.0.0.1:${arServer.address().port}`;
  try {
    // Tokenless loopback AutoRoute-Gateway
    setEnv(arBase, undefined);
    const keysRes = await call("view=keys");
    assert.equal(keysRes.status, 200);
    assert.equal(keysRes.body.gatewayMode, "autoroute_readonly");
    assert.equal(keysRes.body.accountingAvailable, false);
    assert.equal(keysRes.body.health.ready, true);
    assert.equal(keysRes.body.providers.length, 1);
    assert.equal(keysRes.body.providers[0].keys[0].state, "ENABLED");
    assert.equal(keysRes.body.providers[0].keys[1].state, "RESERVE");
    assert.equal(keysRes.body.providers[0].keys[1].exhausted.reason, "cooldown");
    assert.equal(keysRes.body.routes[0].name, "default");

    for (const unsupportedView of ["consumers", "usage", "logs", "switches"]) {
      const sub = await call(`view=${unsupportedView}`);
      assert.equal(sub.status, 200);
      assert.equal(sub.body.available, false);
      assert.equal(sub.body.reason, "unsupported_by_gateway");
    }
  } finally {
    arServer.close();
  }
});

test("no client code reads the gateway settings or imports the server module", async () => {
  const dir = path.join(process.cwd(), "app", "manage");
  for (const name of await readdir(dir)) {
    if (!/\.tsx?$/.test(name)) continue;
    const source = await readFile(path.join(dir, name), "utf8");
    assert.ok(!/PI_WEB_MODEL_GATEWAY|lib\/model-gateway/.test(source), name);
  }
});
