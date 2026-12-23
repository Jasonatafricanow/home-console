import assert from "node:assert/strict";
import test from "node:test";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";
import { LIVE_WINDOW, sliceLiveSteps, summarizeSteps } from "../../lib/steps-view.ts";

globalThis.React = React;

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  jsx: true,
  interopDefault: true,
  moduleCache: false,
});

const { Transcript } = await jiti.import("../../components/chat/Transcript.tsx");

function makeTools(count, { lastPending = false } = {}) {
  return Array.from({ length: count }, (_, idx) => {
    const i = idx + 1;
    const isLast = i === count;
    return {
      kind: "tool",
      name: `tool_${i}`,
      args: { step: i },
      ...(lastPending && isLast
        ? {}
        : {
            result: {
              entryId: `e_${i}`,
              text: `ok ${i}`,
              isError: false,
              images: 0,
              durationMs: i * 100,
            },
          }),
    };
  });
}

test("O52R-07: live 10-step window caps visible list to 6 latest and reports +4 hidden", () => {
  const parts = makeTools(10, { lastPending: true });
  const summary = summarizeSteps(parts);
  assert.equal(summary.live, true);
  assert.equal(summary.toolsCount, 10);

  const sliced = sliceLiveSteps(parts, { live: summary.live });
  assert.equal(sliced.visible.length, LIVE_WINDOW);
  assert.equal(sliced.hiddenCount, 4);
  assert.equal(sliced.visible[0].name, "tool_5");
  assert.equal(sliced.visible[5].name, "tool_10");

  const expanded = sliceLiveSteps(parts, { live: summary.live, showAll: true });
  assert.equal(expanded.visible.length, 10);
  assert.equal(expanded.hiddenCount, 0);
});

test("O52R-07: settled steps format single-line summary and pure-tool rounds omit answer bubble", () => {
  const ctx = { agent: "primary", sessionId: "s1", onQuote: () => {} };

  // 1) Live 10-tool pure-steps turn: no outer panel bubble, auto-expanded with 6 latest + "+4 步更早操作"
  const liveTurn = [
    {
      id: "a_live",
      kind: "assistant",
      at: "2026-12-03T10:00:00Z",
      parts: makeTools(10, { lastPending: true }),
    },
  ];
  const liveHtml = renderToStaticMarkup(
    createElement(Transcript, { items: liveTurn, extras: [], pending: [], ctx, onRetry: () => {} }),
  );
  assert.match(liveHtml, /\+4 步更早操作/);
  assert.match(liveHtml, /tool_10/);
  assert.ok(
    !liveHtml.includes('step":1}') && !liveHtml.includes("step&quot;:1}") &&
    !liveHtml.includes('step":4}') && !liveHtml.includes("step&quot;:4}"),
    "older tool rows beyond window should be hidden before expanding",
  );
  assert.ok(
    liveHtml.includes('step":5}') || liveHtml.includes("step&quot;:5}"),
    "5th..10th latest tools must be rendered inside live window",
  );
  assert.ok(!liveHtml.includes("rounded-2xl rounded-bl-sm bg-[var(--pb-panel)]"), "pure tool round must not wrap in bubble");

  // 2) Settled 3-tool turn with no text: auto-collapsed summary "完成 · 3 个工具 · 4.2s", no expanded rows
  const doneTools = [
    { kind: "tool", name: "browse", args: { a: 1 }, result: { entryId: "e1", text: "ok", isError: false, images: 0, durationMs: 1200 } },
    { kind: "tool", name: "click", args: { a: 2 }, result: { entryId: "e2", text: "ok", isError: false, images: 0, durationMs: 1500 } },
    { kind: "tool", name: "read", args: { a: 3 }, result: { entryId: "e3", text: "ok", isError: false, images: 0, durationMs: 1500 } },
  ];
  const settledPureHtml = renderToStaticMarkup(
    createElement(Transcript, {
      items: [{ id: "a_done", kind: "assistant", at: "2026-12-03T10:01:00Z", parts: doneTools }],
      extras: [],
      pending: [],
      ctx,
      onRetry: () => {},
    }),
  );
  assert.match(settledPureHtml, /完成 · 3 个工具 · 4\.2s/);
  assert.ok(!settledPureHtml.includes("border-l-2 border-[var(--pb-line)]"), "settled Steps starts collapsed");
  assert.ok(!settledPureHtml.includes("rounded-2xl rounded-bl-sm bg-[var(--pb-panel)]"), "pure tool round omits bubble");

  // 3) Settled turn WITH answer text keeps outer answer bubble while Steps inside stays collapsed
  const withTextHtml = renderToStaticMarkup(
    createElement(Transcript, {
      items: [
        {
          id: "a_text",
          kind: "assistant",
          at: "2026-12-03T10:02:00Z",
          parts: [...doneTools, { kind: "text", text: "已经下单完成了。" }],
        },
      ],
      extras: [],
      pending: [],
      ctx,
      onRetry: () => {},
    }),
  );
  assert.match(withTextHtml, /rounded-2xl rounded-bl-sm bg-\[var\(--pb-panel\)\]/);
  assert.match(withTextHtml, /完成 · 3 个工具 · 4\.2s/);
  assert.match(withTextHtml, /已经下单完成了/);
});
