# Teg

Teg is a persistent personal assistant and agent orchestrator for software engineering and other knowledge work. You set the outcome and decide what Teg is allowed to do, then step away without having to manage workspaces or prompt agents through each handoff.

You talk to one **Chief** across all your projects. Chief handles small requests directly or delegates them to Specialists. For larger efforts, it appoints a **Director** to coordinate Tasks in parallel where possible and hold delivery until required tests and reviews pass.

For example, ask Teg to implement an issue. Specialists work in isolated Git worktrees, leaving your own checkout untouched. While work runs in the background, you can inspect progress, attach to an agent in Rex to redirect it, or pause the Goal. Teg can deliver a merge request with passing CI, but accepting the Goal does not authorise merging or deployment.

Teg uses Pi to run agents and Rex to interact with them. It keeps a **Record** of execution separate from agent conversations, so it can recover after interruptions and show what changed, what stalled, and what needs your attention. Chief also retains decisions and their rationale for later recall.

Start with the [walkthrough](docs/WALKTHROUGH.md) to see the intended Goal workflow. The [requirements](docs/REQUIREMENTS.md) define authority and delivery rules; the [architecture](docs/ARCHITECTURE.md) explains the system design. For local checks and review, see [development](docs/DEVELOPMENT.md).

## Deliver a GitHub pull request on Linux

Use a local Rex server, an absolute `XDG_RUNTIME_DIR` and a Pi profile logged into the configured provider. From the Teg Checkout, run `nix develop`, then `npm ci`.

1. Use a scratch Checkout with `origin` pointing to GitHub, a pushed default branch and Git `user.name` and `user.email` set. Log `gh` in with permission to manage pull requests and read and rerun Actions jobs. Git must also be able to push without prompting. For an HTTPS origin you can use `gh` as Git's credential helper:

   ```sh
   gh auth login --hostname github.com
   gh auth setup-git --hostname github.com
   command -v git
   ```

2. Save `~/.config/teg/config.json`. Replace the Checkout path and choose models available in your Pi profile. Create two instruction files beside it:

   - `chief.md`: “Use `create_goal` to assign repository changes to `engineer`. Choose a new branch and use the pull request title as the Goal title. On CI failure, show me the failure and ask whether to rerun or send the Task back.”
   - `engineer.md`: “Work only in the Workspace. Commit the fix and use `report_task_outcome` with the exact commit and a summary suitable for the pull request body. Do not push.” Include the absolute Git path printed above: Agents do not inherit your shell's `PATH`.

   ```json
   {
     "checkouts": ["/absolute/path/to/scratch-checkout"],
     "roles": [{
       "name": "chief",
       "kind": "chief",
       "model": { "provider": "openai-codex", "id": "gpt-6.2-sol", "thinking": "low" },
       "instructions": "chief.md"
     }, {
       "name": "engineer",
       "kind": "specialist",
       "model": { "provider": "openai-codex", "id": "gpt-6.2-sol", "thinking": "low" },
       "instructions": "engineer.md"
     }]
   }
   ```

3. Start the kernel in the foreground. Set `REX_SOCKET` to the absolute Unix socket path of your running local Rex server. After the startup probe passes, Chief opens in a visible tab of the `teg` session. Leave that session name for Teg.

   ```sh
   node src/daemon/index.ts --rex-socket "$REX_SOCKET"
   ```

4. In Chief's tab in `teg`, type a request such as “Fix the README typo ‘instal’ in /absolute/path/to/scratch-checkout. Use branch fix/readme-typo.” In a second shell from the Teg Checkout, run:

   ```sh
   teg() { node src/cli/index.ts "$@"; }
   teg status
   ```

5. Check `teg status` for the Goal ID, delivered commit and pull request. If the startup probe failed, status lists the failed checks. The kernel opens a draft and marks it ready once CI passes, or immediately if no CI applies.

   If CI fails, ask Chief to rerun failed jobs or send the Task back with corrections. A new commit needs its own passing results. To waive a failed forge Gate instead, run `teg waive GOAL COMMIT` with the Goal ID and full delivered commit from status. A waiver applies only to that commit.

6. Review the ready pull request and run `teg accept GOAL COMMIT` for the current delivery. Use the same command for a local branch. Omit `COMMIT` only if nothing was delivered. Acceptance does not merge the pull request. It retires the Specialist and removes its clean Workspace. Check `teg status` for kept Workspaces. Stop the foreground kernel with Ctrl+C.

## Configure forge delivery

Teg pushes GitHub results using your Git credentials. It recognizes `github.com` by default. In `config.json`, add `{"host": "git.example.com", "kind": "github"}` to the optional `forges` array to recognize another GitHub host, or add `{"host": "github.com", "mirrorOnly": true}` to keep results local for that host. Chief can also keep an individual Goal local with `repository.keepLocal` in `create_goal`.

To override the [forge Gate limits](docs/ARCHITECTURE.md#gates), set `forgeGate.firstResultTimeoutMs` or `forgeGate.completionTimeoutMs` in `config.json`. Both are positive whole milliseconds. The completion limit must be at least the first-result limit.

## Configure Agent Roles

Remove `localSockets: true` from any Role in `config.json`. No Role can grant access to local sockets. If Teg refuses to start because a stored launch specification has this grant, stop any blocks left by the old kernel and contact the maintainer for recovery. Keep the Record and Workspaces intact; changing `config.json` does not change a stored launch specification.

## Declare Operation definitions

For work that needs a Plan and independent verification, add a Director Role (`kind: "director"`) and Specialist Roles (`kind: "specialist"`) to `roles`. Each Role needs its own name, model and instructions, as in the setup above. For this example, `lead` returns or accepts the Planner's Plan and adds fix Tasks when verification or CI fails. `planner` divides the work into Tasks, and one `engineer` implements them. `reviewer` reviews the changes and `qa` runs the projects' own tests without a browser. Neither verdict Role writes commits.

Add this `operationDefinitions` entry to the same `config.json`:

```json
{
  "operationDefinitions": [{
    "name": "reviewed-change",
    "director": "lead",
    "planner": "planner",
    "staffing": { "planner": 1, "engineer": 1, "reviewer": 1, "qa": 1 },
    "gates": [
      { "name": "sample-file", "kind": "command", "command": "test -s README.md" },
      { "name": "review", "kind": "verdict", "role": "reviewer", "instructions": "review.md" },
      { "name": "qa", "kind": "verdict", "role": "qa", "instructions": "qa.md" }
    ],
    "reviewCycleLimit": 3
  }]
}
```

Staffing maxima and `reviewCycleLimit` are positive integers. Include the planner and every verdict Role in `staffing`. Definition names are unique in the file; Gate names are unique within each definition. A verdict Gate's Markdown file is resolved relative to `config.json` unless absolute, must not be empty, and is limited to 64 KiB. Tell `review.md` what defects to look for and `qa.md` which test commands to run. Use absolute tool paths in the Role instructions for tools not available on the default `PATH`.

The kernel runs a command Gate on a clean export of the exact result commit, in every repository unless the Gate names one `repository` address. It starts `/bin/sh` with `PATH=/usr/bin:/bin`, not the caller's `PATH` or a Role's environment. On NixOS, use absolute paths to tools available to the sandbox or set `PATH` in the command itself, for example `PATH=/nix/store/<node-output>/bin:/usr/bin:/bin npm test` with the actual Node output path and project test dependencies available.

Chief's `list_goals` tool includes definitions without verdict instructions. `truncated: true` means not all entries fit in the reply.

Add both absolute Checkout paths to `checkouts`, then ask Chief: “Use `reviewed-change` to update the shared API in `/absolute/path/to/library` and its client in `/absolute/path/to/consumer`. Start one Operation for both.” Chief calls `start_operation` with both repositories. After a Milestone passes, the next segment can start. At the final Milestone, the kernel delivers drafts and waits for CI across both repositories.

Use the commands printed by `teg status` with the exact current commits:

| Action | Command |
| --- | --- |
| Accept the ready Goal and remove its clean Workspaces | `teg accept GOAL COMMIT...` (all delivered commits, any order; omit only if nothing was delivered) |
| Waive a failed command or verdict Gate | `teg waive GOAL COMMIT... --gate NAME` (all current Milestone heads; only the named Gate) |
| Raise a stopped Milestone's review-cycle Limit | `teg raise-limit GOAL CYCLES COMMIT...` (new total Limit and all current Milestone heads) |

## Development only

To bypass Chief with a scratch repository that has a commit and no remote, use `teg dev-create-task engineer "$repo" "$(git -C "$repo" rev-parse HEAD)" example/add-hello "Create and commit hello.txt"`. Set `repo` to the absolute Checkout path. The first line of the instructions becomes the Goal title.
