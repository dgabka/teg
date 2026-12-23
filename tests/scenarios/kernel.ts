import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { rexHost } from "../../src/adapters/host-rex/index.ts";
import { startDaemon } from "../../src/daemon/index.ts";
import { tegPaths } from "../../src/paths.ts";
import { fakeForge, fakeModelLogin, fixtureGit } from "../../src/testkit/index.ts";

// Run from the disposable installation with the private Rex and scripted model.
const [socket, baseUrl, flow, source, snapshot] = process.argv.slice(2);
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
const fake = fakeForge();
const reads: { repository: string; commit: string; draft: boolean; head: string }[] = [];
let offset = 0;
const daemon = await startDaemon({ ...paths, recordPath: paths.record, rexSocket: socket,
  clock: { now: () => Date.now() + offset },
  forge: {
    ...fake.forge,
    async readCI(request) {
      const [pr] = fake.pullRequests;
      const head = fixtureGit(source, "rev-parse", `refs/heads/${pr.branch}`);
      reads.push({ ...request, draft: pr.draft, head });
      const failed = flow === "send-back" && head === reads[0].head;
      fake.jobLogs.set(7, "file test failed");
      fake.setCI(request.repository, head, [{ name: "CI", url: "https://forge.example/ci/1",
        status: failed ? "failed" : "passed", failingJobs: failed ? [{ id: 7, name: "test" }] : [] }]);
      // Let the next daemon tick see the second poll due without waiting 30 seconds.
      if (!failed && reads.at(-2)?.head !== head) setTimeout(() => { offset += 30_000; }, 100);
      return fake.forge.readCI(request);
    },
    async setDraft(request) {
      const result = await fake.forge.setDraft(request);
      await writeFile(snapshot, JSON.stringify({ reads, pullRequests: fake.pullRequests }));
      return result;
    },
  },
  host: rexHost({ socket, env: process.env }, paths.home), modelLogin,
});
process.once("SIGTERM", () => { void daemon.close(); });
console.log(`Teg kernel listening on ${paths.userSocket}`);
