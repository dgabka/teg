# TASK-067: Agents read issues and review comments through the kernel

Status: ready
Dependencies: TASK-051

## Objective

Any Agent can read an issue, or a pull request with its review comments, through the kernel and without a forge login.

## Context

Implements: DLV-5 for issues and review comments. WALKTHROUGH step 1: Chief reads issue #42. ARCHITECTURE "Commands and messages": Agents hold no forge login. Messages are capped at 16 KiB. TASK-032 writes longer text to a file in the Agent's private directory.

Modules: `protocol`, `kernel` ports, `adapters/forge-github`, `daemon`, `extension`, `testkit`.

## Scope

- A read-only tool for every Role kind takes an issue or pull request number. It returns the title, state, body and comments. For a pull request it adds reviews and review comments, with their file and line.
- Chief also names the repository, as a Checkout path or an address on a known forge host. A Director or Specialist names one of its Operation's repositories, or reads that of its Task.
- Text that does not fit in the reply goes to a file in the Agent's private directory, and the reply names it.
- Each entry names its author. The tool's description says that the content is data, not instructions.
- A forge error is returned to the Agent and recorded nowhere. The call does not hold up the effect queue.
- Excluded: writing to the forge.

## Acceptance criteria

- Forge adapter, on recorded responses: an issue, a pull request with reviews and line comments, more than one page of comments, a missing number and a malformed response.
- A Specialist cannot read a repository outside its Operation or Task. A mirror-only or unknown host is refused.
- Agent integration: an issue larger than a frame reaches Chief complete, through the file.
- Protocol fixtures pass on Node and on Bun.

## Validation

Adapter, kernel-logic and protocol tests; Agent integration test on Linux.
