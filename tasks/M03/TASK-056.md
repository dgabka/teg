# TASK-056: The kernel runs a command on a clean copy of a commit, without credentials

Status: ready
Dependencies: none

## Objective

Given a commit in the kernel repository and a command line, the kernel runs the command on a clean copy of that commit in a sandbox, and gets its exit code and the end of its output.

## Context

Implements: GATE-6, and GATE-10 for verification. ARCHITECTURE "Gates", command row, and "Isolation". ADR 0022: exact commits, never the shared checkout. The sandbox runtime holds one policy per process, and the daemon also uses it for the startup probe. `git archive` leaves out files marked `export-ignore`.

Modules: `kernel` ports, `adapters/git`, `adapters/sandbox`, `testkit`.

## Scope

- Git port: write every tracked file of an exact commit from the kernel repository into an empty directory, without a Git directory.
- Sandbox port: run a command line there with a time limit and an abort signal. It returns the exit code, or that the limit was reached, and the last 200 lines of combined output.
- The command can write only its copy and a private temporary home. It sees the system, but neither the user's home, checkouts, Agents' directories nor Teg's state. It reaches no local socket. The network stays open, as for Agents.
- Its environment holds the Agents' `PATH`, `HOME` and `TMPDIR`, and nothing from the user. That `PATH` is `/usr/bin:/bin`, so a command line can set its own, for example to `/run/current-system/sw/bin` on NixOS.
- The fake Sandbox gives scripted results.
- Excluded: Gates and evidence (TASK-057).

## Acceptance criteria

- Sandbox conformance: the command fails to read the user's home, a checkout, an Agent's token and the kernel repository, to write outside its copy, and to connect to a socket. A token set in the kernel's environment is absent.
- At the time limit and on abort, no process of the command remains, including one it started in the background.
- Git: the copy holds `export-ignore` files, and the commit is exact after the checkout's branches have moved.
- A command line that sets `PATH` finds a program outside the default one.
- The copy is deleted after every run.

## Validation

Git-layer tests; sandbox conformance tests on Linux.
