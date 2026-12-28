# Develop Teg locally

## Set up

From the repository root, enter the Nix dev shell and install the locked dependencies:

```sh
nix develop
npm ci
```

Teg runs TypeScript directly on Node 24, with no build step. Use Linux for the full integration, sandbox conformance and scenario coverage; those tests skip on other hosts.

## Implement and validate

1. Inspect `git status --short` and preserve unrelated changes. Read the relevant [requirements](REQUIREMENTS.md), [architecture](ARCHITECTURE.md) and [ADRs](adr/). Before writing or moving code, read [CODEBASE.md](CODEBASE.md) for module boundaries and the command-and-effect pattern.
2. Implement the smallest verifiable slice within scope and add or update tests as needed. Use a disposable spike to resolve consequential unknowns; escalate conflicts with an approved contract to the maintainer.
3. Start with the narrowest relevant test, for example `node --test src/adapters/forge-github/ci.test.ts`. Run `npm run typecheck`, `npm run lint` and `npm test` for code changes. Run `npm run test:protocol:bun` when changing the protocol. See [TESTING.md](TESTING.md) for test layers and manual checks.
4. Review the diff for scope and regressions. Report the checks actually run and any skips, failures or remaining risks.

## Review and acceptance

The maintainer coordinates implementation and review in separate sessions, without delegation. Give an independent reviewer the Git base and diff, scope, relevant contracts and validation results. Review critical interfaces before their consumers. Report findings with severity, location, violated contract, impact and correction criteria. Stop on critical findings and resolve major findings before dependent work or milestone acceptance. Fix minor findings before acceptance or explicitly defer them with rationale.

The maintainer accepts a milestone after reviewing the integrated demo, tests and docs, including the applicable manual checks in [TESTING.md](TESTING.md).

## Project records

Teg (`ORCH`) issues in YouTrack are authoritative for work, status, dependencies, releases and delivery evidence, including validation results and commit references. The private Teg knowledge base holds the product vision, research, planning, reviews and the Project management guide. Keep engineering contracts with the code and link to them from project records rather than duplicating them. Do not keep a Markdown mirror of the tracker or knowledge base. Local implementation and validation do not require YouTrack access unless the scope depends on an issue.

The **Requirements** multi-select field on Tasks, Subtasks and Bugs links to IDs in [REQUIREMENTS.md](REQUIREMENTS.md). Select the requirements the issue implements, corrects or tests, including partial coverage. Describe partial scope in the acceptance criteria. Leave out deferred work and incidental mentions. A mapping records scope, not proof that the requirement passes. Find related work with `project: ORCH Requirements: DLV-10`.

Keep IDs stable. When adding a requirement, register its ID in the enum before assigning it. Archive retired values rather than reusing IDs. Keep the contract text in Git.

For ticketed changes to Teg itself, include the ID in the branch name (e.g. `fix/ORCH-70-missing-report`) and PR title. Use a [commit footer](../.agents/skills/teg-commit/SKILL.md) to link each commit. These conventions do not apply to work Teg delivers in other repositories.
