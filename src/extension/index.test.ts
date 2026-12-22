import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Duplex } from "node:stream";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { channelEnv, encode, launchEnv, lines, messages, receive } from "../protocol/index.ts";

const extension = new URL("./index.ts", import.meta.url).href;
const identity = { agentId: "bun-agent", launchNumber: 3 };

test("Chief does not register the Specialist outcome tool", { timeout: 5000 }, async t => {
  const child = spawn("bun", ["--eval", `
    import teg from ${JSON.stringify(extension)};
    await teg({ on() {}, registerTool(tool) {
      if (tool.name === "report_task_outcome") throw new Error("Specialist tool registered for Chief");
    } });
  `], {
    env: { ...process.env, [channelEnv]: "3", [launchEnv]: JSON.stringify(identity) },
    stdio: ["ignore", "ignore", "inherit", "pipe"], signal: t.signal,
  });
  const closed = once(child, "close");
  const channel = child.stdio[3];
  assert.ok(channel instanceof Duplex);
  await receive(messages.hello, lines(channel));
  channel.end(encode({ version: 1, kind: "hello-reply", roleKind: "chief", ...identity }));
  assert.deepEqual(await closed, [0, null]);
});

test("the extension delivers fragmented Tasks exactly and acknowledges persisted IDs on Bun", { timeout: 5000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "teg-extension-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const conversation = join(root, "conversation.jsonl");
  const entry = (id: string) => encode({ type: "custom_message", customType: "teg-task", details: { id } });
  await writeFile(conversation, entry("already-on-disk"));
  const child = spawn("bun", ["--eval", `
    import teg from ${JSON.stringify(extension)};
    const handlers = {};
    await teg({ on: (event, handler) => { handlers[event] = handler; }, registerTool: () => {},
      sendMessage: (message, options) => console.log(JSON.stringify({ message, options })) });
    handlers.session_start({}, { sessionManager: { getSessionFile: () => ${JSON.stringify(conversation)} } });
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
        content: `Task: task-1\nAttempt: attempt-1\nWorkspace: none\n\n${instructions}` },
      options: { deliverAs: "followUp", triggerTurn: true },
    }]);
    const next = receive(messages.messageAck, reader);
    assert.equal(await Promise.race([next.then(() => "ack"), delay(100, "pending")]), "pending");
    await appendFile(conversation, entry("new"));
    assert.deepEqual(await next, ack("new"));
    assert.deepEqual(await receive(messages.messageAck, reader), ack("new"));
    channel.end();
    assert.deepEqual(await closed, [0, null], stderr);
    assert.equal(injected.trim().split("\n").length, 1);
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
    await teg({ on: (event, handler) => { handlers[event] = handler; }, registerTool: t => { tool = t; },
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
