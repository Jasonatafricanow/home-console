import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
const { parseSession, groupFailures, toolErrorReport } = await import("./tool-errors.ts");

test("failed tool calls group by tool and cause, with MCP results that say ok:false counted as failures", () => {
  const call = (id, name, args) => JSON.stringify({ message: { role: "assistant", content: [{ type: "toolCall", id, name, arguments: args }] } });
  const result = (id, name, text, at, isError = false) => JSON.stringify({ message: { role: "toolResult", toolCallId: id, ...(name ? { toolName: name } : {}), isError, timestamp: at, content: [{ type: "text", text }] } });
  const s = [
    call("a", "grep", {}), result("a", "grep", "rg is not available", 1000, true),
    call("b", "grep", {}), result("b", null, "rg is not available", 5000, true),
    call("c", "grep", {}), result("c", "grep", "3 matches", 6000),
    call("d", "mcp_call", { service: "nutrition", name: "nutrition_execute" }), result("d", "mcp_call", '{"ok":false,"error":"meal 12 missing"}', 7000),
    call("e", "mcp_call", { service: "nutrition", name: "nutrition_execute" }), result("e", "mcp_call", '{"ok":false,"error":"meal 99 missing"}', 8000),
  ].join("\n");
  const { groups, tools } = groupFailures([parseSession(s)]);
  assert.deepEqual(groups.map((g) => [g.tool, g.count, g.firstAt, g.lastAt]), [["mcp:nutrition_execute", 2, 7000, 8000], ["grep", 2, 1000, 5000]]);
  assert.deepEqual(tools.find((t) => t.tool === "grep"), { tool: "grep", calls: 3, errors: 2, lastErrorAt: 5000 });
});

test("toolErrorReport reads sessionsDir from CONSOLE_AGENTS including top-level jsonl", (t) => {
  const savedAgents = process.env.CONSOLE_AGENTS;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tool-err-agents-"));
  t.after(() => {
    if (savedAgents === undefined) delete process.env.CONSOLE_AGENTS;
    else process.env.CONSOLE_AGENTS = savedAgents;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  fs.writeFileSync(path.join(dir, "s1.jsonl"), [
    JSON.stringify({ message: { role: "assistant", content: [{ type: "toolCall", id: "x", name: "bash", arguments: {} }] } }),
    JSON.stringify({ message: { role: "toolResult", toolCallId: "x", isError: true, timestamp: 42, content: [{ type: "text", text: "boom" }] } }),
  ].join("\n"));
  process.env.CONSOLE_AGENTS = JSON.stringify([{ id: "primary", name: "Primary Agent", sessionsDir: dir }]);
  const report = toolErrorReport();
  assert.equal(report.tools.find((x) => x.tool === "bash")?.errors, 1);
});
