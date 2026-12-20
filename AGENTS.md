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

## Completion reports

Report only:

- Outcome
- Validation results
- Deviations, blockers or unresolved issues

Omit empty sections. Target 100 words or fewer unless additional detail is necessary.
