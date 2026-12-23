import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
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

test("a clean Workspace that Git refuses to remove is kept with the reason", async t => {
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
  fixtureGit(withModule.path, "-c", "protocol.file.allow=always", "submodule", "update", "--init");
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

  fixtureGit(repository, "branch", branch, head);
  assert.deepEqual(await git.fetchCheckout({ source, repository, branch, gitDir }), { error: "remote-branch-in-use" });
  fixtureGit(repository, "branch", "docs/guide/typo", head);
  for (const conflicting of ["docs", "docs/guide", "docs/guide/typo/more"]) {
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
