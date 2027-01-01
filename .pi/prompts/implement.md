---
description: Implement a scoped change
argument-hint: "<ORCH-ID or scoped request>"
---
Implement only the specified work: $ARGUMENTS

Follow `AGENTS.md` and “Implement and validate” in `docs/DEVELOPMENT.md` in order. Start only on clean `main`. Do not create or switch branches, push or open a PR.

For an ORCH issue, verify scope and dependencies. Claim or resume the issue and verify all four fields against this session as described in step 3. Use the exact YouTrack syntax in steps 3 and 8 (no braces around state names). Skip YouTrack for unticketed work.

Once preflight passes, go straight to the first code or test edit. Pick one unmet acceptance criterion, implement the smallest change that satisfies it and run the narrowest relevant check. Use `tdd` where useful. Repeat until every criterion is covered. Fix in-scope failures and rerun the affected checks.

Run the required validation, account for every changed file and use `teg-commit` for one logical commit unless directed otherwise. Verify the commit and clean `main` before moving the issue to `In Review` and verifying the transition.

Before replying, ask: what is the next unfinished step? If you can safely take it within scope, do it now. Stop early only for a required workflow stop or a concrete blocker. Identify the exact conflict or failure and what would unblock it. Unfinished work alone is not a blocker.

Report the outcome, verified requirement IDs, validation, final Git and issue state, and any blocker in 100 words or fewer.
