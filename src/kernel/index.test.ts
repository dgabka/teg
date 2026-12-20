import assert from "node:assert/strict";
import { test } from "node:test";
import { openRecord } from "../record/index.ts";
import { fakeClock, passStartupProbe } from "../testkit/index.ts";
import { createKernel } from "./index.ts";

const conversation = "a11a1b37-7cea-4f4a-9a05-de7df8010303";
const launchIds = ["agent-1", conversation, "effect-1"];

function setup(t: { after: (close: () => void) => void }, ids = [...launchIds, "effect-2"], probed = true) {
  const record = openRecord(":memory:");
  t.after(() => record.close());
  const roles = new Map([["engineer", { env: { PATH: "/bin" }, provider: "openai-codex" }]]);
  const startupIds = ["probe-1", ...ids];
  const kernel = createKernel(record, {
    roles, clock: fakeClock(42), newId: () => startupIds.shift()!, agentDirectory: () => "/agents/agent-1",
    rexSession: "session:test", workspaceDirectory: () => "/workspaces/agent-1",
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

test("launch waits for the recorded Workspace and reuses it for the same Agent and repository", t => {
  const { kernel, record } = setup(t, ["task-1", "fetch-1", "agent-1", conversation, "workspace-1", "effect-1",
    "task-2", "fetch-2"]);
  const task = kernel.createTask({ ...taskInput, repositories: ["/source"] });
  assert.ok(task.ok);
  assert.deepEqual(record.task("task-1"), { id: "task-1", ...taskInput, source: "/source", resultCommit: commit, checkout: null });
  assert.deepEqual(record.pendingEffects(), [{ kind: "fetch-checkout", id: "fetch-1", taskId: "task-1", source: "/source" }]);
  assert.equal(kernel.launch({ taskId: "task-1" }).ok, false);
  const checkout = { repository: "/source", gitDir: "/checkouts/source.git", userCheckout: "/source" };
  assert.ok(kernel.checkoutFetched("fetch-1", checkout).ok);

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
    launchNumber: 1, sessionId: "session:test" }]);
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
  assert.ok(kernel.checkoutFetched("fetch-2", checkout).ok);
  assert.deepEqual(kernel.requestWorkspace("task-2", "agent-1"), { ok: true, value: workspace });
  assert.deepEqual(record.pendingEffects().map(effect => effect.kind), ["create-block"]);
});

test("failure to request a Workspace rolls back the launch and its event", t => {
  const { kernel, record } = setup(t, ["task-1", "duplicate", "agent-1", conversation, "duplicate"]);
  assert.ok(kernel.createTask({ ...taskInput, repositories: ["/source"] }).ok);
  assert.ok(kernel.checkoutFetched("duplicate", { repository: "/source", gitDir: "/checkouts/source.git" }).ok);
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
    agentId: "agent-1", role: "engineer", state: "starting", launchNumber: 1, blockId: null,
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
  kernel.launch({ role: "engineer" });
  assert.ok(kernel.modelTokenFinished("effect-1", { expires: 3_600_042 }).ok);
  const first = record.agent("agent-1")!;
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
