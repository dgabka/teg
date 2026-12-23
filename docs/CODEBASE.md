# Teg codebase

Where code goes, what may depend on what, and the one pattern every change to the kernel follows. The parts themselves are described in [ARCHITECTURE.md](ARCHITECTURE.md).

## Programs and modules

Teg is one TypeScript package with no build step. Node 24 runs `.ts` files directly, and Pi loads the extension as TypeScript.

| Module | What it is | Runs in |
| --- | --- | --- |
| `src/protocol/` | Every message between programs, with its schema, and the reasons a command can be rejected. No I/O. | All programs, on Node and Bun |
| `src/record/` | The Record: schema, migrations and typed queries. The only module that imports `node:sqlite`. | Kernel |
| `src/kernel/` | Every decision Teg makes, as commands and effects. No I/O of its own. | Kernel |
| `src/adapters/host-rex/` | The Host port on Rex. The only module that calls a Rex server's API. | Kernel |
| `src/adapters/sandbox/` | The Sandbox port on the sandbox runtime. The only module that imports it. | Kernel, launcher |
| `src/adapters/git/` | The Git port: Teg's checkouts, Workspaces and kernel repositories. The only module that runs `git`. | Kernel |
| `src/adapters/forge-github/` | The Forge port on GitHub. The only module that runs `gh`. | Kernel |
| `src/adapters/model-login/` | The ModelLogin port, through `pi auth print-bearer-token`. | Kernel |
| `src/daemon/` | The kernel process: sockets, timers, the effect runner and the wiring of adapters. | Kernel |
| `src/launcher/` | The launcher program. | Rex block |
| `src/extension/` | The Pi extension. The only module that imports Pi's API. | Pi, inside the sandbox |
| `src/cli/` | The `teg` command. | The user's shell |
| `src/probe/` | The sandbox probe program. Imports nothing from Teg. | Inside the sandbox |
| `src/testkit/` | Fake ports, the private Rex harness, the scripted model endpoint, temporary repositories. The harness starts and stops a private Rex server itself and uses `adapters/host-rex` for everything on it. | Tests only |
| `src/paths.ts` | The only place that computes configuration, state and runtime paths. | Kernel, launcher, `teg` |

## Dependency rules

A module imports another only through its `index.ts`. The table is the whole rule, and `tests/architecture.test.ts` fails on any import outside it.

| Module | May import |
| --- | --- |
| `protocol` | nothing |
| `record` | `protocol` |
| `kernel` | `protocol`, `record` |
| `adapters/*` | `protocol`, the port types from `kernel` |
| `daemon` | `protocol`, `record`, `kernel`, `adapters/*`, `paths` |
| `launcher` | `protocol`, `adapters/sandbox`, `paths` |
| `extension` | `protocol` |
| `cli` | `protocol`, `paths` |
| `probe`, `paths` | nothing |
| `testkit` | anything |

Only tests import `testkit`. The kernel and the adapters receive paths as data from `daemon`.

Two consequences matter most. The kernel can be tested with no Rex, sandbox, Git remote or model. The extension stays thin: it transports, journals and enforces what the kernel told it, and decides nothing.

## Commands and effects

Every change to the Record is a **command**. Every action outside the kernel is an **effect**, except a read that an Agent's command needs before it can be answered. There are three: identifying a repository that Chief names, checking whether a branch exists at the remote before an Operation is delivered, and reading an issue or pull request. The daemon performs the read outside the effect queue and passes the result to the command. Anything that changes the outside world remains an effect.

The daemon calls `Git.identify()` before the command and passes the resolved repository and source to the kernel. The command checks branch uniqueness and creates the Goal and Task in one transaction. Checkout preparation uses the recorded identity.

A command is a synchronous function. It validates its input against the caller and the current state, then either rejects with a reason from `protocol`, or writes the state change, its event and any effects it requests in one transaction.

```ts
// src/kernel/commands/report-outcome.ts
export function reportOutcome(tx: Tx, caller: Caller, input: ReportOutcome): Result {
	const attempt = tx.attempts.current(caller.agentId);
	if (attempt?.id !== input.attemptId) return reject("stale-attempt");
	tx.attempts.setReported(attempt.id, input);
	tx.effects.request({ kind: "copy-commit", taskId: attempt.taskId, commit: input.commit });
	return ok();
}
```

An effect is a row in the Record that names an outside action: create a block, create a worktree, copy a commit, send a message, fetch a token. The effect runner in `daemon` performs each requested effect through a port and reports the result back as another command, which records it.

```text
command ──▶ transaction: state + event + effect requested
                                   │
            effect runner ─ port ─▶ outside world
                                   │
command ◀── result ────────────────┘
```

This one pattern carries the contracts in ARCHITECTURE.md:

- The intent is in the Record before anything is created or sent, because the effect row is the intent.
- A restart finds every unfinished effect and runs it again, so each port method must be safe to repeat.
- Kernel logic is tested by giving commands and reading the Record and the requested effects. No port is needed.

The daemon runs commands one at a time. A transaction never spans an `await`.

## Ports

Ports are the interfaces the kernel defines in `src/kernel/ports.ts` and adapters implement: Host, Sandbox, Git, Forge, ModelLogin and Clock.

- A port gains a method only when a ticket needs it.
- A port method takes and returns plain data, and can be called twice with the same result.
- Each port has a fake in `testkit`, except Git. Git tests run the real adapter against temporary repositories.

## Conventions

**Names.** Code uses the words in [GLOSSARY.md](GLOSSARY.md) with the same meaning. It adds five of its own: Command, Effect, Port, Launch (one start of an Agent's process, with its launch number) and Confinement (what the sandbox allows one Agent). "Policy" in code always means a Standing policy.

**Time and identity.** The kernel reads time from the Clock port and takes new IDs from a generator passed in at start. Tests supply both.

**Rejections and errors.** A rejected command returns a reason. An exception means a bug or a broken invariant: the kernel logs it and exits, and the next start recovers from the Record.

**Messages.** One JSON object per line. Schemas are TypeBox, defined once in `protocol`, and every program validates what it receives.

**Schema changes.** Each change to the Record is a new numbered file in `src/record/migrations/`. An existing migration is never edited.

**Paths.** Configuration is in `~/.config/teg/`, state in `~/.local/state/teg/`, Memory in `~/.local/share/teg/`, and sockets in the user's runtime directory. Code takes them from `paths`, and tests pass a temporary root.

**Dependencies.** The runtime dependencies are the sandbox runtime (pinned to an exact version), TypeBox, and `yaml` for reading GitHub workflow triggers. A ticket that adds another says why in its report.

**Tests.** Node's built-in runner. A module's tests sit beside it as `*.test.ts` and go through its `index.ts`. Tests that need a private Rex server, the real sandbox or the whole system are in `tests/integration/`, `tests/conformance/` and `tests/scenarios/`. Protocol fixtures are data files, so the same checks run on Bun.

## Where a change goes

| To add | Touch |
| --- | --- |
| A decision or a state change | A command in `kernel/commands/`, and a migration if it needs new state |
| An action outside the kernel | An effect kind in `kernel`, a port method, its adapter and its fake |
| A message to or from an Agent | A schema in `protocol`, a handler in `extension`, a command in `kernel` |
| A `teg` subcommand | A schema in `protocol`, a query or command in `kernel`, the command in `cli` |
| A sandbox rule | The Confinement the kernel computes, its translation in `adapters/sandbox`, a check in `probe` |
