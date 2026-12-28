---
name: youtrack-cli
version: "2.2.0"
author: JetBrains
description: Read and, on explicit request, change YouTrack data (issues, projects, users, comments) via the youtrack-cli Go CLI. Use when the user asks to manage YouTrack data, run queries, or configure a YouTrack instance.
allowed-tools: Bash
---

# youtrack-cli

Run `youtrack skill guide youtrack-cli` for the installed version's command reference. If `youtrack` is not on `PATH`, use `~/.local/bin/youtrack`.

For YouTrack requests in this repository, set `YOUTRACK_BASE_URL=https://dgabka.youtrack.cloud` on each command and use the same `YOUTRACK_TOKEN` environment variable as the project MCP. If the token is missing, ask the user to relaunch Pi with it set; never ask them to paste it into chat. Before changing data, verify the account with `youtrack user current`.
