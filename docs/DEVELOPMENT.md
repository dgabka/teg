# Teg: development playbook

Teg is a custom agent orchestration system compatible with Pi and Rex Terminal. This document defines how to build it, not its product architecture. Development is coordinated manually by the human maintainer, using separate model sessions and Git as the shared record. No orchestration or subagents are used to build Teg.

## 1. Operating model

| Role                    | Model                           | Responsibility                                        |
| ----------------------- | ------------------------------- | ----------------------------------------------------- |
| Maintainer              | Human                           | Product direction, decisions, approvals, coordination |
| Principal architect     | Claude Fable 5.2                | Requirements, architecture, trade-offs                |
| Technical lead          | Claude Opus 5.5                 | Milestones, task specifications, batch reviews        |
| Independent reviewer    | Claude Opus 5.5, high reasoning | Challenge architecture and critical decisions         |
| Researcher              | Luna, medium reasoning          | Source inspection, feasibility, technical experiments |
| Implementer             | Terra, low/medium reasoning     | Standard implementation and fixes                     |
| Lightweight implementer | Luna, low reasoning             | Simple changes, tests, documentation                  |
| Escalation engineer     | Sol, medium/high reasoning      | Difficult implementation, integration and debugging   |

Model assignments are starting points, not capability guarantees. Use the existing OpenAI allowance for routine work; reserve paid Claude inference for design, planning and reviews. Keep reasoning effort high for consequential decisions even when the expected output is short.

## 2. Workflow

| Phase                   | Owner                      | Deliverable / exit gate                                                                   |
| ----------------------- | -------------------------- | ----------------------------------------------------------------------------------------- |
| 0. Vision               | Human + Astra              | Approved product brief and representative workflows                                       |
| 1. Discovery            | Sol                        | Verified capabilities, limitations, open questions; targeted spikes for risky assumptions |
| 2. Design               | Fable                      | Approved requirements, vocabulary, architecture, testing strategy and ADRs                |
| 3. Design review        | Sol, fresh session         | Critical findings resolved; architecture baseline approved by human                       |
| 4. Roadmap              | Opus                       | Ordered, independently demonstrable milestones                                            |
| 5. Milestone planning   | Opus                       | Next milestone only: scoped tickets, dependencies and acceptance criteria                 |
| 6. Implementation       | Terra / Luna / Sol         | One logical commit per task, validation passed                                            |
| 7. Batch review         | Opus, fresh session        | Findings and corrective tickets, or approval                                              |
| 8. Remediation          | Terra / Luna / Sol         | Fixes validated; blocking findings closed                                                 |
| 9. Milestone acceptance | Human + Sol/Opus as needed | Integrated demo, tests and docs accepted; next milestone planned                          |

Repeat phases 5–9. Return to design only when evidence invalidates an architectural decision. Do not plan the entire project at ticket granularity upfront.

### Phase 0: vision

Capture why FirstMate is being replaced, useful behaviours to preserve, frustrations to eliminate, intended users, autonomy and approval boundaries, failure handling, manual intervention, non-goals and 3–5 representative user workflows. Describe desired behaviour, not implementation.

### Phase 1: discovery

Inspect current Pi and Rex source/docs: extensions, SDK, RPC, session lifecycle, cancellation, model selection, Rex panes and processes, worktrees, persistence and recovery. Inspect FirstMate, Subagentura, pi-rex and other relevant implementations for lessons, not as architectural mandates.

Separate verified facts, assumptions and unresolved questions. Link source files, versions and reproducible experiments. Use disposable spikes to settle consequential uncertainties before locking the architecture.

### Phase 2: design

Conduct an iterative workshop with Fable rather than requesting a complete specification in one shot. Define behaviour and vocabulary, explore alternatives, establish boundaries and contracts, analyse execution/state/failure modes, then consolidate approved decisions. Prefer deterministic control mechanisms where appropriate. Avoid speculative abstractions. Human approval is required for consequential choices.

### Phases 3–5: review and planning

Give Sol a fresh context to challenge the architecture: correctness, concurrency, lifecycle, recovery, isolation, security, integration feasibility, testability and unnecessary complexity. Resolve findings before proceeding. Opus then creates a roadmap and tickets for the next milestone; favour thin vertical slices over isolated infrastructure layers where practical.

### Phases 6–9: delivery loop

Implement tickets in dependency order, using fresh sessions and explicit context. Run relevant checks before committing. Review roughly 3–5 related tasks at a time; review critical interfaces before their consumers. Give Opus the last accepted Git checkpoint, diff, original tickets, relevant decisions and validation evidence. Reviewers report findings, not fixes. Cheap models implement corrective tickets. Human accepts the integrated milestone before planning the next one.

Illustrative milestone sequence (subject to discovery/design): integration proof → single worker → task lifecycle → concurrent execution and isolation → persistence/recovery → interactive controls → model routing/budgets → packaging and reliability. Prefer an early usable end-to-end slice.

## 3. Repository layout

```text
teg/
├── AGENTS.md              # Permanent agent rules
├── README.md              # Overview and usage
├── .pi/
│   ├── prompts/           # Reusable role prompts
│   └── skills/            # Optional pinned project overrides
├── docs/
│   ├── VISION.md
│   ├── GLOSSARY.md
│   ├── RESEARCH.md
│   ├── REQUIREMENTS.md
│   ├── ARCHITECTURE.md
│   ├── TESTING.md
│   ├── ROADMAP.md
│   ├── DEVELOPMENT.md     # This playbook
│   └── adr/               # Consequential decisions
├── tasks/
│   ├── BACKLOG.md         # IDs, status, dependencies, links
│   └── M01/
│       └── TASK-001.md
├── reviews/              # Architecture and batch review findings
├── src/
└── tests/
```

Create files when needed, not as empty scaffolding. Existing installed skills are sufficient; only vendor modified skills or pin versions if reproducibility requires it. Source layout and technology choices remain provisional until design approval.

Git and project documents are authoritative. Conversations are disposable. Record decisions, task status, validation evidence and commit references in the repository. Never rely on another model remembering a conversation. Use a short handoff only if material context is not already recorded.

## 4. Skills

Use the already installed Matt Pocock skills selectively. No Caveman, new skill bundle or orchestration framework is needed.

| Stage             | Skills                                                              |
| ----------------- | ------------------------------------------------------------------- |
| Preparation       | `writing-for-agents`, `handoff`                                     |
| Design            | `grill-with-docs`, `grilling`, `domain-modeling`, `codebase-design` |
| Planning          | `to-spec`, `to-tickets`                                             |
| Implementation    | `tdd`, `diagnosing-bugs` (as needed)                                |
| Review            | `code-review`                                                       |
| Later improvement | `retro`, `improve-codebase-architecture` (optional)                 |

Project overrides:

- `to-spec`: replace exhaustive user-story enumeration with concise requirements, key scenarios and testable acceptance criteria. Avoid duplicating architecture or tickets.
- `code-review`: perform review passes sequentially within a single session, never spawn subagents. Return prioritised, actionable findings only.
- Any other skill: skip delegation or external issue-tracker steps; use local Markdown tickets. Project instructions and explicit scope take precedence over skill defaults.

Load relevant skills on demand, not the entire collection for every task. Use Pi prompt templates (`.pi/prompts/`) for repeatable workflows, and invoke installed skills explicitly when needed. Verify local skill names and dependencies before wiring templates.

## 5. Concision and execution guardrails

Suggested initial `AGENTS.md` content (adapt paths and commands as the project develops):

```markdown
# Agent instructions

- Lead with the answer, decision or result. No request restatement, generic narration, repeated summaries or filler.
- Write for experienced engineers. Use the established glossary and precise terminology.
- Record decisions, constraints, contracts, invariants and evidence. Explain rationale only where it affects a decision.
- Maintain one authoritative location per fact. Reference existing docs rather than duplicating them.
- Distinguish verified facts, assumptions, approved decisions and open questions.
- Prefer the simplest solution satisfying the approved requirements. No speculative features or abstractions.
- Work only within the assigned scope. Do not silently change approved architecture or expand scope.
- Escalate specification conflicts and blockers. Never spawn subagents or delegate work.
- Add/update relevant tests and run validation. Never claim checks passed without executing them.
- Keep artifacts within their target budgets unless correctness requires more; flag significant overruns with a reason.
- Completion report: outcome, validation, deviations/blockers. Omit empty sections; target <=100 words.
```

Documentation budgets are soft targets, not correctness limits:

| Artifact                    |                 Target |
| --------------------------- | ---------------------: |
| AGENTS / Vision / Roadmap   |         500 words each |
| Research / Requirements     |       1,000 words each |
| Architecture                |            1,500 words |
| Testing strategy            |              500 words |
| Glossary                    | 1–2 sentences per term |
| ADR / individual ticket     |         250 words each |
| Review finding              |               75 words |
| Completion report / handoff |        100 / 200 words |

No executive summaries, generic technology explanations, duplicate conclusions or exhaustive user stories. A glossary, diagrams, tables and concrete examples are useful when they replace prose. Record rationale and trade-offs for consequential decisions, not every implementation choice. Do not compress away important failure modes or acceptance criteria.

Prompt rules cannot guarantee compliance. Use actual checks where possible: type checking, lint, tests, dependency rules and diff inspection. Add lightweight documentation/format validation only if recurring violations justify it. Short output is not the same as low reasoning cost.

## 6. Reusable prompt examples

Save useful prompts under `.pi/prompts/` and adapt the argument syntax to the local Pi version. Each role starts from current committed context, loads only relevant documents and skills, and obeys the global rules.

### `/vision` — Sol + human

> Help me formulate Teg's product vision. Ask focused questions about goals, FirstMate frustrations, desired workflows, autonomy and non-goals. Do not design the implementation. Record only agreed answers in `docs/VISION.md` (500 words target). Keep unresolved questions explicit.

### `/research` — Sol

> Read the vision. Investigate current Pi/Rex APIs and relevant implementations. Verify capabilities against source or reproducible experiments; identify unknowns, constraints and design implications. Record concise evidence and references in `docs/RESEARCH.md`. Propose a small spike for each consequential unknown. Do not select the architecture.

### `/architect` — Fable

> Act as principal architect. Read the vision and research. Use `grill-with-docs`, `domain-modeling` and `codebase-design` as appropriate. Challenge assumptions and discuss one meaningful decision at a time; offer alternatives with concrete trade-offs. Do not implement or make consequential decisions without my approval. Maintain concise requirements, glossary, architecture, testing strategy and ADRs. Record unresolved questions separately.

### `/design-review` — Sol, fresh session

> Independently challenge the proposed architecture against the requirements and verified capabilities. Prioritise correctness, concurrency, lifecycle, recovery, security, integration risks and unnecessary complexity. Report actionable findings with evidence and suggested alternatives. Do not rewrite the design. Omit generic advice and praise.

### `/roadmap` — Opus

> Read the approved design and review outcomes. Define ordered, demonstrable milestones with objectives, dependencies and exit criteria. Keep the roadmap to 500 words. Do not generate individual tickets beyond the next milestone.

### `/plan <milestone>` — Opus

> Plan the specified milestone using `to-spec` and `to-tickets` as relevant. Inspect the current code and approved design. Create small, independently verifiable tickets with explicit dependencies, scope and acceptance criteria. Prefer vertical slices. Update the backlog. Do not implement, delegate or make unapproved architectural decisions. Target 250 words per ticket.

### `/implement <ticket>` — Terra / Luna / Sol

> Implement the specified ticket only. Read AGENTS.md and referenced docs. Use `tdd` where useful. Add or update tests, run relevant validation and produce one logical commit after review of the diff. Stop on specification or architecture conflicts; do not broaden scope. Report outcome, validation and deviations/blockers in 100 words or fewer.

### `/review <base-ref>` — Opus, fresh session

> Review changes since the supplied Git checkpoint against the relevant tickets and approved design. Use `code-review` with sequential passes, no subagents. Check correctness, regressions, integration, architecture and test coverage. Report actionable findings only, ranked by severity, with file/line evidence, impact and correction criteria. Create or propose corrective tickets; do not fix them. Explicitly approve or block the batch.

### `/accept <milestone>` — Human + reviewer

> Check the milestone exit criteria, integrated behaviour, validation evidence, unresolved findings and documentation. Identify only remaining blockers or deviations. Recommend accept or reject. Human makes the final decision and records the accepted Git checkpoint.

## 7. Ticket and review formats

```markdown
# TASK-001: <actionable title>

Status: ready
Dependencies: <ticket IDs or none>

## Objective

<observable result>

## Context

<relevant docs, contracts, existing files>

## Scope

<work included; explicit exclusions where needed>

## Acceptance criteria

- <verifiable behaviour>
- <failure/edge case where relevant>

## Validation

<commands or test scenarios>
```

Ticket status: `ready` → `in-progress` → `implemented` → `accepted`; use `blocked` when necessary. Only accept after the applicable review gate. Record commit and review references in the backlog. Do not force tiny tickets when their implementation cannot be meaningfully validated in isolation.

Review finding: **severity · location · violated requirement/invariant · impact · correction/acceptance criterion**. Include reproducible evidence where possible. No speculative findings or stylistic preferences presented as defects.

| Severity   | Action                                                  |
| ---------- | ------------------------------------------------------- |
| Critical   | Stop; fix before proceeding                             |
| Major      | Fix before dependent work or milestone acceptance       |
| Minor      | Fix during milestone or explicitly defer with rationale |
| Suggestion | Optional backlog item                                   |

## 8. Manual session discipline and budget

Use fresh Pi sessions in Rex for distinct roles and reviews. No subagents, parallel delegation or unfinished Teg dogfooding. Read the current Git state before starting, keep one active implementation task at a time initially, and commit approved documentation changes as well as code. Escalate from Luna/Terra to Sol if debugging stalls or scope becomes ambiguous; escalate to Opus/Fable only for genuine planning/design conflicts.

If the selected subscription includes both Fable and Opus and provides $70 of model credits, an illustrative allocation is $20 Fable, $40 Opus, $10 reserve. Reallocate based on actual usage and milestone needs. Verify plan entitlements and checkout price before purchase; the regular Copilot Pro and Pro+ tiers are not interchangeable. Keep paid overages disabled if the 200 PLN monthly cap is strict.

## 9. Start here

1. Initialise Teg's Git repository and add this playbook as `DEVELOPMENT.md`.
2. Prepare `AGENTS.md` and the local skill overrides; do not install more skills.
3. Run `/vision` and `/research` with Sol; resolve key feasibility questions.
4. Begin the Fable design workshop, then independent review and human approval.
5. Have Opus create the roadmap and first milestone tickets. Start the delivery loop.
