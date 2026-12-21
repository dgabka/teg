import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { testRootPrefix } from "../paths.ts";
import { openRecord } from "../record/index.ts";
import { fakeClock, passStartupProbe } from "../testkit/index.ts";
import { createKernel } from "./index.ts";
import type { KernelOptions } from "./index.ts";

const conversation = "a11a1b37-7cea-4f4a-9a05-de7df8010303";
const launchIds = ["agent-1", conversation, "effect-1"];

function setup(t: { after: (close: () => void) => void }, ids = [...launchIds, "effect-2"], probed = true) {
  const record = openRecord(":memory:");
  t.after(() => record.close());
  const roles = new Map<string, KernelOptions["roles"] extends ReadonlyMap<string, infer Role> ? Role : never>([
    ["engineer", { env: { PATH: "/bin" }, provider: "openai-codex" }],
  ]);
  const startupIds = ["probe-1", ...ids];
  const kernel = createKernel(record, {
    roles, clock: fakeClock(42), newId: () => startupIds.shift()!, agentDirectory: () => "/agents/agent-1",
    workspaceDirectory: () => "/workspaces/agent-1",
    home: "/home/user", agentsDirectory: "/agents",
  });
  if (probed) passStartupProbe(kernel);
  return { record, roles, kernel };
}

test("a failed startup probe is recorded and prevents a launch", t => {
  const { kernel, record } = setup(t, undefined, false);
  assert.deepEqual(kernel.launch({ role: "engineer" }), { ok: false, reason: "sandbox-probe-failed" });
  const intent = kernel.requestSandboxProbe();
  assert.ok(intent.ok);
  assert.deepEqual(kernel.launch({ role: "engineer" }), { ok: false, reason: "sandbox-probe-failed" });
  const result = { runtimeVersion: "0.0.84", failures: ["write user Checkout"] };
  assert.ok(kernel.sandboxProbeFinished(intent.value, result).ok);
  assert.deepEqual(record.sandboxProbe()?.result, result);
  assert.deepEqual(kernel.launch({ role: "engineer" }), { ok: false, reason: "sandbox-probe-failed" });
  assert.deepEqual(record.pendingEffects(), []);
  assert.equal(record.agent("agent-1"), undefined);
});

test("status reads Tasks, Agents and the latest startup probe without changing the Record", t => {
  const { kernel, record } = setup(t, [...launchIds, "task-1", "probe-2"]);
  assert.ok(kernel.launch({ role: "engineer" }).ok);
  assert.ok(kernel.createTask({ role: "engineer", instructions: "Prepare a plan" }).ok);
  const probe = kernel.requestSandboxProbe();
  const result = { runtimeVersion: "0.0.84", failures: ["user socket"] };
  assert.ok(kernel.sandboxProbeFinished(probe.value, result).ok);
  const events = record.events();
  const effects = record.pendingEffects();
  assert.deepEqual(kernel.status(), {
    tasks: [{ id: "task-1", state: "ready", role: "engineer", agentId: null, attemptId: null,
      resultCommit: null, reportedResult: null, outcome: null }],
    agents: [{ agentId: "agent-1", state: "starting", launchNumber: 1 }],
    probe: result,
  });
  assert.deepEqual(record.events(), events);
  assert.deepEqual(record.pendingEffects(), effects);
});

test("renewal backoff doubles to five minutes, survives restart, and resets after success", t => {
  const root = mkdtempSync(testRootPrefix());
  const path = join(root, "record.sqlite");
  let record = openRecord(path);
  t.after(() => { record.close(); rmSync(root, { recursive: true, force: true }); });
  const clock = fakeClock();
  let nextId = 0;
  const ids = ["probe-1", "agent-1", conversation, "launch-token"];
  const options: KernelOptions = {
    roles: new Map([["engineer", { env: {} }]]), clock, newId: () => ids.shift() ?? String(++nextId),
    agentDirectory: () => "/agents/agent-1", workspaceDirectory: () => "/workspaces/agent-1",
    home: "/home/user", agentsDirectory: "/agents",
  };
  let kernel = createKernel(record, options);
  passStartupProbe(kernel);
  const launch = kernel.launch({ role: "engineer" });
  assert.ok(launch.ok);
  assert.ok(kernel.modelTokenFinished("launch-token", { expires: 600_000 }).ok);
  clock.advance(240_000);
  const renew = () => {
    assert.ok(kernel.renewModelTokens([launch.value.agentId]).ok);
    return record.pendingEffects().find(effect => effect.kind === "model-token" && effect.blockEffectId === null);
  };
  const error = "login unavailable";
  let effect = renew();
  assert.ok(effect);
  for (const interval of [5_000, 10_000, 20_000, 40_000, 80_000, 160_000, 300_000, 300_000]) {
    assert.ok(kernel.modelTokenFinished(effect.id, { error }).ok);
    if (interval === 20_000) {
      record.close();
      record = openRecord(path);
      kernel = createKernel(record, options);
    }
    clock.advance(interval - 1);
    const events = record.events();
    assert.equal(renew(), undefined);
    assert.deepEqual(record.events(), events);
    clock.advance(1);
    effect = renew();
    assert.ok(effect);
  }
  assert.ok(kernel.modelTokenFinished(effect.id, { expires: clock.now() + 600_000 }).ok);
  clock.advance(240_000);
  effect = renew();
  assert.ok(effect);
  assert.ok(kernel.modelTokenFinished(effect.id, { error }).ok);
  clock.advance(4_999);
  assert.equal(renew(), undefined);
  clock.advance(1);
  assert.ok(renew());
});

for (const recovering of [false, true]) {
  test(`a launch failure settles the Task and records its cause once ${recovering ? "on recovery" : "on completion"}`, t => {
    const { kernel, record } = setup(t, ["task-1", ...launchIds, "attempt-1", "message-1"]);
    assert.ok(kernel.createTask({ role: "engineer", instructions: "Prepare a plan" }).ok);
    assert.ok(kernel.dispatch("task-1", []).ok);
    const failure = { error: "login unavailable" };
    if (recovering) {
      // Reproduce a Record written before launch failures settled their Tasks.
      record.transaction(tx => {
        const effect = tx.modelTokenEffect("effect-1")!;
        tx.finishModelToken(effect, failure);
        tx.appendEvent({ kind: "model-token-failed", modelEffectId: effect.id, ...failure, at: 41 });
        return { ok: true };
      });
      assert.equal(record.task("task-1")?.state, "assigned");
      assert.ok(kernel.recoverFailedLaunches().ok);
    } else {
      assert.ok(kernel.modelTokenFinished("effect-1", failure).ok);
    }
    assert.equal(record.task("task-1")?.state, "failed");
    assert.equal(record.attempt("attempt-1")?.outcome, "failed");
    assert.equal(record.message("message-1")?.cancelledAt, 42);
    assert.equal(record.message("message-1")?.acknowledgedAt, null);
    assert.deepEqual(record.pendingEffects(), []);
    const events = record.events();
    assert.equal(events.filter(event => event.kind === "model-token-failed").length, 1);
    assert.deepEqual(events.filter(event => event.kind === "task-launch-failed"), [{
      kind: "task-launch-failed", taskId: "task-1", agentId: "agent-1", error: "model-login-failed", at: 42,
    }]);
    assert.deepEqual(kernel.status().agents, [{
      agentId: "agent-1", launchNumber: 1, state: "stopped", launchError: "model-login-failed",
    }]);
    assert.ok(kernel.modelTokenFinished("effect-1", failure).ok);
    assert.ok(kernel.recoverFailedLaunches().ok);
    assert.deepEqual(record.events(), events);
  });
}

const commit = "1".repeat(40);
const taskInput = { role: "engineer", instructions: "Make a change", startCommit: commit };

test("a Task naming two repositories leaves nothing in the Record", t => {
  const { kernel, record } = setup(t, undefined, false);
  assert.deepEqual(kernel.createTask({ ...taskInput, repositories: ["/first", "/second"] }),
    { ok: false, reason: "invalid-message" });
  assert.equal(record.task("agent-1"), undefined);
  assert.deepEqual(record.events(), []);
  assert.deepEqual(record.pendingEffects(), []);
});

test("instructions too large for the Task frame do not enter the Record", t => {
  const { kernel, record } = setup(t, undefined, false);
  assert.deepEqual(kernel.createTask({ role: "engineer", instructions: "\\".repeat(16_384) }),
    { ok: false, reason: "invalid-message" });
  assert.deepEqual(record.readyTasks(), []);
  assert.deepEqual(record.events(), []);
});

test("launch waits for the recorded Workspace and reuses it for the same Agent and repository", t => {
  const { kernel, record } = setup(t, ["task-1", "fetch-1", "agent-1", conversation, "workspace-1", "effect-1",
    "task-2", "fetch-2"]);
  const task = kernel.createTask({ ...taskInput, repositories: ["/source"] });
  assert.ok(task.ok);
  assert.deepEqual(record.task("task-1"), { id: "task-1", ...taskInput, source: "/source", resultCommit: commit, checkout: null, attemptId: null, state: "pending" });
  assert.deepEqual(record.pendingEffects(), [{ kind: "fetch-checkout", id: "fetch-1", taskId: "task-1", source: "/source" }]);
  assert.equal(kernel.launch({ taskId: "task-1" }).ok, false);
  const checkout = { repository: "/source", gitDir: "/checkouts/source.git", userCheckout: "/source" };
  assert.ok(kernel.checkoutFinished("fetch-1", checkout).ok);

  const launch = kernel.launch({ taskId: "task-1" });
  assert.ok(launch.ok);
  const workspace = { path: "/workspaces/agent-1", gitDir: checkout.gitDir, branch: "teg/task-1/agent-1" };
  assert.deepEqual(record.pendingEffects(), [{ kind: "create-workspace", id: "workspace-1", taskId: "task-1",
    agentId: "agent-1", launchNumber: 1, repository: "/source", commit, ...workspace }]);
  assert.equal(record.workspace("agent-1", "/source"), undefined);
  assert.equal(kernel.launchSpec(launch.value).ok, false);
  assert.deepEqual(kernel.requestWorkspace("task-1", "agent-1"), { ok: true, value: undefined });
  assert.equal(record.pendingEffects().length, 1);

  assert.equal(kernel.workspaceCreated("workspace-1", { ...workspace, branch: "wrong" }).ok, false);
  assert.equal(record.workspace("agent-1", "/source"), undefined);
  assert.equal(record.pendingEffects()[0]?.kind, "create-workspace");
  assert.ok(kernel.workspaceCreated("workspace-1", workspace).ok);
  assert.ok(kernel.workspaceCreated("workspace-1", workspace).ok);
  assert.deepEqual(record.workspace("agent-1", "/source"), workspace);
  assert.deepEqual(kernel.requestWorkspace("task-1", "agent-1"), { ok: true, value: workspace });
  assert.equal(record.pendingEffects()[0]?.kind, "model-token");
  assert.ok(kernel.modelTokenFinished("effect-1", { expires: 3_600_042 }).ok);
  assert.deepEqual(record.pendingEffects(), [{ kind: "create-block", id: "effect-1", agentId: "agent-1",
    launchNumber: 1, sessionLabel: "teg" }]);
  const spec = kernel.launchSpec(launch.value);
  assert.ok(spec.ok);
  assert.deepEqual(spec.value.workspace, { path: workspace.path, gitDir: workspace.gitDir });
  assert.deepEqual(spec.value.confinement, {
    env: { PATH: "/bin", HOME: "/agents/agent-1", TMPDIR: "/agents/agent-1" },
    hidden: ["/home/user", "/agents"], readOnly: ["/source"],
    writable: ["/agents/agent-1", workspace.path, workspace.gitDir],
    writeProtected: ["/checkouts/source.git/config", "/checkouts/source.git/hooks"], localSockets: false,
  });

  assert.ok(kernel.createTask({ ...taskInput, repositories: ["file:///source"] }).ok);
  assert.ok(kernel.checkoutFinished("fetch-2", checkout).ok);
  assert.deepEqual(kernel.requestWorkspace("task-2", "agent-1"), { ok: true, value: workspace });
  assert.deepEqual(record.pendingEffects().map(effect => effect.kind), ["create-block"]);
});

test("failure to request a Workspace rolls back the launch and its event", t => {
  const { kernel, record } = setup(t, ["task-1", "duplicate", "agent-1", conversation, "duplicate"]);
  assert.ok(kernel.createTask({ ...taskInput, repositories: ["/source"] }).ok);
  assert.ok(kernel.checkoutFinished("duplicate", { repository: "/source", gitDir: "/checkouts/source.git" }).ok);
  const events = record.events();
  assert.throws(() => kernel.launch({ taskId: "task-1" }), /UNIQUE constraint failed: git_effects.id/);
  assert.equal(record.agent("agent-1"), undefined);
  assert.deepEqual(record.events(), events);
  assert.deepEqual(record.pendingEffects(), []);
});

test("a Task without a repository requests no Git effects", t => {
  const { kernel, record } = setup(t, ["task-1", ...launchIds]);
  assert.ok(kernel.createTask({ role: "engineer", instructions: "Make a plan" }).ok);
  assert.deepEqual(record.pendingEffects(), []);
  assert.ok(kernel.launch({ taskId: "task-1" }).ok);
  assert.equal(record.agent("agent-1")?.spec.workspace, undefined);
  assert.equal(record.pendingEffects()[0]?.kind, "model-token");
});

test("dispatch assigns a ready Task to an idle Agent and records its message intent", t => {
  const { kernel, record } = setup(t, [...launchIds, "task-1", "attempt-1", "message-1"]);
  const launch = kernel.launch({ role: "engineer" });
  assert.ok(launch.ok);
  assert.ok(kernel.modelTokenFinished("effect-1", { expires: 3_600_042 }).ok);
  assert.ok(kernel.blockCreated("effect-1", "block:test").ok);
  assert.ok(kernel.hello(launch.value).ok);
  const task = kernel.createTask({ role: "engineer", instructions: "Make a plan" });
  assert.ok(task.ok);
  assert.ok(kernel.dispatch(task.value, [launch.value.agentId]).ok);
  assert.equal(record.task(task.value)?.attemptId, "attempt-1");
  assert.deepEqual(record.attempt("attempt-1"), { id: "attempt-1", taskId: task.value, agentId: "agent-1",
    reported: null, outcome: null });
  assert.equal(record.agent("agent-1")?.state, "working");
  assert.deepEqual(record.pendingEffects(), [{ kind: "send-message", id: "message-1", agentId: "agent-1",
    message: { version: 1, kind: "task-message", id: "message-1", attemptId: "attempt-1", taskId: task.value,
      workspace: null, instructions: "Make a plan" } }]);
  assert.equal(kernel.dispatch(task.value, [launch.value.agentId]).ok, false);
});

test("a repository Task becomes pending, ready, assigned and done in order", t => {
  const { kernel, record } = setup(t, ["task-1", "fetch-1", "agent-1", conversation,
    "workspace-1", "attempt-1", "message-1", "copy-1"]);
  const state = () => kernel.status().tasks[0]?.state;
  assert.ok(kernel.createTask({ ...taskInput, repositories: ["/source"] }).ok);
  assert.equal(state(), "pending");
  assert.deepEqual(record.readyTasks(), []);
  assert.equal(kernel.dispatch("task-1", []).ok, false);
  assert.ok(kernel.checkoutFinished("fetch-1", { repository: "/source", gitDir: "/checkouts/source.git" }).ok);
  assert.equal(state(), "ready");
  assert.deepEqual(record.readyTasks(), ["task-1"]);
  assert.ok(kernel.dispatch("task-1", []).ok);
  assert.equal(state(), "assigned");
  assert.deepEqual(record.readyTasks(), []);
  const identity = { agentId: "agent-1", launchNumber: 1 };
  const report = { attemptId: "attempt-1", result: "done" as const, commit: "2".repeat(40), summary: "Changed the file" };
  assert.equal(kernel.reportOutcome({ ...identity, launchNumber: 2 }, report).ok, false);
  assert.equal(kernel.reportOutcome(identity, { ...report, attemptId: "unknown" }).ok, false);
  assert.equal(record.attempt(report.attemptId)?.reported, null);
  const entry = { ...report, version: 1, kind: "report-outcome", sequence: 3 } as const;
  const { commit: _, ...withoutCommit } = entry;
  const snapshot = () => ({ status: kernel.status(), events: record.events(),
    attempt: record.attempt(report.attemptId), effects: record.pendingEffects() });
  const before = snapshot();
  assert.deepEqual(kernel.applyReport(identity, { ...entry, sequence: 1, attemptId: "unknown" }),
    { ok: false, reason: "not-current-attempt" });
  assert.deepEqual(kernel.applyReport(identity, { ...withoutCommit, sequence: 2 }),
    { ok: false, reason: "commit-required" });
  assert.deepEqual(snapshot(), before);
  assert.ok(kernel.applyReport(identity, entry).ok);
  const applied = snapshot();
  assert.deepEqual(kernel.applyReport(identity, { ...entry, sequence: 4 }),
    { ok: false, reason: "already-reported" });
  assert.deepEqual(snapshot(), applied);
  assert.deepEqual(record.attempt(report.attemptId)?.reported,
    { result: "done", commit: report.commit, summary: report.summary });
  assert.equal(record.attempt(report.attemptId)?.outcome, null);
  assert.equal(state(), "assigned");
  assert.equal(record.task("task-1")?.resultCommit, commit);
  assert.ok(kernel.applyReport(identity, entry).ok);
  assert.equal(kernel.applyReport(identity, { ...entry, commit }).ok, false);
  const copies = record.pendingEffects().filter(effect => effect.kind === "copy-commit");
  assert.equal(copies.length, 1);
  assert.ok(kernel.copyCommitFinished(copies[0].id, { status: "accepted" }).ok);
  assert.equal(record.attempt(report.attemptId)?.outcome, "done");
  assert.equal(state(), "done");
  assert.equal(record.task("task-1")?.resultCommit, report.commit);
  assert.deepEqual(kernel.status().tasks[0], { id: "task-1", role: "engineer", state: "done",
    agentId: "agent-1", attemptId: "attempt-1", resultCommit: report.commit, reportedResult: "done", outcome: "done" });
  const events = record.events();
  assert.ok(kernel.applyReport(identity, entry).ok);
  assert.ok(kernel.reportOutcome(identity, report).ok);
  assert.ok(kernel.copyCommitFinished("copy-1", { status: "accepted" }).ok);
  assert.deepEqual(record.events(), events);
  assert.ok(!record.pendingEffects().some(effect => effect.kind === "copy-commit"));
});

test("only a Specialist may report its own current attempt, and blocked is recorded without a copy", t => {
  const { kernel, record, roles } = setup(t, ["task-1", ...launchIds, "attempt-1", "message-1",
    "task-2", "agent-2", "a11a1b37-7cea-4f4a-9a05-de7df8010304", "effect-2", "attempt-2", "message-2"]);
  roles.set("director", { kind: "director", env: {} });
  for (const [id, role] of [["task-1", "engineer"], ["task-2", "director"]]) {
    assert.ok(kernel.createTask({ role, instructions: "Make a plan" }).ok);
    assert.ok(kernel.dispatch(id, []).ok);
  }
  const engineer = { agentId: "agent-1", launchNumber: 1 };
  const director = { agentId: "agent-2", launchNumber: 1 };
  const report = { version: 1, kind: "report-outcome", sequence: 1, attemptId: "attempt-2", result: "blocked",
    summary: "Need input" } as const;
  const before = record.events();
  assert.equal(kernel.applyReport(engineer, report).ok, false);
  assert.equal(kernel.applyReport(director, report).ok, false);
  assert.equal(record.attempt("attempt-2")?.reported, null);
  assert.deepEqual(record.events(), before);
  assert.ok(kernel.applyReport(engineer, { ...report, attemptId: "attempt-1" }).ok);
  assert.equal(record.attempt("attempt-1")?.outcome, "blocked");
  assert.deepEqual(record.attempt("attempt-1")?.reported, { result: "blocked", summary: "Need input" });
  assert.deepEqual(kernel.status().tasks[0], { id: "task-1", role: "engineer", state: "assigned",
    agentId: "agent-1", attemptId: "attempt-1", resultCommit: null, reportedResult: "blocked", outcome: "blocked" });
  assert.ok(!record.pendingEffects().some(effect => effect.kind === "copy-commit"));
});

for (const outcome of ["missing-commit", "not-descendant"] as const) {
  test(`status shows ${outcome} without changing the Task state or result commit`, t => {
    const { kernel } = setup(t, ["task-1", "fetch-1", "agent-1", conversation,
      "workspace-1", "attempt-1", "message-1", "copy-1"]);
    assert.ok(kernel.createTask({ ...taskInput, repositories: ["/source"] }).ok);
    assert.ok(kernel.checkoutFinished("fetch-1", { repository: "/source", gitDir: "/checkouts/source.git" }).ok);
    assert.ok(kernel.dispatch("task-1", []).ok);
    assert.ok(kernel.reportOutcome({ agentId: "agent-1", launchNumber: 1 }, {
      attemptId: "attempt-1", result: "done", commit: "2".repeat(40), summary: "Changed the file",
    }).ok);
    assert.ok(kernel.copyCommitFinished("copy-1", { status: outcome }).ok);
    assert.deepEqual(kernel.status().tasks[0], { id: "task-1", role: "engineer", state: "assigned",
      agentId: "agent-1", attemptId: "attempt-1", resultCommit: commit, reportedResult: "done", outcome });
  });
}

test("journal replay across launches confirms without changing the Record", t => {
  const { kernel, record } = setup(t, ["task-1", ...launchIds, "attempt-1", "message-1", "effect-2"]);
  assert.ok(kernel.createTask({ role: "engineer", instructions: "Make a plan" }).ok);
  assert.ok(kernel.dispatch("task-1", []).ok);
  const identity = { agentId: "agent-1", launchNumber: 1 };
  const report = { version: 1, kind: "report-outcome", sequence: 1, attemptId: "attempt-1",
    result: "failed", summary: "Could not make a plan" } as const;
  assert.equal(kernel.applyReport(identity, { ...report, attemptId: "attempt-2" }).ok, false);
  assert.ok(kernel.applyReport(identity, report).ok);
  assert.equal(record.task("task-1")?.state, "failed");
  assert.equal(record.attempt("attempt-1")?.outcome, "failed");
  assert.ok(kernel.modelTokenFinished("effect-1", { expires: 3_600_042 }).ok);
  const relaunch = kernel.launch({ agentId: identity.agentId });
  assert.ok(relaunch.ok);
  assert.equal(relaunch.value.launchNumber, 2);
  const events = record.events();
  const effects = record.pendingEffects();
  assert.equal(kernel.applyReport(identity, report).ok, false);
  assert.ok(kernel.applyReport(relaunch.value, report).ok);
  assert.equal(kernel.applyReport(relaunch.value, { ...report, attemptId: "attempt-2" }).ok, false);
  assert.equal(kernel.applyReport(relaunch.value, { ...report, sequence: 2, result: "done" }).ok, false);
  assert.deepEqual(record.events(), events);
  assert.deepEqual(record.pendingEffects(), effects);
});

test("hello re-requests only unacknowledged messages and acknowledgements belong to the current launch", t => {
  const { kernel, record } = setup(t, ["task-1", ...launchIds, "attempt-1", "message-1"]);
  assert.ok(kernel.createTask({ role: "engineer", instructions: "Make a plan" }).ok);
  assert.ok(kernel.dispatch("task-1", []).ok);
  assert.ok(kernel.modelTokenFinished("effect-1", { expires: 3_600_042 }).ok);
  assert.ok(kernel.blockCreated("effect-1", "block:test").ok);
  const identity = { agentId: "agent-1", launchNumber: 1 };
  assert.ok(kernel.hello(identity).ok);
  const [send] = record.pendingEffects();
  assert.equal(send.kind, "send-message");
  assert.equal(kernel.acknowledgeMessage(identity, send.id).ok, false);
  assert.ok(kernel.messageSent(identity, send.id).ok);
  assert.deepEqual(record.pendingEffects(), []);
  assert.ok(kernel.hello(identity).ok);
  assert.deepEqual(record.pendingEffects(), [send]);
  assert.equal(kernel.acknowledgeMessage({ ...identity, launchNumber: 2 }, send.id).ok, false);
  assert.ok(kernel.messageSent(identity, send.id).ok);
  assert.ok(kernel.acknowledgeMessage(identity, send.id).ok);
  assert.ok(kernel.acknowledgeMessage(identity, send.id).ok);
  assert.ok(kernel.hello(identity).ok);
  assert.deepEqual(record.pendingEffects(), []);
  assert.equal(record.events().filter(event => event.kind === "message-acknowledged").length, 1);
});

test("dispatch rolls back the assignment and attempt when it cannot request delivery", t => {
  const { kernel, record } = setup(t, ["task-1", ...launchIds, "attempt-1", "message-1",
    "task-2", "agent-2", "b11a1b37-7cea-4f4a-9a05-de7df8010303", "effect-2", "attempt-2", "message-1"]);
  for (const id of ["task-1", "task-2"]) {
    assert.deepEqual(kernel.createTask({ role: "engineer", instructions: "Make a plan" }), { ok: true, value: id });
    if (id === "task-1") assert.ok(kernel.dispatch(id, []).ok);
  }
  const pending = record.pendingEffects();
  const events = record.events();
  assert.throws(() => kernel.dispatch("task-2", []), /UNIQUE constraint failed: messages.id/);
  assert.equal(record.task("task-2")?.attemptId, null);
  assert.equal(record.attempt("attempt-2"), undefined);
  assert.equal(record.agent("agent-2"), undefined);
  assert.deepEqual(record.pendingEffects(), pending);
  assert.deepEqual(record.events(), events);
});

test("a provider without supported bearer tokens is refused before launch", t => {
  const { kernel, record, roles } = setup(t);
  roles.set("engineer", { env: { PATH: "/bin" }, provider: "anthropic" });
  assert.deepEqual(kernel.launch({ role: "engineer" }), { ok: false, reason: "invalid-message" });
  assert.equal(record.agent("agent-1"), undefined);
  assert.deepEqual(record.pendingEffects(), []);
});

test("launch records an Agent and its intent before the block exists", t => {
  const { kernel, record } = setup(t);
  assert.deepEqual(kernel.launch({ role: "engineer" }), { ok: true, value: { agentId: "agent-1", launchNumber: 1 } });
  assert.deepEqual(record.agent("agent-1"), {
    agentId: "agent-1", role: "engineer", roleKind: "specialist", state: "starting", launchNumber: 1, blockId: null,
    provider: "openai-codex", modelExpires: null,
    spec: { sessionId: "a11a1b37-7cea-4f4a-9a05-de7df8010303", agentDir: "/agents/agent-1",
      confinement: { env: { PATH: "/bin", HOME: "/agents/agent-1", TMPDIR: "/agents/agent-1" },
        hidden: ["/home/user", "/agents"], readOnly: [], writable: ["/agents/agent-1"],
        writeProtected: [], localSockets: false } },
  });
  assert.deepEqual(record.pendingEffects(), [{ id: "effect-1", kind: "model-token", provider: "openai-codex",
    targets: [{ agentId: "agent-1", launchNumber: 1 }], blockEffectId: "effect-1" }]);
  assert.deepEqual(record.events().at(-2), { kind: "agent-launch", agentId: "agent-1", launchNumber: 1, at: 42 });
  assert.equal(kernel.blockCreated("effect-1", "block:test").ok, false);
  assert.ok(kernel.modelTokenFinished("effect-1", { expires: 3_600_042 }).ok);
  assert.equal(kernel.blockCreated("effect-1", "block:test").ok, true);
  assert.equal(record.agent("agent-1")?.blockId, "block:test");
  assert.deepEqual(record.pendingEffects(), []);
  assert.equal(record.events().at(-1)?.kind, "block-created");
});

test("a later launch keeps the stored spec and accepts only its own hello", t => {
  const { kernel, record, roles } = setup(t);
  const extensions = ["/role/probe.ts"];
  const mcpServers = { probe: { command: "node", args: ["/role/server.ts"] } };
  roles.set("engineer", { env: { PATH: "/bin" }, extensions, mcpServers });
  assert.ok(kernel.launch({ role: "engineer" }).ok);
  assert.ok(kernel.modelTokenFinished("effect-1", { expires: 3_600_042 }).ok);
  const first = record.agent("agent-1")!;
  assert.deepEqual(first.spec.extensions, extensions);
  assert.deepEqual(first.spec.mcpServers, mcpServers);
  roles.set("engineer", { env: { PATH: "/changed" }, provider: "github-copilot" });
  const newest = { agentId: "agent-1", launchNumber: 2 };
  assert.deepEqual(kernel.launch({ agentId: "agent-1" }), { ok: true, value: newest });
  assert.equal(record.agent("agent-1")?.provider, "openai-codex");
  assert.ok(kernel.modelTokenFinished("effect-2", { expires: 3_600_042 }).ok);
  assert.deepEqual(kernel.launchSpec(newest), { ok: true, value: first.spec });
  const events = record.events();
  const pending = record.pendingEffects();
  const stale = { ...newest, launchNumber: 1 };
  assert.deepEqual(kernel.launchSpec(stale), { ok: false, reason: "launch-mismatch" });
  assert.deepEqual(kernel.hello(stale), { ok: false, reason: "launch-mismatch" });
  assert.equal(record.agent("agent-1")?.state, "starting");
  assert.deepEqual(record.events(), events);
  assert.deepEqual(record.pendingEffects(), pending);

  // A result for the earlier launch must not become the current block.
  assert.equal(kernel.blockCreated("effect-1", "block:old").ok, true);
  assert.equal(record.agent("agent-1")?.blockId, null);
  assert.equal(kernel.hello(newest).ok, true);
  assert.equal(record.agent("agent-1")?.state, "idle");
});

test("failure to request a block rolls back the launch number and event", t => {
  const { kernel, record } = setup(t, [...launchIds, "effect-1"]);
  kernel.launch({ role: "engineer" });
  assert.ok(kernel.modelTokenFinished("effect-1", { expires: 3_600_042 }).ok);
  kernel.blockCreated("effect-1", "block:first");
  kernel.hello({ agentId: "agent-1", launchNumber: 1 });
  const agent = record.agent("agent-1");
  const events = record.events();
  assert.throws(() => kernel.launch({ agentId: "agent-1" }), /UNIQUE constraint failed: effects.id/);
  assert.deepEqual(record.agent("agent-1"), agent);
  assert.deepEqual(record.events(), events);
  assert.deepEqual(record.pendingEffects(), []);
});
