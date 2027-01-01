import assert from "node:assert/strict";
import { test } from "node:test";
import { githubForge } from "./index.ts";

const slug = "octocat/Hello-World";
const repository = `https://github.com/${slug}`;

test("reads an issue and authors across comment pages", async () => {
  // Selected fields recorded from octocat/Hello-World issue #42 and its comments.
  const replies = new Map<string, unknown>([
    [`repos/${slug}/issues/42`, {
      number: 42, title: "Found a bug", state: "open", body: "I'm having a problem with this.\n",
      user: { login: "swathi-dhoddusamy1" },
    }],
    [`repos/${slug}/issues/42/comments`, [
      [{ body: "body", user: { login: "krukow" } }],
      [{ body: "body", user: { login: "lilithebowman" } }],
    ]],
  ]);
  const forge = githubForge(async args => {
    assert.deepEqual(args.slice(0, 3), ["api", "--method", "GET"]);
    const path = args[3];
    assert.ok(replies.has(path));
    if (path.endsWith("/comments")) assert.deepEqual(args.slice(4, 6), ["--paginate", "--slurp"]);
    return JSON.stringify(replies.get(path));
  });
  assert.deepEqual(await forge.readDiscussion({ repository, number: 42 }), { discussion: {
    kind: "issue", number: 42, title: "Found a bug", state: "open", body: "I'm having a problem with this.\n",
    author: "swathi-dhoddusamy1", comments: [{ author: "krukow", body: "body" }, { author: "lilithebowman", body: "body" }],
  } });
});

test("reads a pull request, reviews, and file and line comments", async () => {
  // Selected fields recorded from octocat/Hello-World pull request #8.
  const replies: Record<string, unknown> = {
    "issues/8": { number: 8, title: "chck", state: "closed", body: "wssaws\n", user: { login: "rohitsingh" },
      pull_request: { merged_at: null } },
    "issues/8/comments": [[{ body: "Project Hello World\n", user: { login: "haridarshan" } }]],
    "pulls/8/reviews": [[{ body: "Spinnaker says LGTM", user: { login: "hanumeshc" }, state: "APPROVED" }]],
    "pulls/8/comments": [[{ body: "ffff gfgff\n", user: { login: "rohitsingh" }, path: "README", line: 1 }]],
  };
  const forge = githubForge(async args => {
    const path = args[3].slice(`repos/${slug}/`.length);
    assert.ok(path in replies);
    assert.equal(args[2], "GET");
    if (path !== "issues/8") assert.deepEqual(args.slice(4, 6), ["--paginate", "--slurp"]);
    return JSON.stringify(replies[path]);
  });
  assert.deepEqual(await forge.readDiscussion({ repository, number: 8 }), { discussion: {
    kind: "pull-request", number: 8, title: "chck", state: "closed", body: "wssaws\n", author: "rohitsingh",
    comments: [{ author: "haridarshan", body: "Project Hello World\n" }],
    reviews: [{ author: "hanumeshc", body: "Spinnaker says LGTM", state: "APPROVED" }],
    reviewComments: [{ author: "rohitsingh", body: "ffff gfgff\n", path: "README", line: 1 }],
  } });
});

test("returns a safe error for a missing number and rejects malformed comment pages", async () => {
  const missing = githubForge(async () => { throw new Error("gh: Not Found (HTTP 404)"); });
  assert.deepEqual(await missing.readDiscussion({ repository, number: 999999 }), { error: "GitHub API call failed" });
  const malformed = githubForge(async args => args[3].endsWith("/comments") ? '[[{"body":17}]]' :
    '{"number":42,"title":"Found a bug","body":null,"user":null,"state":"open"}');
  assert.deepEqual(await malformed.readDiscussion({ repository, number: 42 }), { error: "Unexpected GitHub discussion response" });
});
