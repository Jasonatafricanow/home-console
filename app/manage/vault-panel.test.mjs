import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";
import { agentAccentColor } from "../../lib/agent-colors.ts";

globalThis.React = React;

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  jsx: true,
  interopDefault: true,
  moduleCache: false,
});

const { VaultPanel, VAULT_SEARCH_THRESHOLD, filterVaultItems } = await jiti.import("./VaultPanel.tsx");
const { SessionList } = await jiti.import("../../components/chat/SessionList.tsx");

function makeItems(count) {
  return Array.from({ length: count }, (_, idx) => ({
    id: `v_${idx + 1}`,
    kind: idx % 2 === 0 ? "card" : "login",
    label: idx === 0 ? "招行全币卡" : `条目 ${idx + 1}`,
    owner: "self",
    host: idx % 2 === 1 ? `shop${idx + 1}.example.com` : undefined,
    tail: idx % 2 === 0 ? String(4000 + idx).slice(-4) : undefined,
    created_at: "2026-12-03T00:00:00Z",
    updated_at: "2026-12-03T00:00:00Z",
    last_used_at: null,
  }));
}

test("O52R-08: VaultPanel hides search input below 8 items and shows search >= 8 items without plaintext reveal", () => {
  assert.equal(VAULT_SEARCH_THRESHOLD, 8);

  const sevenHtml = renderToStaticMarkup(
    createElement(VaultPanel, {
      initialView: {
        initialized: true,
        unlocked: true,
        lock_at: "2026-12-03T12:00:00Z",
        count: 7,
        items: makeItems(7),
      },
    }),
  );
  assert.ok(!sevenHtml.includes('aria-label="筛选保险柜条目"'), "search must stay hidden when items < 8");
  assert.match(sevenHtml, /招行全币卡/);
  assert.ok(!sevenHtml.includes("显示明文") && !sevenHtml.includes("reveal"), "must never expose plaintext reveal");

  const missingItemsHtml = renderToStaticMarkup(
    createElement(VaultPanel, {
      initialView: {
        initialized: true,
        unlocked: false,
        lock_at: null,
        count: 0,
      },
    }),
  );
  assert.match(missingItemsHtml, /已上锁/);

  const eightItems = makeItems(8);
  const eightHtml = renderToStaticMarkup(
    createElement(VaultPanel, {
      initialView: {
        initialized: true,
        unlocked: true,
        lock_at: "2026-12-03T12:00:00Z",
        count: 8,
        items: eightItems,
      },
    }),
  );
  assert.match(eightHtml, /aria-label="筛选保险柜条目"/);
  assert.equal(filterVaultItems(eightItems, "招行").length, 1);
  assert.equal(filterVaultItems(eightItems, "shop4.example.com").length, 1);
  assert.equal(filterVaultItems(eightItems, "4002").length, 1);
});

test("O52R-08: panel-base.css uses unified warm-paper/warm-ink tokens and agent dots stay distinct", async () => {
  const css = await readFile(path.join(process.cwd(), "app", "panel-base.css"), "utf8");
  assert.ok(!css.includes("#1F6FEB") && !css.includes("#4C8DFF"), "legacy saturated blue accent must be replaced");
  assert.match(css, /--pb-bg:#F8F7F3/i);
  assert.match(css, /--pb-accent:#1F3A6B/i);
  assert.match(css, /--pb-bg:#141311/i);
  assert.match(css, /--pb-accent:#7CA6E8/i);

  const primaryColor = agentAccentColor("primary");
  const assistantColor = agentAccentColor("assistant");
  const workColor = agentAccentColor("work");
  assert.notEqual(primaryColor, assistantColor);
  assert.notEqual(assistantColor, workColor);

  const listHtml = renderToStaticMarkup(
    createElement(SessionList, {
      agents: [
        { id: "primary", name: "Primary Agent", live: true },
        { id: "assistant", name: "Assistant", live: false },
      ],
      agentId: "primary",
      onAgent: () => {},
      sessions: [],
      liveId: null,
      openId: null,
      query: "",
      onQuery: () => {},
      onOpen: () => {},
      onDeleted: () => {},
    }),
  );
  assert.ok(listHtml.includes(primaryColor) || listHtml.includes("rgb("));
});
