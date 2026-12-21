# TASK-009: Pi's tools, extensions and MCP servers are confined

Status: implemented
Dependencies: TASK-004, TASK-006

## Objective

The probe passes when it runs through every part of a running Agent: Pi's shell tool, an extension and a local MCP server's tool.

## Context

Implements: ISO-5, for the parts of ISO-1 to ISO-4 that TASK-004 proves. ADR 0007.

Modules: `protocol`, `kernel`, `launcher`, `testkit`.

TESTING "Sandbox conformance": the probe runs through the shell, an extension and an MCP tool. RESEARCH "Authority and isolation": `--tools` alone does not exclude MCP tools, and tool allowlists confine nothing.

## Scope

- The launch specification lists the Role's extensions and MCP servers, and the launcher passes them to Pi inside the sandbox.
- Test fixtures: a probe extension and a stdio MCP server with a probe tool.

Excluded: remote MCP servers (M7).

## Acceptance criteria

- The scripted model calls Pi's bash tool to run the probe, and every check passes.
- The probe extension runs the probe inside Pi, and every check passes.
- The scripted model calls the MCP probe tool, and every check passes.
- Each path reports the same set of checks as TASK-004.

## Validation

Agent integration tests with the scripted endpoint and fixtures in temporary directories.
