import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";
import { formatCountdown, isExpiredAt, parseExpiresAt } from "../../lib/card-expiry.ts";

globalThis.React = React;

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  jsx: true,
  interopDefault: true,
  moduleCache: false,
});

const { PanelHub, visiblePanels } = await jiti.import("../../components/PanelHub.tsx");

test("W3: PanelHub removes /app/stock/, isolates :8001 vs :8780 capabilities, renames 观察窗 (/ow/agent/), and never duplicates active highlight", () => {
  const zhongshu = visiblePanels("/app/piweb", "zhongshu");
  const zHrefs = zhongshu.map((p) => p.href);
  const zLabels = zhongshu.map((p) => p.label);

  assert.ok(!zHrefs.includes("/app/stock/"), "404 dead link /app/stock/ must be removed");
  assert.ok(zHrefs.includes("/app/health/"), "missing /app/health/ on zhongshu");
  assert.ok(
    zHrefs.includes("/app/desktop/vnc.html?path=app/desktop/websockify&autoconnect=1&resize=scale"),
    "missing desktop VNC link on zhongshu",
  );
  assert.ok(zHrefs.includes("/app/fluxdown/"), "missing /app/fluxdown/ on zhongshu");
  assert.ok(zHrefs.includes("/ow/agent/"), "missing /ow/agent/ (must not be prefixed with basePath)");
  assert.ok(!zHrefs.includes("/app/piweb/ow/agent/"), "/ow/agent/ must not have basePath prepended");
  assert.ok(zLabels.includes("观察窗"), "OW panel should be labeled 观察窗");
  assert.ok(!zLabels.includes("OpenWebUI"), "must not mislabel /ow/ as OpenWebUI");
  assert.ok(zHrefs.includes("/app/atlas-me/"), "missing /app/atlas-me/ on zhongshu");
  assert.equal(new Set(zLabels).size, zLabels.length, "panel labels must be unique");

  const fnos = visiblePanels("/app/piweb", "fnos");
  const fHrefs = fnos.map((p) => p.href);
  assert.ok(fHrefs.includes("/app/workbench/"));
  assert.ok(fHrefs.includes("/app/nutrition/"));
  assert.ok(fHrefs.includes("/app/proxypanel/"));
  for (const forbidden of ["/app/health/", "/app/fluxdown/", "/ow/agent/", "/app/atlas-me/"]) {
    assert.ok(!fHrefs.includes(forbidden), `fnOS (:8001) must not expose 404 route ${forbidden}`);
  }
  assert.ok(!fHrefs.some((h) => h.startsWith("/app/desktop")), "fnOS (:8001) must not expose /app/desktop");

  const withoutPrefix = visiblePanels("");
  assert.deepEqual(withoutPrefix.map((p) => p.href), ["/chat", "/manage"]);

  for (const active of ["chat", "manage", "atlas"]) {
    const html = renderToStaticMarkup(createElement(PanelHub, { active, basePath: "/app/piweb", gatewayMode: "zhongshu" }));
    const matches = html.match(/aria-current="page"/g) ?? [];
    assert.equal(matches.length, 1, `expected exactly one aria-current="page" for active=${active}`);
  }
});

test("W6: card-expiry formats countdown and detects expiration cleanly", () => {
  assert.equal(parseExpiresAt(undefined), null);
  assert.equal(parseExpiresAt("not-a-date"), null);
  const t0 = Date.parse("2026-12-23T00:00:00Z");
  assert.equal(isExpiredAt("2026-12-23T00:05:00Z", t0), false);
  assert.equal(isExpiredAt("2026-12-23T00:00:00Z", t0), true);
  assert.equal(isExpiredAt("2026-12-22T23:59:59Z", t0), true);
  assert.equal(formatCountdown(0), "已过期");
  assert.equal(formatCountdown(-500), "已过期");
  assert.equal(formatCountdown(45_000), "剩 45 秒");
  assert.equal(formatCountdown(125_000), "剩 2 分 05 秒");
});

test("W6: manage panels unify on readJson(), avoid select bg-transparent, and omit PI_WEB_* env names from UI", async () => {
  const dir = path.join(process.cwd(), "app", "manage");
  for (const name of await readdir(dir)) {
    if (!/\.tsx$/.test(name)) continue;
    const source = await readFile(path.join(dir, name), "utf8");
    assert.ok(!/\.json\(/.test(source), `${name} should use readJson() instead of raw .json()`);
    assert.ok(!/<select[^>]*bg-transparent/.test(source), `${name} must not use bg-transparent on <select>`);
    // Strip block/line comments before checking for PI_WEB_* in user-facing UI strings
    const stripped = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    assert.ok(!/PI_WEB_[A-Z0-9_]+/.test(stripped), `${name} must not expose raw PI_WEB_* env var names in UI`);
  }
});
