import assert from "node:assert/strict";
import { test } from "node:test";
import { openRecord } from "../record/index.ts";
import { fakeClock } from "../testkit/index.ts";
import { createKernel } from "./index.ts";

function setup(t: { after: (close: () => void) => void }, lastEffect = "effect-2") {
  const record = openRecord(":memory:");
  t.after(() => record.close());
  const roles = new Map([["engineer", { env: { PATH: "/bin" } }]]);
  const ids = ["agent-1", "a11a1b37-7cea-4f4a-9a05-de7df8010303", "effect-1", lastEffect];
  const kernel = createKernel(record, {
    roles, clock: fakeClock(42), newId: () => ids.shift()!, agentDirectory: () => "/agents/agent-1",
    rexSession: "session:test",
  });
  return { record, roles, kernel };
}

test("launch records an Agent and its intent before the block exists", t => {
  const { kernel, record } = setup(t);
  assert.deepEqual(kernel.launch({ role: "engineer" }), { ok: true, value: { agentId: "agent-1", launchNumber: 1 } });
  assert.deepEqual(record.agent("agent-1"), {
    agentId: "agent-1", role: "engineer", state: "starting", launchNumber: 1, blockId: null,
    spec: { sessionId: "a11a1b37-7cea-4f4a-9a05-de7df8010303", agentDir: "/agents/agent-1",
      confinement: { env: { PATH: "/bin", HOME: "/agents/agent-1" } } },
  });
  assert.deepEqual(record.pendingEffects(), [{ id: "effect-1", kind: "create-block", agentId: "agent-1",
    launchNumber: 1, sessionId: "session:test" }]);
  assert.deepEqual(record.events(), [{ kind: "agent-launch", agentId: "agent-1", launchNumber: 1, at: 42 }]);
  assert.equal(kernel.blockCreated("effect-1", "block:test").ok, true);
  assert.equal(record.agent("agent-1")?.blockId, "block:test");
  assert.deepEqual(record.pendingEffects(), []);
  assert.equal(record.events().at(-1)?.kind, "block-created");
});

test("a later launch keeps the stored spec and accepts only its own hello", t => {
  const { kernel, record, roles } = setup(t);
  kernel.launch({ role: "engineer" });
  const first = record.agent("agent-1")!;
  roles.set("engineer", { env: { PATH: "/changed" } });
  const newest = { agentId: "agent-1", launchNumber: 2 };
  assert.deepEqual(kernel.launch({ agentId: "agent-1" }), { ok: true, value: newest });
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
  const { kernel, record } = setup(t, "effect-1");
  kernel.launch({ role: "engineer" });
  kernel.blockCreated("effect-1", "block:first");
  kernel.hello({ agentId: "agent-1", launchNumber: 1 });
  const agent = record.agent("agent-1");
  const events = record.events();
  assert.throws(() => kernel.launch({ agentId: "agent-1" }), /UNIQUE constraint failed: effects.id/);
  assert.deepEqual(record.agent("agent-1"), agent);
  assert.deepEqual(record.events(), events);
  assert.deepEqual(record.pendingEffects(), []);
});
