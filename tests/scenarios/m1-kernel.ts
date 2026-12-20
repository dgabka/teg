import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { rexHost } from "../../src/adapters/host-rex/index.ts";
import { startDaemon } from "../../src/daemon/index.ts";
import { tegPaths } from "../../src/paths.ts";
import { fakeModelLogin } from "../../src/testkit/index.ts";

// Run from the disposable installation with the private Rex and scripted model.
const [socket, baseUrl] = process.argv.slice(2);
const paths = tegPaths();
const { modelLogin } = fakeModelLogin(async ({ agentDirs }) => {
  // The scripted Codex endpoint uses an unsigned placeholder, not a real login.
  const claim = Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "fixture" } })).toString("base64url");
  const expires = Date.now() + 3_600_000;
  for (const dir of agentDirs) {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "auth.json"), JSON.stringify({ "openai-codex": {
      type: "oauth", access: `fixture.${claim}.test`, refresh: "not-issued-by-teg", expires,
    } }), { mode: 0o600 });
    await writeFile(join(dir, "models.json"), JSON.stringify({ providers: { "openai-codex": { baseUrl } } }));
    await writeFile(join(dir, "settings.json"), JSON.stringify({ transport: "sse", cacheWarming: "off" }));
  }
  return { expires };
});
const daemon = await startDaemon({ ...paths, recordPath: paths.record, rexSocket: socket,
  host: rexHost({ socket, env: process.env }, paths.home), modelLogin,
});
process.once("SIGTERM", () => { void daemon.close(); });
console.log(`Teg kernel listening on ${paths.userSocket}`);
