# TASK-013: The kernel loads repositories and Roles from configuration

Status: ready
Dependencies: TASK-004, TASK-006, TASK-009

## Objective

The kernel reads Teg's configuration, one JSON file in `~/.config/teg/`, at start, validates it and refuses to start on an invalid file.

## Context

Modules: `paths`, `daemon` (reads the file at start), `kernel` (validates it and puts the instructions into the launch specification), `protocol`, `launcher`.

ARCHITECTURE "Configuration and Memory": one JSON file in `~/.config/teg/`; each Role's instructions are a Markdown file that the JSON names; the user's checkouts are given as a list of directories. ARCHITECTURE "Repositories". Earlier tickets take these values as kernel inputs; this ticket gives them a file. Pi's `--append-system-prompt` accepts a file path (Pi CLI docs).

## Scope

The fields M1 uses:

- each repository's identity and source;
- the user's checkouts, as a list of directories;
- the Specialist Role: name, kind, one model combination, its instructions file, extensions, MCP servers and the local-socket grant.

The Role's instructions go into the launch specification, and the launcher passes them to Pi. The file's path comes from `paths`, and tests pass a temporary root.

Excluded: Operation definitions, Standing policies, Limits, forge and delivery settings (M2 onwards); several model combinations per Role (M7).

## Acceptance criteria

- A valid file gives the kernel the same inputs the earlier tests built in process.
- Invalid JSON, an unknown Role kind, a Role without a model combination, a missing instructions file, a repository without a source, or a checkout directory that does not exist stops the kernel at start, naming the field or position.
- Agent integration: the Role's instructions reach the scripted endpoint in the Agent's system prompt.

## Validation

Unit tests over configuration fixtures under a temporary root; Agent integration test for the instructions.
