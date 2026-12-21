# TASK-018: A failing token renewal backs off and shows in status

Status: implemented
Dependencies: TASK-017

## Objective

When `pi auth print-bearer-token` fails during renewal, the kernel retries at growing intervals rather than every five seconds, and `teg status` shows the affected Agents with the error.

## Context

Corrects BR-03 in [M01-batch-review.md](../../reviews/M01-batch-review.md). TASK-006; ADR 0024.

Modules: `record`, `kernel`, `daemon`, `protocol`, `cli`.

The daemon asks for renewal every five seconds, and a renewal is requested whenever an Agent is due and none is pending for its provider. A failed renewal is not pending, so offline or with a revoked login the kernel runs the command and records an effect and two events on every tick while the Agents' tokens expire.

## Scope

- After a failed renewal for a provider, the next one waits for an interval that doubles with each consecutive failure, from five seconds up to five minutes. The interval is derived from the Record, so a restart does not reset it. A success resets it.
- The status reply carries, for each Agent whose provider's last renewal failed, that error. `teg status` prints it.

Excluded: model fallback (MOD-2, M7), telling the user in the Teg pane (M5).

## Acceptance criteria

- Kernel logic, with the fake Clock and ModelLogin: consecutive failures request renewals at doubling intervals up to the cap, a success resets the interval, and a restarted kernel keeps it.
- Status shows the renewal error for the Agents of that provider and clears it after a success.
- Renewal before expiry, and one run for two Agents due at once, still hold.

## Validation

Kernel-logic and daemon tests with the fake Clock and ModelLogin.
