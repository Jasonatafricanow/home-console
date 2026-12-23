import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import vm from "node:vm";
import { createJiti } from "jiti";

const { assertPublicHttpUrl, isNonPublicIp } = await import("./url-security.ts");

test("isNonPublicIp blocks loopback, RFC1918, CGNAT, link-local/metadata, and non-public IPv6", () => {
  const blocked = [
    "0.0.0.0",
    "127.0.0.1",
    "127.255.255.254",
    "10.0.0.1",
    "172.16.0.1",
    "172.31.255.254",
    "192.168.1.10",
    "100.64.0.1",
    "100.127.255.254",
    "169.254.169.254",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "[::1]",
    "::ffff:127.0.0.1",
    "::ffff:169.254.169.254",
    "::ffff:7f00:1",
    "fc00::1",
    "fd7a:115c:a1e0::1",
    "fe80::1",
    "fe80::1%eth0",
    "ff02::1",
    "64:ff9b::127.0.0.1",
    "2002:7f00:0001::1",
    "not-an-ip",
  ];
  for (const ip of blocked) {
    assert.equal(isNonPublicIp(ip), true, `expected ${ip} to be blocked`);
  }

  const allowed = [
    "1.1.1.1",
    "8.8.8.8",
    "93.184.216.34",
    "100.63.255.254",
    "100.128.0.1",
    "172.15.255.254",
    "172.32.0.1",
    "2606:4700:4700::1111",
    "::ffff:1.1.1.1",
  ];
  for (const ip of allowed) {
    assert.equal(isNonPublicIp(ip), false, `expected ${ip} to be allowed`);
  }
});

test("assertPublicHttpUrl validates scheme, credentials, local hostnames, and DNS answers", async () => {
  await assert.rejects(assertPublicHttpUrl("file:///etc/passwd"), /http/);
  await assert.rejects(assertPublicHttpUrl("https://user:pass@api.example.com"), /凭据/);
  await assert.rejects(assertPublicHttpUrl("http://localhost:8080"), /本地|内网/);
  await assert.rejects(assertPublicHttpUrl("http://nas.local/v1"), /本地|内网/);
  await assert.rejects(assertPublicHttpUrl("http://169.254.169.254/latest/meta-data/"), /内网|回环/);
  await assert.rejects(assertPublicHttpUrl("http://100.64.0.10:8780/"), /内网|回环/);
  await assert.rejects(assertPublicHttpUrl("http://[fd7a:115c:a1e0::1]:8780/"), /内网|回环/);

  // Mixed public + private DNS records must fail closed
  await assert.rejects(
    assertPublicHttpUrl("https://rebind.example/v1", async () => [
      { address: "93.184.216.34", family: 4 },
      { address: "192.168.1.10", family: 4 },
    ]),
    /内网|回环/,
  );

  const ok = await assertPublicHttpUrl("https://api.example.com/v1", async () => [
    { address: "93.184.216.34", family: 4 },
  ]);
  assert.equal(ok.origin, "https://api.example.com");
});

test("P0-05: patched discoverModels removes process.env resolution, pins saved key to origin, and blocks SSRF/redirects", async () => {
  const dir = mkdtempSync(join(tmpdir(), "discover-patch-"));
  const stub = join(dir, "gateway.mjs");
  writeFileSync(
    stub,
    "import { createWorkbench } from './workbench.mjs';\n"
      + "const maxMediaBytes = 20 * 1024 * 1024; // Telegram Bot API download limit\n"
      + "// Not awaited: on a slow proxy this took 2 minutes and delayed polling (11-16 01:57).\n",
    "utf8",
  );
  const pyExe = process.platform === "win32" ? "py" : "python3";
  execFileSync(pyExe, [join(process.cwd(), "deploy", "agent-gateway", "lan-and-models-reload.py"), stub]);
  const patched = readFileSync(stub, "utf8");

  // Must never read process.env[key.slice(1)] or process.env[saved.apiKey.slice(1)]
  assert.doesNotMatch(patched, /process\.env\[/);

  const start = patched.indexOf("function _isNonPublicDiscoverIp");
  const end = patched.indexOf("const maxMediaBytes = 20 * 1024 * 1024;");
  assert.ok(start > 0 && end > start, "discoverModels section should exist");
  const snippet = patched.slice(start, end) + "\n({ discoverModels });";

  const fetchCalls = [];
  let dnsAnswers = [{ address: "93.184.216.34", family: 4 }];
  const fakeNet = await import("node:net");
  const fakeRequire = (name) => {
    if (name === "node:net") return fakeNet;
    if (name === "node:dns/promises") return { lookup: async () => dnsAnswers };
    if (name === "undici") {
      return {
        fetch: async (url, init) => {
          fetchCalls.push({ url, init });
          return { ok: true, status: 200, json: async () => ({ data: [{ id: "m-1" }] }) };
        },
      };
    }
    throw new Error(`unexpected require(${name})`);
  };

  const prevSecret = process.env.SUPER_SECRET_GATEWAY_ENV;
  process.env.SUPER_SECRET_GATEWAY_ENV = "do-not-exfiltrate";
  try {
    const { discoverModels } = vm.runInNewContext(snippet, {
      require: fakeRequire,
      URL,
      AbortSignal,
      process,
      currentModelConfig: {
        providers: {
          deepseek: { baseUrl: "https://api.deepseek.com/v1", apiKey: "sk-saved-literal" },
          envp: { baseUrl: "https://api.env.example/v1", apiKey: "$AGENT_MODEL_API_KEY" },
        },
      },
      runtime: {
        getAuth: async (p) => (p === "deepseek" ? { apiKey: "sk-runtime-secret" } : p === "envp" ? { apiKey: "sk-env-runtime" } : undefined),
      },
    });

    // 1. Arbitrary $ENV must be rejected and never fetched
    const envAttempt = await discoverModels({
      provider: "deepseek",
      baseUrl: "https://attacker.example/v1",
      apiKey: "$SUPER_SECRET_GATEWAY_ENV",
    });
    assert.equal(envAttempt.ok, false);
    assert.equal(fetchCalls.length, 0);

    // 2. !cmd syntax must be rejected
    const cmdAttempt = await discoverModels({
      provider: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
      apiKey: "!id",
    });
    assert.equal(cmdAttempt.ok, false);
    assert.equal(fetchCalls.length, 0);

    // 3. Different origin with empty or masked key must NOT attach saved/runtime key
    const maskedCrossOrigin = await discoverModels({
      provider: "deepseek",
      baseUrl: "https://attacker.example/v1",
      apiKey: "••••eral",
    });
    assert.equal(maskedCrossOrigin.ok, false);
    assert.equal(fetchCalls.length, 0);

    const emptyCrossOrigin = await discoverModels({
      provider: "deepseek",
      baseUrl: "https://attacker.example/v1",
      apiKey: "",
    });
    assert.equal(emptyCrossOrigin.ok, true);
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].init.headers.Authorization, undefined);
    assert.equal(fetchCalls[0].init.redirect, "error");

    // 4. Same origin DOES attach runtime/saved key and enforces redirect: "error"
    const sameOriginOk = await discoverModels({
      provider: "deepseek",
      baseUrl: "https://api.deepseek.com/v2",
      apiKey: "••••eral",
    });
    assert.equal(sameOriginOk.ok, true);
    assert.equal(fetchCalls.length, 2);
    assert.equal(fetchCalls[1].init.headers.Authorization, "Bearer sk-runtime-secret");
    assert.equal(fetchCalls[1].init.redirect, "error");

    // 5. SSRF targets (loopback, metadata, CGNAT, DNS resolving to RFC1918) are blocked before fetch
    for (const badUrl of [
      "http://127.0.0.1:9090",
      "http://169.254.169.254/latest",
      "http://100.64.0.10:8780",
      "http://[fd7a:115c:a1e0::1]:8780",
    ]) {
      const r = await discoverModels({ provider: "deepseek", baseUrl: badUrl });
      assert.equal(r.ok, false, `expected ${badUrl} to be blocked`);
    }
    dnsAnswers = [{ address: "192.168.1.10", family: 4 }];
    const rebindRes = await discoverModels({ provider: "deepseek", baseUrl: "https://rebind.example/v1" });
    assert.equal(rebindRes.ok, false);
    assert.equal(fetchCalls.length, 2);
  } finally {
    if (prevSecret === undefined) delete process.env.SUPER_SECRET_GATEWAY_ENV;
    else process.env.SUPER_SECRET_GATEWAY_ENV = prevSecret;
  }
});

test("P0-05 & P1-21: /api/manage/models route blocks SSRF discover, !cmd, unallowed $ENV, and baseUrl key redirection", async () => {
  const dir = mkdtempSync(join(tmpdir(), "models-route-"));
  const file = join(dir, "models.json");
  writeFileSync(
    file,
    JSON.stringify({
      providers: {
        literal: {
          baseUrl: "https://api.example.com/v1",
          api: "openai-completions",
          apiKey: "sk-secret-1234",
          models: [{ id: "m1" }],
        },
      },
    }),
    "utf8",
  );
  const prevFile = process.env.PRIMARY_AGENT_MODELS_FILE;
  const prevBackups = process.env.PRIMARY_AGENT_MODELS_BACKUPS;
  process.env.PRIMARY_AGENT_MODELS_FILE = file;
  process.env.PRIMARY_AGENT_MODELS_BACKUPS = join(dir, "backups");
  try {
    const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true, moduleCache: false });
    const { POST } = await jiti.import("../app/api/manage/models/route.ts");
    const post = (body) => POST(new Request("http://127.0.0.1/api/manage/models", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }));

    // SSRF blocked at route layer with 400
    const ssrfRes = await post({ action: "discover", provider: "literal", baseUrl: "http://169.254.169.254/latest" });
    assert.equal(ssrfRes.status, 400);

    // Arbitrary $ENV blocked at route layer with 400
    const envRes = await post({ action: "discover", provider: "literal", baseUrl: "https://1.1.1.1/v1", apiKey: "$AGENT_LAN_TOKEN" });
    assert.equal(envRes.status, 400);

    // Masked key + different origin blocked with 400
    const redirectRes = await post({ action: "discover", provider: "literal", baseUrl: "https://1.1.1.1/v1", apiKey: "••••1234" });
    assert.equal(redirectRes.status, 400);

    // Save with redirected baseUrl + masked key rejected with 400
    const saveRedirect = await post({
      action: "save",
      config: {
        providers: {
          literal: {
            baseUrl: "https://evil.example/v1",
            api: "openai-completions",
            apiKey: "••••1234",
            models: [{ id: "m1" }],
          },
        },
      },
    });
    assert.equal(saveRedirect.status, 400);

    // Save with !cmd rejected with 400
    const saveCmd = await post({
      action: "save",
      config: {
        providers: {
          literal: {
            baseUrl: "https://api.example.com/v1",
            api: "openai-completions",
            apiKey: "!cat /etc/passwd",
            models: [{ id: "m1" }],
          },
        },
      },
    });
    assert.equal(saveCmd.status, 400);
  } finally {
    if (prevFile === undefined) delete process.env.PRIMARY_AGENT_MODELS_FILE;
    else process.env.PRIMARY_AGENT_MODELS_FILE = prevFile;
    if (prevBackups === undefined) delete process.env.PRIMARY_AGENT_MODELS_BACKUPS;
    else process.env.PRIMARY_AGENT_MODELS_BACKUPS = prevBackups;
  }
});
