import assert from "node:assert/strict";
import test from "node:test";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";

globalThis.React = React;

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  jsx: true,
  interopDefault: true,
  moduleCache: false,
});

const { RightSidePanel } = await jiti.import("../../components/chat/RightSidePanel.tsx");
const { DirectInput } = await jiti.import("../../components/vault/DirectInput.tsx");

test("O52R-06: collapsed RightSidePanel renders nothing and triggers zero polling fetches", () => {
  const savedFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    throw new Error("should not fetch when collapsed");
  };
  try {
    const html = renderToStaticMarkup(
      createElement(RightSidePanel, {
        open: false,
        onClose: () => {},
        agentId: "primary",
        desktopViewer: "http://127.0.0.1:6080/vnc.html",
        errand: { id: "e1", task: "订机票", steps: 3, maxSteps: 20, cost: 0.42, maxUsd: 2.0 },
      }),
    );
    assert.equal(html, "");
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = savedFetch;
  }
});

test("O52R-06: open RightSidePanel renders close control, errand budget bar, noVNC link, and sleeping placeholder", () => {
  const html = renderToStaticMarkup(
    createElement(RightSidePanel, {
      open: true,
      onClose: () => {},
      agentId: "primary",
      desktopViewer: "http://127.0.0.1:6080/vnc.html",
      errand: { id: "e1", task: "订机票", steps: 3, maxSteps: 20, cost: 0.42, maxUsd: 2.0 },
    }),
  );
  assert.match(html, /实时浏览器 · 直接输入/);
  assert.match(html, /收起 ✕/);
  assert.match(html, /关闭右侧面板/);
  assert.match(html, /差事 #e1 · 订机票/);
  assert.match(html, /3\/20 步/);
  assert.match(html, /\$0\.42\/\$2\.00/);
  assert.match(html, /打开全屏控制/);
  assert.match(html, /正在读取当前代理浏览器画面/);

  const directHtml = renderToStaticMarkup(
    createElement(DirectInput, { active: false, compact: true, agentId: "primary" }),
  );
  assert.match(directHtml, /正在读取当前代理浏览器画面/);
});

test("W5: RightSidePanel uses top:0px when embed=true and top:40px when standalone", () => {
  const standaloneHtml = renderToStaticMarkup(
    createElement(RightSidePanel, {
      open: true,
      onClose: () => {},
      agentId: "primary",
      embed: false,
    }),
  );
  assert.match(standaloneHtml, /top:40px/);

  const embedHtml = renderToStaticMarkup(
    createElement(RightSidePanel, {
      open: true,
      onClose: () => {},
      agentId: "primary",
      embed: true,
    }),
  );
  assert.match(embedHtml, /top:0px/);
  assert.doesNotMatch(embedHtml, /top:40px/);
});
