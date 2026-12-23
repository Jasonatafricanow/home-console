import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { deleteSessionFiles, deleteSessionFilesDetailed, listSessions, readSession, sessionFamily } from "./sessions.ts";

const ID = "01a21993-0db4-703a-8875-2aa78876e489";
const CHILD = "01a21993-0db4-703a-8875-2aa78876e490";
const lines = (...entries) => entries.map((e) => JSON.stringify(e)).join("\n") + "\n";
const msg = (id, parentId, message) => ({ type: "message", id, parentId, timestamp: `2026-11-26T20:0${id.length % 10}:00.000Z`, message });

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "sessions-"));
  mkdirSync(join(dir, "--ws--"));
  writeFileSync(join(dir, "--ws--", `a_${ID}.jsonl`), lines(
    { type: "session", version: 3, id: ID, timestamp: "2026-11-26T20:00:00.000Z", cwd: "/ws" },
    { type: "model_change", id: "m", parentId: null, provider: "google", modelId: "g4" },
    msg("u1", "m", { role: "user", content: [{ type: "text", text: "记一下 节点稳了" }, { type: "image", data: "aGk=", mimeType: "image/png" }] }),
    msg("a1", "u1", { role: "assistant", model: "g4", provider: "google", content: [{ type: "thinking", thinking: "先查" }, { type: "toolCall", id: "c1", name: "workbench_overview", arguments: { limit: 5 } }],
      usage: { input: 100, output: 5, cacheRead: 900, cost: { total: 0.01 } } }),
    msg("r1", "a1", { role: "toolResult", toolCallId: "c1", toolName: "workbench_overview", content: [{ type: "text", text: "x".repeat(50) }], isError: true, durationMs: 22 }),
    msg("a2", "r1", { role: "assistant", content: [{ type: "text", text: "记好了" }] }),
    // an abandoned branch from u1 is not shown
    msg("zz", "u1", { role: "assistant", content: [{ type: "text", text: "旧分支" }] }),
    msg("a3", "a2", { role: "assistant", content: [{ type: "text", text: "还有吗" }] }),
  ));
  writeFileSync(join(dir, "--ws--", `b_${CHILD}.jsonl`), lines({ type: "session", id: CHILD, timestamp: "2026-11-27T00:00:00.000Z", cwd: "/ws", parentSession: ID }));
  return dir;
}

test("a session reads as the branch ending at its last entry, tool calls paired with their results", () => {
  const dir = fixture();
  const [summary] = listSessions(dir).filter((s) => s.id === ID);
  assert.equal(summary.title, "记一下 节点稳了");
  const view = readSession(summary, { limit: 10 });
  assert.deepEqual(view.items.map((i) => i.kind), ["user", "assistant", "assistant", "assistant"]);
  assert.equal(view.items[0].images, 1);
  const tool = view.items[1].parts[1];
  assert.equal(tool.name, "workbench_overview");
  assert.equal(tool.result.isError, true);
  assert.equal(tool.result.durationMs, 22);
  assert.equal(view.contextTokens, 1000);
  assert.ok(!JSON.stringify(view.items).includes("旧分支"));
  assert.deepEqual(readSession(summary, { limit: 2 }).from, 2);
  assert.deepEqual(readSession(summary, { before: 2, limit: 60 }).items.length, 2);
});

test("a session goes with the sessions below it", () => {
  const dir = fixture();
  const family = sessionFamily(listSessions(dir), ID);
  assert.deepEqual(family.map((s) => s.id).sort(), [ID, CHILD]);
  assert.deepEqual(deleteSessionFiles(family).sort(), [ID, CHILD]);
  assert.equal(listSessions(dir).length, 0);
  assert.equal(existsSync(family[0].path), false);
});

test("what only the console channel saw is read back from beside the transcript, in time order", async () => {
  const dir = fixture();
  const [summary] = listSessions(dir).filter((s) => s.id === ID);
  const { sidecarPath } = await import("./sessions.ts");
  const lines = [
    { type: "progress", ref: 7, text: "查一下…", at: "2026-11-26T20:01:30.000Z" },
    { type: "progress", ref: 7, text: "查好了", at: "2026-11-26T20:01:40.000Z" },
    { type: "file", kind: "photo", path: "/ws/generated/a.png", name: "a.png", at: "2026-11-26T20:09:00.000Z" },
    { type: "notice", text: "已切换模型", at: "2026-11-26T19:00:00.000Z" },
    { type: "card", at: "2026-11-26T20:03:00.000Z", card: { cardId: "errand:e1", kind: "errand", errandId: "e1", task: "订票", status: "running", createdAt: "2026-11-26T20:03:00.000Z", updatedAt: "2026-11-26T20:03:00.000Z" } },
    { type: "card_update", at: "2026-11-26T20:05:00.000Z", cardId: "errand:e1", patch: { status: "done", summary: "订好了", updatedAt: "2026-11-26T20:05:00.000Z" } },
  ].map((l) => JSON.stringify(l)).join("\n") + "\n";
  writeFileSync(sidecarPath(summary.path), lines);
  const loaded = readSession(summary, { limit: 50 }).items;
  const kinds = loaded.map((i) => (i.kind === "notice" ? `notice:${i.text}` : i.kind));
  assert.deepEqual(kinds, ["notice:已切换模型", "notice:查好了", "user", "assistant", "assistant", "assistant", "card", "file"]);
  const cardItem = loaded.find((i) => i.kind === "card");
  assert.equal(cardItem?.card.status, "done");
  assert.equal(cardItem?.card.summary, "订好了");
  deleteSessionFiles([summary]);
  assert.equal(existsSync(sidecarPath(summary.path)), false);
});

test("answers lose the gateway's hidden blocks; system messages lose the lines for the model", async () => {
  const { visibleAnswer, visiblePartial, systemMessage } = await import("./visible-text.ts");
  assert.equal(visibleAnswer('记上了。\n\n<state>[{"type":"sleep_episode"}]</state>\n<mr_ir>{"units":[]}</mr_ir>'), "记上了。");
  assert.equal(visibleAnswer("好的<mr_ir>{}</mr_ir>"), "好的");
  assert.equal(visibleAnswer("说到 <memory> 这个标签时不吞后文"), "说到 <memory> 这个标签时不吞后文");
  assert.equal(visibleAnswer("正文\n<memory>没关上的块"), "正文");
  assert.equal(visiblePartial("正文\n<mr_ir>{\"sch"), "正文");
  assert.equal(systemMessage("你好"), null);
  assert.equal(systemMessage("[系统：差事 #1 在问用户：请完成验证。\n这条已经直接发给用户了，你不用复述。用户回答……]"), "差事 #1 在问用户：请完成验证。");
});

test("deleteSessionFilesDetailed ignores ENOENT but reports locked main/sidecar files for retry", async () => {
  const dir = fixture();
  const { sidecarPath } = await import("./sessions.ts");
  const family = sessionFamily(listSessions(dir), ID);
  const parent = family.find((s) => s.id === ID);
  assert.deepEqual(deleteSessionFilesDetailed([parent], () => { throw Object.assign(new Error("missing"), { code: "ENOENT" }); }), {
    deleted: [ID],
    failed: [],
  });
  writeFileSync(sidecarPath(parent.path), "{}\n");

  let blockSidecar = true;
  let blockChild = true;
  const unlinkStub = (filePath) => {
    if (blockSidecar && filePath === sidecarPath(parent.path)) {
      throw Object.assign(new Error("EBUSY: sidecar locked"), { code: "EBUSY" });
    }
    if (blockChild && filePath.includes(CHILD)) {
      throw Object.assign(new Error("EPERM: file locked"), { code: "EPERM" });
    }
    unlinkSync(filePath);
  };

  const first = deleteSessionFilesDetailed(family, unlinkStub);
  assert.deepEqual(first.deleted, []);
  assert.equal(first.failed.length, 2);
  assert.match(first.failed[0].error, /EBUSY/);
  assert.match(first.failed[1].error, /EPERM/);
  assert.equal(existsSync(parent.path), true);

  blockSidecar = false;
  const second = deleteSessionFilesDetailed(family, unlinkStub);
  assert.deepEqual(second.deleted, [ID]);
  assert.deepEqual(second.failed.map((f) => f.id), [CHILD]);
  assert.equal(listSessions(dir).map((s) => s.id).join(","), CHILD);

  blockChild = false;
  const third = deleteSessionFilesDetailed(sessionFamily(listSessions(dir), CHILD), unlinkStub);
  assert.deepEqual(third, { deleted: [CHILD], failed: [] });
  assert.equal(listSessions(dir).length, 0);
});
