import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { promisify } from "node:util";
import { programs, testRootPrefix } from "../paths.ts";
import { encode, version } from "../protocol/index.ts";
import { openRecord } from "../record/index.ts";
import { passStartupProbe } from "../testkit/index.ts";
import { createKernel } from "./index.ts";

const baseline = (extension: string) => readFileSync(new URL(`./fixtures/record-4b0b5ac.${extension}`, import.meta.url), "utf8");
const gitIdentity = { name: "Fixture User", email: "fixture@example.invalid" };
const start = "1".repeat(40);
const result = "2".repeat(40);

test("a 4b0b5ac Record keeps its CLI status and resumes unfinished work after migration", async t => {
  const root = mkdtempSync(testRootPrefix());
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "record.sqlite");
  using legacy = new DatabaseSync(path, { enableForeignKeyConstraints: false });
  legacy.exec(baseline("sql"));
  const record = openRecord(path);
  using _closeRecord = { [Symbol.dispose]: record.close };
  assert.equal(legacy.prepare("PRAGMA user_version").get()?.user_version, 28);
  assert.deepEqual(legacy.prepare("PRAGMA foreign_key_check").all(), []);

  let nextId: string | undefined;
  const kernel = createKernel(record, {
    roles: new Map([["engineer", { env: {} }]]), home: "/home/fixture", agentsDirectory: "/agents",
    agentDirectory: id => `/agents/${id}`, workspaceDirectory: (repository, id) => `/workspaces${repository}/${id}`,
    clock: { now: () => 43 }, newId: () => nextId ?? randomUUID(),
  });
  const server = createServer(socket => socket.once("data", () => socket.end(encode({ version, kind: "status-reply", ...kernel.status() }))));
  server.listen(join(root, "teg-user.sock"));
  try {
    await once(server, "listening");
    const { stdout } = await promisify(execFile)(process.execPath, [programs.cli, "status"],
      { env: { ...process.env, XDG_RUNTIME_DIR: root } });
    assert.equal(stdout, baseline("status.txt"));
  } finally { server.close(); }

  const taskId = (title: string) => kernel.status().goals.find(goal => goal.title === title)!.taskId;
  const status = (id: string) => kernel.status().tasks.find(task => task.id === id)!;
  const effects = kernel.pendingEffects();
  const fetch = effects.find(effect => effect.kind === "fetch-checkout")!;
  assert.equal(fetch.taskId, taskId("Checkout to fetch"));
  assert.equal(fetch.repository, "/origin/fetch");
  assert.equal(record.workRepository(fetch.taskId)?.source, fetch.source);
  assert.ok(kernel.checkoutFinished(fetch.id, { repository: fetch.repository, gitDir: "/checkouts/fetch.git",
    userCheckout: fetch.source, identity: gitIdentity, baseBranch: "main", startCommit: start }).ok);
  assert.equal(status(fetch.taskId).state, "ready");
  assert.equal(status(fetch.taskId).resultCommit, start);
  assert.equal(status(taskId("Checkout failed")).checkoutError, "missing-start-commit");
  assert.ok(!kernel.pendingEffects().some(effect => effect.kind === "fetch-checkout"));

  const workspace = effects.find(effect => effect.kind === "create-workspace")!;
  assert.equal(workspace.taskId, taskId("Workspace to create"));
  assert.equal(workspace.commit, start);
  const { path: workspacePath, branch, gitDir } = workspace;
  assert.ok(kernel.workspaceCreated(workspace.id, { path: workspacePath, branch, gitDir }).ok);
  assert.equal(record.workspace(workspace.agentId, workspace.repository)?.path, workspacePath);

  const copy = effects.find(effect => effect.kind === "copy-commit")!;
  assert.equal(copy.taskId, taskId("Commit to copy"));
  assert.equal(copy.base, start);
  const accepted = { status: "accepted", commits: [{ author: gitIdentity, committer: gitIdentity, message: "Update file" }] } as const;
  // Failing to record delivery must roll back both the result and Task completion.
  const before = status(copy.taskId);
  nextId = copy.id;
  assert.throws(() => kernel.copyCommitFinished(copy.id, accepted), /UNIQUE constraint failed: git_effects.id/);
  nextId = undefined;
  assert.deepEqual(status(copy.taskId), before);
  assert.ok(kernel.copyCommitFinished(copy.id, accepted).ok);
  assert.equal(status(copy.taskId).state, "done");
  assert.equal(status(copy.taskId).resultCommit, result);
  const events = record.events();
  assert.ok(kernel.copyCommitFinished(copy.id, accepted).ok);
  assert.deepEqual(record.events(), events);

  passStartupProbe(kernel);
  const revision = taskId("Task sent back");
  const agentId = status(revision).agentId!;
  const dispatched = kernel.dispatch(revision, [agentId]);
  assert.ok(dispatched.ok);
  assert.equal(dispatched.value.agentId, agentId);
  assert.ok(kernel.reportOutcome({ agentId, launchNumber: 1 }, { attemptId: dispatched.value.id,
    result: "done", commit: result, summary: "Checked revision" }).ok);
  const revisionCopy = kernel.pendingEffects().find(effect => effect.kind === "copy-commit" && effect.taskId === revision);
  assert.equal(revisionCopy?.kind === "copy-commit" && revisionCopy.base, result);

  const repositoryFree = taskId("Task without a repository");
  assert.equal(record.workRepository(repositoryFree), undefined);
  assert.ok(kernel.dispatch(repositoryFree, []).ok);
  assert.ok(!kernel.pendingEffects().some(effect => "taskId" in effect && effect.taskId === repositoryFree));
  assert.deepEqual(legacy.prepare("PRAGMA foreign_key_check").all(), []);
});
