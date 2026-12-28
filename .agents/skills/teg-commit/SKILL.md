---
name: teg-commit
description: Create a Conventional Commit in Teg when a commit is authorized, including YouTrack references for ORCH work. Use instead of the global commit skill in this repository.
---

# Commit in Teg

1. Run `git status --short`. If changes are staged, inspect `git diff --cached` and commit only the staged changes. Otherwise inspect `git diff` and relevant untracked files, stage only the intended change and review `git diff --cached`. Ask if scope is unclear. Never stage private migration plans or credentials.
2. Follow [Conventional Commits 1.0.0](https://www.conventionalcommits.org/en/v1.0.0/). Use `feat` for features, `fix` for bug fixes, or a descriptive type such as `docs`, `test` or `refactor`. Use a short imperative summary without a final period. Scope is optional. Mark breaking changes with `!` before the colon or a `BREAKING CHANGE: <description>` footer.
3. Add a body only when it explains a non-obvious reason or constraint. For ticketed work, add one `Refs: ORCH-<number>` footer per confirmed issue, separated from the subject or body by a blank line. Keep IDs out of the subject. Omit references for unticketed work. Never include private ticket text, private URLs or workflow commands.
4. Run `git diff --cached --check`, then `git commit` with the reviewed message. Report the hash and subject.

Example with no body:

```text
fix(kernel): fail attempts that end without a report

Refs: ORCH-70
```
