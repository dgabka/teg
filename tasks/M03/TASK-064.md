# TASK-064: A Director waives the forge Gate where the user's definition allows it

Status: ready
Dependencies: TASK-063

## Objective

An Operation definition that the user wrote can let the Director waive a failed forge Gate. Each such waiver is recorded with its reason.

## Context

Implements: GOV-5 for Operation definitions, and the exception in GOV-6. The same grant in a Standing policy, for Directors and for Chief, is M4. TASK-034 records the user's waiver.

Modules: `kernel` configuration, `protocol`, `record`, `kernel`, `extension`, `cli`.

## Scope

- A definition in the configuration file can carry the grant. It is off by default and is copied into the Operation with the rest of the definition.
- A Director tool waives the forge Gate of one delivery of its own Operation, naming the delivered commit and a reason.
- It is accepted under the same conditions as the user's waiver, and has the same effect: the Gate holds, and the drafts are marked ready once the others hold too.
- The waiver records the Director as its author, the reason and the time. `teg status` shows them, and the notice to Chief that the Goal is ready names them.

## Acceptance criteria

- Kernel logic: without the grant the waiver is refused and nothing changes. With it, the waiver holds for that commit only.
- Adding the grant to the configuration after the Operation started has no effect on it.
- An empty reason, another commit, and a Gate that has not failed are each refused.
- The grant covers no command or verdict Gate and no Limit.
- A Specialist, Chief and another Operation's Director are refused.
- Protocol fixtures pass on Node and on Bun.

## Validation

Configuration, kernel-logic, protocol and command tests.
