import assert from "node:assert/strict";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { startDaemon } from "../../src/daemon/index.ts";
import { openRecord } from "../../src/record/index.ts";
import { fakeModelLogin, startPrivateRex, startScriptedModel } from "../../src/testkit/index.ts";

const linux = process.platform !== "linux" && "Local socket confinement requires Linux";

async function waitFor<T>(check: () => T | undefined | Promise<T | undefined>, message: string): Promise<T> {
  const deadline = Date.now() + 8000;
  do {
    const result = await check();
    if (result !== undefined) return result;
    await delay(25);
  } while (Date.now() < deadline);
  assert.fail(message);
}

for (const reason of ["manual", "threshold", "overflow"] as const) test(`Pi cancels ${reason} compaction in Chief's block`, {
  timeout: 20_000, skip: linux,
}, async t => {
  const rex = await startPrivateRex();
  t.after(() => rex.close());
  const replies: Parameters<typeof startScriptedModel>[0] = [
    "First answer",
    // Above the 48,000-token threshold but below the 64,000-token context window.
    reason === "threshold" ? { text: "Second answer", inputTokens: 55_000 } : "Second answer",
    reason === "overflow" ? { error: "context_length_exceeded" } : "Third answer",
    "Unexpected extra answer", "Unexpected retry",
  ];
  const endpoint = await startScriptedModel(replies);
  t.after(() => endpoint.close());
  const { paths } = rex;
  const rexSession = await rex.createSession("teg");
  const testBin = join(paths.root, "bin");
  await mkdir(testBin);
  await writeFile(join(testBin, "pi"), `#!/bin/sh
exec "$(PATH=\${PATH#*:} command -v pi)" "$@" -e "$TEG_TEST_EXTENSION"
`, { mode: 0o700 });
  // Chief remains available across the separate prompts needed to trigger compaction.
  const roles = new Map([["lead", { kind: "chief" as const, env: {
    PATH: `${testBin}:${rex.env.PATH}`, TERM: "xterm-256color", PI_OFFLINE: "1", PI_TELEMETRY: "0",
    HTTPS_PROXY: "http://127.0.0.1:1", NO_PROXY: "127.0.0.1",
    TEG_TEST_EXTENSION: fileURLToPath(new URL("./compaction-observer.ts", import.meta.url)),
  } }]]);
  const { modelLogin } = fakeModelLogin(async ({ agentDirs }) => {
    const expires = Date.now() + 3_600_000;
    const claim = Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "fixture" } })).toString("base64url");
    for (const dir of agentDirs) {
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "auth.json"), JSON.stringify({ "openai-codex": {
        type: "oauth", access: `fixture.${claim}.test`, refresh: "not-issued-by-teg", expires,
      } }), { mode: 0o600 });
      await writeFile(join(dir, "models.json"), JSON.stringify({ providers: { "openai-codex": {
        baseUrl: endpoint.url, modelOverrides: { "gpt-6.2-sol": { contextWindow: 64_000 } },
      } } }));
      await writeFile(join(dir, "settings.json"), JSON.stringify({ defaultProvider: "openai-codex", defaultModel: "gpt-6.2-sol",
        transport: "sse", cacheWarming: "off", compaction: { enabled: true, reserveTokens: 16_000, keepRecentTokens: 1 },
      }));
    }
    return { expires };
  });
  const daemon = await startDaemon({ ...paths, recordPath: paths.record, roles, host: rex.host, modelLogin });
  const record = openRecord(paths.record);
  try {
    const [{ agentId }] = record.agentStatuses();
    const agent = await waitFor(() => {
      const current = daemon.agent(agentId);
      if (current?.state === "idle") return current;
    }, "Pi did not reach idle");
    const { agentDir } = agent.spec;
    const submit = (text: string) => rex.submitPrompt(rexSession, agent.blockId!, text);
    const events = async () => {
      const text = await readFile(join(agentDir, "compaction-events"), "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return "";
      });
      return text.split("\n").slice(0, -1).map(line => JSON.parse(line));
    };
    const prompts = ["First prompt", "Second prompt"];
    if (reason !== "manual") prompts.push("Third prompt");
    for (const [index, prompt] of prompts.entries()) {
      await submit(prompt);
      await waitFor(async () => (await events()).filter(event => event.type === "settled")[index], "Pi did not settle");
    }
    if (reason === "manual") await submit("/compact");
    const result = await waitFor(async () => (await events()).find(event => event.reason === reason), `${reason} compaction did not finish`);
    const sessions = join(agentDir, "sessions");
    const [file, ...others] = (await readdir(sessions, { recursive: true })).filter(path => path.endsWith(".jsonl"));
    assert.ok(file);
    assert.deepEqual(others, []);
    const entries = (await readFile(join(sessions, file), "utf8")).trimEnd().split("\n").map(line => JSON.parse(line));
    assert.deepEqual(entries.filter(entry => entry.type === "compaction"), []);
    assert.equal(endpoint.requests.length, prompts.length);
    for (const [index, prompt] of prompts.entries()) {
      const { input } = JSON.parse(endpoint.requests[index].body);
      assert.equal(input.at(-1)?.role, "user");
      assert.equal(input.at(-1)?.content[0]?.text, prompt);
    }
    assert.deepEqual(result, { type: "failed", reason, aborted: true });
  } finally {
    record.close();
    await daemon.close();
  }
});
