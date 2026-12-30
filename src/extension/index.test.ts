import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Duplex } from "node:stream";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { channelEnv, encode, launchEnv, lines, maxFrameBytes, maxLaunchFrameBytes, messages, receive } from "../protocol/index.ts";

const extension = new URL("./index.ts", import.meta.url).href;
const identity = { agentId: "bun-agent", launchNumber: 3 };

test("Chief replays unconfirmed creation, journals CI reruns and reads Goals without journaling the query", { timeout: 5000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "teg-chief-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "conversation.jsonl");
  const input = { title: "Plan", role: "engineer", instructions: "Make a plan",
    repository: { address: "https://github.com/owner/project.git", branch: "fix/file", keepLocal: true } };
  const command = { version: 1, kind: "create-goal", sequence: 1, ...input };
  await writeFile(file, encode({ type: "custom", customType: "teg-report", data: command }));
  const child = spawn("bun", ["--eval", `
    import teg from ${JSON.stringify(extension)};
    import { appendFileSync } from "node:fs";
    const handlers = {}, tools = {}, file = ${JSON.stringify(file)};
    await teg({ on: (event, handler) => { handlers[event] = handler; }, registerTool: t => { tools[t.name] = t; },
      appendEntry: (customType, data) => appendFileSync(file, JSON.stringify({ type: "custom", customType, data }) + "\\n") });
    if (tools.report_task_outcome || tools.submit_plan || tools.waive_forge_gate) throw new Error("Non-Chief tool registered for Chief");
    handlers.session_start({}, { sessionManager: { getSessionFile: () => file } });
    const input = ${JSON.stringify(input)};
    await tools.create_goal.execute("large", { ...input, instructions: "x".repeat(20000) }).then(
      () => { throw new Error("oversized command accepted"); }, () => {});
    console.log((await tools.create_goal.execute("create", input)).content[0].text);
    console.log((await tools.rerun_failed_ci.execute("rerun", { taskId: "t2" })).content[0].text);
    console.log((await tools.list_goals.execute("list", {})).content[0].text);
  `], {
    env: { ...process.env, [channelEnv]: "3", [launchEnv]: JSON.stringify(identity) },
    stdio: ["ignore", "pipe", "inherit", "pipe"], signal: t.signal,
  });
  const closed = once(child, "close");
  const channel = child.stdio[3];
  assert.ok(channel instanceof Duplex);
  const reader = lines(channel);
  const output = lines(child.stdout!);
  await receive(messages.hello, reader);
  channel.write(encode({ version: 1, kind: "hello-reply", roleKind: "chief", ...identity }));
  for (const sequence of [1, 2]) {
    assert.deepEqual(await receive(messages.chiefCreateGoal, reader), { ...command, sequence });
    channel.write(encode({ version: 1, kind: "report-receipt", sequence, status: "applied",
      result: { goalId: `g${sequence}`, taskId: `t${sequence}` } }));
  }
  assert.deepEqual(JSON.parse((await output.next()).value), { goalId: "g2", taskId: "t2" });
  const rerun = { version: 1, kind: "rerun-failed-ci", sequence: 3, taskId: "t2" };
  assert.deepEqual(await receive(messages.chiefRerunFailedCI, reader), rerun);
  const journal = (await readFile(file, "utf8")).trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(journal.at(-1), { type: "custom", customType: "teg-report", data: rerun });
  channel.write(encode({ version: 1, kind: "report-receipt", sequence: 3, status: "applied" }));
  assert.equal((await output.next()).value, "CI rerun requested.");
  assert.deepEqual(await receive(messages.listGoals, reader), { version: 1, kind: "list-goals", includeOperationDefinitions: true, includeOperations: true });
  const commit = "2".repeat(40);
  const reply = { version: 1, kind: "goals-reply", roles: ["engineer"], truncated: true, operationDefinitions: [{
    name: "review", director: "lead", planner: "engineer", staffing: { engineer: 1 },
    gates: [{ kind: "verdict", name: "review diff", role: "engineer" }], reviewCycleLimit: 1,
  }], goals: [{
    id: "g2", taskId: "t2", title: "Plan", state: "open", resultCommit: commit, delivery: null, summary: "Fixed it",
    task: { id: "t2", role: "engineer", state: "done", agentId: "a2", attemptId: "at2", baseBranch: "main", startCommit: "1".repeat(40),
      resultCommit: commit, reportedResult: "done", outcome: "done", push: { state: "pushed", branch: "fix/file", commit },
      pullRequest: { state: "draft", url: "https://github.com/owner/project/pull/1", forgeGate: "waiting" } },
  }] };
  channel.end(encode(reply));
  assert.deepEqual(JSON.parse((await output.next()).value), reply);
  assert.deepEqual(await closed, [0, null]);
  assert.equal((await readFile(file, "utf8")).trim().split("\n").length, 6);
});

test("a Specialist replays a large Plan and can correct it after a rejected receipt", { timeout: 5000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "teg-plan-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "conversation.jsonl");
  const input = { attemptId: "attempt", segments: [{ tasks: ["library", "consumer", "docs"].map((key, index) => ({
    key, role: index ? "engineer" : "missing", instructions: "ü".repeat(3000), dependencies: [],
  })) }] };
  assert.ok(Buffer.byteLength(JSON.stringify(input)) > maxFrameBytes);
  const command = { version: 1, kind: "submit-plan", sequence: 1, ...input };
  const entry = (customType: string, data: object) => encode({ type: "custom", customType, data });
  await writeFile(file, entry("teg-report", command));
  const child = spawn("bun", ["--eval", `
    import teg from ${JSON.stringify(extension)};
    import { appendFileSync } from "node:fs";
    const handlers = {}, tools = {}, file = ${JSON.stringify(file)};
    await teg({ on: (event, handler) => { handlers[event] = handler; }, registerTool: t => { tools[t.name] = t; },
      appendEntry: (customType, data) => appendFileSync(file, JSON.stringify({ type: "custom", customType, data }) + "\\n") });
    handlers.session_start({}, { sessionManager: { getSessionFile: () => file } });
    const input = ${JSON.stringify(input)};
    const tool = tools.submit_plan;
    await tool.execute("invalid", input).catch(error => console.log(error.message));
    input.segments[0].tasks[0].role = "engineer";
    console.log((await tool.execute("corrected", input)).content[0].text);
  `], { env: { ...process.env, [channelEnv]: "3", [launchEnv]: JSON.stringify(identity) },
    stdio: ["ignore", "pipe", "inherit", "pipe"], signal: t.signal });
  const closed = once(child, "close");
  const channel = child.stdio[3];
  assert.ok(channel instanceof Duplex);
  const reader = lines(channel, maxLaunchFrameBytes);
  const output = lines(child.stdout!);
  await receive(messages.hello, reader);
  channel.write(encode({ version: 1, kind: "hello-reply", roleKind: "specialist", ...identity }));
  const rejected = (sequence: number) => ({ version: 1, kind: "report-receipt", sequence, status: "rejected",
    reason: "invalid-plan", detail: 'Task "library": Role is outside the Operation\'s staffing.' });
  for (const sequence of [1, 2]) {
    assert.deepEqual(await receive(messages.submitPlan, reader), { ...command, sequence });
    channel.write(encode(rejected(sequence)));
  }
  assert.match((await output.next()).value, /Task "library": Role is outside/);
  const corrected = await receive(messages.submitPlan, reader);
  assert.equal(corrected.sequence, 3);
  assert.equal(corrected.attemptId, input.attemptId);
  assert.equal(corrected.segments[0].tasks[0].role, "engineer");
  assert.ok((await readFile(file, "utf8")).includes(entry("teg-report", corrected)));
  channel.end(encode({ version: 1, kind: "report-receipt", sequence: 3, status: "applied" }));
  assert.match((await output.next()).value, /Plan submitted/);
  assert.deepEqual(await closed, [0, null]);
});

test("the extension acknowledges persisted deliveries once per frame before reporting an immediate settle on Bun", { timeout: 5000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "teg-extension-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const conversation = join(root, "conversation.jsonl");
  const entry = (id: string, customType = "teg-task") => encode({ type: "custom_message", customType, details: { id } });
  await writeFile(conversation, entry("already-on-disk"));
  const child = spawn("bun", ["--eval", `
    import { appendFileSync } from 'node:fs';
    import teg from ${JSON.stringify(extension)};
    const handlers = {};
    const file = ${JSON.stringify(conversation)};
    await teg({ on: (event, handler) => { handlers[event] = handler; }, registerTool: () => {},
      appendEntry: (customType, data) => appendFileSync(file, JSON.stringify({ type: 'custom', customType, data }) + '\\n'),
      sendMessage: (message, options) => {
        console.log(JSON.stringify({ message, options }));
        if (message.customType === 'teg-notice') {
          handlers.agent_start();
          handlers.agent_end({ messages: [{ role: 'assistant', stopReason: 'error' }] });
          handlers.agent_settled();
        }
      } });
    handlers.session_start({}, { sessionManager: { getSessionFile: () => file } });
  `], {
    env: { ...process.env, [channelEnv]: "3", [launchEnv]: JSON.stringify(identity) },
    stdio: ["ignore", "pipe", "pipe", "pipe"], signal: t.signal,
  });
  const closed = once(child, "close");
  const channel = child.stdio[3];
  let stderr = "";
  let injected = "";
  child.stderr?.on("data", chunk => { stderr += chunk; });
  child.stdout?.on("data", chunk => { injected += chunk; });
  const task = (id: string, instructions = "") => encode({ version: 1, kind: "task-message", id, taskId: "task-1",
    attemptId: "attempt-1", workspace: null, instructions });
  const ack = (id: string) => ({ version: 1, kind: "message-ack", id });
  try {
    assert(channel instanceof Duplex);
    const reader = lines(channel);
    assert.deepEqual(await receive(messages.hello, reader), { version: 1, kind: "hello", ...identity });
    channel.write(encode({ version: 1, kind: "hello-reply", roleKind: "specialist", ...identity }) + task("already-on-disk"));
    assert.deepEqual(await receive(messages.messageAck, reader), ack("already-on-disk"));
    // Place the first byte of a multibyte character at the end of a descriptor read.
    const boundary = 4096;
    const headerBytes = Buffer.byteLength(task("new")) - Buffer.byteLength('"}\n');
    const instructions = "a".repeat(boundary - headerBytes - 1) + "ż — plan\n" + "b".repeat(5000);
    const frame = Buffer.from(task("new", instructions));
    assert.equal(frame.indexOf(0xc5), boundary - 1);
    channel.write(frame.subarray(0, boundary));
    channel.write(Buffer.concat([frame.subarray(boundary), frame]));
    for (let tries = 0; !injected.includes("\n") && child.exitCode === null && tries < 100; tries++) await delay(10);
    assert.ok(injected.includes("\n"), stderr);
    assert.deepEqual(injected.trim().split("\n").map(line => JSON.parse(line)), [{
      message: { customType: "teg-task", display: true, details: { id: "new" },
        content: `Task: task-1\nAttempt: attempt-1\n\n${instructions}` },
      options: { deliverAs: "followUp", triggerTurn: true },
    }]);
    const next = receive(messages.messageAck, reader);
    assert.equal(await Promise.race([next.then(() => "ack"), delay(100, "pending")]), "pending");
    await appendFile(conversation, entry("new"));
    assert.deepEqual(await next, ack("new"));
    assert.deepEqual(await receive(messages.messageAck, reader), ack("new"));
    const notice = encode({ version: 1, kind: "notice", id: "notice-1", goalId: "goal-1", taskId: "task-1", text: "Goal ready." });
    channel.write(notice + notice);
    const noticeAck = receive(messages.messageAck, reader);
    for (let tries = 0; !injected.includes("teg-notice") && child.exitCode === null && tries < 100; tries++) await delay(10);
    assert.equal(await Promise.race([noticeAck.then(() => "ack"), delay(100, "pending")]), "pending");
    assert.deepEqual(injected.trim().split("\n").slice(1).map(line => JSON.parse(line)), [{
      message: { customType: "teg-notice", display: true, details: { id: "notice-1" },
        content: "Goal: goal-1\nTask: task-1\n\nGoal ready." },
      options: { deliverAs: "followUp", triggerTurn: true },
    }]);
    await appendFile(conversation, entry("notice-1", "teg-notice"));
    assert.deepEqual(await noticeAck, ack("notice-1"));
    assert.deepEqual(await receive(messages.messageAck, reader), ack("notice-1"));
    assert.deepEqual(await receive(messages.agentSettled, reader), { ...identity, version: 1, kind: "agent-settled",
      sequence: 1, lastMessageId: "notice-1", error: true });
    channel.end(encode({ version: 1, kind: "report-receipt", sequence: 1, status: "applied" }));
    assert.deepEqual(await closed, [0, null], stderr);
    assert.equal(injected.trim().split("\n").length, 2);
    assert.match(stderr, /kernel acknowledged bun-agent launch 3/);
  } finally {
    channel?.destroy();
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed.catch(() => {});
  }
});

test("journaled reports wait for their own receipt even while a Task message awaits persistence on Bun", {
  timeout: 5000,
}, async t => {
  const root = await mkdtemp(join(tmpdir(), "teg-reports-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const conversation = join(root, "conversation.jsonl");
  const outcome = (sequence: number) => ({ attemptId: `attempt-${sequence}`, result: "failed", summary: "Could not finish" });
  const report = (sequence: number) => ({ version: 1, kind: "report-outcome", sequence, ...outcome(sequence) });
  const receipt = (sequence: number) => ({ version: 1, kind: "report-receipt", sequence, status: "applied" });
  const entry = (customType: string, data: object) => encode({ type: "custom", customType, data });
  await writeFile(conversation, entry("teg-report", report(1)) + entry("teg-report-receipt", receipt(1)) +
    entry("teg-report", report(2)) + entry("teg-report", report(3)));
  const child = spawn("bun", ["--eval", `
    import teg from ${JSON.stringify(extension)};
    import { appendFileSync } from "node:fs";
    const handlers = {};
    let tool;
    const file = ${JSON.stringify(conversation)};
    await teg({ on: (event, handler) => { handlers[event] = handler; },
      registerTool: t => { if (t.name === "report_task_outcome") tool = t; },
      sendMessage: () => console.log("Task injected"),
      appendEntry: (customType, data) => {
        if (customType === "teg-report") console.log(JSON.stringify(data));
        else appendFileSync(file, JSON.stringify({ type: "custom", customType, data }) + "\\n");
      } });
    handlers.session_start({}, { sessionManager: { getSessionFile: () => file } });
    for (const [id, input] of ${JSON.stringify([[4, outcome(4)], [5, outcome(5)], [6, outcome(6)]])}) {
      try { console.log((await tool.execute(String(id), input)).content[0].text); }
      catch (error) { console.log(error.message); }
    }
  `], {
    env: { ...process.env, [channelEnv]: "3", [launchEnv]: JSON.stringify(identity) },
    stdio: ["ignore", "pipe", "inherit", "pipe"], signal: t.signal,
  });
  const closed = once(child, "close");
  const channel = child.stdio[3];
  try {
    assert(channel instanceof Duplex);
    const reader = lines(channel);
    const appended = lines(child.stdout!);
    await receive(messages.hello, reader);
    channel.write(encode({ version: 1, kind: "hello-reply", roleKind: "specialist", ...identity }));
    assert.deepEqual(await receive(messages.reportOutcome, reader), report(2));
    assert.deepEqual(await receive(messages.reportOutcome, reader), report(3));
    channel.write(encode(receipt(2)) + encode(receipt(3)));
    assert.deepEqual(await receive(messages.reportOutcome, appended), report(4));
    channel.write(encode({ version: 1, kind: "task-message", id: "waiting", taskId: "task-1",
      attemptId: "attempt-4", workspace: null, instructions: "Do the Task" }));
    assert.equal((await appended.next()).value, "Task injected");
    const next = receive(messages.reportOutcome, reader);
    assert.equal(await Promise.race([next.then(() => "sent"), delay(100, "pending")]), "pending");
    await appendFile(conversation, entry("teg-report", report(4)));
    assert.deepEqual(await next, report(4));
    const verdict = appended.next();
    channel.write(encode(receipt(3)));
    assert.equal(await Promise.race([verdict.then(() => "settled"), delay(100, "pending")]), "pending");
    const rejection = { ...receipt(4), status: "rejected", reason: "not-current-attempt" };
    channel.write(encode(rejection));
    assert.equal((await verdict).value, "Task outcome rejected: not-current-attempt");
    assert.deepEqual(await receive(messages.reportOutcome, appended), report(5));
    await appendFile(conversation, entry("teg-report", report(5)));
    assert.deepEqual(await receive(messages.reportOutcome, reader), report(5));
    const success = appended.next();
    assert.equal(await Promise.race([success.then(() => "settled"), delay(100, "pending")]), "pending");
    channel.write(encode(receipt(5)));
    assert.equal((await success).value, "Task outcome applied by the kernel.");
    assert.deepEqual(await receive(messages.reportOutcome, appended), report(6));
    await appendFile(conversation, entry("teg-report", report(6)));
    assert.deepEqual(await receive(messages.reportOutcome, reader), report(6));
    channel.end();
    assert.equal((await appended.next()).value, "Teg channel closed before the outcome receipt");
    assert.deepEqual(await closed, [0, null]);
    const file = await readFile(conversation, "utf8");
    for (const confirmed of [receipt(2), receipt(3), rejection, receipt(5)]) {
      assert.ok(file.includes(entry("teg-report-receipt", confirmed)));
    }
  } finally {
    channel?.destroy();
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed.catch(() => {});
  }
});
