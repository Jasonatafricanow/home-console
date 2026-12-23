import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const { purgeCheckpoints, workspacePath } = await import("./checkpoint-purge.ts");

// A shadow repository like the agent's: GIT_DIR outside the work tree, a snapshot per turn.
function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-checkpoints-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const worktree = path.join(base, "workspace");
  const gitDir = path.join(base, "home", ".workspace-checkpoints.git");
  fs.mkdirSync(path.join(worktree, "generated"), { recursive: true });
  fs.mkdirSync(path.dirname(gitDir), { recursive: true });
  const env = { ...process.env, GIT_DIR: gitDir, GIT_WORK_TREE: worktree, GIT_CONFIG_NOSYSTEM: "1" };
  const git = (...args) => execFileSync("git", ["-c", "user.name=agent-checkpoint", "-c", "user.email=c@localhost", "-c", "core.autocrlf=false", ...args], { env, cwd: worktree }).toString().trim();
  git("init", "-q");
  const snapshot = (label, files) => {
    for (const [name, content] of Object.entries(files)) {
      const file = path.join(worktree, name);
      if (content === null) fs.rmSync(file); else fs.writeFileSync(file, content);
    }
    git("add", "-A");
    git("commit", "-q", "-m", label);
    return git("rev-parse", "HEAD");
  };
  const config = { gitDir, worktree, pendingPath: path.join(base, "state", "pending.json") };
  return { git, snapshot, config, worktree, gitDir };
}

const blobPath = (gitDir, sha) => path.join(gitDir, "objects", sha.slice(0, 2), sha.slice(2));

test("a deleted file leaves every snapshot; everything else, messages and authors included, stays", async (t) => {
  const { git, snapshot, config, worktree, gitDir } = fixture(t);
  const before = snapshot("用户：先建个笔记", { "notes.md": "notes" });
  snapshot("用户：画一张猫", { "generated/猫.png": "secret-cat-bytes" });
  snapshot("代理回复后", { "notes.md": "notes v2" });
  const catBlob = git("rev-parse", "HEAD:generated/猫.png");
  fs.rmSync(path.join(worktree, "generated", "猫.png")); // the gallery already deleted the file
  const rel = workspacePath(config, path.join(worktree, "generated", "猫.png"));
  assert.equal(rel, "generated/猫.png");

  const res = await purgeCheckpoints([rel], config);
  assert.equal(res.error, undefined);
  assert.deepEqual(res.purged, ["generated/猫.png"]);
  assert.equal(res.rewrittenCommits, 2);
  assert.equal(git("rev-list", "HEAD", "--", "generated/猫.png"), "");
  assert.equal(git("log", "--format=%s", "HEAD"), "代理回复后\n用户：画一张猫\n用户：先建个笔记");
  assert.equal(git("show", "HEAD:notes.md"), "notes v2");
  assert.equal(git("rev-list", "--max-parents=0", "HEAD"), before); // snapshots before the file keep their ids
  assert.equal(fs.existsSync(blobPath(gitDir, catBlob)), false);
  assert.throws(() => git("cat-file", "-e", catBlob));
  assert.equal(fs.existsSync(config.pendingPath), false);
  // The agent's next snapshot works on the rewritten history.
  snapshot("用户：继续", { "notes.md": "notes v3" });
  assert.equal(git("rev-list", "--count", "HEAD"), "4");
});

test("content another path still holds is not removed", async (t) => {
  const { git, snapshot, config, worktree } = fixture(t);
  snapshot("one", { "generated/a.png": "same-bytes", "generated/b.png": "same-bytes" });
  const blob = git("rev-parse", "HEAD:generated/b.png");
  fs.rmSync(path.join(worktree, "generated", "a.png"));
  const res = await purgeCheckpoints(["generated/a.png"], config);
  assert.equal(res.removedBlobs, 0);
  assert.equal(git("cat-file", "-p", blob), "same-bytes");
  assert.equal(git("ls-tree", "-r", "--name-only", "HEAD"), "generated/b.png");
});

test("a purge that fails stays pending and goes through next time", async (t) => {
  const { snapshot, config, worktree, git } = fixture(t);
  snapshot("one", { "generated/a.png": "a" });
  fs.rmSync(path.join(worktree, "generated", "a.png"));
  const lock = path.join(config.gitDir, "refs", "heads", "master.lock");
  fs.writeFileSync(lock, ""); // another git process holds the branch
  const failed = await purgeCheckpoints(["generated/a.png"], config);
  assert.ok(failed.error);
  assert.deepEqual(JSON.parse(fs.readFileSync(config.pendingPath, "utf8")), ["generated/a.png"]);
  fs.rmSync(lock);
  const retried = await purgeCheckpoints([], config);
  assert.deepEqual(retried.purged, ["generated/a.png"]);
  assert.equal(git("rev-list", "HEAD", "--", "generated/a.png"), "");
});

test("not configured or no repository: nothing happens", async () => {
  assert.deepEqual(await purgeCheckpoints(["x"], null), { configured: false, purged: [], rewrittenCommits: 0, removedBlobs: 0 });
});

test("detached HEAD, nested directory collapse, empty tree, and multi-commit scaling", async (t) => {
  const { git, snapshot, config, worktree, gitDir } = fixture(t);
  const base = snapshot("initial-on-branch", { "init.md": "ok" });
  git("checkout", "--quiet", "--detach", base);
  fs.mkdirSync(path.join(worktree, "generated", "deep"), { recursive: true });
  snapshot("only-target", { "init.md": null, "generated/deep/secret.png": "top-secret" });
  const secretBlob = git("rev-parse", "HEAD:generated/deep/secret.png");
  for (let i = 0; i < 20; i++) snapshot(`turn-${i}`, { "notes.md": `line-${i}` });
  fs.rmSync(path.join(worktree, "generated", "deep", "secret.png"));

  const res = await purgeCheckpoints(["generated/deep/secret.png"], config);
  assert.equal(res.error, undefined);
  assert.equal(res.rewrittenCommits, 21);
  assert.equal(git("rev-list", "HEAD", "--", "generated/deep/secret.png"), "");
  // First detached snapshot had only generated/deep/secret.png, so its tree becomes empty.
  const firstDetached = git("rev-list", "--reverse", `${base}..HEAD`).split(/\r?\n/)[0];
  assert.equal(git("ls-tree", "-r", "--name-only", firstDetached), "");
  assert.equal(fs.existsSync(blobPath(gitDir, secretBlob)), false);
});
