# TASK-050: Configuration declares Director Roles and Operation definitions

Status: ready
Dependencies: none

## Objective

The user declares Directors and Operation definitions in the configuration file, and Chief can list them.

## Context

Implements: GOV-2 for predefined definitions. ARCHITECTURE "Configuration and Memory": one JSON file, and an invalid one stops the kernel from starting. WALKTHROUGH "Setup" shows an example.

Modules: `kernel` configuration, `daemon`, `protocol`, `extension`.

## Scope

- A Role can be of kind `director`.
- An Operation definition has:
  - a unique name
  - the Role that directs and the Role that plans
  - staffing: the maximum number of Agents for each Specialist Role, the planning Role included
  - any number of Gates, each with a unique name:
    - a verdict Gate has a Role from the staffing and a Markdown file of instructions, which say what to examine and when to reject
    - a command Gate has a shell command line and, optionally, the address of the one repository it runs in
  - a review-cycle Limit of at least 1. There is no default.
- The configuration can omit definitions, so an M2 file stays valid.
- Chief's read-only tool also returns each definition's name, staffing, Gates and Limit, within one message frame. Instructions are left out.
- Excluded: permissions in definitions and narrower grants (GOV-8, M7), Standing policies (M4), retry, time and token Limits.

## Acceptance criteria

- The kernel refuses to start, naming the path in the file, on: a duplicate definition or Gate name, an unknown Role, a Role of the wrong kind, a verdict or planning Role outside the staffing, a staffing maximum or review-cycle Limit below 1, an empty command, an instructions file that is unreadable, empty or larger than 64 KiB, and an unknown field.
- A definition with verdict Gates only is valid, and so is the README's M2 configuration.
- Chief's tool returns the definitions, and says so when they do not fit.
- Protocol fixtures pass on Node and on Bun.

## Validation

Configuration, kernel-logic and protocol tests.
