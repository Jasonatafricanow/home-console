import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const { mihomo } = await import("./network-console.ts");
const cfg = await import("./mihomo-config.ts");
const imp = await import("./mihomo-import.ts");
const fz = await import("./mihomo-fuse.ts");

// Same shape as the NAS's config.yaml, with made-up secrets.
const CONFIG = `allow-lan: true
mode: rule
external-controller: 0.0.0.0:9090
secret: s3cret-value
tun:
  enable: true
  device: utun
  exclude-interface:
  - br-stock
  route-exclude-address:
  - 192.168.1.0/24
  - 100.64.0.0/10
proxy-providers:
  london:
    type: file
    path: ./london.yaml
proxy-groups:
- name: 🚀 节点选择
  type: select
  proxies:
  - Auto
  - Reality-London-8008
  - DIRECT
  use:
  - london
- name: Auto
  type: fallback
  use:
  - london
rules:
- GEOIP,CN,DIRECT,no-resolve
- AND,((DOMAIN,a.com),(NETWORK,UDP)),REJECT
- MATCH,🚀 节点选择
proxies:
- name: Reality-London-8008
  type: vless
  server: 203.0.113.7
  port: 8008
  uuid: 11111111-2222-3333-4444-555555555555
  reality-opts:
    public-key: PUBKEYPUBKEY
    short-id: abcd
  interface-name: enp1s0
`;

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "mihomo-ops-"));
  const file = join(dir, "config.yaml");
  writeFileSync(file, CONFIG);
  Object.assign(process.env, {
    PI_WEB_MIHOMO_URL: "http://mihomo.test:9090", PI_WEB_MIHOMO_SECRET: "ctl",
    PI_WEB_MIHOMO_CONFIG_FILE: file, PI_WEB_MIHOMO_BACKUPS: join(dir, "backups"), PI_WEB_MIHOMO_FUSE_STATE: join(dir, "fuse.json"),
  });
  return { dir, file };
}

/** A fake controller: records calls; PUT /configs accepts or rejects; /configs reports the running TUN. */
function fakeController({ rejectPayload = false, runningExcludes = ["br-stock"], group } = {}) {
  const calls = [];
  const state = { group: group ?? { type: "Selector", now: "Auto", all: ["Auto", "Reality-London-8008", "DIRECT"] } };
  globalThis.fetch = async (url, init = {}) => {
    const path = String(url).replace("http://mihomo.test:9090", "");
    const method = init.method ?? "GET";
    calls.push({ method, path, body: init.body ? JSON.parse(init.body) : undefined, auth: init.headers?.Authorization });
    const json = (status, body) => new Response(body === undefined ? null : JSON.stringify(body), { status });
    if (method === "PUT" && path === "/configs") return rejectPayload ? json(400, { message: "proxy group 🚀: bad" }) : json(204);
    if (path === "/version") return json(200, { version: "v1.19.34" });
    if (path === "/configs") return json(200, { tun: { enable: true, "exclude-interface": runningExcludes } });
    if (path.startsWith("/proxies/")) {
      if (method === "PUT") { state.group.now = JSON.parse(init.body).name; return json(204); }
      return json(200, state.group);
    }
    return json(404, { message: "no" });
  };
  return { calls, state };
}
const deps = { call: mihomo, sleep: async () => {}, healthTries: 2 };

test("masking hides secrets both ways and refuses placeholders the file never had", () => {
  const extra = "- {name: x, type: ss, password: \"p,w\", server: h, port: 1}\n"
    + "  secret: my{pass\n"
    + "  password: \"abc #123\" # comment {x}\n";
  const providerWithPathToken = CONFIG.replace(
    "    path: ./london.yaml",
    "    path: ./london.yaml\n  sub:\n    type: http\n    url: https://sub.example/link/path-secret-token\n    health-check:\n      enable: true\n      url: https://cp.cloudflare.com/generate_204\n  flowsub: { type: http, url: https://sub.example/flow/token2, health-check: { url: http://www.gstatic.com/generate_204 } }",
  );
  const { text, secrets } = cfg.maskYaml(providerWithPathToken + extra);
  for (const s of ["s3cret-value", "11111111-2222", "PUBKEYPUBKEY", "abcd", "p,w", "my{pass", "abc #123", "path-secret-token", "flow/token2"]) assert.ok(!text.includes(s), s);
  assert.ok(text.includes("https://cp.cloudflare.com/generate_204"));
  assert.ok(text.includes("http://www.gstatic.com/generate_204"));
  assert.ok(text.includes("# comment {x}"));
  assert.equal(cfg.unmaskYaml(text, secrets), providerWithPathToken + extra);
  assert.throws(() => cfg.unmaskYaml("secret: <hidden:000000000000>", secrets), /未知的隐藏值/);
});

test("ruleTarget handles braced regex rules and rejected applies skip creating backups", async () => {
  assert.equal(cfg.ruleTarget("DOMAIN-REGEX,^foo.{1,3}bar$,🚀 节点选择"), "🚀 节点选择");
  const { dir } = setup();
  const withRegex = CONFIG.replace("- MATCH,🚀 节点选择", "- DOMAIN-REGEX,^foo.{1,3}bar$,🚀 节点选择\n- MATCH,🚀 节点选择");
  assert.deepEqual(cfg.checkConfig(withRegex, CONFIG).errors, []);

  fakeController({ rejectPayload: true });
  const p = cfg.prepareDraft(CONFIG.replace("allow-lan: true", "allow-lan: true\nlog-level: info"), "t");
  const r = await cfg.applyDraft(p.id, false, deps);
  assert.equal(r.stage, "rejected");
  assert.equal(r.backup, undefined);
  assert.deepEqual(cfg.listBackups({ PI_WEB_MIHOMO_BACKUPS: join(dir, "backups") }), []);
});

test("checks refuse dropping br-stock, route excludes, controller or secret; references are resolved", () => {
  setup();
  assert.deepEqual(cfg.checkConfig(CONFIG, CONFIG).errors, []);
  const noStock = CONFIG.replace("  exclude-interface:\n  - br-stock\n", "");
  assert.match(cfg.checkConfig(noStock, CONFIG).errors.join(), /br-stock/);
  // br-stock is required even when the current file lacks it.
  assert.match(cfg.checkConfig(noStock, noStock).errors.join(), /br-stock/);
  assert.match(cfg.checkConfig(CONFIG.replace("  - 100.64.0.0/10\n", ""), CONFIG).errors.join(), /100\.64/);
  assert.match(cfg.checkConfig(CONFIG.replace("0.0.0.0:9090", "127.0.0.1:9090"), CONFIG).errors.join(), /external-controller/);
  assert.match(cfg.checkConfig(CONFIG.replace("s3cret-value", "other"), CONFIG).errors.join(), /secret/);
  assert.match(cfg.checkConfig(CONFIG.replace("MATCH,🚀 节点选择", "MATCH,Nope"), CONFIG).errors.join(), /Nope/);
  assert.match(cfg.checkConfig(CONFIG.replace("mode: rule", "mode: global"), CONFIG).warnings.join(), /模式/);
  assert.match(cfg.checkConfig("a: [", CONFIG).errors.join(), /YAML/);
});

test("apply: mihomo first, then the file; a backup is kept", async () => {
  const { file } = setup();
  const { calls } = fakeController();
  const next = CONFIG.replace("allow-lan: true", "allow-lan: true\nlog-level: info");
  const p = cfg.prepareDraft(next, "t");
  assert.ok(p.id && p.diff.some((l) => l === "+ log-level: info"));
  assert.ok(!p.diff.join("\n").includes("s3cret"));
  const r = await cfg.applyDraft(p.id, false, deps);
  assert.equal(r.ok, true);
  assert.equal(readFileSync(file, "utf8"), next);
  assert.equal(cfg.readBackup(r.backup), CONFIG);
  assert.equal(calls[0].method, "PUT");
  assert.equal(calls[0].body.payload, next);
  assert.equal(calls[0].auth, "Bearer ctl");
});

test("apply: a config mihomo rejects changes nothing", async () => {
  const { file } = setup();
  const { calls } = fakeController({ rejectPayload: true });
  const p = cfg.prepareDraft(CONFIG.replace("allow-lan: true", "allow-lan: true\nlog-level: info"), "t");
  const r = await cfg.applyDraft(p.id, false, deps);
  assert.equal(r.stage, "rejected");
  assert.equal(readFileSync(file, "utf8"), CONFIG);
  assert.equal(calls.filter((c) => c.method === "PUT").length, 1);
});

test("apply: unhealthy after reload → old payload re-applied, file untouched", async () => {
  const { file } = setup();
  const { calls } = fakeController({ runningExcludes: [] });
  const p = cfg.prepareDraft(CONFIG.replace("allow-lan: true", "allow-lan: true\nlog-level: info"), "t");
  const r = await cfg.applyDraft(p.id, false, deps);
  assert.equal(r.stage, "unhealthy");
  const puts = calls.filter((c) => c.method === "PUT");
  assert.equal(puts.length, 2);
  assert.equal(puts[1].body.payload, CONFIG);
  assert.equal(readFileSync(file, "utf8"), CONFIG);
});

test("apply: refused when the file changed after prepare, or warnings are not acknowledged", async () => {
  const { file } = setup();
  fakeController();
  const p = cfg.prepareDraft(CONFIG.replace("mode: rule", "mode: global"), "t");
  await assert.rejects(cfg.applyDraft(p.id, false, deps), /警告/);
  writeFileSync(file, CONFIG + "\n");
  await assert.rejects(cfg.applyDraft(p.id, true, deps), /被改过/);
  assert.equal(cfg.prepareDraft(CONFIG.replace("  - br-stock\n", ""), "t").id, null);
});

test("share links and Clash YAML parse into mihomo proxies", () => {
  const vless = "vless://uuid-1@ex.com:443?security=reality&sni=a.com&fp=chrome&pbk=PK&sid=01&flow=xtls-rprx-vision&type=tcp#%E4%BC%A6%E6%95%A6";
  const vmess = "vmess://" + Buffer.from(JSON.stringify({ ps: "vm", add: "v.com", port: "8443", id: "u2", net: "ws", path: "/w", host: "h.com", tls: "tls" })).toString("base64");
  const ss = "ss://" + Buffer.from("aes-128-gcm:pw").toString("base64") + "@s.com:8388#ss1";
  const { nodes, errors } = imp.parseNodes([vless, vmess, ss, "trojan://pw@t.com:443?sni=t.com#tj", "hy2://pw@h.com:8443?sni=h.com#hy"].join("\n"));
  assert.deepEqual(errors, []);
  assert.equal(nodes[0].name, "伦敦");
  assert.deepEqual(nodes[0]["reality-opts"], { "public-key": "PK", "short-id": "01" });
  assert.equal(nodes[1]["ws-opts"].headers.Host, "h.com");
  assert.equal(nodes[2].cipher, "aes-128-gcm");
  assert.equal(nodes[3].type, "trojan");
  assert.equal(nodes[4].type, "hysteria2");
  const b64sub = Buffer.from([ss, "trojan://pw@t.com:443#tj"].join("\n")).toString("base64");
  assert.equal(imp.parseNodes(b64sub).nodes.length, 2);
  assert.equal(imp.parseNodes("proxies:\n- {name: a, type: ss, server: x, port: 1, cipher: c, password: p}").nodes[0].name, "a");
});

test("merge appends to the select group, skips duplicates, renames collisions, inherits interface-name", () => {
  setup();
  const nodes = [
    { name: "Reality-London-8008", type: "vless", server: "203.0.113.7", port: 8008, uuid: "11111111-2222-3333-4444-555555555555" },
    { name: "Reality-London-8008", type: "trojan", server: "x.com", port: 443, password: "p" },
    { name: "bad" },
  ];
  const m = imp.mergeNodes(CONFIG, nodes, "🚀 节点选择");
  assert.deepEqual(m.added.map((n) => n.name), ["Reality-London-8008 2"]);
  assert.equal(m.skipped.length, 2);
  assert.match(m.text, /interface-name: enp1s0[\s\S]*interface-name: enp1s0/);
  assert.deepEqual(cfg.checkConfig(m.text, CONFIG).errors, []);
  assert.throws(() => imp.mergeNodes(CONFIG, nodes, "Auto"), /不是 select/);
});

test("fuse switches the group and remembers; unfuse puts it back; no double fuse", async () => {
  setup();
  const { state, calls } = fakeController();
  const s = await fz.fuse(mihomo, "🚀 节点选择", "DIRECT");
  assert.equal(s.previous, "Auto");
  assert.equal(state.group.now, "DIRECT");
  assert.ok(calls.some((c) => c.method === "PUT" && c.path === `/proxies/${encodeURIComponent("🚀 节点选择")}`));
  await assert.rejects(fz.fuse(mihomo, "🚀 节点选择", "DIRECT"), /已经在熔断/);
  await fz.unfuse(mihomo);
  assert.equal(state.group.now, "Auto");
  assert.equal(fz.readFuse(), null);
  assert.equal(calls.some((c) => c.path === "/configs"), false);
});

test("a failed switch leaves no fuse state; default group follows MATCH", async () => {
  setup();
  const { state } = fakeController();
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => (init.method === "PUT" ? new Response("{}", { status: 500 }) : real(url, init));
  await assert.rejects(fz.fuse(mihomo, "🚀 节点选择"));
  assert.equal(existsSync(process.env.PI_WEB_MIHOMO_FUSE_STATE), false);
  assert.equal(state.group.now, "Auto");
  assert.equal(fz.defaultFuseGroup([{ name: "A", type: "Selector" }, { name: "B", type: "Selector" }], [{ type: "Match", proxy: "B" }], {}), "B");
});

test("P1-19: unmaskYaml rejects placeholders in comments or non-secret keys, and prepareDraft scrubs secrets from diff", () => {
  setup();
  const { text, secrets } = cfg.maskYaml(CONFIG);
  const [secretId] = [...secrets.entries()].find(([, val]) => val === "s3cret-value");
  const placeholder = `<hidden:${secretId}>`;

  // Comment-only line
  assert.throws(() => cfg.unmaskYaml(`# ${placeholder}\n` + text, secrets), /注释/);
  // Trailing comment on a secret line
  assert.throws(() => cfg.unmaskYaml(`secret: newval # ${placeholder}`, secrets), /注释/);
  // Non-secret block key
  assert.throws(() => cfg.unmaskYaml(text + `\nlog-level: ${placeholder}\n`, secrets), /非密钥/);
  // Non-secret flow key
  assert.throws(() => cfg.unmaskYaml(`- {name: ${placeholder}, type: ss, password: x}`, secrets), /非密钥/);
  // Partial / concatenated placeholder on secret key
  assert.throws(() => cfg.unmaskYaml(`secret: prefix-${placeholder}`, secrets), /独占/);
  // Non-masked health-check URL position
  assert.throws(() => cfg.unmaskYaml(`proxy-providers:\n  sub:\n    health-check:\n      url: ${placeholder}`, secrets), /不会被脱敏/);

  // Defense-in-depth: even if prepareDraft receives text containing a known secret on a non-secret line or comment, diff/errors scrub it
  const leaked = CONFIG.replace("allow-lan: true", "allow-lan: true\n# leaked s3cret-value\nlog-level: 11111111-2222-3333-4444-555555555555");
  const prepared = cfg.prepareDraft(leaked, "scrub-test");
  const diffJoined = prepared.diff.join("\n");
  assert.ok(!diffJoined.includes("s3cret-value"), "secret must be scrubbed from diff");
  assert.ok(!diffJoined.includes("11111111-2222-3333-4444-555555555555"), "uuid must be scrubbed from diff");
  assert.match(diffJoined, /<hidden:[0-9a-f]{12}>/);
});

test("P1-20: fetchSubscription blocks SSRF/redirects, enforces streaming 4 MiB cap, and parseNodes never echoes raw lines", async () => {
  let fetchCalled = 0;
  const trackingFetch = async (url, init) => {
    fetchCalled += 1;
    assert.equal(init.redirect, "error");
    return new Response("proxies: []", { status: 200 });
  };

  // Block non-public literals and DNS resolutions
  for (const bad of [
    "http://127.0.0.1:9090/sub",
    "http://192.168.1.10/sub",
    "http://100.64.0.10:8780/sub",
    "http://169.254.169.254/latest/meta-data/",
    "http://[::1]/sub",
    "http://[fd7a:115c:a1e0::1]/sub",
  ]) {
    await assert.rejects(imp.fetchSubscription(bad, trackingFetch), /内网|回环|本地/);
  }
  await assert.rejects(
    imp.fetchSubscription("https://rebind.example/sub", trackingFetch, async () => [{ address: "10.0.0.5", family: 4 }]),
    /内网|回环/,
  );
  assert.equal(fetchCalled, 0);

  // Public DNS target succeeds and passes redirect: "error"
  const okBody = await imp.fetchSubscription(
    "https://sub.example/list",
    trackingFetch,
    async () => [{ address: "93.184.216.34", family: 4 }],
  );
  assert.equal(okBody, "proxies: []");
  assert.equal(fetchCalled, 1);

  // Reject redirect status if a custom fetch returns 3xx
  await assert.rejects(
    imp.fetchSubscription(
      "https://sub.example/redir",
      async () => new Response("", { status: 302, headers: { Location: "http://127.0.0.1/" } }),
      async () => [{ address: "93.184.216.34", family: 4 }],
    ),
    /重定向/,
  );

  // Streaming 4 MiB cap stops reading before buffering an unbounded response
  let chunksPulled = 0;
  let cancelled = false;
  const hugeStream = new ReadableStream({
    pull(controller) {
      chunksPulled += 1;
      controller.enqueue(new Uint8Array(1024 * 1024)); // 1 MiB per chunk
    },
    cancel() {
      cancelled = true;
    },
  });
  await assert.rejects(
    imp.fetchSubscription(
      "https://sub.example/huge",
      async () => new Response(hugeStream, { status: 200 }),
      async () => [{ address: "93.184.216.34", family: 4 }],
    ),
    /太大/,
  );
  assert.equal(cancelled, true);
  assert.ok(chunksPulled <= 6, `stream should abort immediately past 4 MiB, pulled ${chunksPulled} chunks`);

  // parseNodes must never echo raw response lines in errors
  const secretLine = "TOP_SECRET_INTERNAL_RESPONSE_LINE_987654321";
  const parsedPlain = imp.parseNodes(`${secretLine}\nnot-a-link-2\nvless://u@ex.com:443#ok`);
  assert.ok(!parsedPlain.errors.join("\n").includes(secretLine));
  assert.ok(!parsedPlain.errors.join("\n").includes("not-a-link-2"));

  const parsedBadYaml = imp.parseNodes(`secret_leak: [${secretLine}`);
  assert.ok(!parsedBadYaml.errors.join("\n").includes(secretLine));
});
