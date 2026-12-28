# Agent instructions

## Communication

- Be concise, direct and technically precise.
- Lead with the answer, decision or result.
- Do not restate the request, announce obvious actions or repeat conclusions.
- Explain rationale only when it affects a decision.
- Use established terminology from `docs/GLOSSARY.md`.
- Prefer concrete examples over abstract explanations.
- Do not sacrifice correctness or important caveats for brevity.
- Finish when the requested work is complete.

## Documentation

- Write for experienced software engineers and other agents.
- Record decisions, constraints, contracts and invariants rather than narrative.
- Maintain one authoritative location for each piece of information.
- Reference existing documentation instead of duplicating it.
- Do not document speculative features or hypothetical future requirements.
- Update existing documents rather than creating redundant ones.
- Distinguish facts, assumptions, decisions and open questions.

## Execution

- Before writing or moving code, read `docs/CODEBASE.md`: the module map, the dependency rules and the command-and-effect pattern.
- Work within the approved scope.
- Prefer the simplest solution satisfying the requirements.
- Do not introduce speculative abstractions.
- Escalate architectural conflicts rather than resolving them silently.
- Do not claim successful validation without executing the relevant checks.

## YouTrack

- When an `ORCH-<number>` issue defines or informs the work, read it and any relevant linked issues using the [project-local youtrack-cli skill](.agents/skills/youtrack-cli/SKILL.md) or YouTrack MCP. If access is unavailable, ask for the relevant context before proceeding with issue-scoped work. No lookup is needed for non-tracker work.
- Before implementation, read the applicable rows in `docs/REQUIREMENTS.md`. Check the issue’s Requirements field against its scope, including exclusions. Flag missing mappings; stop on conflicting contracts. Update requirements and tests together for approved contract changes. Report the IDs verified and any gaps.
- For authorized commits, use [teg-commit](.agents/skills/teg-commit/SKILL.md) instead of the global commit skill. Use the ORCH ID in new ticket branches and PR titles as described in [Project records](docs/DEVELOPMENT.md#project-records).
- Require explicit authorization for YouTrack writes, including comments, links and status changes. An implementation request alone authorizes no tracker writes. See [DEVELOPMENT.md](docs/DEVELOPMENT.md#project-records) for where project records belong.

## Completion reports

Report only:

- Outcome
- Validation results
- Deviations, blockers or unresolved issues

Omit empty sections. Target 100 words or fewer unless additional detail is necessary.
