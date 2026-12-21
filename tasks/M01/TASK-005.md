# TASK-005: A failing startup probe prevents every launch

Status: implemented
Dependencies: TASK-002, TASK-004

## Objective

At start the kernel runs the probe in a sandbox built as an Agent's is, and launches no Agent unless it passes.

## Context

Implements: ISO-8. ADRs 0003, 0007.

Modules: `kernel`, `daemon`, `adapters/sandbox`, `probe`, `testkit`.

ARCHITECTURE "Isolation". TESTING "Sandbox conformance": the kernel runs the same probe at start. The probe comes from TASK-004.

## Scope

- At start, before any launch, build a sandbox through `adapters/sandbox` from the Confinement a launch would get, and run the probe in it.
- Record the result: passed, or the failing checks, with the runtime version.
- Refuse every launch unless the probe passed.
- Pin the sandbox runtime to one exact version in the package manifest and the lockfile.

Excluded: capability probes for Roles, such as a browser (PLAT-6, M7).

## Acceptance criteria

- Kernel logic: with a fake Sandbox that reports a failed probe, the launch command is rejected with a reason and requests no create-block effect, and the failing checks are in the Record.
- Kernel logic: a probe that cannot start, crashes or times out counts as failed.
- Kernel logic: after a passing probe, launches proceed.
- Conformance: the real probe, run against a Confinement that the test weakens so that the user's checkout is writable, fails and names that check.
- A test fails when the loaded runtime's version differs from the pinned one.

## Validation

Kernel-logic tests with the fake Sandbox; Sandbox conformance test with the weakened Confinement.
