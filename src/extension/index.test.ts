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
    channel.write(encode({ version: 1, kind: "hello-reply", ...identity }) + task("already-on-disk"));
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

test("the extension replays only unconfirmed reports and waits for Conversation persistence before sending", {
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
      appendEntry: (customType, data) => {
        if (customType === "teg-report") console.log(JSON.stringify(data));
        else appendFileSync(file, JSON.stringify({ type: "custom", customType, data }) + "\\n");
      } });
    handlers.session_start({}, { sessionManager: { getSessionFile: () => file } });
    await tool.execute("fixture", ${JSON.stringify(outcome(4))});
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
    channel.write(encode({ version: 1, kind: "hello-reply", ...identity }));
    assert.deepEqual(await receive(messages.reportOutcome, reader), report(2));
    assert.deepEqual(await receive(messages.reportOutcome, reader), report(3));
    channel.write(encode(receipt(2)) + encode(receipt(3)));
    assert.deepEqual(await receive(messages.reportOutcome, appended), report(4));
    const next = receive(messages.reportOutcome, reader);
    assert.equal(await Promise.race([next.then(() => "sent"), delay(100, "pending")]), "pending");
    await appendFile(conversation, entry("teg-report", report(4)));
    assert.deepEqual(await next, report(4));
    channel.end();
    assert.deepEqual(await closed, [0, null]);
    const file = await readFile(conversation, "utf8");
    for (const sequence of [2, 3]) assert.ok(file.includes(entry("teg-report-receipt", receipt(sequence))));
  } finally {
    channel?.destroy();
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed.catch(() => {});
  }
});
