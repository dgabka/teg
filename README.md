# Teg

Teg is a persistent personal assistant and agent orchestrator for software engineering and other knowledge work. You set the outcome and decide what Teg is allowed to do, then step away without having to manage workspaces or prompt agents through each handoff.

You talk to one **Chief** across all your projects. Chief handles small requests directly or delegates them to Specialists. For larger efforts, it appoints a **Director** to coordinate Tasks in parallel where possible and hold delivery until required tests and reviews pass.

For example, ask Teg to implement an issue. Specialists work in isolated Git worktrees, leaving your own checkout untouched. While work runs in the background, you can inspect progress, attach to an agent in Rex to redirect it, or pause the Goal. Teg can deliver a merge request with passing CI, but accepting the Goal does not authorise merging or deployment.

Teg uses Pi to run agents and Rex to interact with them. It keeps a **Record** of execution separate from agent conversations, so it can recover after interruptions and show what changed, what stalled, and what needs your attention. Chief also retains decisions and their rationale for later recall.

Start with the [walkthrough](docs/WALKTHROUGH.md) to see a Goal from request to acceptance. See the [vision](docs/VISION.md) for authority and delivery rules, or the [architecture](docs/ARCHITECTURE.md) for the system design.
