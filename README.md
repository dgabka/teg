# Teg

Teg is a persistent personal assistant and agent orchestrator for software engineering and other knowledge work. You set the outcome and decide what Teg is allowed to do, then step away without having to manage workspaces or prompt agents through each handoff.

You talk to one **Chief** across all your projects. Chief handles small requests directly or delegates them to Specialists. For larger efforts, it appoints a **Director** to coordinate Tasks in parallel where possible and hold delivery until required tests and reviews pass.

For example, ask Teg to implement an issue. Specialists work in isolated Git worktrees, leaving your own checkout untouched. While work runs in the background, you can inspect progress, attach to an agent in Rex to redirect it, or pause the Goal. Teg can deliver a merge request with passing CI, but accepting the Goal does not authorise merging or deployment.

Teg uses Pi to run agents and Rex to interact with them. It keeps a **Record** of execution separate from agent conversations, so it can recover after interruptions and show what changed, what stalled, and what needs your attention. Chief also retains decisions and their rationale for later recall.

Start with the [walkthrough](docs/WALKTHROUGH.md) to see the intended Goal workflow. See the [vision](docs/VISION.md) for authority and delivery rules, or the [architecture](docs/ARCHITECTURE.md) for the system design.

## Run one Task on Linux

Use a local Rex server, an absolute `XDG_RUNTIME_DIR` for your user, and a Pi profile logged into the configured provider. Run `nix develop` and `npm ci` from the Teg Checkout.

1. Save `~/.config/teg/config.json` with exactly one Chief Role and a Specialist Role. Set each `model` to a combination available in your Pi profile. Beside `config.json`, create `chief.md` with Chief's instructions and `engineer.md` with the Specialist's, for example: “Work only in the Workspace and report the exact commit with `report_task_outcome`.”

   ```json
   {
     "checkouts": [],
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

2. Start the kernel in the foreground. Set `REX_SOCKET` to the absolute Unix socket path of your running local Rex server. After the startup probe passes, Chief opens in a visible tab of the `teg` session. Leave that session name for Teg.

   ```sh
   node src/daemon/index.ts --rex-socket "$REX_SOCKET"
   ```

3. In a second shell from the Teg Checkout, define `teg` and submit a Goal against a scratch Git repository with an existing commit and no remote. `dev-create-task` is **development-only**. Pass the result branch after the start commit; the first line of instructions is the Goal title. The Agent does not inherit your shell's `PATH`. Configure `user.name` and `user.email` for the scratch Checkout so Teg can set the Agent's commit identity.

   ```sh
   teg() { node src/cli/index.ts "$@"; }
   repo=/absolute/path/to/scratch-checkout
   git_bin=$(command -v git)
   start=$(git -C "$repo" rev-parse HEAD)
   teg dev-create-task engineer "$repo" "$start" example/add-hello \
     "Create hello.txt
   Write 'hello', stage it and commit using $git_bin. Report the exact commit."
   teg status
   ```

4. Repeat `teg status` until the Goal is `ready` and shows its accepted result commit, branch and Teg's checkout. If the startup probe failed, status lists the failed checks and the Task remains unassigned. Stop the foreground kernel with Ctrl+C.

## Configure forge delivery

Teg pushes GitHub results using your Git credentials. It recognizes `github.com` by default. In `config.json`, add `{"host": "git.example.com", "kind": "github"}` to the optional `forges` array to recognize another GitHub host, or add `{"host": "github.com", "mirrorOnly": true}` to keep results local for that host. Chief can also keep an individual Goal local with `repository.keepLocal` in `create_goal`.

`teg status` shows push failures, the pull request and its forge Gate, if any. Teg opens a draft pull request after pushing. If CI applies, the pull request stays a draft until the forge Gate passes. The GitHub adapter does not report CI results yet.

To override the [forge Gate limits](docs/ARCHITECTURE.md#gates), set `forgeGate.firstResultTimeoutMs` or `forgeGate.completionTimeoutMs` in `config.json`. Both are positive whole milliseconds. The completion limit must be at least the first-result limit.
