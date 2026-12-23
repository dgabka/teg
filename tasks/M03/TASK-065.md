# TASK-065: Chief composes an Operation definition when none fits

Status: ready
Dependencies: TASK-057, TASK-064

## Objective

Chief starts an Operation with a definition it composed itself, which the kernel checks and enforces like one from the configuration.

## Context

Implements: GOV-2 for composed definitions. GLOSSARY "Operation definition". ADR 0006: with no Standing policy written, nothing constrains how Chief organises work, and policies arrive in M4. GOV-5: only a definition that the user wrote can let a Supervisor waive the forge Gate.

Modules: `protocol`, `kernel`, `extension`, `cli`.

## Scope

- Chief's tool from TASK-051 takes either the name of a configured definition or a composed one, with the fields of a configured one except the name, a command Gate's time limit included. Chief writes a verdict Gate's instructions as text.
- The checks of TASK-050 apply. A rejection names the field at fault, so that Chief can correct it.
- The Operation stores the composed definition as its copy, marked as composed. It is not added to the configuration.
- A composed definition cannot carry the grant to waive the forge Gate.
- `teg status` shows that the definition was composed, with its staffing, Gates and Limit.

## Acceptance criteria

- Kernel logic: a composed definition with an unknown Role, a verdict Role outside the staffing, no review-cycle Limit, or a forge Gate grant is rejected, with nothing recorded.
- Giving both a name and a composed definition is rejected.
- After a kernel restart the Operation still has its composed definition.
- Agent integration: the scripted Chief composes a definition with one verdict Gate, and the Director's first message holds it.
- Protocol fixtures pass on Node and on Bun.

## Validation

Kernel-logic and protocol tests; Agent integration test on Linux.
