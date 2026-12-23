import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const { deleteArtifacts, listArtifacts, resolveArtifact, sessionOnlyArtifacts, setKept } = await import("./artifacts.ts");

function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-artifacts-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const generated = path.join(base, "workspace", "generated");
  fs.mkdirSync(path.join(generated, "sub"), { recursive: true });
  for (const name of ["a.png", "b.png", "sub/c.pdf", ".hidden.png"]) fs.writeFileSync(path.join(generated, name), name);
  const old = path.join(generated, "b.png");
  fs.utimesSync(old, new Date("2026-01-01"), new Date("2026-01-01"));
  const outside = path.join(base, "secret.txt");
  fs.writeFileSync(outside, "x");
  const s1 = path.join(base, "s1.jsonl");
  const s2 = path.join(base, "s2.jsonl");
  // Container paths: a different prefix, the same `<folder>/<path>` tail.
  fs.writeFileSync(s1, '{"path":"/data/agent/workspace/generated/a.png"}\n{"x":"generated/sub/c.pdf"}\n');
  fs.writeFileSync(s2, '{"path":"/data/agent/workspace/generated/b.png"}\n{"x":"generated/sub/c.pdf"}\n');
  const config = { roots: [generated], indexPath: path.join(base, "state", "artifacts.json"), staleDays: 14 };
  const sessions = [{ id: "s1", path: s1 }, { id: "s2", path: s2 }];
  return { generated, outside, config, sessions, now: Date.parse("2026-11-17T00:00:00Z") };
}

test("lists files with the sessions that cite them, skipping dot files", (t) => {
  const { config, sessions, now, generated } = fixture(t);
  const byName = Object.fromEntries(listArtifacts(sessions, config, now).map((a) => [a.ref, a]));
  assert.deepEqual(Object.keys(byName).sort(), ["generated/a.png", "generated/b.png", "generated/sub/c.pdf"]);
  assert.deepEqual(byName["generated/a.png"].sessionIds, ["s1"]);
  assert.deepEqual(byName["generated/sub/c.pdf"].sessionIds, ["s1", "s2"]);
  assert.equal(byName["generated/b.png"].cleanup, "stale");
  assert.equal(byName["generated/a.png"].key, path.join(generated, "a.png"));
});

test("a file no session cites is offered for cleanup; a kept one never is", (t) => {
  const { config, now, generated } = fixture(t);
  const list = listArtifacts([], config, now);
  assert.ok(list.every((a) => a.cleanup === "orphaned"));
  setKept([path.join(generated, "a.png")], true, config);
  const kept = listArtifacts([], config, now).find((a) => a.name === "a.png");
  assert.equal(kept.kept, true);
  assert.equal(kept.cleanup, undefined);
});

test("keep is a mark, the file stays where it is, and a kept file cannot be deleted", (t) => {
  const { config, generated } = fixture(t);
  const a = path.join(generated, "a.png");
  setKept([a], true, config);
  assert.ok(fs.existsSync(a));
  assert.deepEqual(deleteArtifacts([a], config), { deleted: [], kept: [a], refused: [] });
  setKept([a], false, config);
  assert.deepEqual(deleteArtifacts([a], config).deleted, [a]);
  assert.equal(fs.existsSync(a), false);
});

test("only files inside a root can be read, kept or deleted", (t) => {
  const { config, generated, outside } = fixture(t);
  assert.equal(resolveArtifact(outside, config), null);
  assert.equal(resolveArtifact(path.join(generated, "..", "..", "secret.txt"), config), null);
  assert.equal(resolveArtifact(path.join(generated, ".hidden.png"), config), null);
  assert.equal(resolveArtifact(generated, config), null);
  assert.deepEqual(deleteArtifacts([outside], config).refused, [outside]);
  assert.ok(fs.existsSync(outside));
  assert.deepEqual(setKept([outside], true, config), []);
});

test("deleting a session offers only the unkept files no other session cites", (t) => {
  const { config, sessions, now, generated } = fixture(t);
  setKept([path.join(generated, "b.png")], true, config);
  const list = listArtifacts(sessions, config, now);
  assert.deepEqual(sessionOnlyArtifacts(["s1"], list).map((a) => a.ref), ["generated/a.png"]);
  assert.deepEqual(sessionOnlyArtifacts(["s1", "s2"], list).map((a) => a.ref).sort(), ["generated/a.png", "generated/sub/c.pdf"]);
});

test("resolveMedia serves only raster images inside the media roots", async () => {
  const { resolveMedia } = await import("./artifacts.ts");
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "media-"));
  const workspace = path.join(base, "workspace");
  fs.mkdirSync(path.join(workspace, ".hidden"), { recursive: true });
  for (const name of ["sent.png", "notes.txt", "page.svg", ".hidden/x.png"]) fs.writeFileSync(path.join(workspace, name), "x");
  fs.writeFileSync(path.join(base, "outside.png"), "x");
  const config = { roots: [], mediaRoots: [workspace], indexPath: path.join(base, "i.json"), staleDays: 14 };
  assert.equal(resolveMedia(path.join(workspace, "sent.png"), config), fs.realpathSync(path.join(workspace, "sent.png")));
  for (const name of ["notes.txt", "page.svg", ".hidden/x.png", "missing.png"]) assert.equal(resolveMedia(path.join(workspace, name), config), null, name);
  assert.equal(resolveMedia(path.join(base, "outside.png"), config), null);
  assert.equal(resolveMedia(path.join(workspace, "..", "outside.png"), config), null);
});

test("non-canonical paths to a kept file cannot bypass delete protection, and prefix filenames do not collide", (t) => {
  const { config, generated } = fixture(t);
  const a = path.join(generated, "a.png");
  setKept([a], true, config);
  const nonCanonical = path.join(generated, "sub", "..", "a.png");
  assert.deepEqual(deleteArtifacts([nonCanonical], config), { deleted: [], kept: [nonCanonical], refused: [] });
  assert.equal(fs.existsSync(a), true);

  const s = path.join(path.dirname(generated), "prefix.jsonl");
  fs.writeFileSync(s, '{"path":"/data/agent/workspace/generated/a.png.bak"}\n');
  const listed = listArtifacts([{ id: "prefix", path: s }], config);
  assert.deepEqual(listed.find((x) => x.ref === "generated/a.png").sessionIds, []);

  const big = path.join(path.dirname(generated), "with-base64.jsonl");
  fs.writeFileSync(big, `{"data":"${"A".repeat(512)}","path":"/data/agent/workspace/generated/a.png"}\n`);
  assert.deepEqual(listArtifacts([{ id: "big", path: big }], config).find((x) => x.ref === "generated/a.png").sessionIds, ["big"]);
});
