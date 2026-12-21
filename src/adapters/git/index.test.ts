import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, realpath, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { testRootPrefix } from "../../paths.ts";
import { bareRepository, fixtureGit } from "../../testkit/index.ts";
import { git } from "./index.ts";

async function files(dir: string, prefix = ""): Promise<[string, string, number][]> {
  const result: [string, string, number][] = [];
  for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(dir, entry.name);
    const name = join(prefix, entry.name);
    if (entry.isDirectory()) result.push(...await files(path, name));
    else result.push([name, await readFile(path, "hex"), (await stat(path)).nlink]);
  }
  return result;
}

test("Teg fetches into a private checkout and creates a repeatable worktree without writing to the source", async t => {
  const root = await realpath(await mkdtemp(testRootPrefix()));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { source, author, first, push } = await bareRepository(root);
  const gitDir = join(root, "state", "checkout.git");
  const path = join(root, "state", "workspace");
  const branch = "teg/task-1/agent-1";
  // A source branch must not take up Teg's branch namespace.
  fixtureGit(author, "push", source, "HEAD:refs/heads/teg");
  const original = await files(source);
  const named = await git.identify(source);
  assert.deepEqual(named, { repository: source, source });
  assert.equal(await git.fetchCheckout({ source: named.source, gitDir }), undefined);
  assert.deepEqual(await files(source), original);
  const commit = await push("second");
  const updated = await files(source);
  assert.equal(await git.fetchCheckout({ source: named.source, gitDir }), undefined);
  const request = { gitDir, path, branch, commit };
  assert.deepEqual(await git.createWorkspace(request), { gitDir, path, branch });
  assert.deepEqual(await git.createWorkspace(request), { gitDir, path, branch });
  assert.equal(fixtureGit(path, "rev-parse", "--path-format=absolute", "--git-common-dir"), gitDir);
  assert.equal(fixtureGit(path, "branch", "--show-current"), branch);
  assert.equal(fixtureGit(path, "rev-parse", "HEAD"), commit);
  assert.equal(await readFile(join(path, "file.txt"), "utf8"), "second");
  assert.deepEqual(await files(source), updated);
  assert.equal(fixtureGit(source, "branch", "--list", "teg/*"), "");
  await assert.rejects(stat(join(gitDir, "objects", "info", "alternates")), { code: "ENOENT" });

  const older = join(root, "state", "older");
  await git.createWorkspace({ ...request, path: older, branch: "teg/task-1/agent-2", commit: first });
  assert.equal(fixtureGit(older, "rev-parse", "HEAD"), first);
  assert.equal(fixtureGit(path, "rev-parse", "HEAD"), commit);

  fixtureGit(author, "remote", "add", "origin", source);
  const local = await git.identify(author);
  assert.deepEqual(local, { source: author, repository: source });
  const manual = await files(author);
  assert.equal(await git.fetchCheckout({ source: local.source, gitDir }), undefined);
  assert.deepEqual(await files(author), manual);
});

test("failed source clone and fetch return a repository failure without damaging the private checkout", async t => {
  const root = await realpath(await mkdtemp(testRootPrefix()));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { source } = await bareRepository(root);
  const gitDir = join(root, "state", "checkout.git");
  const missing = { source: join(root, "missing.git"), gitDir };
  assert.deepEqual(await git.fetchCheckout(missing), { error: "repository-unavailable" });
  assert.deepEqual(await readdir(join(root, "state")), []);
  assert.equal(await git.fetchCheckout({ source, gitDir }), undefined);
  const refs = fixtureGit(gitDir, "show-ref");
  assert.deepEqual(await git.fetchCheckout(missing), { error: "repository-unavailable" });
  assert.equal(fixtureGit(gitDir, "show-ref"), refs);
});

test("the kernel repository retains an unreferenced commit for repeatable branch delivery", async t => {
  const root = await realpath(await mkdtemp(testRootPrefix()));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { source, first } = await bareRepository(root);
  const gitDir = join(root, "state", "checkout.git");
  const kernelDir = join(root, "state", "kernel.git");
  const path = join(root, "workspace");
  assert.equal(await git.fetchCheckout({ source, gitDir }), undefined);
  await git.createWorkspace({ gitDir, path, branch: "agent", commit: first });
  fixtureGit(path, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-m", "change");
  const commit = fixtureGit(path, "rev-parse", "HEAD");
  fixtureGit(path, "reset", "--hard", first);
  assert.equal(fixtureGit(gitDir, "for-each-ref", "--contains", commit), "");

  const request = { gitDir, kernelDir, id: "copy-1", commit, base: first };
  assert.deepEqual(await git.copyCommit(request), { status: "accepted" });
  assert.equal(fixtureGit(kernelDir, "rev-list", commit), `${commit}\n${first}`);
  await rm(gitDir, { recursive: true });
  assert.deepEqual(await git.copyCommit(request), { status: "accepted" });

  assert.equal(await git.fetchCheckout({ source, gitDir }), undefined);
  assert.throws(() => fixtureGit(gitDir, "cat-file", "-t", commit));
  const branch = "fix/integration-tests";
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.deepEqual(await git.deliverBranch({ kernelDir, gitDir, branch, commit }), { gitDir, branch, commit });
    assert.equal(fixtureGit(gitDir, "rev-parse", `refs/heads/${branch}`), commit);
  }
  assert.equal(fixtureGit(source, "branch", "--list", branch), "");
});
