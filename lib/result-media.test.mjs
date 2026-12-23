import test from "node:test";
import assert from "node:assert/strict";
import { imagePathsInResult } from "./result-media.ts";

test("finds image paths a tool result names", () => {
  assert.deepEqual(imagePathsInResult('{"status":"ok","file":"/data/agent/workspace/generated/20261116-000134-71c8b0.png","sent":false}'),
    ["/data/agent/workspace/generated/20261116-000134-71c8b0.png"]);
  assert.deepEqual(imagePathsInResult('{"queued":true,"kind":"photo","file":"/data/agent/workspace/life-wheel.png","bytes":59953}'), ["/data/agent/workspace/life-wheel.png"]);
  assert.deepEqual(imagePathsInResult("saved to /a/b.JPG and /a/b.JPG, see /a/notes.txt"), ["/a/b.JPG"]);
  assert.deepEqual(imagePathsInResult("/a/../etc/x.png"), []);
  assert.deepEqual(imagePathsInResult(null), []);
});
