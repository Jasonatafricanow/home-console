import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";
import { nextThemeMode, resolveEffectiveTheme, themeInitScript } from "../../lib/theme.ts";
import { groupFailures, parseSession } from "../../lib/tool-errors.ts";

globalThis.React = React;

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  jsx: true,
  interopDefault: true,
  moduleCache: false,
});

const { filterPaletteCommands } = await jiti.import("../../components/CommandPalette.tsx");
const { ConfirmDialog } = await jiti.import("../../components/ConfirmDialog.tsx");
const { VaultFields } = await jiti.import("../../components/vault/VaultFields.tsx");
const { default: LoginPage } = await jiti.import("../login/page.tsx");
const { filterDiagnosticGroups } = await jiti.import("./DiagnosticsPanel.tsx");

test("C1: theme resolution honors ?theme= query override over localStorage and cycles system -> light -> dark", () => {
  assert.deepEqual(resolveEffectiveTheme("dark", "light"), { mode: "dark", dataTheme: "dark", forcedByQuery: true });
  assert.deepEqual(resolveEffectiveTheme("light", "dark"), { mode: "light", dataTheme: "light", forcedByQuery: true });
  assert.deepEqual(resolveEffectiveTheme(null, "dark"), { mode: "dark", dataTheme: "dark", forcedByQuery: false });
  assert.deepEqual(resolveEffectiveTheme(null, null), { mode: "system", dataTheme: null, forcedByQuery: false });

  assert.equal(nextThemeMode("system"), "light");
  assert.equal(nextThemeMode("light"), "dark");
  assert.equal(nextThemeMode("dark"), "system");

  const init = themeInitScript();
  assert.match(init, /URLSearchParams/);
  assert.match(init, /data-theme/);
});

test("C1: panel-base.css uses unified warm paper light and warm ink dark tokens", () => {
  const css = fs.readFileSync(path.join(process.cwd(), "app/panel-base.css"), "utf8");
  assert.match(css, /--pb-bg:#F8F7F3/i);
  assert.match(css, /--pb-accent:#1F3A6B/i);
  assert.match(css, /--pb-bad:#C2492D/i);
  assert.match(css, /:root\[data-theme="dark"\]/);
  assert.match(css, /--pb-bg:#141311/i);
  assert.match(css, /--pb-panel:#1E1D1A/i);
  assert.match(css, /--pb-accent:#7CA6E8/i);
  assert.match(css, /--pb-bad:#E57A62/i);
  assert.match(css, /--pb-ok:#5BC27A/i);
});

test("C4: CommandPalette multi-token filter matches across group, label, hint, and keywords", () => {
  const cmds = [
    { id: "1", group: "管理面板", label: "管理 › 模型配置", hint: "models", keywords: "models provider", run: () => {} },
    { id: "2", group: "外观主题", label: "主题 › 暖墨深色", hint: "dark", keywords: "theme dark 暖墨", run: () => {} },
    { id: "3", group: "门户与外链", label: "直达 › 家里桌面 (noVNC)", hint: "/app/desktop/", keywords: "desktop vnc", run: () => {} },
  ];
  assert.equal(filterPaletteCommands(cmds, "").length, 3);
  assert.deepEqual(filterPaletteCommands(cmds, "主题 暖墨").map((c) => c.id), ["2"]);
  assert.deepEqual(filterPaletteCommands(cmds, "vnc").map((c) => c.id), ["3"]);
  assert.deepEqual(filterPaletteCommands(cmds, "models provider").map((c) => c.id), ["1"]);
});

test("C4: tool-errors extracts sessionId and DiagnosticsPanel filters by keyword and recency", () => {
  const now = Date.now();
  const old = now - 10 * 86400_000;
  const jsonl = [
    JSON.stringify({ type: "session", id: "sess-abc-123" }),
    JSON.stringify({
      type: "message",
      timestamp: new Date(now - 1000).toISOString(),
      message: {
        role: "toolResult",
        toolName: "agent_browser",
        isError: true,
        timestamp: now - 1000,
        content: [{ type: "text", text: "navigation timeout 30000ms" }],
      },
    }),
    JSON.stringify({
      type: "message",
      timestamp: new Date(old).toISOString(),
      message: {
        role: "toolResult",
        toolName: "statebar_write",
        isError: true,
        timestamp: old,
        content: [{ type: "text", text: "stale sqlite lock" }],
      },
    }),
  ].join("\n");

  const parsed = parseSession(jsonl);
  const { groups } = groupFailures([parsed]);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].lastSessionId, "sess-abc-123");

  assert.equal(filterDiagnosticGroups(groups, "", true, now).length, 1);
  assert.equal(filterDiagnosticGroups(groups, "sqlite", false, now).length, 1);
  assert.equal(filterDiagnosticGroups(groups, "browser", true, now).length, 1);
});

test("C4: LoginPage and VaultFields render accessible password visibility toggle buttons", () => {
  const loginHtml = renderToStaticMarkup(createElement(LoginPage));
  assert.match(loginHtml, /aria-label="显示密码"/);
  assert.match(loginHtml, /aria-pressed="false"/);

  const cardHtml = renderToStaticMarkup(createElement(VaultFields, { kind: "card" }));
  assert.match(cardHtml, /aria-label="显示安全码"/);

  const loginVaultHtml = renderToStaticMarkup(createElement(VaultFields, { kind: "login" }));
  assert.match(loginVaultHtml, /aria-label="显示密码"/);

  const secretHtml = renderToStaticMarkup(createElement(VaultFields, { kind: "secret" }));
  assert.match(secretHtml, /aria-label="显示密钥值"/);
});

test("C4: ConfirmDialog renders accessible dialog semantics and zero window.confirm() calls remain", () => {
  const dlgHtml = renderToStaticMarkup(
    createElement(ConfirmDialog, {
      open: true,
      title: "确认操作",
      message: "有未保存的修改",
      danger: true,
      onConfirm: () => {},
      onCancel: () => {},
    }),
  );
  assert.match(dlgHtml, /role="dialog"/);
  assert.match(dlgHtml, /aria-modal="true"/);
  assert.match(dlgHtml, /确认操作/);

  const walk = (dir) => {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walk(full));
      else if (/\.(tsx|ts)$/.test(entry.name)) out.push(full);
    }
    return out;
  };
  const files = [...walk(path.join(process.cwd(), "app")), ...walk(path.join(process.cwd(), "components"))];
  const offenders = [];
  for (const f of files) {
    const src = fs.readFileSync(f, "utf8");
    if (/\b(?:window\.)?confirm\s*\(/.test(src)) offenders.push(path.relative(process.cwd(), f));
  }
  assert.deepEqual(offenders, [], `Found residual window.confirm/confirm() calls: ${offenders.join(", ")}`);
});
