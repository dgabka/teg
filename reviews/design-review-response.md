# Response to the design review

Dispositions for the findings in [design-review.md](design-review.md). All 35 are accepted.

| Finding | Disposition | Recorded in |
| --- | --- | --- |
| DR-01 | Approval moves to a pane that `teg` runs outside any sandbox, over the user socket. Approvals are exact, single-use and void when the Goal changes. | ADR 0020, GOV-6, GOV-7 |
| DR-02 | Acceptance copies a Task's commits into a kernel-only repository and records the new result in one repeatable step. The kernel never cherry-picks. | ADR 0022, EXE-6 |
| DR-03 | Gates, verification Workspaces and pushes use exact commit IDs from the kernel repository. | ADR 0022, GATE-10 |
| DR-04 | A round covers the range from the Milestone's base to its head. After any commit every Gate must pass at the new head. | ADR 0014, GATE-5, GATE-8 |
| DR-05 | Forge Gates apply after the final Milestone. The merge request is a draft until CI passes for the delivered commit. | ADR 0023, DLV-1, DLV-4 |
| DR-06 | The Agent's channel to the kernel is a descriptor inherited from its launcher. Agents reach no local socket unless their Role grants it. | ADR 0021, ISO-9 |
| DR-07 | Grants are the narrowest of Role, Operation definition and Standing policies. Standalone Tasks are checked at creation and at delivery. | GOV-4, GOV-8 |
| DR-08 | Messages carry IDs. Acknowledgement means persisted in the Conversation, not acted on. | Architecture, REC-7 |
| DR-09 | The extension journals its reports and typed input in the Conversation and replays them. Outcomes wait for the change report. | Architecture, REC-8, EXE-13 |
| DR-10 | The kernel supports the current and previous protocol. Replacement happens only through `teg upgrade`. | HOST-6 |
| DR-11 | Launch specifications are stored at first launch. Only the newest launch is accepted, and the old process is confirmed gone first. | HOST-3, HOST-4 |
| DR-12 | Outcomes name an attempt. Pause, cancel and reassignment take effect on a confirmed stop. | EXE-11, EXE-12 |
| DR-13 | Working, waiting on the user and stalled are defined by observable activity. | REC-3, REC-5 |
| DR-14 | Chief always runs in a visible tab. Pending attention sits in the Teg pane and does not block it. | ADR 0020, ATT-4 |
| DR-15 | Milestones cut a Plan into ordered segments. Only verdict and fix Tasks run during verification. | ADR 0013, GATE-2, GATE-3, GATE-9 |
| DR-16 | A Task names at most one repository, an Agent has one Workspace per repository, and a Workspace must be clean between Tasks. | EXE-5, EXE-11 |
| DR-17 | The runtime version is pinned and probed at kernel start. A later Agent's worktree entry is not protected from an earlier one, and the kernel repairs it. | ISO-6, ISO-8, ADR 0011 |
| DR-18 | Each Agent has a private directory. Only Agents whose Tasks name a repository have a Workspace. | ISO-1, EXE-5 |
| DR-19 | A Role names the capabilities it needs and is unavailable where they are unproven. | PLAT-6 |
| DR-20 | Forge checks count only for the delivered commit or a merge result built from it. | GATE-7 |
| DR-21 | A merge request is identified by its branch name. A push states the expected remote commit. | ADR 0015, DLV-3, DLV-8 |
| DR-22 | Configuration names forge hosts and marks mirror-only ones. No repository is configured. | PLAT-4, PLAT-7, DLV-7 |
| DR-23 | The kernel sums reported usage. Each Task's token cap is enforced inside its Agent. | LIM-4 |
| DR-24 | No Conversation is compacted. An Agent near its limit hands its Task over. | EXE-3, ADR 0009 |
| DR-25 | Provider, model and effort are checked before every request, and the combination in use is stored. | MOD-1, MOD-3, ADR 0019 |
| DR-26 | Intent is recorded before an asset is created. A Workspace is removed only when it holds nothing uncommitted or untracked. | REC-9 |
| DR-27 | Chief searches Memory through the kernel, which omits suppressed files. Archives are outside every sandbox and deleted by a timer. | ADR 0018, MEM-2, MEM-4, MEM-7 |
| DR-28 | The runtime is used through its library at a pinned version behind the startup probe. Agents receive access tokens without refresh tokens. | ISO-7, ISO-8, ADR 0024 |
| DR-29 | The extension blocks switching, forking and branching a Conversation. | HOST-5 |
| DR-30 | A Goal is ready only when all its work is ready, and reopens when work is added. | DLV-9 |
| DR-31 | Command Gates run on a clean copy of the commit in a sandbox without credentials. | GATE-6 |
| DR-32 | Staffing minimums are deferred. | Requirements, Not in v1 |
| DR-33 | The Supervisor is the Director for Tasks in its Plan and Chief otherwise. | Glossary |
| DR-34 | The launcher no longer removes Rex's resume token. | Architecture |
| DR-35 | The kernel assigns a Task to any free Agent of its Role. | ADR 0012 |

On macOS, refusing local sockets requires the runtime's proxy mode. Whether Pi's model requests and Node-based tools work through that proxy is still to be shown. Browser-based Roles are unavailable on macOS until Chrome starts inside the sandbox.
