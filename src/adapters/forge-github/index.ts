import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import type { Forge } from "../../kernel/index.ts";
import { invalidCI, readGitHubCI } from "./ci.ts";

const exec = promisify(execFile);
const runGh = (args: string[]) => exec("gh", args, {
  env: { ...process.env, GH_HOST: "github.com", GH_PROMPT_DISABLED: "1" }, timeout: 15_000,
  maxBuffer: 64 * 1024 * 1024,
}).then(({ stdout }) => stdout);

function target(repository: string) {
  const url = /^(?:https?|ssh|git):\/\//i.test(repository) ? URL.parse(repository) : null;
  const scp = url ? null : /^(?:[^/@:\s]+@)?([\w.-]+):\/?([^/].*)$/.exec(repository);
  const host = (url?.hostname ?? scp?.[1])?.toLowerCase().replace(/\.$/, "");
  const path = (url?.pathname.slice(1) ?? scp?.[2])?.replace(/\/$/, "").replace(/\.git$/, "");
  const parts = path?.match(/^([a-z0-9][a-z0-9-]*)\/([a-z0-9_.-]+)$/i);
  if (!path || !host || !/^[a-z0-9][a-z0-9.-]*$/.test(host) || !parts || parts[2] === "." || parts[2] === "..") return;
  return { host, owner: parts[1], slug: path, endpoint: `repos/${path}/pulls`, path: path.toLowerCase() };
}

const response = Type.Object({
  number: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
  node_id: Type.String({ minLength: 1 }), html_url: Type.String(),
  body: Type.Union([Type.String(), Type.Null()]), draft: Type.Boolean(),
  state: Type.Union([Type.Literal("open"), Type.Literal("closed")]),
  base: Type.Object({ ref: Type.String() }),
  head: Type.Object({ ref: Type.String(), repo: Type.Object({ full_name: Type.String() }) }),
});
const invalidResponse = { error: "Unexpected GitHub pull request response" };
const invalidDiscussion = { error: "Unexpected GitHub discussion response" };
const entry = Type.Object({ user: Type.Union([Type.Object({ login: Type.String({ minLength: 1 }) }), Type.Null()]),
  body: Type.Union([Type.String(), Type.Null()]) });
const issue = Type.Composite([entry, Type.Object({
  number: Type.Integer(), title: Type.String(), state: Type.Union([Type.Literal("open"), Type.Literal("closed")]),
  pull_request: Type.Optional(Type.Object({ merged_at: Type.Optional(Type.Union([Type.String(), Type.Null()])) })),
})]);
const review = Type.Composite([entry, Type.Object({ state: Type.String() })]);
const line = Type.Optional(Type.Union([Type.Integer({ minimum: 1 }), Type.Null()]));
const reviewComment = Type.Composite([entry, Type.Object({ path: Type.String(), line, original_line: line })]);
const comment = ({ user, body }: typeof entry.static) => ({ author: user?.login ?? "[deleted]", body });
const apiVersion = ["-H", "X-GitHub-Api-Version: 2022-11-28"];

export function githubForge(run = runGh): Forge {
  async function api({ host, endpoint }: NonNullable<ReturnType<typeof target>>, method: string, fields: string[],
    malformed = invalidResponse) {
    let stdout: string;
    try {
      stdout = await run(["api", ...(host === "github.com" ? [] : ["--hostname", host]), "--method", method, endpoint, ...fields]);
    } catch {
      // Do not store gh diagnostics, which may contain credentials or request contents.
      return { ok: false as const, error: "GitHub API call failed" };
    }
    try { return { ok: true as const, value: JSON.parse(stdout) as unknown }; }
    catch { return { ok: false as const, ...malformed }; }
  }
  function pullRequest(value: unknown, { host, path }: NonNullable<ReturnType<typeof target>>, branch?: string, number?: number) {
    if (!Value.Check(response, value) || value.head.repo.full_name.toLowerCase() !== path ||
      (branch !== undefined && value.head.ref !== branch) || (number !== undefined && value.number !== number)) return invalidResponse;
    const url = URL.parse(value.html_url);
    if (!url || url.protocol !== "https:" || url.hostname.toLowerCase() !== host || url.username || url.password) return invalidResponse;
    return { number: value.number, nodeId: value.node_id, url: url.href, body: value.body,
      baseBranch: value.base.ref, draft: value.draft, open: value.state === "open" };
  }
  const invalidRepository = { error: "Invalid GitHub repository address" };
  return {
    async readDiscussion({ repository, number }) {
      const repo = target(repository);
      if (!repo) return invalidRepository;
      if (!Number.isSafeInteger(number) || number < 1) return { error: "Invalid GitHub issue or pull request number" };
      const endpoint = `repos/${repo.slug}/issues/${number}`;
      const result = await api({ ...repo, endpoint }, "GET", apiVersion, invalidDiscussion);
      if (!result.ok) return { error: result.error };
      if (!Value.Check(issue, result.value) || result.value.number !== number) return invalidDiscussion;
      const pages = (endpoint: string) => api({ ...repo, endpoint }, "GET", ["--paginate", "--slurp", ...apiVersion], invalidDiscussion);
      const reply = await pages(`${endpoint}/comments`);
      if (!reply.ok) return { error: reply.error };
      if (!Value.Check(Type.Array(Type.Array(entry)), reply.value)) return invalidDiscussion;
      const { title, state, pull_request } = result.value;
      const discussion = { number, title, ...comment(result.value), comments: reply.value.flat().map(comment) };
      if (!pull_request) return { discussion: { ...discussion, kind: "issue", state } };

      const pull = `${repo.endpoint}/${number}`;
      const [reviews, reviewComments] = await Promise.all([pages(`${pull}/reviews`), pages(`${pull}/comments`)]);
      if (!reviews.ok) return { error: reviews.error };
      if (!reviewComments.ok) return { error: reviewComments.error };
      if (!Value.Check(Type.Array(Type.Array(review)), reviews.value) ||
        !Value.Check(Type.Array(Type.Array(reviewComment)), reviewComments.value)) return invalidDiscussion;
      return { discussion: { ...discussion, kind: "pull-request", state: pull_request.merged_at ? "merged" : state,
        reviews: reviews.value.flat().map(item => ({ ...comment(item), state: item.state })),
        reviewComments: reviewComments.value.flat().map(item => ({ ...comment(item), path: item.path,
          line: item.line ?? item.original_line ?? null })),
      } };
    },
    async readJobLogTail({ repository, jobId }) {
      const repo = target(repository);
      if (!repo) return invalidRepository;
      if (!Number.isSafeInteger(jobId) || jobId < 1) return { error: "Invalid GitHub job ID" };
      try {
        const log = await run(["api", ...(repo.host === "github.com" ? [] : ["--hostname", repo.host]),
          "--method", "GET", `repos/${repo.slug}/actions/jobs/${jobId}/logs`,
          "--allow-escape-sequences", ...apiVersion]);
        return { tail: log.split("\n").slice(log.endsWith("\n") ? -201 : -200).join("\n") };
      } catch {
        return { error: "GitHub job log unavailable" };
      }
    },
    async rerunFailedJobs({ repository, commit, run: { id, attempt } }) {
      const repo = target(repository);
      if (!repo) return invalidRepository;
      if (!Number.isSafeInteger(id) || id < 1 || !Number.isSafeInteger(attempt) || attempt < 1) {
        return { error: "Invalid GitHub run or attempt ID" };
      }
      const endpoint = `repos/${repo.slug}/actions/runs/${id}`;
      const schema = Type.Object({ id: Type.Literal(id), head_sha: Type.Literal(commit),
        run_attempt: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }) });
      const latestAttempt = async () => {
        const reply = await api({ ...repo, endpoint }, "GET", apiVersion, invalidCI);
        if (!reply.ok) return { error: reply.error };
        return Value.Check(schema, reply.value) ? { attempt: reply.value.run_attempt } : invalidCI;
      };
      const latest = await latestAttempt();
      if ("error" in latest) return latest;
      if (latest.attempt > attempt) return { started: true };
      if (latest.attempt < attempt) return { error: "GitHub run attempt does not match the recorded failure" };
      try {
        await run(["api", ...(repo.host === "github.com" ? [] : ["--hostname", repo.host]),
          "--method", "POST", `${endpoint}/rerun-failed-jobs`, ...apiVersion]);
        return { started: true };
      } catch {
        // A concurrent rerun or a lost response may have advanced the attempt.
        const after = await latestAttempt();
        return "attempt" in after && after.attempt > attempt ? { started: true } : { error: "GitHub refused to rerun failed jobs" };
      }
    },
    async readCI({ repository, commit }) {
      const repo = target(repository);
      if (!repo) return invalidRepository;
      if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)) return { error: "Invalid GitHub commit ID" };
      return readGitHubCI(repo, commit, path => api({ ...repo, endpoint: `repos/${repo.slug}/${path}` }, "GET",
        ["--paginate", "--slurp", ...apiVersion], invalidCI));
    },
    async setDraft({ repository, nodeId, draft }) {
      const repo = target(repository);
      if (!repo) return invalidRepository;
      const mutation = draft ? "convertPullRequestToDraft" : "markPullRequestReadyForReview";
      const query = `mutation($id: ID!) { ${mutation}(input: {pullRequestId: $id}) { pullRequest { id isDraft } } }`;
      const result = await api({ ...repo, endpoint: "graphql" }, "POST", ["-f", `query=${query}`, "-f", `id=${nodeId}`]);
      if (!result.ok) return { error: result.error };
      const schema = Type.Object({ data: Type.Object({ [mutation]: Type.Object({
        pullRequest: Type.Object({ id: Type.Literal(nodeId), isDraft: Type.Literal(draft) }),
      }) }) });
      return Value.Check(schema, result.value) ? { draft } : invalidResponse;
    },
    async findPullRequest({ repository, branch }) {
      const repo = target(repository);
      if (!repo) return invalidRepository;
      const result = await api(repo, "GET", ["-f", `head=${repo.owner}:${branch}`, "-f", "state=open", "-F", "per_page=2"]);
      if (!result.ok) return { error: result.error };
      if (!Array.isArray(result.value)) return invalidResponse;
      if (result.value.length > 1) return { error: "Multiple open GitHub pull requests match the head branch" };
      return result.value.length === 0 ? null : pullRequest(result.value[0], repo, branch);
    },
    async readPullRequest({ repository, number }) {
      const repo = target(repository);
      if (!repo) return invalidRepository;
      const result = await api({ ...repo, endpoint: `${repo.endpoint}/${number}` }, "GET", []);
      return result.ok ? pullRequest(result.value, repo, undefined, number) : { error: result.error };
    },
    async openDraft({ repository, branch, baseBranch, title, body }) {
      const repo = target(repository);
      if (!repo) return invalidRepository;
      const result = await api(repo, "POST", ["-f", `head=${branch}`, "-f", `base=${baseBranch}`, "-f", `title=${title}`,
        "-f", `body=${body}`, "-F", "draft=true"]);
      return result.ok ? pullRequest(result.value, repo, branch) : { error: result.error };
    },
    async updateDescription({ repository, number, body }) {
      const repo = target(repository);
      if (!repo) return invalidRepository;
      const result = await api({ ...repo, endpoint: `${repo.endpoint}/${number}` }, "PATCH", ["-f", `body=${body}`]);
      return result.ok ? pullRequest(result.value, repo, undefined, number) : { error: result.error };
    },
  };
}
