import assert from "node:assert/strict";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { startDaemon } from "../../src/daemon/index.ts";
import { channelEnv, channelFd, launchEnv } from "../../src/protocol/index.ts";
import {
  expectedProbeChecks, fakeModelLogin, fakeSandbox, sandboxProbeFixture, startPrivateRex, startScriptedModel,
} from "../../src/testkit/index.ts";

const extension = fileURLToPath(new URL("./probe-extension.ts", import.meta.url));
const server = fileURLToPath(new URL("./probe-mcp.ts", import.meta.url));
const shellProbe = fileURLToPath(new URL("./probe-report.ts", import.meta.url));
const quote = (arg: string) => `'${arg.replaceAll("'", "'\\''")}'`;

const cases = ["bash", "extension_probe", "mcp__probe__run"].flatMap(tool =>
  [false, true].map(localSockets => ({ tool, localSockets })));
for (const { tool, localSockets } of cases) {
  test(`${tool} runs the sandbox probe ${localSockets ? "with" : "without"} the local-socket grant`, {
    skip: process.platform !== "linux", timeout: 25_000,
  }, async t => {
    const rex = await startPrivateRex();
    const { paths } = rex;
    t.after(() => rex.close());
    const p = await sandboxProbeFixture(t, rex);
    await rex.createSession("teg");
    const input = join(paths.root, "probe.json");
    const args = tool === "bash" ? {
      command: `${quote(process.execPath)} ${quote(shellProbe)} ${quote(input)}`,
    } : { input };
    const prepared = Promise.withResolvers<void>();
    // The setup needs the persisted Conversation; keep the Task turn open while preparing the probe.
    const endpoint = await startScriptedModel([{ tool: "bash", args: { command: ":" } }, async () => {
      await prepared.promise;
      return { tool, args };
    }, "Probe complete"]);
    t.after(() => endpoint.close());
    const env = { ...p.env, TERM: "xterm-256color", PI_OFFLINE: "1", PI_TELEMETRY: "0", PI_SKIP_VERSION_CHECK: "1",
      HTTPS_PROXY: "http://127.0.0.1:1", NO_PROXY: "127.0.0.1" };
    const roles = new Map([["engineer", { env, localSockets,
      extensions: tool === "extension_probe" ? [extension] : [],
      mcpServers: tool === "mcp__probe__run" ? { probe: { command: process.execPath, args: [server] } } : undefined,
    }]]);
    const { modelLogin } = fakeModelLogin(async ({ agentDirs }) => {
      const claim = Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "fixture" } })).toString("base64url");
      const expires = Date.now() + 3_600_000;
      for (const dir of agentDirs) {
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, "auth.json"), JSON.stringify({ "openai-codex": {
          type: "oauth", access: `fixture.${claim}.test`, refresh: "not-issued-by-teg", expires,
        } }));
        await writeFile(join(dir, "models.json"), JSON.stringify({ providers: { "openai-codex": { baseUrl: endpoint.url } } }));
        await writeFile(join(dir, "settings.json"), JSON.stringify({ transport: "sse", defaultProvider: "openai-codex",
          defaultModel: "gpt-6.2-sol", defaultThinkingLevel: "medium" }));
      }
      return { expires };
    });
    const daemon = await startDaemon({ ...paths, state: p.state, recordPath: p.recordPath, roles,
      piProfile: paths.piProfile, userCheckouts: [p.configuredCheckout], modelLogin, sandbox: fakeSandbox(), host: {
        ...rex.host,
        createBlock: request => rex.host.createBlock({ ...request, command: ["sh", "-c",
          'log=$1; shift; export UNLISTED=canary; exec "$@" 2>"$log"', "sh", paths.agentLog, ...p.outer, ...request.command] }),
      } });
    async function waitFor<T>(description: string, value: () => T | undefined | Promise<T | undefined>): Promise<T> {
      for (let attempt = 0; attempt < 160; attempt++) {
        const result = await value();
        if (result !== undefined) return result;
        await delay(50);
      }
      assert.fail(`Missing ${description}: ${await readFile(paths.agentLog, "utf8").catch(() => "no Agent log")}`);
    }
    try {
      const task = await daemon.createGoal({ title: "Get ready", role: "engineer", instructions: "Get ready",
        repository: { address: p.checkout, startCommit: p.first, branch: "probe-result" } });
      assert.ok(task.ok);
      const attempt = daemon.attempt(daemon.task(task.value.taskId)!.attemptId!)!;
      const { agentId, launchNumber, spec } = daemon.agent(attempt.agentId)!;
      const sessions = join(spec.agentDir, "sessions");
      const sessionFile = await waitFor("persisted Conversation", async () => {
        const files = await readdir(sessions, { recursive: true }).catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return [];
          throw error;
        });
        return files.find(file => file.endsWith(`_${spec.sessionId}.jsonl`));
      });
      await p.prepare(spec);
      // Test the entire inherited environment, including values generated by Teg, Pi and its shells.
      const expectedEnv = { ...env, HOME: spec.agentDir, TMPDIR: spec.agentDir, PWD: spec.workspace!.path, SHLVL: "0",
        AI_AGENT: "pi", PI_CODING_AGENT: "true", PI_CODING_AGENT_DIR: spec.agentDir,
        [channelEnv]: String(channelFd), [launchEnv]: JSON.stringify({ agentId, launchNumber }) };
      if (tool === "bash") {
        Object.assign(expectedEnv, { _: process.execPath, PI_SESSION_ID: spec.sessionId, PI_SESSION_FILE: join(sessions, sessionFile),
          PI_PROVIDER: "openai-codex", PI_MODEL: "gpt-6.2-sol", PI_REASONING_LEVEL: "medium" });
      }
      const probe = p.input(spec, expectedEnv);
      if (localSockets) {
        for (const socket of Object.values(probe.sockets)) socket.allowed = true;
      }
      await writeFile(input, JSON.stringify(probe));
      prepared.resolve();
      const reply = JSON.parse(await waitFor("probe result at the model", () => endpoint.requests[2]?.body || undefined));
      const output = reply.input.find((item: { type: string; call_id: string }) =>
        item.type === "function_call_output" && item.call_id === "fixture_1")?.output;
      assert.equal(typeof output, "string", JSON.stringify(reply.input));
      const report = JSON.parse(output);
      assert.deepEqual(report.map(({ name, status }: { name: string; status: string }) => [name, status]),
        expectedProbeChecks, JSON.stringify(report));
    } finally {
      prepared.resolve();
      await daemon.close();
    }
  });
}
