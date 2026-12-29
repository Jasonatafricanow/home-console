import assert from "node:assert/strict";
import test from "node:test";

const { forgetSessionMemory, memoryConfig, parseMemoryScopes, MemoryForgetError } = await import("./memory-forget.ts");

const config = {
  url: "http://mrmem",
  token: "read-tok",
  adminToken: "admin-tok",
  userId: "default",
  scopes: [{ userId: "agent-runtime", scope: "memory", label: "agent-runtime/memory" }],
};

test("not configured or empty session_id: fail-safe behavior", async () => {
  assert.equal(memoryConfig({}), null);
  assert.equal(memoryConfig({ PI_WEB_MRMEM_URL: "http://x" }), null); // no scope named
  assert.equal(memoryConfig({ PI_WEB_MRMEM_URL: "http://x", PI_WEB_MRMEM_SCOPES: "a/b" }, []), null); // agent with empty scopes
  assert.deepEqual(
    memoryConfig({ PI_WEB_MRMEM_URL: "http://x", PI_WEB_MRMEM_SCOPES: "a/b" }, ["assistant/mem"])?.scopes,
    [{ userId: "assistant", scope: "mem", label: "assistant/mem" }],
  );
  assert.deepEqual(
    parseMemoryScopes({ PI_WEB_MRMEM_USER_ID: "primary-user", PI_WEB_MRMEM_SCOPES: "personal, primary-user/*" }),
    [
      { userId: "primary-user", scope: "personal", label: "personal" },
      { userId: "primary-user", scope: undefined, label: "primary-user/*" },
    ],
  );
  const res = await forgetSessionMemory(["s"], { dryRun: true, config: null, fetchImpl: () => assert.fail("called") });
  assert.deepEqual(res, { configured: false, scopes: [], count: 0, items: [], detached: [] });

  // Fail-closed: empty/blank session_id must NEVER reach /v1/memory/purge (would trigger whole-tenant wipe).
  await assert.rejects(
    forgetSessionMemory(["   "], { dryRun: false, config, fetchImpl: () => assert.fail("must not call fetch") }),
    MemoryForgetError,
  );
});

test("dryRun: true queries TrueSpan POST /v1/memory/session_search with read token", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body), auth: init.headers.Authorization });
    return new Response(
      JSON.stringify({
        engine_mode: "truespan_v41",
        total_hits: 2,
        windows: [
          {
            session_id: JSON.parse(init.body).session_id,
            turns: [
              { msg_id: "m1", span_ids: ["sp_shared", `sp_${JSON.parse(init.body).session_id}`], text: "remember this fact" },
            ],
          },
        ],
      }),
      { status: 200 },
    );
  };
  const res = await forgetSessionMemory(["s1", "s1", "s2"], { dryRun: true, config, fetchImpl });
  assert.deepEqual(calls.map((c) => c.url), [
    "http://mrmem/v1/memory/session_search",
    "http://mrmem/v1/memory/session_search",
  ]);
  assert.deepEqual(calls.map((c) => c.body), [
    { user_id: "agent-runtime", scope: "memory", session_id: "s1", limit: 100, max_chars: 64000 },
    { user_id: "agent-runtime", scope: "memory", session_id: "s2", limit: 100, max_chars: 64000 },
  ]);
  assert.equal(calls[0].auth, "Bearer read-tok");
  assert.deepEqual(res.scopes, ["agent-runtime/memory"]);
  assert.equal(res.count, 3); // sp_shared deduplicated across s1 and s2 + sp_s1 + sp_s2
});

test("dryRun: false calls TrueSpan POST /v1/memory/purge with adminToken and strict_retract_contaminated_sb: true", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, body, auth: init.headers.Authorization });
    return new Response(
      JSON.stringify({
        status: "ok",
        user_id: body.user_id,
        purged_spans: 2,
        purged_sbs: 1,
        trimmed_sbs: 1,
      }),
      { status: 200 },
    );
  };
  const res = await forgetSessionMemory(["sess-42"], { dryRun: false, config, fetchImpl });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "http://mrmem/v1/memory/purge");
  assert.equal(calls[0].auth, "Bearer admin-tok");
  assert.deepEqual(calls[0].body, {
    user_id: "agent-runtime",
    scope: "memory",
    session_id: "sess-42",
    strict_retract_contaminated_sb: true,
  });
  assert.equal(res.count, 2);
  assert.equal(res.detached.length, 1);
  assert.deepEqual(res.scopeResults, [
    {
      scope: "agent-runtime/memory",
      status: "done",
      count: 2,
      detachedCount: 1,
      purgedSpans: 2,
      purgedSbs: 1,
      trimmedSbs: 1,
    },
  ]);
});

test("an unreachable or refusing service throws MemoryForgetError, so the caller keeps the session", async () => {
  await assert.rejects(
    forgetSessionMemory(["s"], { dryRun: false, config, fetchImpl: async () => { throw new Error("ECONNREFUSED"); } }),
    MemoryForgetError,
  );
  await assert.rejects(
    forgetSessionMemory(["s"], { dryRun: false, config, fetchImpl: async () => new Response("{}", { status: 403 }) }),
    MemoryForgetError,
  );
});

test("agents() resolves explicit, empty, omitted, and legacy single-agent memory scopes", async () => {
  const { agents } = await import("./agents.ts");
  const multiEnv = {
    PI_WEB_MRMEM_URL: "http://mrmem",
    PI_WEB_MRMEM_TOKEN: "tok-rw",
    PI_WEB_MRMEM_ADMIN_TOKEN: "tok-admin",
    PI_WEB_MRMEM_SCOPES: "global-pi/memory",
    CONSOLE_AGENTS: JSON.stringify([
      { id: "a", name: "A", sessionsDir: "/tmp/a", memoryScopes: ["a-pi/memory"] },
      { id: "b", name: "B", sessionsDir: "/tmp/b", memoryScopes: ["b-pi/memory"] },
      { id: "c", name: "C", sessionsDir: "/tmp/c", memoryScopes: [] },
      { id: "d", name: "D", sessionsDir: "/tmp/d" },
    ]),
  };
  const list = agents(multiEnv);
  assert.deepEqual(memoryConfig(multiEnv, list[0].memoryScopes)?.scopes, [{ userId: "a-pi", scope: "memory", label: "a-pi/memory" }]);
  assert.deepEqual(memoryConfig(multiEnv, list[1].memoryScopes)?.scopes, [{ userId: "b-pi", scope: "memory", label: "b-pi/memory" }]);
  assert.equal(memoryConfig(multiEnv, list[2].memoryScopes), null);
  assert.deepEqual(memoryConfig(multiEnv, list[3].memoryScopes)?.scopes, [{ userId: "global-pi", scope: "memory", label: "global-pi/memory" }]);
  assert.equal(memoryConfig(multiEnv, list[0].memoryScopes)?.adminToken, "tok-admin");

  const legacyEnv = { PI_WEB_MRMEM_URL: "http://mrmem", PI_WEB_MRMEM_SCOPES: "agent-runtime/memory" };
  const [single] = agents(legacyEnv);
  assert.deepEqual(memoryConfig(legacyEnv, single.memoryScopes)?.scopes, [
    { userId: "agent-runtime", scope: "memory", label: "agent-runtime/memory" },
  ]);
});

test("multi-scope partial failure preserves completed and failed per-scope counts", async () => {
  const multiConfig = {
    url: "http://mrmem",
    token: "t",
    scopes: [
      { userId: "a", scope: "memory", label: "a/memory" },
      { userId: "b", scope: "memory", label: "b/memory" },
      { userId: "c", scope: "memory", label: "c/memory" },
    ],
  };
  const calls = [];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push(`${body.user_id}/${body.scope}:${body.session_id}`);
    if (body.user_id === "a" && body.session_id === "s1") {
      return new Response(JSON.stringify({ status: "ok", purged_spans: 1, purged_sbs: 1, trimmed_sbs: 1 }), { status: 200 });
    }
    if (body.user_id === "a" && body.session_id === "s2") {
      return new Response(JSON.stringify({ status: "ok", purged_spans: 1, purged_sbs: 1, trimmed_sbs: 0 }), { status: 200 });
    }
    if (body.user_id === "b" && body.session_id === "s1") {
      return new Response(JSON.stringify({ status: "ok", purged_spans: 1, purged_sbs: 1, trimmed_sbs: 0 }), { status: 200 });
    }
    if (body.user_id === "b" && body.session_id === "s2") {
      return new Response("down", { status: 503 });
    }
    assert.fail(`unexpected call after scope b failure: ${body.user_id}/${body.scope}`);
  };

  let caught;
  try {
    await forgetSessionMemory(["s1", "s2"], { dryRun: false, config: multiConfig, fetchImpl });
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof MemoryForgetError);
  assert.deepEqual(calls, ["a/memory:s1", "a/memory:s2", "b/memory:s1", "b/memory:s2"]);
  assert.ok(caught.partial);
  assert.equal(caught.partial.count, 3);
  assert.equal(caught.partial.detached.length, 1);
  assert.deepEqual(caught.partial.scopeResults, [
    { scope: "a/memory", status: "done", count: 2, detachedCount: 1, purgedSpans: 2, purgedSbs: 2, trimmedSbs: 1 },
    { scope: "b/memory", status: "failed", count: 1, detachedCount: 0, purgedSpans: 1, purgedSbs: 1, trimmedSbs: 0, error: "HTTP 503" },
    { scope: "c/memory", status: "pending", count: 0, detachedCount: 0 },
  ]);
});
