import assert from "node:assert/strict";
import test from "node:test";
const { repliesOf, summarize } = await import("./usage-stats.ts");

test("usage counts every reply's tokens but only paid providers' money, by Beijing day", () => {
  const line = (at, provider, cost, extra = {}) => JSON.stringify({ type: "message", message: { role: "assistant", provider, model: "m",
    timestamp: at, durationMs: 2000, usage: { input: 100, output: 50, cacheRead: 300, cost: { total: cost } }, ...extra } });
  const now = Date.parse("2026-11-20T03:00:00+08:00");
  const text = [
    line(Date.parse("2026-11-20T01:00:00+08:00"), "agent-model", 0.01),
    line(Date.parse("2026-11-19T23:30:00+08:00"), "openai-codex", 0.5),      // subscription: tokens yes, money no
    line(Date.parse("2026-10-01T12:00:00+08:00"), "agent-model", 9),          // outside 30 days
    JSON.stringify({ type: "message", message: { role: "user", content: "hi" } }), "not json {usage",
  ].join("\n");
  const r = summarize(repliesOf(text), { now });
  assert.equal(r.totals.today.calls, 1);
  assert.equal(r.totals.today.cost, 0.01);
  assert.equal(r.totals.period.calls, 2);
  assert.equal(r.totals.period.cost, 0.01);
  assert.deepEqual(r.byDay.map((d) => [d.key, d.paidCost]), [["2026-11-20", 0.01], ["2026-11-19", 0]]);
  const codex = r.byModel.find((m) => m.key === "openai-codex/m");
  assert.equal(codex.paid, false); assert.equal(codex.cost, 0.5); assert.equal(codex.tokensPerSecond, 25);
});

test("time to first token is the median per model from the gateway's latency log", async () => {
  const { latencyOf } = await import("./usage-stats.ts");
  const now = Date.parse("2026-11-20T03:00:00+08:00");
  const reply = JSON.stringify({ message: { role: "assistant", provider: "p", model: "m", timestamp: now - 1000, usage: { input: 1, output: 1, cost: { total: 0 } } } });
  const latency = latencyOf([1000, 3000, 2000].map((ttftMs) => JSON.stringify({ at: now - 500, provider: "p", model: "m", ttftMs })).join("\n") + "\n{partial");
  const r = summarize(repliesOf(reply), { now, latency });
  assert.equal(r.byModel[0].ttftMs, 2000);
});
