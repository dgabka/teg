import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import type { AddressInfo, Server } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { promisify } from "node:util";
import { testRootPrefix } from "../../paths.ts";
import { bareRepository, fixtureGit, fixtureGitConfig } from "../../testkit/index.ts";
import { git } from "./index.ts";

process.env.GIT_CONFIG_GLOBAL = fixtureGitConfig;
process.env.GIT_CONFIG_NOSYSTEM = "1";
const identity = { name: "Fixture Author", email: "author@example.invalid" };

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
  assert.deepEqual(await git.fetchCheckout({ ...named, gitDir }), { baseBranch: "main", head: first, identity });
  assert.deepEqual(await files(source), original);
  const commit = await push("second");
  const updated = await files(source);
  assert.deepEqual(await git.fetchCheckout({ ...named, gitDir }), { baseBranch: "main", head: commit, identity });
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
  assert.deepEqual(await git.fetchCheckout({ ...local, gitDir }), { baseBranch: "main", head: commit, identity });
  assert.deepEqual(await files(author), manual);
});

test("checkout preparation uses global identity for an address and conditional identity for a Checkout", async t => {
  const root = await realpath(await mkdtemp(testRootPrefix()));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { source: repository, author: source, first: commit } = await bareRepository(root);
  fixtureGit(source, "config", "--local", "--remove-section", "user");
  const global = join(root, "global.gitconfig");
  const previous = process.env.GIT_CONFIG_GLOBAL;
  process.env.GIT_CONFIG_GLOBAL = global;
  t.after(() => { if (previous === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = previous; });
  await writeFile(global, `[user]\nname = Global User\nemail = global@example.invalid\n` +
    `[includeIf "gitdir:${source}/.git"]\npath = checkout.gitconfig\n`);
  await writeFile(join(root, "checkout.gitconfig"), "[user]\nname = Checkout User\nemail = checkout@example.invalid\n");

  const gitDir = join(root, "checkout.git");
  const named = await git.fetchCheckout({ source: repository, repository, gitDir });
  assert.ok(!("error" in named));
  assert.deepEqual(named.identity, { name: "Global User", email: "global@example.invalid" });
  const manual = await git.fetchCheckout({ source, repository, gitDir });
  assert.ok(!("error" in manual));
  assert.deepEqual(manual.identity, { name: "Checkout User", email: "checkout@example.invalid" });
  assert.equal(fixtureGit(gitDir, "config", "--local", "--get", "user.name"), "Checkout User");

  const path = join(root, "workspace");
  await git.createWorkspace({ gitDir, path, branch: "agent", commit, identity: named.identity });
  fixtureGit(path, "switch", "--detach");
  // Refreshing the shared checkout must not replace the identity of an existing Workspace.
  assert.deepEqual(await git.fetchCheckout({ source, repository, gitDir }), manual);
  fixtureGit(path, "commit", "--allow-empty", "-m", "Change file");
  assert.equal(fixtureGit(path, "log", "-1", "--format=%an <%ae> / %cn <%ce>"),
    "Global User <global@example.invalid> / Global User <global@example.invalid>");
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

test("a clean Workspace moves to an exact commit and keeps ignored files on retry", async t => {
  const root = await realpath(await mkdtemp(testRootPrefix()));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { source, author, first, push } = await bareRepository(root);
  const commit = await push("next");
  fixtureGit(author, "mv", "file.txt", "renamed.txt");
  fixtureGit(author, "commit", "-m", "Rename file");
  fixtureGit(author, "push", source, "main");
  const target = fixtureGit(author, "rev-parse", "HEAD");
  const gitDir = join(root, "checkout.git");
  await git.fetchCheckout({ source, repository: source, gitDir });
  const workspace = await git.createWorkspace({ gitDir, path: join(root, "workspace"), branch: "teg/task/agent", commit: first });
  await mkdir(join(gitDir, "info"), { recursive: true });
  await writeFile(join(gitDir, "info", "exclude"), "ignored.txt\n");
  await writeFile(join(workspace.path, "ignored.txt"), "keep me");
  for (const [oid, file] of [[commit, "file.txt"], [target, "renamed.txt"], [target, "renamed.txt"]]) {
    assert.deepEqual(await git.moveWorkspace({ ...workspace, kernelDir: join(root, "unused.git"), commit: oid }), { moved: true });
    assert.equal(fixtureGit(workspace.path, "symbolic-ref", "HEAD"), `refs/heads/${workspace.branch}`);
    assert.equal(fixtureGit(workspace.path, "rev-parse", "HEAD"), oid);
    assert.equal(fixtureGit(workspace.path, "status", "--porcelain"), "");
    assert.deepEqual((await readdir(workspace.path)).sort(), [".git", "ignored.txt", file].sort());
    assert.equal(await readFile(join(workspace.path, file), "utf8"), "next");
    assert.equal(await readFile(join(workspace.path, "ignored.txt"), "utf8"), "keep me");
  }
});

test("Workspace removal reports Git refusals, and moves refuse populated submodules", async t => {
  const root = await realpath(await mkdtemp(testRootPrefix()));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { source, author, first } = await bareRepository(root);
  const module = join(root, "module.git");
  fixtureGit(root, "clone", "--bare", source, module);
  fixtureGit(author, "-c", "protocol.file.allow=always", "submodule", "add", module, "module");
  fixtureGit(author, "commit", "-m", "Add module");
  fixtureGit(author, "push", source, "main");
  const commit = fixtureGit(author, "rev-parse", "HEAD");
  assert.notEqual(commit, first);
  const gitDir = join(root, "checkout.git");
  await git.fetchCheckout({ source, repository: source, gitDir });
  const create = (name: string) => git.createWorkspace({ gitDir, path: join(root, name), branch: `teg/task/${name}`, commit });

  const withModule = await create("submodule");
  const move = { ...withModule, kernelDir: join(root, "unused.git"), commit };
  assert.deepEqual(await git.moveWorkspace(move), { moved: true });
  fixtureGit(withModule.path, "-c", "protocol.file.allow=always", "submodule", "update", "--init");
  assert.deepEqual(await git.moveWorkspace(move), { moved: false, changes: ["Workspace contains a populated submodule: module"] });
  const locked = await create("locked");
  fixtureGit(gitDir, "worktree", "lock", "--reason", "still needed", locked.path);
  const damaged = await create("damaged");
  await writeFile(join(damaged.path, ".git"), "gitdir: /missing\n");
  for (const [workspace, reason] of [[withModule, /submodules/], [locked, /still needed/], [damaged, /^Git rev-parse failed/]] as const) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await git.removeWorkspace(workspace);
      assert.ok(!result.removed);
      assert.equal(result.changes.length, 1);
      assert.match(result.changes[0], reason);
      assert.ok((await stat(workspace.path)).isDirectory());
      assert.equal(fixtureGit(gitDir, "rev-parse", workspace.branch), commit);
    }
  }

  const shared = await create("shared");
  const elsewhere = join(root, "elsewhere");
  fixtureGit(shared.path, "worktree", "add", "--force", elsewhere, shared.branch);
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await git.removeWorkspace(shared);
    assert.ok(!result.removed);
    assert.match(result.changes[0], /^Workspace removed, but its branch remains: .*elsewhere/);
  }
  assert.equal(fixtureGit(elsewhere, "rev-parse", "HEAD"), commit);
  fixtureGit(gitDir, "worktree", "remove", elsewhere);
  assert.deepEqual(await git.removeWorkspace(shared), { removed: true });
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
  assert.deepEqual(await git.fetchCheckout({ source, repository, branch, gitDir }), { baseBranch: "stable/release", head, identity });
  assert.equal(fixtureGit(gitDir, "cat-file", "-t", head), "commit");
  assert.equal(fixtureGit(gitDir, "cat-file", "-t", localHead), "commit");

  assert.equal(await git.checkBranch({ repository, branch }), "available");
  assert.equal(await git.checkBranch({ repository: join(root, "gone.git"), branch }), "repository-unavailable");
  fixtureGit(repository, "branch", branch, head);
  assert.equal(await git.checkBranch({ repository, branch }), "branch-in-use");
  assert.deepEqual(await git.fetchCheckout({ source, repository, branch, gitDir }), { error: "remote-branch-in-use" });
  fixtureGit(repository, "branch", "docs/guide/typo", head);
  for (const conflicting of ["docs", "docs/guide", "docs/guide/typo/more"]) {
    assert.equal(await git.checkBranch({ repository, branch: conflicting }), "branch-in-use");
    assert.deepEqual(await git.fetchCheckout({ source, repository, branch: conflicting, gitDir }), { error: "remote-branch-in-use" }, conflicting);
  }
  for (const separate of ["doc", "docs/guides", "docs/guide/typos"]) {
    assert.deepEqual(await git.fetchCheckout({ source, repository, branch: separate, gitDir }),
      { baseBranch: "stable/release", head, identity }, separate);
  }
  // More conflicting names than Git output is buffered for.
  await writeFile(join(repository, "packed-refs"), Array.from({ length: 6000 }, (_, i) =>
    `${head} refs/heads/many/${"long".repeat(45)}-${String(i).padStart(4, "0")}\n`).join(""));
  assert.deepEqual(await git.fetchCheckout({ source, repository, branch: "many", gitDir }), { error: "remote-branch-in-use" });
});

test("branches that the source deleted or renamed do not block a later fetch", async t => {
  const root = await realpath(await mkdtemp(testRootPrefix()));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { source: repository, author: source, first, push } = await bareRepository(root);
  const gitDir = join(root, "state", "checkout.git");
  const kernelDir = join(root, "state", "kernel.git");
  const path = join(root, "workspace");
  const sourceRefs = () => fixtureGit(gitDir, "for-each-ref", "--format=%(refname)", "refs/teg-source").split("\n");
  const prepare = async (fetchFromAddress: boolean, head: string) => assert.deepEqual(
    await git.fetchCheckout({ source, repository, gitDir, fetchFromAddress }), { baseBranch: "main", head, identity });

  fixtureGit(repository, "branch", "feature", first);
  await prepare(true, first);
  await git.createWorkspace({ gitDir, path, branch: "teg/task/agent", commit: first, identity });
  fixtureGit(path, "commit", "--allow-empty", "-m", "Work");
  const work = fixtureGit(path, "rev-parse", "HEAD");
  assert.equal((await git.copyCommit({ id: "work", gitDir, kernelDir, commit: work, base: first })).status, "accepted");
  assert.ok(!("error" in await git.deliverBranch({ kernelDir, gitDir, branch: "fix/file", commit: work })));

  for (const [deleted, created] of [["feature", "feature/a"], ["feature/a", "feature"]]) {
    const head = await push(created);
    fixtureGit(repository, "branch", "-D", deleted);
    fixtureGit(repository, "branch", created, head);
    await prepare(true, head);
    assert.deepEqual(sourceRefs(), [`refs/teg-source/heads/${created}`, "refs/teg-source/heads/main"]);
  }

  // The user's Checkout and the address hold conflicting names at the same time.
  const head = fixtureGit(repository, "rev-parse", "main");
  fixtureGit(source, "branch", "feature/a", first);
  for (const fromAddress of [false, true, false]) {
    await prepare(fromAddress, head);
    assert.ok(sourceRefs().includes(`refs/teg-source/heads/${fromAddress ? "feature" : "feature/a"}`));
  }

  assert.equal(fixtureGit(path, "symbolic-ref", "HEAD"), "refs/heads/teg/task/agent");
  assert.equal(fixtureGit(path, "rev-parse", "HEAD"), work);
  assert.equal(fixtureGit(gitDir, "rev-parse", "refs/heads/fix/file"), work);
  assert.equal(fixtureGit(kernelDir, "cat-file", "-t", work), "commit");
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
  assert.deepEqual(await git.fetchCheckout({ source, repository: source, gitDir }), { baseBranch: "main", head: first, identity });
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
  assert.deepEqual(await git.fetchCheckout({ source, repository: source, gitDir }), { baseBranch: "main", head: first, identity });
  await git.createWorkspace({ gitDir, path, branch: "agent", commit: first, identity });
  fixtureGit(path, "commit", "--allow-empty", "-m", "first change");
  const parent = fixtureGit(path, "rev-parse", "HEAD");
  fixtureGit(path, "commit", "--allow-empty", "-m", "second change", "-m", "Message body");
  const commit = fixtureGit(path, "rev-parse", "HEAD");
  fixtureGit(path, "reset", "--hard", first);
  assert.equal(fixtureGit(gitDir, "for-each-ref", "--contains", commit), "");

  const request = { gitDir, kernelDir, id: "copy-1", commit, base: first };
  const expected = { status: "accepted", commits: [
    { author: identity, committer: identity, message: "second change\n\nMessage body\n" },
    { author: identity, committer: identity, message: "first change\n" },
  ] };
  assert.deepEqual(await git.copyCommit(request), expected);
  assert.equal(fixtureGit(kernelDir, "rev-list", commit), `${commit}\n${parent}\n${first}`);
  await rm(gitDir, { recursive: true });
  assert.deepEqual(await git.copyCommit(request), expected);

  assert.deepEqual(await git.fetchCheckout({ source, repository: source, gitDir }), { baseBranch: "main", head: first, identity });
  assert.throws(() => fixtureGit(gitDir, "cat-file", "-t", commit));
  const branch = "fix/integration-tests";
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.deepEqual(await git.deliverBranch({ kernelDir, gitDir, branch, commit }), { gitDir, branch, commit });
    assert.equal(fixtureGit(gitDir, "rev-parse", `refs/heads/${branch}`), commit);
  }
  assert.equal(fixtureGit(source, "branch", "--list", branch), "");

  for (const [blocked, conflicting] of [[`${branch}/typo`, branch], ["docs", "docs/agent"]]) {
    if (conflicting !== branch) fixtureGit(gitDir, "branch", conflicting, first);
    const delivery = { kernelDir, gitDir, branch: blocked, commit };
    const refused = await git.deliverBranch(delivery);
    assert.ok("error" in refused);
    assert.ok(refused.error.includes(`refs/heads/${conflicting}`), refused.error);
    fixtureGit(gitDir, "update-ref", "-d", `refs/heads/${conflicting}`);
    assert.deepEqual(await git.deliverBranch(delivery), { gitDir, branch: blocked, commit });
  }
  await assert.rejects(git.deliverBranch({ kernelDir, gitDir, branch, commit: "a".repeat(40) }), /exact commit from the kernel repository/);
});

test("export writes the exact kernel commit, including export-ignored files, without Git metadata", async t => {
  const root = await realpath(await mkdtemp(testRootPrefix()));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { source, author, first, push } = await bareRepository(root);
  const gitDir = join(root, "checkout.git");
  const kernelDir = join(root, "kernel.git");
  const path = join(root, "copy");
  await mkdir(join(author, "bin"));
  await writeFile(join(author, ".gitattributes"), "bin/verify export-ignore text eol=crlf\n");
  await writeFile(join(author, "bin", "verify"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  await symlink("bin/verify", join(author, "verify"));
  fixtureGit(author, "add", ".");
  const commit = await push("accepted");
  await git.fetchCheckout({ source, repository: source, gitDir });
  assert.equal((await git.copyCommit({ id: "verify", gitDir, kernelDir, commit, base: first })).status, "accepted");
  const later = await push("later");
  assert.deepEqual(await git.fetchCheckout({ source, repository: source, gitDir }), { baseBranch: "main", head: later, identity });
  await rm(gitDir, { recursive: true });
  await mkdir(path);

  await assert.rejects(() => git.exportCommit({ kernelDir, commit: "HEAD", path }), /exact commit/);
  await git.exportCommit({ kernelDir, commit, path });
  assert.deepEqual((await readdir(path)).sort(), [".gitattributes", "bin", "file.txt", "verify"]);
  assert.equal(await readFile(join(path, "file.txt"), "utf8"), "accepted");
  assert.equal(await readFile(join(path, "verify"), "utf8"), "#!/bin/sh\nexit 0\n");
  assert.ok((await stat(join(path, "bin", "verify"))).mode & 0o100);
  assert.ok((await lstat(join(path, "verify"))).isSymbolicLink());
  await assert.rejects(() => git.exportCommit({ kernelDir, commit, path }), /empty directory/);
});

test("forge delivery pushes only the accepted commit, replays without updating, and leases the branch", async t => {
  const root = await realpath(await mkdtemp(testRootPrefix()));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { source, first } = await bareRepository(root);
  const repository = "https://github.com/example/project.git";
  const global = join(root, "global.gitconfig");
  const previous = process.env.GIT_CONFIG_GLOBAL;
  process.env.GIT_CONFIG_GLOBAL = global;
  t.after(() => { process.env.GIT_CONFIG_GLOBAL = previous; });
  await writeFile(global, `[include]\npath = ${fixtureGitConfig}\n[url "${source}"]\ninsteadOf = ${repository}\n[push]\nfollowTags = true\n`);
  const gitDir = join(root, "state", "checkout.git");
  const kernelDir = join(root, "state", "kernel.git");
  const path = join(root, "workspace");
  const branch = "fix/file";
  const ref = `refs/heads/${branch}`;
  await git.fetchCheckout({ source: repository, repository, gitDir });
  await git.createWorkspace({ gitDir, path, branch: "teg/task/agent", commit: first, identity });
  const accept = async (id: string, base: string) => {
    fixtureGit(path, "commit", "--allow-empty", "-m", id);
    const commit = fixtureGit(path, "rev-parse", "HEAD");
    assert.equal((await git.copyCommit({ id, gitDir, kernelDir, commit, base })).status, "accepted");
    return commit;
  };
  const commit = await accept("First change", first);
  fixtureGit(path, "tag", "-a", "private-tag", "-m", "Not a delivery");
  fixtureGit(kernelDir, "fetch", gitDir, "refs/tags/private-tag:refs/tags/private-tag");
  const second = await accept("Second change", commit);
  assert.notEqual(fixtureGit(path, "rev-parse", "HEAD"), commit);
  const request = { kernelDir, repository, branch, commit, lastPushed: null };
  const pushHook = join(source, "hooks", "post-receive");
  const updates = join(source, "pushes");
  await writeFile(pushHook, `#!/bin/sh\ncat >> '${updates}'\n`, { mode: 0o700 });
  for (let i = 0; i < 2; i++) assert.deepEqual(await git.pushBranch(request), { status: "pushed" });
  assert.equal(fixtureGit(source, "rev-parse", ref), commit);
  assert.deepEqual(fixtureGit(source, "for-each-ref", "--format=%(refname)").split("\n"), [ref, "refs/heads/main"]);
  assert.equal((await readFile(updates, "utf8")).trim().split("\n").length, 1);

  const revision = { ...request, commit: second, lastPushed: commit };
  // Even an unexpected ancestor that could be fast-forwarded must not be overwritten.
  fixtureGit(source, "update-ref", ref, first);
  assert.deepEqual(await git.pushBranch(revision), { status: "remote-branch-changed" });
  assert.equal(fixtureGit(source, "rev-parse", ref), first);
  fixtureGit(source, "update-ref", "-d", ref);
  assert.deepEqual(await git.pushBranch(revision), { status: "remote-branch-changed" });
  assert.equal(fixtureGit(source, "branch", "--list", branch), "");
  assert.equal((await readFile(updates, "utf8")).trim().split("\n").length, 1);

  fixtureGit(source, "update-ref", ref, commit);
  const gate = join(source, "hooks", "pre-receive");
  await writeFile(gate, "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  assert.deepEqual(await git.pushBranch(revision), { status: "push-failed" });
  await rm(gate);
  for (let i = 0; i < 2; i++) assert.deepEqual(await git.pushBranch(revision), { status: "pushed" });
  assert.equal(fixtureGit(source, "rev-parse", ref), second);
  assert.equal((await readFile(updates, "utf8")).trim().split("\n").length, 2);
});

const exec = promisify(execFile);
const shell = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

// A killed process stays listed until its new parent has collected it.
async function ends(ended: () => Promise<boolean>, message: string) {
  for (let attempt = 0; attempt < 20 && !await ended(); attempt++) await setTimeout(50);
  assert.ok(await ended(), message);
}

async function listen(t: { after(run: () => unknown): void }, server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  return `127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function remoteFixture(t: { after(run: () => unknown): void }) {
  const root = await realpath(await mkdtemp(testRootPrefix()));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { source, author, first } = await bareRepository(root);
  const gitDir = join(root, "checkout.git");
  const kernelDir = join(root, "kernel.git");
  await git.fetchCheckout({ source, repository: source, gitDir });
  assert.equal((await git.copyCommit({ id: "start", gitDir, kernelDir, commit: first, base: first })).status, "accepted");
  return { root, source, author, gitDir, push: { kernelDir, branch: "fix/file", commit: first, lastPushed: null } };
}

test("Workspace moves fetch an unrelated commit and keep every displaced tip until removal", async t => {
  const { root, author, gitDir, push: { kernelDir, commit: base } } = await remoteFixture(t);
  const workspace = await git.createWorkspace({ gitDir, path: join(root, "workspace"), branch: "teg/task/agent", commit: base });
  const orphan = async (name: string) => {
    fixtureGit(author, "switch", "--orphan", name);
    await writeFile(join(author, name), name);
    fixtureGit(author, "add", name);
    fixtureGit(author, "commit", "-m", name);
    fixtureGit(author, "push", kernelDir, name);
    return fixtureGit(author, "rev-parse", "HEAD");
  };
  fixtureGit(workspace.path, "commit", "--allow-empty", "-m", "Workspace work");
  const old = fixtureGit(workspace.path, "rev-parse", "HEAD");
  const first = await orphan("orphan-one");
  const second = await orphan("orphan-two");
  for (const [commit, name] of [[first, "orphan-one"], [second, "orphan-two"]]) {
    assert.throws(() => fixtureGit(gitDir, "cat-file", "-t", commit));
    const request = { ...workspace, kernelDir, commit };
    assert.deepEqual(await git.moveWorkspace(request), { moved: true });
    assert.deepEqual(await git.moveWorkspace(request), { moved: true });
    assert.equal(fixtureGit(workspace.path, "rev-parse", "HEAD"), commit);
    assert.equal(fixtureGit(workspace.path, "status", "--porcelain"), "");
    assert.deepEqual((await readdir(workspace.path)).sort(), [".git", name]);
    assert.equal(await readFile(join(workspace.path, name), "utf8"), name);
  }
  fixtureGit(gitDir, "gc", "--prune=now");
  const saved = [old, first].map(commit => fixtureGit(gitDir, "for-each-ref", "--points-at", commit, "--format=%(refname)"));
  for (const [i, tip] of [old, first].entries()) {
    assert.match(saved[i], /^refs\//);
    assert.equal(fixtureGit(gitDir, "rev-parse", saved[i]), tip);
  }
  assert.deepEqual(await git.removeWorkspace(workspace), { removed: true });
  assert.deepEqual(await git.removeWorkspace(workspace), { removed: true });
  for (const ref of saved) assert.equal(fixtureGit(gitDir, "for-each-ref", ref), "");
});

test("Workspace moves refuse dirty files without changing anything, even at the target commit", async t => {
  const { root, source, author, gitDir, push: { kernelDir, commit } } = await remoteFixture(t);
  fixtureGit(author, "commit", "--allow-empty", "-m", "Next");
  fixtureGit(author, "push", source, "main");
  const target = fixtureGit(author, "rev-parse", "HEAD");
  await git.fetchCheckout({ source, repository: source, gitDir });
  for (const [kind, change] of [["modified", " M file.txt"], ["staged", "M  file.txt"], ["untracked", "?? extra"],
    ["assume-unchanged", "Index hides changes: file.txt"], ["skip-worktree", "Index hides changes: file.txt"]]) {
    const path = join(root, kind);
    const workspace = await git.createWorkspace({ gitDir, path, branch: kind, commit });
    if (kind === "assume-unchanged" || kind === "skip-worktree") fixtureGit(path, "update-index", `--${kind}`, "file.txt");
    await writeFile(join(path, kind === "untracked" ? "extra" : "file.txt"), kind);
    if (kind === "staged") fixtureGit(path, "add", "file.txt");
    const admin = fixtureGit(path, "rev-parse", "--absolute-git-dir");
    const original = await files(path);
    const index = await readFile(join(admin, "index"));
    for (const oid of [target, commit]) {
      assert.deepEqual(await git.moveWorkspace({ ...workspace, kernelDir, commit: oid }), { moved: false, changes: [change] });
      assert.equal(fixtureGit(path, "rev-parse", "HEAD"), commit);
      assert.deepEqual(await files(path), original);
      assert.deepEqual(await readFile(join(admin, "index")), index);
    }
  }
});

test("Workspace moves refuse redirected Git metadata before running Git in the Workspace", async t => {
  const { root, source, gitDir, push: { kernelDir, commit } } = await remoteFixture(t);
  // No Git invocation should reach the foreign configuration.
  const trace = join(root, "trace");
  const previous = process.env.GIT_TRACE2_EVENT;
  fixtureGit(source, "config", "core.fsmonitor", join(root, "unused-monitor"));
  const other = await git.createWorkspace({ gitDir, path: join(root, "other"), branch: "other", commit });
  for (const kind of ["gitfile", "commondir", "symlink", "other-worktree"]) {
    const path = join(root, kind);
    const workspace = await git.createWorkspace({ gitDir, path, branch: kind, commit });
    const admin = fixtureGit(path, "rev-parse", "--absolute-git-dir");
    if (kind === "gitfile") await writeFile(join(path, ".git"), `gitdir: ${source}\n`);
    if (kind === "commondir") await writeFile(join(admin, "commondir"), `${source}\n`);
    if (kind === "other-worktree") await writeFile(join(path, ".git"), await readFile(join(other.path, ".git")));
    if (kind === "symlink") {
      await rm(join(path, ".git"));
      await symlink(source, join(path, ".git"));
    }
    await rm(trace, { force: true });
    process.env.GIT_TRACE2_EVENT = trace;
    try {
      assert.deepEqual(await git.moveWorkspace({ ...workspace, kernelDir, commit }),
        { moved: false, changes: ["Workspace does not match the recorded worktree"] });
      await assert.rejects(stat(trace), { code: "ENOENT" });
    } finally {
      if (previous === undefined) delete process.env.GIT_TRACE2_EVENT;
      else process.env.GIT_TRACE2_EVENT = previous;
    }
    assert.equal(fixtureGit(gitDir, "rev-parse", workspace.branch), commit);
  }
});

test("a Workspace move preserves ignored collisions and refuses to overwrite an interrupted move", async t => {
  const { root, gitDir, push: { kernelDir, commit: base } } = await remoteFixture(t);
  const path = join(root, "workspace");
  const workspace = await git.createWorkspace({ gitDir, path, branch: "agent", commit: base });
  await writeFile(join(path, "added.txt"), "tracked at target");
  fixtureGit(path, "add", "added.txt");
  fixtureGit(path, "commit", "-m", "Add file");
  const commit = fixtureGit(path, "rev-parse", "HEAD");
  fixtureGit(path, "reset", "--hard", base);
  await mkdir(join(gitDir, "info"), { recursive: true });
  await writeFile(join(gitDir, "info", "exclude"), "added.txt\n");
  await writeFile(join(path, "added.txt"), "ignored work");
  const request = { ...workspace, kernelDir, commit };
  const collision = await git.moveWorkspace(request);
  assert.ok(!collision.moved);
  assert.match(collision.changes.join("\n"), /added\.txt/);
  assert.equal(await readFile(join(path, "added.txt"), "utf8"), "ignored work");
  assert.equal(fixtureGit(path, "rev-parse", "HEAD"), base);

  await rm(join(path, "added.txt"));
  const lock = join(gitDir, "refs", "heads", "agent.lock");
  await writeFile(lock, "");
  const interrupted = await git.moveWorkspace(request);
  assert.ok(!interrupted.moved);
  assert.match(interrupted.changes.join("\n"), /agent\.lock/);
  await rm(lock);
  const retry = await git.moveWorkspace(request);
  assert.ok(!retry.moved);
  assert.equal(fixtureGit(gitDir, "rev-parse", "refs/heads/agent"), base);
  assert.equal(await readFile(join(path, "added.txt"), "utf8"), "tracked at target");
});

test("remote commands in a terminal fail without prompting for HTTPS or SSH credentials", { timeout: 60_000 }, async t => {
  const { root, push } = await remoteFixture(t);
  let requests = 0;
  const host = await listen(t, createHttpServer((_request, response) => {
    requests++;
    response.writeHead(401, { "WWW-Authenticate": 'Basic realm="test"' }).end();
  }));
  const askpass = join(root, "askpass");
  await writeFile(askpass, `#!/bin/sh\necho asked >> ${shell(join(root, "asked"))}\necho secret\n`, { mode: 0o700 });
  // Stands in for ssh, which asks for passwords, passphrases and host keys on the terminal.
  const ssh = join(root, "ssh");
  await writeFile(ssh, `#!/bin/sh\necho used >> ${shell(join(root, "ssh-used"))}\n(echo SSH-PROMPT > /dev/tty) 2>/dev/null\nexit 255\n`, { mode: 0o700 });
  const program = join(root, "remote.mjs");
  await writeFile(program, `import { git } from ${JSON.stringify(new URL("index.ts", import.meta.url).href)};
    for (const repository of ["http://${host}/project.git", "ssh://git@example.invalid/project.git"]) {
      console.log(JSON.stringify(await git.pushBranch({ ...${JSON.stringify(push)}, repository })));
      console.log(JSON.stringify(await git.fetchCheckout({ source: repository, repository, gitDir: ${JSON.stringify(join(root, "new.git"))} })));
    }
    console.log("finished");\n`);
  const command = [process.execPath, program];
  const child = spawn("script", process.platform === "darwin" ? ["-q", "/dev/null", ...command]
    : ["-qec", command.map(shell).join(" "), "/dev/null"],
  { env: { ...process.env, GIT_ASKPASS: askpass, SSH_ASKPASS: askpass, GIT_SSH_COMMAND: shell(ssh) },
    stdio: ["ignore", "pipe", "pipe"], timeout: 30_000 });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { output += chunk; });
  await once(child, "close");
  assert.match(output, /finished/);
  assert.equal(output.match(/"push-failed"/g)?.length, 2);
  assert.equal(output.match(/"repository-unavailable"/g)?.length, 2);
  assert.doesNotMatch(output, /Username|Password|SSH-PROMPT/);
  assert.ok(requests >= 2);
  assert.equal((await readFile(join(root, "ssh-used"), "utf8")).trim().split("\n").length, 2);
  await assert.rejects(stat(join(root, "asked")), { code: "ENOENT" });
});

test("a remote command to a server that never answers ends at its limit with its children", { timeout: 60_000 }, async t => {
  const { root, source, gitDir, push } = await remoteFixture(t);
  let connections = 0;
  const host = await listen(t, createServer(socket => {
    connections++;
    socket.on("error", () => {});
    socket.resume();
  }));
  const silent = `http://${host}/project.git`;
  const limits = { exchangeMs: 1000, transferMs: 1000 };
  const commands = {
    push: () => git.pushBranch({ ...push, repository: silent }, limits),
    "ls-remote": () => git.fetchCheckout({ source: silent, repository: silent, gitDir }, limits),
    // A reachable address leaves only the transfer from the source to wait for.
    fetch: () => git.fetchCheckout({ source: silent, repository: source, gitDir }, { ...limits, exchangeMs: 30_000 }),
    clone: () => git.fetchCheckout({ source: silent, repository: source, gitDir: join(root, "new.git") }, { ...limits, exchangeMs: 30_000 }),
  };
  for (const [name, command] of Object.entries(commands)) {
    const before = connections;
    assert.deepEqual(await command(), name === "push" ? { status: "push-failed" } : { error: "repository-unavailable" }, name);
    assert.equal(connections, before + 1, name);
    await ends(async () => !(await exec("ps", ["-A", "-o", "args="])).stdout.includes(host), `${name} left a process`);
  }
  assert.deepEqual((await readdir(root)).filter(name => name.startsWith(".clone-")), []);
});

test("a push that reached the remote before its limit counts as pushed when repeated", { timeout: 30_000 }, async t => {
  const { root, source, push } = await remoteFixture(t);
  const hook = join(source, "hooks", "post-receive");
  const pid = join(root, "hook-pid");
  await writeFile(hook, `#!/bin/sh\necho $$ > ${shell(pid)}\nexec sleep 60\n`, { mode: 0o700 });
  const request = { ...push, repository: source };
  assert.deepEqual(await git.pushBranch(request, { exchangeMs: 3000, transferMs: 3000 }), { status: "push-failed" });
  assert.equal(fixtureGit(source, "rev-parse", "refs/heads/fix/file"), push.commit);
  const hookPid = Number(await readFile(pid, "utf8"));
  await ends(async () => {
    try { process.kill(hookPid, 0); return false; }
    catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
  }, "the hook is still running");
  assert.deepEqual(await git.pushBranch(request), { status: "pushed" });
});

test("remote commands still use the user's credential helper", { timeout: 30_000 }, async t => {
  const { root, push } = await remoteFixture(t);
  const authorizations = new Set<string | undefined>();
  const host = await listen(t, createHttpServer((request, response) => {
    authorizations.add(request.headers.authorization);
    response.writeHead(request.headers.authorization ? 404 : 401, { "WWW-Authenticate": 'Basic realm="test"' }).end();
  }));
  const config = join(root, "global.gitconfig");
  await writeFile(config, `[include]\npath = ${fixtureGitConfig}\n[credential]\nhelper = "!f() { echo username=user; echo password=secret; }; f"\n`);
  process.env.GIT_CONFIG_GLOBAL = config;
  t.after(() => { process.env.GIT_CONFIG_GLOBAL = fixtureGitConfig; });
  const expected = `Basic ${Buffer.from("user:secret").toString("base64")}`;
  const repository = `http://${host}/project.git`;
  assert.deepEqual(await git.pushBranch({ ...push, repository }), { status: "push-failed" });
  assert.ok(authorizations.delete(expected));
  assert.deepEqual(await git.fetchCheckout({ source: repository, repository, gitDir: join(root, "new.git") }), { error: "repository-unavailable" });
  assert.ok(authorizations.has(expected));
});
