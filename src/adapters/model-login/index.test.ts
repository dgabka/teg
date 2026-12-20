import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { piModelLogin } from "./index.ts";

for (const provider of ["openai-codex", "github-copilot"] as const) {
  test(`issue only ${provider}'s access token using a temporary Pi profile`, async t => {
    const root = await mkdtemp(join(tmpdir(), "teg-model-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const profile = join(root, "profile");
    const agentDir = join(root, "agent");
    await mkdir(profile);
    const expires = Date.now() + 3_600_000;
    const profileAuth = JSON.stringify({
      [provider]: { type: "oauth", access: "synthetic-access", refresh: "synthetic-refresh", expires, accountId: "fixture" },
      another: { type: "api_key", key: "must-not-be-copied" },
    });
    const auth = join(profile, "auth.json");
    await writeFile(auth, profileAuth, { mode: 0o600 });
    const login = piModelLogin(profile, { HOME: root, PATH: process.env.PATH });
    assert.deepEqual(await login.issue({ provider, minimumValidityMs: 420_000, agentDirs: [agentDir] }), { expires });
    const agentAuth = join(agentDir, "auth.json");
    assert.deepEqual(JSON.parse(await readFile(agentAuth, "utf8")), {
      [provider]: { type: "oauth", access: "synthetic-access", refresh: "not-issued-by-teg", expires, accountId: "fixture" },
    });
    assert.equal((await stat(agentAuth)).mode & 0o777, 0o600);
    assert.equal(await readFile(auth, "utf8"), profileAuth);
  });
}

test("the command output supplies access, and the post-command profile supplies metadata", async t => {
  const root = await mkdtemp(join(tmpdir(), "teg-model-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const profile = join(root, "profile");
  const agentDir = join(root, "agent");
  await mkdir(profile);
  await writeFile(join(profile, "auth.json"), "{}");
  await writeFile(join(root, "pi"), `#!/bin/sh
[ "$*" = 'auth print-bearer-token --provider openai-codex --min-expiry 420000ms' ] || exit 2
printf '%s' '{"openai-codex":{"type":"oauth","access":"stored","refresh":"private","expires":3600000,"accountId":"new"}}' > "$PI_CODING_AGENT_DIR/auth.json"
printf '%s\\n' issued
`, { mode: 0o700 });
  const login = piModelLogin(profile, { HOME: root, PATH: root });
  assert.deepEqual(await login.issue({ provider: "openai-codex", minimumValidityMs: 420_000, agentDirs: [agentDir] }),
    { expires: 3_600_000 });
  assert.deepEqual(JSON.parse(await readFile(join(agentDir, "auth.json"), "utf8")), {
    "openai-codex": { type: "oauth", access: "issued", refresh: "not-issued-by-teg", expires: 3_600_000, accountId: "new" },
  });
});
