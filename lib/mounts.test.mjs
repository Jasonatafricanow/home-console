import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
const { countUsage, readMounts } = await import("./mounts.ts");

const call = (id, name, args, timestamp) => JSON.stringify({ type: "message", timestamp, message: { role: "assistant", content: [{ type: "toolCall", id, name, arguments: args }] } });
const result = (id, isError) => JSON.stringify({ type: "message", message: { role: "toolResult", toolCallId: id, isError, content: [] } });

test("countUsage counts calls, errors, MCP pairs and skill reads per session", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "usage-"));
  const a = path.join(dir, "a.jsonl");
  const b = path.join(dir, "b.jsonl");
  fs.writeFileSync(a, [
    call("1", "bash", { command: "ls" }, "2026-11-16T01:00:00Z"), result("1", false),
    call("2", "mcp_call", { service: "nutrition", name: "get_day", arguments: {} }, "2026-11-16T02:00:00Z"), result("2", true),
    call("3", "read", { path: "/data/agent/home/.pi/agent/skills/agent-image/SKILL.md" }, "2026-11-16T03:00:00Z"), result("3", false),
    "not json",
  ].join("\n"));
  fs.writeFileSync(b, [call("9", "bash", { command: "pwd" }, "2026-11-17T01:00:00Z"), result("9", true)].join("\n"));
  const usage = countUsage([{ id: "A", path: a }, { id: "B", path: b }, { id: "C", path: path.join(dir, "missing.jsonl") }]);
  assert.equal(usage.scannedSessions, 2);
  assert.deepEqual(usage.tools.bash, { calls: 2, errors: 1, sessions: 2, lastAt: "2026-11-17T01:00:00Z" });
  assert.equal(usage.tools.mcp_call.errors, 1);
  assert.deepEqual(usage.mcp["nutrition/get_day"], { calls: 1, errors: 1, sessions: 1, lastAt: "2026-11-16T02:00:00Z" });
  assert.equal(usage.skills["agent-image"].calls, 1);
  assert.equal(usage.skills["agent-image"].errors, 0);
});

test("readMounts reports a missing manifest instead of guessing", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mounts-"));
  assert.equal(readMounts(path.join(dir, "none.json")).error, "missing");
  const file = path.join(dir, "m.json");
  fs.writeFileSync(file, JSON.stringify({ version: 1, at: "x", session: null, tools: [], extensions: [], extensionErrors: [], skills: { mounted: [], hidden: [] }, mcp: [] }));
  assert.equal(readMounts(file).manifest.version, 1);
});

test("countUsage counts agent workflows: opened by id, listed by a query, queries per entry", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "usage-wf-"));
  const file = path.join(dir, "s.jsonl");
  const ok = (id, text) => JSON.stringify({ type: "message", message: { role: "toolResult", toolCallId: id, isError: false, content: [{ type: "text", text }] } });
  fs.writeFileSync(file, [
    call("1", "agent_skill_reference", { entry: "image", query: "生图" }, "2026-11-16T01:00:00Z"), ok("1", JSON.stringify({ matches: [{ id: "003" }, { id: "009" }] })),
    call("2", "agent_skill_reference", { id: "3" }, "2026-11-16T02:00:00Z"), ok("2", "{}"),
  ].join("\n"));
  const usage = countUsage([{ id: "S", path: file }]);
  assert.deepEqual(usage.workflows["003"], { opened: 1, matched: 1, lastAt: "2026-11-16T02:00:00Z" });
  assert.equal(usage.workflows["009"].matched, 1);
  assert.equal(usage.entries.image.calls, 1);
});
