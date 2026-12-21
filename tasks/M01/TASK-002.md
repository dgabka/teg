# TASK-002: The kernel launches an Agent from the Record into a hidden Rex block

Status: implemented
Dependencies: TASK-015

## Objective

The kernel records an Agent with its launch specification and launch number, creates a hidden Rex block whose program is the launcher, and accepts only the Agent's newest launch.

## Context

Implements: the launch-number contract that ROADMAP M1 requires from M1 on. ADRs 0001, 0002, 0008.

Modules: `protocol`, `record`, `kernel`, `adapters/host-rex`, `daemon`, `testkit`.

ARCHITECTURE "Identity", "Record" and "Agents". The kernel takes the Rex session for Agents' blocks as a parameter. Tests pass a session in the private Rex server, and TASK-014 sets it to `teg`.

## Scope

- `record`: one SQLite database through `node:sqlite`, written only by the kernel, with its schema in the first numbered migration. Agents with Role, state, Conversation ID, launch number and launch specification. Each command writes its state change, its event and any effects it requests in one transaction.
- `kernel`: the Host and Clock ports in `ports.ts`. Time comes from the Clock port and IDs from a generator passed in at start. `adapters/host-rex` implements the Host port; `testkit` has fakes of both ports.
- Launch: the launch command computes the launch specification at first launch and stores it; later launches reuse it. It records the new launch number and requests a create-block effect. The effect runner in `daemon` creates the block through the Host port and reports the result as a command, which records the block. At start the runner runs every unfinished effect again.
- The launcher socket refuses a launcher that states anything but the newest launch number, and that launcher exits without starting Pi.
- Agent state: starting, then idle once the extension's hello arrives.

Excluded: relaunching after a lost process (M6), stopping Agents and closing blocks (M3).

## Acceptance criteria

- Kernel logic: the launch command records an incremented launch number and requests a create-block effect in one transaction, and the block counts as created only once the result command records it.
- Kernel logic: a later launch reuses the stored launch specification unchanged, even after the Role's definition has changed.
- Kernel logic: a launcher stating an older launch number is refused.
- Kernel logic: a rejected or failed command leaves no state change, event or requested effect.
- Agent integration: the kernel launches an Agent into the private Rex server, its block belongs to no window, and the Agent reaches idle.
- Agent integration: a launcher started with a stale launch number exits, and no Pi process or Conversation file appears.

## Validation

Kernel-logic tests that give commands and read the Record and the requested effects; Agent integration test against the private Rex server.
