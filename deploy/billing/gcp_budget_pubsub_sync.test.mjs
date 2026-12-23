import assert from "node:assert/strict";
import test from "node:test";
import { buildLedgerPatch, matchRule, selectLatestPatches } from "./gcp_budget_pubsub_sync.mjs";

const rules = [
  {
    budgetDisplayName: "AIStudio-Main",
    billingAccountId: "01AAA-111",
    account: "main",
    totalCredit: 300,
    currency: "USD",
    expires: "2027-03-01",
    agentId: "primary",
  },
  {
    budgetDisplayNamePrefix: "Assistant-",
    account: "assistant-paid",
    totalCredit: 100,
    currency: "USD",
  },
];

test("buildLedgerPatch computes remaining balance and clamps at zero", () => {
  const patch = buildLedgerPatch(
    {
      budgetDisplayName: "AIStudio-Main",
      costAmount: 58.65,
      budgetAmount: 300,
      currencyCode: "USD",
      costIntervalStart: "2026-12-01T08:00:00Z",
    },
    rules[0],
    { billingAccountId: "01AAA-111" },
  );
  assert.equal(patch.account, "main");
  assert.equal(patch.fields.balance, "$241.35");
  assert.equal(patch.fields.credit, "$300.00");
  assert.equal(patch.fields.source, "gcp-budget-pubsub");
  assert.equal(patch.fields.expires, "2027-03-01");
  assert.match(patch.fields.note, /\$58\.65/);

  const over = buildLedgerPatch({ costAmount: 420, budgetAmount: 300, currencyCode: "USD" }, rules[0]);
  assert.equal(over.fields.balance, "$0.00");
});

test("matchRule prefers billingAccountId and supports display name prefix", () => {
  assert.equal(matchRule({ budgetDisplayName: "Other" }, { billingAccountId: "01AAA-111" }, rules)?.account, "main");
  assert.equal(matchRule({ budgetDisplayName: "Assistant-Monthly" }, {}, rules)?.account, "assistant-paid");
  assert.equal(matchRule({ budgetDisplayName: "Unknown" }, {}, rules), null);
});

test("selectLatestPatches collapses multiple messages per account keeping newest", () => {
  const enc = (obj) => Buffer.from(JSON.stringify(obj), "utf8").toString("base64");
  const msgs = [
    {
      ackId: "a1",
      message: {
        publishTime: "2026-12-17T01:00:00Z",
        data: enc({ budgetDisplayName: "AIStudio-Main", costAmount: 20, currencyCode: "USD" }),
      },
    },
    {
      ackId: "a2",
      message: {
        publishTime: "2026-12-17T05:00:00Z",
        data: enc({ budgetDisplayName: "AIStudio-Main", costAmount: 45.5, currencyCode: "USD" }),
      },
    },
    {
      ackId: "a3",
      message: {
        publishTime: "2026-12-17T03:00:00Z",
        data: enc({ budgetDisplayName: "Other-Budget", costAmount: 10, currencyCode: "USD" }),
      },
    },
  ];
  const { updates, unmatchedAckIds } = selectLatestPatches(msgs, rules);
  assert.equal(updates.length, 1);
  assert.equal(updates[0].patch.fields.balance, "$254.50");
  assert.deepEqual(updates[0].ackIds.sort(), ["a1", "a2"]);
  assert.equal(unmatchedAckIds.length, 1);
  assert.equal(unmatchedAckIds[0].ackId, "a3");
});
