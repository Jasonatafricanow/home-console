#!/usr/bin/env node
/**
 * GCP Cloud Billing Budget -> Pub/Sub -> home-console / agent-gateway Gemini ledger calibrator.
 *
 * Zero external npm dependencies (uses Node.js built-in crypto + fetch).
 * GCP Cloud Billing publishes `costAmount` updates to the linked Pub/Sub topic every few hours
 * (not only when crossing a threshold). This script pulls unread messages, computes remaining
 * balance (`totalCredit - costAmount`), updates the existing `/gemini/keys` ledger (`action: "ledger"`),
 * and acknowledges messages ONLY after a successful ledger write.
 *
 * Usage:
 *   node gcp_budget_pubsub_sync.mjs --config ./gcp-budget-map.json [--dry-run]
 *
 * Environment variables (can also be supplied in config JSON):
 *   GCP_SA_KEY_FILE      Path to Service Account JSON (needs `roles/pubsub.subscriber`)
 *   GCP_PUBSUB_SUB       Full subscription name: projects/<proj>/subscriptions/<sub>
 *   GATEWAY_BASE_URL     e.g. http://127.0.0.1:8780/app/piweb/api/manage/gemini (or direct LAN http://127.0.0.1:PORT/gemini/keys)
 *   GATEWAY_TOKEN        Bearer token (WorkBench owner token for :8780, or LAN token for direct gateway)
 *   GATEWAY_OWNER_TOKEN  Optional X-Console-Owner header when posting directly to agent-gateway LAN port
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

function b64url(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), "utf8");
  return buf.toString("base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function currencySymbol(code) {
  const c = String(code || "USD").toUpperCase();
  if (c === "USD") return "$";
  if (c === "CNY" || c === "RMB") return "¥";
  if (c === "EUR") return "€";
  if (c === "GBP") return "£";
  return `${c} `;
}

export function formatMoney(amount, currencyCode = "USD") {
  const n = Number.isFinite(amount) ? amount : 0;
  return `${currencySymbol(currencyCode)}${n.toFixed(2)}`;
}

/**
 * Pure transformation: given a decoded GCP Budget Pub/Sub notification + mapping rule,
 * returns the ledger fields patch for `POST /gemini/keys { action: "ledger", account, fields }`.
 */
export function buildLedgerPatch(notification, rule, attributes = {}) {
  const cost = Number(notification?.costAmount);
  const budgetAmt = Number(notification?.budgetAmount);
  if (!Number.isFinite(cost)) {
    throw new Error("Missing or invalid numeric costAmount in budget notification");
  }
  const currency = String(notification?.currencyCode || rule.currency || "USD").toUpperCase();
  const totalCredit = Number.isFinite(Number(rule.totalCredit))
    ? Number(rule.totalCredit)
    : Number.isFinite(budgetAmt)
      ? budgetAmt
      : 0;
  const remaining = Math.max(0, totalCredit - cost);
  const period = String(notification?.costIntervalStart || "").slice(0, 7) || "current";
  const threshold = Number.isFinite(Number(notification?.alertThresholdExceeded))
    ? ` · 阈值 ${Math.round(Number(notification.alertThresholdExceeded) * 100)}%`
    : "";
  const billingId = attributes?.billingAccountId ? ` · ${attributes.billingAccountId}` : "";

  const fields = {
    credit: formatMoney(totalCredit, currency),
    balance: formatMoney(remaining, currency),
    source: "gcp-budget-pubsub",
    note: `已用 ${formatMoney(cost, currency)} / ${formatMoney(totalCredit, currency)} (${period}${threshold}${billingId})`,
  };
  if (rule.expires) fields.expires = String(rule.expires);
  return {
    account: String(rule.account),
    agentId: rule.agentId ? String(rule.agentId) : "",
    fields,
    cost,
    totalCredit,
    remaining,
    currency,
  };
}

export function matchRule(notification, attributes, rules) {
  const displayName = String(notification?.budgetDisplayName || "").trim();
  const billingId = String(attributes?.billingAccountId || "").trim();
  const budgetId = String(attributes?.budgetId || "").trim();
  return (
    rules.find((r) => r.budgetId && budgetId && r.budgetId === budgetId) ||
    rules.find((r) => r.billingAccountId && billingId && r.billingAccountId === billingId) ||
    rules.find((r) => r.budgetDisplayName && displayName && r.budgetDisplayName === displayName) ||
    rules.find((r) => r.budgetDisplayNamePrefix && displayName.startsWith(r.budgetDisplayNamePrefix)) ||
    null
  );
}

/**
 * Collapses a batch of pulled Pub/Sub messages, keeping only the latest message per target account.
 */
export function selectLatestPatches(receivedMessages, rules) {
  const byAccount = new Map();
  const unmatchedAckIds = [];
  const invalidAckIds = [];

  for (const rm of receivedMessages || []) {
    const ackId = rm?.ackId;
    const rawData = rm?.message?.data;
    const attrs = rm?.message?.attributes || {};
    const publishTime = Date.parse(rm?.message?.publishTime || "") || 0;
    if (!ackId || !rawData) continue;

    let payload;
    try {
      payload = JSON.parse(Buffer.from(rawData, "base64").toString("utf8"));
    } catch {
      invalidAckIds.push(ackId);
      continue;
    }

    const rule = matchRule(payload, attrs, rules);
    if (!rule || !rule.account) {
      unmatchedAckIds.push({ ackId, budgetDisplayName: payload?.budgetDisplayName || "", billingAccountId: attrs?.billingAccountId || "" });
      continue;
    }

    const patch = buildLedgerPatch(payload, rule, attrs);
    const prev = byAccount.get(patch.account);
    if (!prev || publishTime >= prev.publishTime) {
      const ackIds = prev ? [...prev.ackIds, ackId] : [ackId];
      byAccount.set(patch.account, { patch, publishTime, ackIds });
    } else {
      prev.ackIds.push(ackId);
    }
  }

  return {
    updates: Array.from(byAccount.values()),
    unmatchedAckIds,
    invalidAckIds,
  };
}

async function mintAccessToken(saKey) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = b64url(
    JSON.stringify({
      iss: saKey.client_email,
      scope: "https://www.googleapis.com/auth/pubsub",
      aud: saKey.token_uri || "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    }),
  );
  const signingInput = `${header}.${claim}`;
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(signingInput);
  const sig = b64url(signer.sign(saKey.private_key));
  const assertion = `${signingInput}.${sig}`;

  const res = await fetch(saKey.token_uri || "https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error(`OAuth2 token exchange failed: HTTP ${res.status} ${data.error_description || data.error || ""}`);
  }
  return data.access_token;
}

async function pullMessages(subscription, accessToken, maxMessages = 100, timeoutMs = 12_000) {
  const url = `https://pubsub.googleapis.com/v1/${subscription}:pull`;
  let res;
  try {
    // Do NOT pass deprecated `returnImmediately: true`: Pub/Sub REST API often returns
    // HTTP 200 {} even when messages are queued in remote regions (e.g. us-central2).
    // Instead, wait up to timeoutMs and treat TimeoutError/AbortError as an empty queue.
    res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ maxMessages }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err?.name === "TimeoutError" || err?.name === "AbortError") {
      return [];
    }
    throw err;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`Pub/Sub pull failed: HTTP ${res.status} ${data?.error?.message || ""}`);
  }
  return Array.isArray(data.receivedMessages) ? data.receivedMessages : [];
}

async function pullAllAvailable(subscription, accessToken, batchSize = 100, maxBatches = 5) {
  const all = [];
  for (let i = 0; i < maxBatches; i += 1) {
    const waitMs = i === 0 ? 12_000 : 3_000;
    const batch = await pullMessages(subscription, accessToken, batchSize, waitMs);
    if (!batch.length) break;
    all.push(...batch);
  }
  return all;
}

async function acknowledgeMessages(subscription, accessToken, ackIds) {
  if (!ackIds.length) return;
  const url = `https://pubsub.googleapis.com/v1/${subscription}:acknowledge`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ ackIds }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    const raw = await res.text().catch(() => "");
    throw new Error(`Pub/Sub ack failed: HTTP ${res.status} ${raw.slice(0, 200)}`);
  }
}

async function pushLedger(baseUrl, token, patch, ownerToken = "") {
  const sep = baseUrl.includes("?") ? "&" : "?";
  const url = patch.agentId ? `${baseUrl}${sep}agent=${encodeURIComponent(patch.agentId)}` : baseUrl;
  const headers = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
  if (ownerToken) headers["X-Console-Owner"] = ownerToken;
  const res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify({
      action: "ledger",
      account: patch.account,
      fields: patch.fields,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data?.ok === false) {
    throw new Error(`Ledger update failed for ${patch.account}: HTTP ${res.status} ${data?.error || ""}`);
  }
  return data;
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const ackUnmatched = args.includes("--ack-unmatched");
  const cfgIdx = args.indexOf("--config");
  const cfgPath = cfgIdx >= 0 ? args[cfgIdx + 1] : process.env.GCP_BUDGET_CONFIG || path.join(process.cwd(), "gcp-budget-map.json");
  const sampleIdx = args.indexOf("--sample");
  const samplePath = sampleIdx >= 0 ? args[sampleIdx + 1] : null;

  if (!fs.existsSync(cfgPath)) {
    throw new Error(`Config file not found: ${cfgPath} (copy gcp-budget-map.example.json first)`);
  }
  const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  const rules = Array.isArray(cfg.rules) ? cfg.rules : [];
  const gatewayUrl = String(process.env.GATEWAY_BASE_URL || cfg.gatewayBaseUrl || "").trim();
  const gatewayToken = String(process.env.GATEWAY_TOKEN || cfg.gatewayToken || "").trim();
  const gatewayOwnerToken = String(process.env.GATEWAY_OWNER_TOKEN || cfg.gatewayOwnerToken || "").trim();

  if (samplePath) {
    const sample = JSON.parse(fs.readFileSync(samplePath, "utf8"));
    const fakeMessages = [
      {
        ackId: "sample-ack-1",
        message: {
          data: Buffer.from(JSON.stringify(sample), "utf8").toString("base64"),
          publishTime: new Date().toISOString(),
          attributes: sample._attributes || {},
        },
      },
    ];
    const { updates, unmatchedAckIds } = selectLatestPatches(fakeMessages, rules);
    console.log(JSON.stringify({ dryRun: true, sample: true, updates, unmatchedAckIds }, null, 2));
    return;
  }

  const saKeyPath = String(process.env.GCP_SA_KEY_FILE || cfg.serviceAccountKeyFile || "").trim();
  const subscriptions = Array.isArray(cfg.subscriptions)
    ? cfg.subscriptions
    : [String(process.env.GCP_PUBSUB_SUB || cfg.subscription || "").trim()].filter(Boolean);

  if (!saKeyPath || !fs.existsSync(saKeyPath)) {
    throw new Error(`Service account JSON not found: ${saKeyPath || "(empty)"}`);
  }
  if (!subscriptions.length) {
    throw new Error("No Pub/Sub subscription configured (set `subscriptions` or GCP_PUBSUB_SUB)");
  }
  if (!dryRun && (!gatewayUrl || !gatewayToken)) {
    throw new Error("Missing GATEWAY_BASE_URL or GATEWAY_TOKEN");
  }

  const saKey = JSON.parse(fs.readFileSync(saKeyPath, "utf8"));
  const accessToken = await mintAccessToken(saKey);

  let totalUpdated = 0;
  let totalAcked = 0;

  for (const sub of subscriptions) {
    const received = await pullAllAvailable(sub, accessToken, Number(cfg.maxMessages || 100));
    if (!received.length) {
      console.log(`[pubsub] ${sub}: no new messages`);
      continue;
    }
    const { updates, unmatchedAckIds, invalidAckIds } = selectLatestPatches(received, rules);
    const ackQueue = [];

    for (const { patch, ackIds } of updates) {
      if (dryRun) {
        console.log(`[dry-run] ${patch.account} -> balance=${patch.fields.balance} (${patch.fields.note})`);
        continue;
      }
      try {
        await pushLedger(gatewayUrl, gatewayToken, patch, gatewayOwnerToken);
        console.log(`[ok] ${patch.account} -> balance=${patch.fields.balance} (${patch.fields.note})`);
        ackQueue.push(...ackIds);
        totalUpdated += 1;
      } catch (err) {
        console.error(`[err] ${err.message}`);
      }
    }

    if (ackUnmatched) {
      ackQueue.push(...unmatchedAckIds.map((x) => x.ackId));
    } else if (unmatchedAckIds.length) {
      console.warn(`[warn] ${unmatchedAckIds.length} unmatched budget messages left unacked:`, unmatchedAckIds);
    }
    if (invalidAckIds.length && !dryRun) {
      ackQueue.push(...invalidAckIds);
    }

    if (!dryRun && ackQueue.length) {
      await acknowledgeMessages(sub, accessToken, ackQueue);
      totalAcked += ackQueue.length;
    }
  }

  console.log(`[done] updated=${totalUpdated} acked=${totalAcked} dryRun=${dryRun}`);
}

const isEntry = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
if (isEntry) {
  main().catch((err) => {
    console.error(`[fatal] ${err.message}`);
    process.exitCode = 1;
  });
}
