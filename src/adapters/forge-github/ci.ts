import { Type, type Static, type TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import type { CIReadResult, CIResult } from "../../kernel/index.ts";

export const invalidCI = { error: "Unexpected GitHub CI response" };
type GetPages = (path: string) => Promise<{ ok: true; value: unknown } | { ok: false; error: string }>;

const id = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const nullableString = Type.Union([Type.String(), Type.Null()]);
const runPages = Type.Object({ workflow_runs: Type.Array(Type.Object({
  id, head_sha: Type.String(), workflow_id: id, event: Type.String(), check_suite_id: id, run_number: id, run_attempt: id,
  name: nullableString, path: Type.String(), html_url: Type.String(),
  status: nullableString, conclusion: nullableString,
})) });
const checkPages = Type.Object({ check_runs: Type.Array(Type.Object({
  id, head_sha: Type.String(), name: Type.String(), html_url: nullableString,
  check_suite: Type.Union([Type.Object({ id }), Type.Null()]),
  status: Type.String(), conclusion: nullableString,
})) });
const jobPages = Type.Object({ jobs: Type.Array(Type.Object({
  id, name: Type.String(), status: Type.String(), conclusion: nullableString,
})) });
const statusPages = Type.Object({ sha: Type.String(), statuses: Type.Array(Type.Object({
  id, context: Type.String(), target_url: nullableString, description: Type.Optional(nullableString),
  state: Type.Union([Type.Literal("success"), Type.Literal("failure"), Type.Literal("error"), Type.Literal("pending")]),
})) });

function latestBy<T>(items: T[], key: (item: T) => string, compare: (next: T, previous: T) => number): T[] {
  const latest = new Map<string, T>();
  for (const item of items) {
    const k = key(item);
    const previous = latest.get(k);
    if (!previous || compare(item, previous) > 0) latest.set(k, item);
  }
  return [...latest.values()];
}

function outcome({ status, conclusion }: { status: string | null; conclusion: string | null }): CIResult["status"] {
  if (status !== "completed") return "pending";
  return conclusion === "success" || conclusion === "neutral" ? "passed" : "failed";
}

function link(raw: string | null, fallback: string) {
  const url = raw && URL.parse(raw);
  return url && (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url.href : fallback;
}

export async function readGitHubCI(repo: { host: string; slug: string }, commit: string, get: GetPages): Promise<CIReadResult> {
  async function pages<T extends TSchema>(path: string, schema: T): Promise<{ pages: Static<T>[] } | { error: string }> {
    const reply = await get(`${path}${path.includes("?") ? "&" : "?"}per_page=100`);
    if (!reply.ok) return { error: reply.error };
    return Value.Check(Type.Array(schema, { minItems: 1 }), reply.value) ? { pages: reply.value } : invalidCI;
  }
  const [runs, checks, statuses] = await Promise.all([
    pages(`actions/runs?head_sha=${commit}`, runPages),
    pages(`commits/${commit}/check-runs?filter=all`, checkPages),
    pages(`commits/${commit}/status`, Type.Intersect([statusPages, Type.Object({ sha: Type.Literal(commit) })])),
  ]);
  if ("error" in runs) return runs;
  if ("error" in checks) return checks;
  if ("error" in statuses) return statuses;
  const commitUrl = `https://${repo.host}/${repo.slug}/commit/${commit}`;
  // GitHub indexes pull_request runs under the head SHA even when they test the merge result.
  const allRuns = runs.pages.flatMap(page => page.workflow_runs).filter(run => run.head_sha === commit);
  // Jobs from superseded workflow runs still belong to Actions, not standalone checks.
  const suites = new Set(allRuns.map(run => run.check_suite_id));
  const allChecks = checks.pages.flatMap(page => page.check_runs).filter(check => check.head_sha === commit);
  const waitingSuites = new Set(allChecks.filter(check => check.status === "waiting").map(check => check.check_suite?.id));
  const results: CIResult[] = [];
  const latestRuns = latestBy(allRuns, run => `${run.workflow_id}:${run.event}`,
    (a, b) => a.run_number - b.run_number || a.run_attempt - b.run_attempt);
  for (const run of latestRuns) {
    const result = { name: run.name ?? run.path, url: link(run.html_url, commitUrl), status: outcome(run),
      run: { id: run.id, attempt: run.run_attempt } };
    const mayNeedApproval = result.status === "pending" && (run.status === "waiting" || waitingSuites.has(run.check_suite_id));
    if (result.status === "failed" || mayNeedApproval) {
      const attempt = await pages(`actions/runs/${run.id}/attempts/${run.run_attempt}/jobs`, jobPages);
      if ("error" in attempt) return attempt;
      const jobs = attempt.pages.flatMap(page => page.jobs);
      const needsApproval = mayNeedApproval && jobs.some(job => job.status === "waiting");
      const others = jobs.filter(job => job.status !== "waiting" && job.conclusion !== "skipped");
      const failingJobs = others.filter(job => outcome(job) === "failed").map(({ id, name }) => ({ id, name }));
      if (needsApproval && others.length > 0 && others.every(job => job.status === "completed")) {
        result.status = failingJobs.length ? "failed" : "passed";
      }
      if (result.status === "failed") {
        results.push({ ...result, failingJobs, conclusion: run.conclusion ?? (mayNeedApproval ? "failure" : "unknown") });
        continue;
      }
    }
    results.push(result);
  }
  const otherChecks = allChecks.filter(check => !check.check_suite || !suites.has(check.check_suite.id));
  for (const check of latestBy(otherChecks, check => check.name, (a, b) => a.id - b.id)) {
    const status = outcome(check);
    results.push({ name: check.name, url: link(check.html_url, commitUrl), status,
      ...(status === "failed" && { conclusion: check.conclusion ?? "unknown" }) });
  }
  const allStatuses = statuses.pages.flatMap(page => page.statuses);
  for (const status of latestBy(allStatuses, status => status.context, (a, b) => a.id - b.id)) {
    const failed = status.state === "failure" || status.state === "error";
    results.push({ name: status.context, url: link(status.target_url, commitUrl),
      status: status.state === "success" ? "passed" : failed ? "failed" : "pending",
      ...(failed && { conclusion: status.state, ...(status.description != null && { description: status.description }) }) });
  }
  return { commit, results };
}
