# Develop Teg locally

## Set up

From the repository root, enter the Nix dev shell and install the locked dependencies:

```sh
nix develop
npm ci
```

Teg runs TypeScript directly on Node 24, with no build step. Use Linux for the full integration, sandbox conformance and scenario coverage; those tests skip on other hosts.

## Implement and validate

1. **Check the checkout.** Record `git rev-parse HEAD` and `git status --short --branch --untracked-files=all` before edits or tracker writes. Work directly on `main`, without a ticket branch, push or PR. If off `main` or any staged, unstaged or untracked files exist, stop and report the branch and paths. Do not switch branches, stash or discard changes.
2. **Confirm scope.** Read the relevant [requirements](REQUIREMENTS.md), [architecture](ARCHITECTURE.md) and [ADRs](adr/). Before writing or moving code, read [CODEBASE.md](CODEBASE.md) for module boundaries and the command-and-effect pattern. For a ticket, check its dependencies, acceptance criteria and requirement mappings.
3. **Claim the ticket.** For `/implement ORCH-<number>`, verify the authenticated YouTrack account is `Pi_Agent`. If another assignee owns the issue or its state is neither `Open` nor `In Progress`, stop and ask. Skip tracker steps for unticketed work.

   Read `PI_PROVIDER`, `PI_MODEL` and `PI_REASONING_LEVEL` from the session doing the implementation, not a planner or reviewer. Use the model ID without the provider prefix. **Add** the model to the existing set; **replace** the reasoning effort with the latest implementation level. If a value is missing or unsupported, leave that field unchanged and report the gap rather than guessing.

   For an unassigned Open issue with both metadata fields to update:

   ```sh
   youtrack issue command "$issue" "Assignee Pi_Agent State In Progress add Implementation model $PI_MODEL Reasoning effort $PI_REASONING_LEVEL"
   ```

   Omit unchanged or unavailable clauses. Quote the whole command without braces around state names. Preview the resulting query with `youtrack issue command suggest` and check each parsed command for errors. If no changes are needed, skip the write. Before editing, read back and verify Assignee (`Pi_Agent`), State (`In Progress`), the complete model set and reasoning effort against the expected values.
4. Implement the smallest verifiable slice within scope and add or update tests as needed. Use a disposable spike to resolve consequential unknowns; escalate conflicts with an approved contract to the maintainer.
5. Start with the narrowest relevant test, for example `node --test src/adapters/forge-github/ci.test.ts`. Run `npm run typecheck`, `npm run lint` and `npm test` for code changes. Run `npm run test:protocol:bun` when changing the protocol. See [TESTING.md](TESTING.md) for test layers and manual checks.
6. **Reconcile the checkout.** Before staging, confirm `main` still points to the recorded commit. Repeat the status check, review both staged and unstaged diffs and inspect new files. Account for all changes, including test and tool output. If any change is unexplained, stop and report it rather than assuming it predates the run. Preserve it for review.
7. **Finish the implementation.** Once acceptance criteria and required checks pass, use [teg-commit](../.agents/skills/teg-commit/SKILL.md) for one logical commit unless directed otherwise. Verify the commit against the starting revision and repeat the status check. Report any remaining changes, skipped checks or failures.
8. **Hand off for review.** Only after a verified commit and clean `main`, recheck that the issue is still assigned to `Pi_Agent` and `In Progress`. Run `youtrack issue command "$issue" 'State In Review'` and verify the new state. If work is blocked, validation fails, the commit is deferred or a tracker update fails, report the actual state and blocker instead of advancing the issue.

## Review and acceptance

The maintainer coordinates implementation and review in separate sessions, without delegation. Give an independent reviewer the Git base and diff, scope, relevant contracts and validation results. Review critical interfaces before their consumers. Report findings with severity, location, violated contract, impact and correction criteria. Stop on critical findings and resolve major findings before dependent work or milestone acceptance. Fix minor findings before acceptance or explicitly defer them with rationale.

The maintainer accepts a milestone after reviewing the integrated demo, tests and docs, including the applicable manual checks in [TESTING.md](TESTING.md).

## Project records

Teg (`ORCH`) issues in YouTrack are authoritative for work, status, dependencies, releases and delivery evidence, including validation results and commit references. The private Teg knowledge base holds the product vision, research, planning, reviews and the Project management guide. Keep engineering contracts with the code and link to them from project records rather than duplicating them. Do not keep a Markdown mirror of the tracker or knowledge base. Local implementation and validation do not require YouTrack access unless the scope depends on an issue.

The **Requirements** multi-select field on Tasks, Subtasks and Bugs links to IDs in [REQUIREMENTS.md](REQUIREMENTS.md). Select the requirements the issue implements, corrects or tests, including partial coverage. Describe partial scope in the acceptance criteria. Leave out deferred work and incidental mentions. A mapping records scope, not proof that the requirement passes. Find related work with `project: ORCH Requirements: DLV-10`.

Keep IDs stable. When adding a requirement, register its ID in the enum before assigning it. Archive retired values rather than reusing IDs. Keep the contract text in Git.

For ticketed changes to Teg itself, use a [commit footer](../.agents/skills/teg-commit/SKILL.md) to link each commit. These conventions do not apply to work Teg delivers in other repositories.
