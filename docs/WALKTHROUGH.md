# A Goal from request to acceptance

One worked example of how the parts in [ARCHITECTURE.md](ARCHITECTURE.md) behave together. The repository, issue number and definitions are invented.

## Setup

You have written three kinds of file:

| File | Example |
| --- | --- |
| Roles | `planner`, `frontend-engineer`, `junior-engineer`, `reviewer`, `qa`, each with its model, skills and access |
| Operation definition | `frontend-ticket`: one planner, up to two frontend engineers, one junior, one reviewer, one QA. Gates: `npm test`, a review, a QA pass. Limits: two retries per Task, three review cycles per Milestone. |
| Standing policy | For `sageveil`: Teg may open pull requests, and every pull request needs a review. |

## The run

1. **You ask.** In Chief's pane you type "Implement issue #42 in sageveil." Chief reads the issue through the kernel, picks `frontend-ticket`, creates a Goal and starts the Operation. Nothing asks for approval, because the request is within the policy. The kernel checks the definition against the policy, updates Teg's checkout of `sageveil` and launches a Director in a hidden pane. Chief replies "Started, Goal 12."
2. **Planning.** The kernel launches a `planner`, which submits a Plan: nine Tasks, each with a Role and its dependencies, and a Milestone after Task 5. The Director accepts it, or sends it back for smaller Tasks.
3. **Work.** The kernel creates a Workspace per Agent and launches two frontend engineers and a junior. Each gets one Task. An Engineer commits and reports the Task done, and the kernel accepts the commit as the Operation's new result. If another Engineer's commit no longer builds on that result, the kernel tells that Engineer to update and resolve first. Each Agent that finishes gets the next ready Task for its Role.
4. **You look in.** From your phone, `teg status` shows Goal 12 with four of nine Tasks done and two Agents working. `teg attach` places one Engineer's pane beside yours, mid-response. You type "use the existing Button component" and detach. The Engineer keeps working, and before it finishes it tells the Director what you asked and whether that changed the scope.
5. **The Milestone.** With Task 5 done, the kernel stops handing out Tasks and runs `npm test` itself on that exact commit. It launches a `reviewer` and a `qa` Agent on the same commit. The reviewer reports a failure with two findings. The Director adds two fix Tasks and the Engineers complete them. The kernel runs `npm test` again, QA runs again, and the same reviewer is resumed to check the fixes. All three pass on the new commit, and Tasks 6 to 9 start.
6. **A reboot.** The machine restarts overnight. The kernel starts, compares the Record with what is running and relaunches each Agent into its own Conversation. Each is told that its last step may have been cut off and checks before repeating anything.
7. **Delivery.** The final Milestone passes. The kernel pushes the result and opens a draft pull request through your forge login, with a title and description the Director wrote. CI fails on lint. The kernel passes the CI log to the Director, who adds a fix Task. Every Gate passes again on the fix, the kernel pushes again, CI passes and the kernel marks the pull request ready.
8. **Teg calls you.** The Teg pane beside Chief reports that it is waiting on you: "Goal 12 ready: PR #57." You ask Chief why review took three rounds, and it answers from the Record. You ask for a smaller button: the Goal returns to open, the Engineer who built it is resumed with its Conversation, every Gate passes on the change and the pull request is updated. The Teg pane then offers "Accept Goal 12" and you confirm.
9. **Afterwards.** The Agents are retired, their Workspaces removed and their Conversations archived for 30 days. The pull request stays open for you to merge. Chief saves a memory: "sageveil: reuse the existing Button component." Months later you ask why, and Chief finds that file.

## A small request

"Fix the typo in the README" runs the same way at a smaller scale. Because the policy requires a review for every pull request, Chief must use an Operation, for example a `quick-fix` definition with one junior and one reviewer. Without that policy, Chief could give the Task to a single junior directly.
