import assert from "node:assert/strict";
import { test } from "node:test";
import { githubForge } from "./index.ts";

// Relevant fields from GitHub's REST pull-request examples, with draft enabled for creation:
// https://docs.github.com/en/enterprise-server@3.17/rest/pulls/pulls
const body = "Please pull these awesome changes in!";
const response = {
  number: 1347, node_id: "MDExOlB1bGxSZXF1ZXN0MQ==", html_url: "https://github.com/octocat/Hello-World/pull/1347",
  state: "open", draft: true, body, base: { ref: "master" },
  head: { ref: "new-topic", repo: { full_name: "octocat/Hello-World" } },
};
const pr = { number: 1347, nodeId: response.node_id, url: response.html_url,
  open: true, draft: true, body, baseBranch: "master" };
const endpoint = "repos/octocat/Hello-World/pulls";
const request = { repository: "https://github.com/octocat/Hello-World.git", branch: "new-topic" };
const findArgs = ["--method", "GET", endpoint, "-f", "head=octocat:new-topic", "-f", "state=all", "-F", "per_page=2"];

function replay(expected: string[], result: unknown) {
  return githubForge(async args => {
    assert.deepEqual(args, ["api", ...expected]);
    return JSON.stringify(result);
  });
}

test("opens a draft from the head branch into the recorded base", async () => {
  const title = "Amazing new feature";
  const forge = replay(["--method", "POST", endpoint, "-f", "head=new-topic", "-f", "base=master",
    "-f", `title=${title}`, "-f", `body=${body}`, "-F", "draft=true"], response);
  assert.deepEqual(await forge.openDraft({ ...request, baseBranch: "master", title, body }), pr);
});

test("finds an existing pull request by head on the selected GitHub host", async () => {
  const url = response.html_url.replace("github.com", "forge.example");
  const forge = replay(["--hostname", "forge.example", ...findArgs], [{ ...response, html_url: url }]);
  assert.deepEqual(await forge.findPullRequest({ ...request, repository: "git@forge.example:octocat/Hello-World.git" }),
    { ...pr, url });
  assert.equal(await replay(findArgs, []).findPullRequest(request), null);
});

test("patches only the description of the same pull request", async () => {
  const body = "@not-a-file\nUpdated description";
  const forge = replay(["--method", "PATCH", `${endpoint}/1347`, "-f", `body=${body}`], { ...response, body });
  assert.deepEqual(await forge.updateDescription({ repository: request.repository, number: 1347, body }), { ...pr, body });
});

// Payload fields from https://docs.github.com/en/graphql/reference/pulls
for (const [draft, mutation] of [[false, "markPullRequestReadyForReview"], [true, "convertPullRequestToDraft"]] as const) {
  test(`${mutation} targets the pull request node ID on its forge`, async () => {
    const query = `mutation($id: ID!) { ${mutation}(input: {pullRequestId: $id}) { pullRequest { id isDraft } } }`;
    const args = ["--hostname", "forge.example", "--method", "POST", "graphql", "-f", `query=${query}`, "-f", `id=${pr.nodeId}`];
    const request = { repository: "git@forge.example:octocat/Hello-World.git", nodeId: pr.nodeId, draft };
    const payload = (id: string, isDraft: boolean) => ({ data: { [mutation]: { pullRequest: { id, isDraft } } } });
    assert.deepEqual(await replay(args, payload(pr.nodeId, draft)).setDraft(request), { draft });
    assert.deepEqual(await replay(args, payload("another-node", draft)).setDraft(request), { error: "Unexpected GitHub pull request response" });
    assert.deepEqual(await replay(args, payload(pr.nodeId, !draft)).setDraft(request), { error: "Unexpected GitHub pull request response" });
  });
}

test("a gh failure or invalid reply is an error, not a missing pull request", async () => {
  const forge = githubForge(async () => { throw new Error("gh: HTTP 403"); });
  assert.deepEqual(await forge.findPullRequest(request), { error: "GitHub API call failed" });
  assert.deepEqual(await replay(findArgs, {}).findPullRequest(request), { error: "Unexpected GitHub pull request response" });
  assert.deepEqual(await replay(findArgs, [response, response]).findPullRequest(request),
    { error: "Multiple GitHub pull requests match the head branch" });
});
