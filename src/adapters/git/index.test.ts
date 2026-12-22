import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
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
  assert.deepEqual(await git.fetchCheckout({ ...named, gitDir }), { baseBranch: "main", head: first });
  assert.deepEqual(await files(source), original);
  const commit = await push("second");
  const updated = await files(source);
  assert.deepEqual(await git.fetchCheckout({ ...named, gitDir }), { baseBranch: "main", head: commit });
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
  assert.deepEqual(await git.fetchCheckout({ ...local, gitDir }), { baseBranch: "main", head: commit });
  assert.deepEqual(await files(author), manual);
});

test("Workspace removal deletes only clean or ignored-only Workspaces and their branches", async t => {
  const root = await realpath(await mkdtemp(testRootPrefix()));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { source, first: commit } = await bareRepository(root);
  const gitDir = join(root, "checkout.git");
  await git.fetchCheckout({ source, repository: source, gitDir });
  await mkdir(join(gitDir, "info"), { recursive: true });
  await writeFile(join(gitDir, "info", "exclude"), "ignored.txt\n");
  for (const [kind, changes] of [["clean", []], ["ignored", []], ["already-removed", []], ["modified", [" M file.txt"]],
    ["staged", ["M  file.txt"]], ["untracked", ["?? untracked.txt"]], ["assumed-unchanged", ["Index hides changes: file.txt"]]] as const) {
    const path = join(root, kind);
    const branch = `teg/task/${kind}`;
    const workspace = await git.createWorkspace({ gitDir, path, branch, commit });
    if (kind === "ignored") await writeFile(join(path, "ignored.txt"), kind);
    if (kind === "modified" || kind === "staged" || kind === "assumed-unchanged") await writeFile(join(path, "file.txt"), kind);
    if (kind === "staged") fixtureGit(path, "add", "file.txt");
    if (kind === "assumed-unchanged") fixtureGit(path, "update-index", "--assume-unchanged", "file.txt");
    if (kind === "untracked") await writeFile(join(path, "untracked.txt"), kind);
    if (kind === "already-removed") fixtureGit(gitDir, "worktree", "remove", path);
    const result = changes.length ? { removed: false, changes } : { removed: true };
    assert.deepEqual(await git.removeWorkspace(workspace), result, kind);
    assert.deepEqual(await git.removeWorkspace(workspace), result, `${kind} retry`);
    if (changes.length) {
      assert.equal(fixtureGit(gitDir, "rev-parse", branch), commit);
      assert.equal(await readFile(join(path, kind === "untracked" ? "untracked.txt" : "file.txt"), "utf8"), kind);
    } else {
      await assert.rejects(stat(path), { code: "ENOENT" });
      assert.equal(fixtureGit(gitDir, "branch", "--list", branch), "");
    }
  }
});

test("checkout preparation fetches the address's default branch instead of using the user's HEAD", async t => {
  const root = await realpath(await mkdtemp(testRootPrefix()));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { source: repository, author: source, first, push } = await bareRepository(root);
  fixtureGit(source, "remote", "add", "origin", repository);
  const head = await push("remote head");
  fixtureGit(repository, "branch", "stable/release", head);
  fixtureGit(repository, "symbolic-ref", "HEAD", "refs/heads/stable/release");
  fixtureGit(repository, "branch", "-f", "main", first);
  fixtureGit(source, "switch", "-c", "local", first);
  fixtureGit(source, "branch", "-f", "main", first);
  fixtureGit(source, "commit", "--allow-empty", "-m", "unpushed");
  const localHead = fixtureGit(source, "rev-parse", "HEAD");
  const gitDir = join(root, "state", "checkout.git");
  const branch = "fix/file";
  assert.deepEqual(await git.fetchCheckout({ source, repository, branch, gitDir }), { baseBranch: "stable/release", head });
  assert.equal(fixtureGit(gitDir, "cat-file", "-t", head), "commit");
  assert.equal(fixtureGit(gitDir, "cat-file", "-t", localHead), "commit");

  fixtureGit(repository, "branch", branch, head);
  assert.deepEqual(await git.fetchCheckout({ source, repository, branch, gitDir }), { error: "remote-branch-in-use" });
});

test("an unreachable address returns a repository failure without damaging the private checkout", async t => {
  const root = await realpath(await mkdtemp(testRootPrefix()));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { source, first } = await bareRepository(root);
  const gitDir = join(root, "state", "checkout.git");
  const missingPath = join(root, "missing.git");
  const missing = { source: missingPath, repository: missingPath, gitDir };
  assert.deepEqual(await git.fetchCheckout(missing), { error: "repository-unavailable" });
  await assert.rejects(stat(gitDir), { code: "ENOENT" });
  assert.deepEqual(await git.fetchCheckout({ source, repository: source, gitDir }), { baseBranch: "main", head: first });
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
  assert.deepEqual(await git.fetchCheckout({ source, repository: source, gitDir }), { baseBranch: "main", head: first });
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

  assert.deepEqual(await git.fetchCheckout({ source, repository: source, gitDir }), { baseBranch: "main", head: first });
  assert.throws(() => fixtureGit(gitDir, "cat-file", "-t", commit));
  const branch = "fix/integration-tests";
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.deepEqual(await git.deliverBranch({ kernelDir, gitDir, branch, commit }), { gitDir, branch, commit });
    assert.equal(fixtureGit(gitDir, "rev-parse", `refs/heads/${branch}`), commit);
  }
  assert.equal(fixtureGit(source, "branch", "--list", branch), "");
});
