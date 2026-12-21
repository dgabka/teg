# TASK-001: The Teg extension talks to the kernel over an inherited descriptor

Status: implemented
Assignee: escalation engineer
Dependencies: none

## Objective

A launcher in a hidden block of a private Rex server fetches its launch specification from the kernel and starts Pi with the Teg extension, not yet sandboxed. The extension and the kernel exchange a hello over one inherited descriptor that the launcher relays.

## Context

Implements: the kernel–extension channel of ARCHITECTURE "Identity", which ISO-9 relies on, and the versioned protocol of ADR 0001. ADRs 0002, 0008, 0021.

Modules: creates every module in CODEBASE "Programs and modules"; implements `protocol`, `paths`, `daemon`, `launcher`, `extension`, `testkit` and the Rex calls in `adapters/host-rex` that the harness needs.

Tested facts:

- Under Pi's Bun runtime the extension must read and write the descriptor with `fs`. Wrapping it in `net.Socket` wrote nothing (RESEARCH "Authority and isolation").
- A private Rex server needs its own `--listen` socket, `--state-dir` and `XDG_RUNTIME_DIR`, and `--restore=false` stops it loading or saving sessions (RESEARCH "Live intervention in Rex").
- Rex comes from the flake input `https://pkgs.superlogical.com/rex/nix/stable.tar.gz`, and Pi from `github:earendil-works/pi/v1.10.0`.

No code exists.

## Scope

- Project setup: one TypeScript package on Node 24 with no build step, type checking, lint, and a Nix flake dev shell with Node 24, Bun, Git, and Pi and Rex from the inputs above, pinned by the flake lock.
- Module layout: every module in CODEBASE "Programs and modules", each with its `index.ts`, and `tests/architecture.test.ts`, which fails on any import that CODEBASE "Dependency rules" does not allow.
- Conventions from CODEBASE "Conventions": Node's built-in test runner, with tests beside each module and in `tests/integration/`, `tests/conformance/` and `tests/scenarios/`; one JSON object per line, with TypeBox schemas defined once in `protocol` and validated by every receiver; rejection reasons in `protocol`; an exception logged and ending the process; protocol fixtures as data files; every path from `paths`, with a temporary root in tests; TypeBox as the only runtime dependency so far. The Clock, ID and migration conventions start in TASK-002, with the Record and the first commands.
- `protocol`: versioned messages shared by `daemon`, `launcher` and `extension`, running on Node and Bun.
- `daemon`: a launcher socket that accepts a launcher stating an Agent ID and launch number, returns a given launch specification, and talks to the extension through the launcher's relay.
- `launcher`: starts Pi with a private `--agent-dir`, `--session-id` and only the Teg extension, hands it one inherited descriptor and relays it.
- `extension`: sends a hello with protocol version, Agent ID and launch number, and receives the reply.
- `adapters/host-rex`: the calls this ticket needs on a given Rex server, creating a session and a hidden block, as plain functions. The Host port and its fake arrive in TASK-002.
- `testkit`: the private Rex harness, a temporary home and Pi profile. The harness starts and stops the private Rex server itself and uses `adapters/host-rex` for sessions and blocks.

Excluded: the sandbox (TASK-015), the Record and launching from the kernel (TASK-002), reconnecting after a kernel restart (M6).

## Acceptance criteria

- In a hidden block of a private Rex server, the extension's hello reaches the kernel with the Agent ID and launch number the launcher stated, and the kernel's reply reaches the extension.
- Protocol fixtures pass on Node and on Bun.
- The harness refuses to run if it would use the user's Rex server, home or Pi profile.
- `tests/architecture.test.ts` passes, and fails when an import that the dependency rules forbid, or one that bypasses a module's `index.ts`, is added.

## Validation

Inside `nix develop`: type check, lint, `tests/architecture.test.ts`, protocol tests and the Agent integration test.
