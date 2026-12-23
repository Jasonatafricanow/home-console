import assert from "node:assert/strict";
import test from "node:test";

const { forgetSessionMemory, memoryConfig, MemoryForgetError } = await import("./memory-forget.ts");

const config = { url: "http://mrmem", token: "t", scopes: [{ scope: "agent-runtime", collection: "memory" }] };

test("not configured: nothing is called and nothing is forgotten", async () => {
  assert.equal(memoryConfig({}), null);
  assert.equal(memoryConfig({ PI_WEB_MRMEM_URL: "http://x" }), null); // no scope named
  assert.equal(memoryConfig({ PI_WEB_MRMEM_URL: "http://x", PI_WEB_MRMEM_SCOPES: "a/b" }, []), null); // agent with empty scopes
  assert.deepEqual(memoryConfig({ PI_WEB_MRMEM_URL: "http://x", PI_WEB_MRMEM_SCOPES: "a/b" }, ["assistant/mem"])?.scopes, [{ scope: "assistant", collection: "mem" }]);
  const res = await forgetSessionMemory(["s"], { dryRun: true, config: null, fetchImpl: () => assert.fail("called") });
  assert.deepEqual(res, { configured: false, scopes: [], count: 0, items: [], detached: [] });
});

test("asks each scope per session and passes dry_run through", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body), auth: init.headers.Authorization });
    return new Response(JSON.stringify({ count: 1, items: [{ id: "m1", text: "a note" }] }), { status: 200 });
  };
  const res = await forgetSessionMemory(["s1", "s1", "s2"], { dryRun: true, config, fetchImpl });
  assert.deepEqual(calls.map((c) => c.body), [
    { scope: "agent-runtime", collection: "memory", session_id: "s1", dry_run: true },
    { scope: "agent-runtime", collection: "memory", session_id: "s2", dry_run: true },
  ]);
  assert.equal(calls[0].url, "http://mrmem/forget");
  assert.equal(calls[0].auth, "Bearer t");
  assert.deepEqual(res.scopes, ["agent-runtime/memory"]);
  assert.equal(res.count, 1); // the same entry cited by both sessions counts once
});

test("an unreachable or refusing service throws, so the caller keeps the session", async () => {
  await assert.rejects(forgetSessionMemory(["s"], { dryRun: false, config, fetchImpl: async () => { throw new Error("ECONNREFUSED"); } }), MemoryForgetError);
  await assert.rejects(forgetSessionMemory(["s"], { dryRun: false, config, fetchImpl: async () => new Response("{}", { status: 403 }) }), MemoryForgetError);
});

test("an entry other sessions back is kept; one backed only by sessions all going is counted as deleted", async () => {
  const fetchImpl = async (_url, init) => {
    const { session_id } = JSON.parse(init.body);
    const other = session_id === "parent" ? "child" : "parent";
    return new Response(JSON.stringify({
      items: [],
      detached: [
        { id: "family-only", text: "f", sources: [{ session_id: other }] },
        { id: "shared", text: "s", sources: [{ session_id: "elsewhere" }] },
      ],
    }), { status: 200 });
  };
  const one = await forgetSessionMemory(["parent"], { dryRun: true, config, fetchImpl });
  assert.deepEqual([one.items.map((i) => i.id), one.detached.map((i) => i.id)], [[], ["family-only", "shared"]]);
  const both = await forgetSessionMemory(["parent", "child"], { dryRun: true, config, fetchImpl });
  assert.deepEqual([both.items.map((i) => i.id), both.detached.map((i) => i.id)], [["family-only"], ["shared"]]);
});

test("agents() resolves explicit, empty, omitted, and legacy single-agent memory scopes", async () => {
  const { agents } = await import("./agents.ts");
  const multiEnv = {
    PI_WEB_MRMEM_URL: "http://mrmem",
    PI_WEB_MRMEM_SCOPES: "global-pi/memory",
    CONSOLE_AGENTS: JSON.stringify([
      { id: "a", name: "A", sessionsDir: "/tmp/a", memoryScopes: ["a-pi/memory"] },
      { id: "b", name: "B", sessionsDir: "/tmp/b", memoryScopes: ["b-pi/memory"] },
      { id: "c", name: "C", sessionsDir: "/tmp/c", memoryScopes: [] },
      { id: "d", name: "D", sessionsDir: "/tmp/d" },
    ]),
  };
  const list = agents(multiEnv);
  assert.deepEqual(memoryConfig(multiEnv, list[0].memoryScopes)?.scopes, [{ scope: "a-pi", collection: "memory" }]);
  assert.deepEqual(memoryConfig(multiEnv, list[1].memoryScopes)?.scopes, [{ scope: "b-pi", collection: "memory" }]);
  assert.equal(memoryConfig(multiEnv, list[2].memoryScopes), null);
  assert.deepEqual(memoryConfig(multiEnv, list[3].memoryScopes)?.scopes, [{ scope: "global-pi", collection: "memory" }]);

  const legacyEnv = { PI_WEB_MRMEM_URL: "http://mrmem", PI_WEB_MRMEM_SCOPES: "agent-runtime/memory" };
  const [single] = agents(legacyEnv);
  assert.deepEqual(memoryConfig(legacyEnv, single.memoryScopes)?.scopes, [{ scope: "agent-runtime", collection: "memory" }]);
});

test("multi-scope partial failure preserves completed and failed per-scope counts", async () => {
  const multiConfig = {
    url: "http://mrmem",
    token: "t",
    scopes: [
      { scope: "a", collection: "memory" },
      { scope: "b", collection: "memory" },
      { scope: "c", collection: "memory" },
    ],
  };
  const calls = [];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push(`${body.scope}/${body.collection}:${body.session_id}`);
    if (body.scope === "a" && body.session_id === "s1") {
      return new Response(JSON.stringify({
        items: [{ id: "m1", text: "from a s1" }],
        detached: [{ id: "d1", text: "shared a", sources: [{ session_id: "elsewhere" }] }],
      }), { status: 200 });
    }
    if (body.scope === "a" && body.session_id === "s2") {
      return new Response(JSON.stringify({ items: [{ id: "m2", text: "from a s2" }], detached: [] }), { status: 200 });
    }
    if (body.scope === "b" && body.session_id === "s1") {
      return new Response(JSON.stringify({ items: [{ id: "m3", text: "from b s1" }], detached: [] }), { status: 200 });
    }
    if (body.scope === "b" && body.session_id === "s2") {
      return new Response("down", { status: 503 });
    }
    assert.fail(`unexpected call after scope b failure: ${body.scope}/${body.session_id}`);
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
  assert.deepEqual(caught.partial.items.map((i) => i.id), ["m1", "m2", "m3"]);
  assert.deepEqual(caught.partial.detached.map((i) => i.id), ["d1"]);
  assert.deepEqual(caught.partial.scopeResults, [
    { scope: "a/memory", status: "done", count: 2, detachedCount: 1 },
    { scope: "b/memory", status: "failed", count: 1, detachedCount: 0, error: "HTTP 503" },
    { scope: "c/memory", status: "pending", count: 0, detachedCount: 0 },
  ]);
});
