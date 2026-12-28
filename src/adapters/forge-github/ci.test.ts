import assert from "node:assert/strict";
import { test } from "node:test";
import { githubForge } from "./index.ts";

// Replay fixtures model observed GitHub Actions and Checks responses and GitHub REST API examples.
const slug = "octocat/Hello-World";
const repositoryUrl = `https://github.com/${slug}`;
const commit = "827efc6d56897b048c772eb4087f854f46256132";
const request = { repository: `${repositoryUrl}.git`, commit };
const runsPath = `actions/runs?head_sha=${commit}&per_page=100`;
const checksPath = `commits/${commit}/check-runs?filter=all&per_page=100`;
const statusesPath = `commits/${commit}/status?per_page=100`;
const runs = (workflow_runs: unknown[]) => ({ total_count: workflow_runs.length, workflow_runs });
const checks = (check_runs: unknown[]) => ({ total_count: check_runs.length, check_runs });
const statuses = (statuses: unknown[]) => ({ sha: commit, state: "pending", total_count: statuses.length, statuses });

function replayCI(overrides: Record<string, unknown> = {}, host = "github.com") {
  const pages = new Map(Object.entries({
    [runsPath]: [runs([])], [checksPath]: [checks([])], [statusesPath]: [statuses([])], ...overrides,
  }));
  const expected = ["api", ...(host === "github.com" ? [] : ["--hostname", host]), "--method", "GET"];
  const calls: string[][] = [];
  const forge = githubForge(async args => {
    calls.push(args);
    const path = args[expected.length]?.slice(`repos/${slug}/`.length);
    if (!pages.has(path)) throw new Error("Unrecorded endpoint");
    return JSON.stringify(pages.get(path));
  });
  return async (input = request) => {
    const result = await forge.readCI(input);
    assert.deepEqual(calls.map(args => JSON.stringify(args)).sort(), [...pages.keys()].map(path => JSON.stringify([
      ...expected, `repos/${slug}/${path}`, "--paginate", "--slurp", "-H", "X-GitHub-Api-Version: 2022-11-28",
    ])).sort());
    return result;
  };
}

test("reads the last 200 lines of a GitHub Actions job's plain-text log", async () => {
  // Excerpts from https://gist.github.com/sourishkrout/03222ab313752d3aa5ac59224ac348a6,
  // with repeated progress lines to exercise the cutoff and CRLF line endings.
  const start = "2023-03-28T15:56:57.2370759Z Requested labels: ubuntu-latest\r\n";
  const progress = "2023-03-28T15:57:55.2841540Z remote: Enumerating objects: 1816, done.\r\n";
  const end = "2023-03-28T15:57:55.4443727Z remote: Counting objects: 100% (1816/1816), done.\r\n";
  const recorded = start.repeat(5) + progress.repeat(199) + end;
  const calls: string[][] = [];
  const forge = githubForge(async args => { calls.push(args); return recorded; });
  const result = await forge.readJobLogTail({ repository: request.repository, jobId: 102 });
  assert.deepEqual(calls, [["api", "--method", "GET", `repos/${slug}/actions/jobs/102/logs`,
    "--allow-escape-sequences", "-H", "X-GitHub-Api-Version: 2022-11-28"]]);
  assert.ok("tail" in result);
  assert.equal(result.tail, progress.repeat(199) + end);
  assert.equal(result.tail.trimEnd().split("\n").length, 200);
});

test("a workflow that has not run and an empty pending combined status give no evidence", async () => {
  assert.deepEqual(await replayCI()(), { commit, results: [] });
});

const run = (id: number, overrides = {}) => ({
  id, workflow_id: 17, run_number: id, run_attempt: 1, check_suite_id: id + 100,
  event: "push", head_sha: commit, name: "CI", path: ".github/workflows/ci.yml",
  html_url: `${repositoryUrl}/actions/runs/${id}`, status: "completed", conclusion: "success", ...overrides,
});
test("reruns failed jobs on the recorded run and adopts a newer attempt on replay", async () => {
  const calls: string[][] = [];
  let current = run(30, { run_attempt: 2, conclusion: "failure" });
  const forge = githubForge(async args => {
    calls.push(args);
    if (args.includes("POST")) {
      current = run(30, { run_attempt: 3, status: "queued", conclusion: null });
      return ""; // GitHub returns 201 with no body.
    }
    return JSON.stringify(current);
  });
  const rerun = { ...request, run: { id: 30, attempt: 2 } };
  assert.deepEqual(await forge.rerunFailedJobs(rerun), { started: true });
  assert.deepEqual(await forge.rerunFailedJobs(rerun), { started: true });
  const call = (method: string, suffix = "") => ["api", "--method", method, `repos/${slug}/actions/runs/30${suffix}`,
    "-H", "X-GitHub-Api-Version: 2022-11-28"];
  assert.deepEqual(calls, [call("GET"), call("POST", "/rerun-failed-jobs"), call("GET")]);
});

test("does not rerun an Actions run for another commit", async () => {
  const methods: string[] = [];
  const forge = githubForge(async args => {
    methods.push(args[2]);
    return JSON.stringify(run(30, { head_sha: "7638417db6d59f3c431d3e1f261cc637155684cd" }));
  });
  assert.deepEqual(await forge.rerunFailedJobs({ ...request, run: { id: 30, attempt: 1 } }),
    { error: "Unexpected GitHub CI response" });
  assert.deepEqual(methods, ["GET"]);
});

test("surfaces GitHub's refusal to rerun an in-progress attempt", async () => {
  const methods: string[] = [];
  const forge = githubForge(async args => {
    methods.push(args[2]);
    if (args.includes("POST")) throw new Error("gh: This workflow run is not yet completed (HTTP 403)");
    return JSON.stringify(run(30, { status: "in_progress", conclusion: null }));
  });
  assert.deepEqual(await forge.rerunFailedJobs({ ...request, run: { id: 30, attempt: 1 } }),
    { error: "GitHub refused to rerun failed jobs" });
  assert.deepEqual(methods, ["GET", "POST", "GET"]);
});

const check = (id: number, overrides = {}) => ({
  id, head_sha: commit, name: "Lint", html_url: `${repositoryUrl}/runs/${id}`, app: { id: 21 },
  check_suite: { id: 501 }, status: "completed", conclusion: "failure", ...overrides,
});

test("reads pending checks and the newest runs per workflow and event across pages, on the exact head", async () => {
  const previous = "7638417db6d59f3c431d3e1f261cc637155684cd";
  const result = await replayCI({
    [runsPath]: [
      { total_count: 4, workflow_runs: [run(10), run(20, { event: "pull_request" })] },
      { total_count: 4, workflow_runs: [run(30, { status: "queued", conclusion: null }), run(40, { head_sha: previous })] },
    ],
    [checksPath]: [checks([
      check(41, { check_suite: { id: 110 } }), // Action job of a superseded run, not standalone
      check(42, { head_sha: previous, conclusion: "success" }),
      check(43, { status: "in_progress", conclusion: null }),
    ])],
  })();
  assert.deepEqual(result, { commit, results: [
    { name: "CI", url: `${repositoryUrl}/actions/runs/30`, status: "pending", run: { id: 30, attempt: 1 } },
    { name: "CI", url: `${repositoryUrl}/actions/runs/20`, status: "passed", run: { id: 20, attempt: 1 } },
    { name: "Lint", url: `${repositoryUrl}/runs/43`, status: "pending" },
  ] });
});

const attemptJobs = (id: number, attempt = 1) => `actions/runs/${id}/attempts/${attempt}/jobs?per_page=100`;
const job = (id: number, name: string, conclusion: string | null, status = "completed") => ({ id, name, status, conclusion });

test("a failed workflow reports the failing job IDs and names from all pages of its latest attempt", async () => {
  const result = await replayCI({
    [runsPath]: [runs([run(30, { run_attempt: 2, conclusion: "failure" })])],
    [attemptJobs(30, 2)]: [
      { total_count: 5, jobs: [job(101, "build", "success"), job(102, "unit", "failure")] },
      { total_count: 5, jobs: [job(103, "integration", "timed_out"), job(104, "package", "skipped"), job(105, "deploy", "skipped")] },
    ],
  })();
  assert.deepEqual(result, { commit, results: [{
    name: "CI", url: `${repositoryUrl}/actions/runs/30`, status: "failed", run: { id: 30, attempt: 2 },
    conclusion: "failure", failingJobs: [{ id: 102, name: "unit" }, { id: 103, name: "integration" }],
  }] });
});

for (const [conclusion, status] of [["success", "passed"], ["failure", "failed"], [null, "pending"], ["skipped", "pending"]] as const) {
  test(`a run waiting for deployment approval is ${status} when its test job is ${conclusion ?? "running"} and another was skipped`, async () => {
    const waitingCheck = status === "failed";
    const result = await replayCI({
      [runsPath]: [runs([run(30, { status: waitingCheck ? "in_progress" : "waiting", conclusion: null })])],
      ...(waitingCheck ? { [checksPath]: [checks([
        check(106, { name: "deploy", check_suite: { id: 130 }, status: "waiting", conclusion: null }),
      ])] } : {}),
      [attemptJobs(30)]: [{ total_count: 3, jobs: [
        job(105, "test", conclusion, conclusion === null ? "in_progress" : "completed"),
        job(106, "deploy", null, "waiting"),
        job(107, "docs", "skipped"),
      ] }],
    })();
    assert.deepEqual(result, { commit, results: [{
      name: "CI", url: `${repositoryUrl}/actions/runs/30`, status, run: { id: 30, attempt: 1 },
      ...(status === "failed" ? { conclusion: "failure", failingJobs: [{ id: 105, name: "test" }] } : {}),
    }] });
  });
}

test("uses a completed workflow's own conclusion for tolerated failures and all-skipped jobs", async () => {
  const result = await replayCI({
    [runsPath]: [runs([run(30), run(31, { workflow_id: 18, name: "Docs", conclusion: "skipped" })])],
    [checksPath]: [checks([
      check(110, { name: "tolerated failure", check_suite: { id: 130 } }),
      check(111, { name: "docs only", check_suite: { id: 131 }, conclusion: "skipped" }),
    ])],
    [attemptJobs(31)]: [{ total_count: 1, jobs: [job(111, "docs only", "skipped")] }],
  })();
  assert.deepEqual(result, { commit, results: [
    { name: "CI", url: `${repositoryUrl}/actions/runs/30`, status: "passed", run: { id: 30, attempt: 1 } },
    { name: "Docs", url: `${repositoryUrl}/actions/runs/31`, status: "failed", run: { id: 31, attempt: 1 }, conclusion: "skipped", failingJobs: [] },
  ] });
});

test("standalone App checks and commit statuses count separately, newest per name or context", async () => {
  const external = (id: number, context: string, state: string) => ({ id, context, state, target_url: `https://ci.example/${id}` });
  const result = await replayCI({
    [checksPath]: [
      { total_count: 3, check_runs: [check(501, { conclusion: "success" })] },
      { total_count: 3, check_runs: [check(503), check(502, { name: "Report", conclusion: "neutral", check_suite: null })] },
    ],
    [statusesPath]: [
      { ...statuses([external(601, "Lint", "success"), external(602, "deploy", "pending")]), total_count: 4, state: "failure" },
      { ...statuses([{ ...external(603, "Lint", "failure"), description: "Lint timed out" }, external(604, "build", "error")]), total_count: 4, state: "failure" },
    ],
  })();
  assert.deepEqual(result, { commit, results: [
    { name: "Lint", url: `${repositoryUrl}/runs/503`, status: "failed", conclusion: "failure" },
    { name: "Report", url: `${repositoryUrl}/runs/502`, status: "passed" },
    { name: "Lint", url: "https://ci.example/603", status: "failed", conclusion: "failure", description: "Lint timed out" },
    { name: "deploy", url: "https://ci.example/602", status: "pending" },
    { name: "build", url: "https://ci.example/604", status: "failed", conclusion: "error" },
  ] });
});

test("passing results on the previous commit alone do not count", async () => {
  const previous = "7638417db6d59f3c431d3e1f261cc637155684cd";
  const result = await replayCI({
    [runsPath]: [runs([run(10, { head_sha: previous, pull_requests: [{ head: { sha: commit } }] })])],
    [checksPath]: [checks([check(41, { head_sha: previous, conclusion: "success" })])],
  })();
  assert.deepEqual(result, { commit, results: [] });
});

test("does not return partial evidence when a status page names another commit", async () => {
  assert.deepEqual(await replayCI({ [statusesPath]: [statuses([]), { ...statuses([]), sha: "another-sha" }] })(),
    { error: "Unexpected GitHub CI response" });
});

test("reads CI from the selected enterprise host", async () => {
  assert.deepEqual(await replayCI({}, "forge.example")({ ...request, repository: `git@forge.example:${slug}.git` }),
    { commit, results: [] });
});
