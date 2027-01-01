import { writeFile } from "node:fs/promises";
import { rexHost } from "../../src/adapters/host-rex/index.ts";
import { startDaemon } from "../../src/daemon/index.ts";
import { tegPaths } from "../../src/paths.ts";
import { fakeForge, fixtureGit, scriptedModelLogin } from "../../src/testkit/index.ts";

// Run from the disposable installation with the private Rex and scripted model.
const [socket, baseUrl, flow, source, snapshot] = process.argv.slice(2);
const paths = tegPaths();
const modelLogin = scriptedModelLogin(baseUrl);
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
