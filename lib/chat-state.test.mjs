import assert from "node:assert/strict";
import test from "node:test";
import {
  bindPendingToSession,
  canRetryPending,
  mergeHistoryCards,
  mergeTurnItemsWithExtras,
  patchCardExtra,
  reconcileLandedPending,
  sealUnboundPending,
  shouldAbortSessionRetry,
  upsertCardExtra,
  visiblePending,
} from "./chat-state.ts";

test("pending sends stay scoped to their original agent and session across switches and new sessions", () => {
  const failedOnS1 = {
    clientId: "c1",
    agentId: "primary",
    sessionId: "sess-1",
    state: "failed",
    at: "2026-12-02T01:00:00.000Z",
  };
  const failedOnOther = {
    clientId: "c2",
    agentId: "assistant",
    sessionId: "sess-k",
    state: "failed",
    at: "2026-12-02T01:00:00.000Z",
  };
  const list = [failedOnS1, failedOnOther];

  // Switching agent hides agent A's failures on agent B.
  assert.deepEqual(visiblePending(list, "assistant", "sess-k", "sess-k").map((p) => p.clientId), ["c2"]);
  // Creating a new session S2 on the same agent does not show or allow retrying S1's failure.
  assert.deepEqual(visiblePending(list, "primary", "sess-2", "sess-2"), []);
  assert.equal(canRetryPending(failedOnS1, "primary", true, "sess-2"), false);
  // Opening archived S1 while S2 is live shows S1's failure without allowing resend into S2.
  assert.deepEqual(visiblePending(list, "primary", "sess-1", "sess-2").map((p) => p.clientId), ["c1"]);
  assert.equal(canRetryPending(failedOnS1, "primary", false, "sess-2"), false);
  // When S1 is the open live session, retrying is permitted.
  assert.equal(canRetryPending(failedOnS1, "primary", true, "sess-1"), true);
});

test("unbound pre-hello sends bind once and seal before new sessions; reconcile stays session-scoped", () => {
  const preHello = {
    clientId: "c0",
    agentId: "primary",
    sessionId: null,
    state: "sending",
    at: "2026-12-02T01:00:00.000Z",
  };
  const sealed = sealUnboundPending([preHello], "primary");
  const afterNew = bindPendingToSession(sealed, "primary", "sess-2");
  assert.deepEqual(visiblePending(afterNew, "primary", "sess-2", "sess-2"), []);
  assert.equal(canRetryPending(afterNew[0], "primary", true, "sess-2"), false);

  const bound = bindPendingToSession([preHello], "primary", "sess-1");
  assert.equal(bound[0].sessionId, "sess-1");
  // Viewing an unrelated session does not clear a `sending` item from sess-1.
  assert.equal(reconcileLandedPending(bound, "primary", "sess-2", ["2026-12-02T01:00:01.000Z"]).length, 1);
  // Viewing sess-1 clears it once the user turn appears.
  assert.equal(reconcileLandedPending(bound, "primary", "sess-1", ["2026-12-02T01:00:01.000Z"]).length, 0);

  // Background retries abort only when a known target session differs from active session.
  assert.equal(shouldAbortSessionRetry("sess-1", "sess-1"), false);
  assert.equal(shouldAbortSessionRetry("sess-1", "sess-2"), true);
  assert.equal(shouldAbortSessionRetry(null, "sess-2"), false);
  assert.equal(shouldAbortSessionRetry("sess-1", null), false);
});

test("O52R-04: structured cards insert, patch in place, deduplicate on reconnect, and stay isolated across sessions", () => {
  const approval = {
    cardId: "approval:ap1",
    kind: "approval",
    approvalId: "ap1",
    approvalKind: "pay",
    status: "pending",
    host: "shop.test",
    tail: "4242",
    createdAt: "2026-12-03T01:00:00.000Z",
    updatedAt: "2026-12-03T01:00:00.000Z",
  };
  let extras = upsertCardExtra([], approval, () => "k1");
  assert.equal(extras.length, 1);

  // Duplicate SSE replay of same cardId updates in place without duplicating
  extras = upsertCardExtra(extras, { ...approval, screenshotPath: "/ws/pay.png", updatedAt: "2026-12-03T01:00:05.000Z" }, () => "k2");
  assert.equal(extras.length, 1);
  assert.equal(extras[0].key, "k1");
  assert.equal(extras[0].card.screenshotPath, "/ws/pay.png");

  // card_update updates status in place
  extras = patchCardExtra(extras, "approval:ap1", { status: "approved", resolvedBy: "telegram", updatedAt: "2026-12-03T01:00:10.000Z" });
  assert.equal(extras.length, 1);
  assert.equal(extras[0].card.status, "approved");
  assert.equal(extras[0].card.resolvedBy, "telegram");

  // Reconnect history merge does not duplicate cardId and adds missing cards
  const errand = {
    cardId: "errand:e1",
    kind: "errand",
    errandId: "e1",
    task: "买票",
    status: "running",
    createdAt: "2026-12-03T00:59:00.000Z",
    updatedAt: "2026-12-03T00:59:30.000Z",
  };
  extras = mergeHistoryCards(extras, [
    { ...approval, status: "pending", updatedAt: "2026-12-03T01:00:00.000Z" }, // stale snapshot must not regress approved card
    errand,
  ]);
  assert.equal(extras.length, 2);
  const apEntry = extras.find((e) => e.kind === "card" && e.cardId === "approval:ap1");
  assert.equal(apEntry?.card.status, "approved");

  // Transcript sidecar merge deduplicates cardId even when sidecar timestamp < extra timestamp, and orders by createdAt
  const baseItems = [
    { kind: "user", id: "u1", at: "2026-12-03T00:58:00.000Z", text: "去买票", images: 0 },
    { kind: "card", id: "lan:approval:ap1", at: "2026-12-03T01:00:00.000Z", card: { ...approval, status: "pending" } },
  ];
  const merged = mergeTurnItemsWithExtras(baseItems, extras);
  assert.deepEqual(merged.map((i) => i.kind), ["user", "card", "card"]);
  assert.equal(merged.filter((i) => i.kind === "card" && i.card.cardId === "approval:ap1").length, 1);
  assert.equal(merged[2].card.status, "approved");

  // Archived session view (no live extras) does not include live session cards
  const archivedView = mergeTurnItemsWithExtras([baseItems[0]], []);
  assert.equal(archivedView.length, 1);
});
