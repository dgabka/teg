---
description: Implement a scoped change
argument-hint: "<ORCH-ID or scoped request>"
---
Implement only the specified work: $ARGUMENTS

Follow `AGENTS.md` and “Implement and validate” in `docs/DEVELOPMENT.md` in order. Start only on clean `main`. Do not create or switch branches, push or open a PR.

For the specified ORCH issue, verify scope and dependencies. Use the exact YouTrack command syntax in steps 3 and 8 (no braces around state names). Before editing, read `PI_PROVIDER`, `PI_MODEL` and `PI_REASONING_LEVEL` from the implementing session. Claim the issue and verify all four fields as described in step 3. Skip YouTrack for unticketed work.

Use `tdd` where useful. Validate the change, account for every changed file and use `teg-commit` for one logical commit unless directed otherwise. Move the issue to `In Review` only after the completion checks pass. Stop and report conflicts, unexpected changes or failed transitions.

Report outcome, verified requirement IDs, validation, final Git and issue state, and blockers in 100 words or fewer.
