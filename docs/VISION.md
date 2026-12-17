# Teg

Teg is a persistent personal assistant and agent orchestrator for knowledge work, especially software engineering. You set the outcome and decide how much authority to grant. Teg coordinates execution and remembers what was delivered, where to find it and why decisions were made.

You can step away from approved work without managing workspaces or prompting agents through each handoff. When you return, you can see what changed, what stalled and what needs your attention. You can step in at any point without starting over.

## Ownership and delegation

One **Chief** coordinates work across your projects.

Chief interprets intent and owns each **Goal**: an outcome you can accept independently. Chief stays available while unrelated Goals progress concurrently. It handles lightweight work directly or delegates to one or more Specialists.

A **Specialist** is an agent with defined expertise, skills, tools and permissions. A **Task** is a bounded unit of work assigned to one agent.

For sustained coordination, Chief appoints a **Director** to run a predefined or one-off **Operation**. It sets permissions, execution limits, mandatory verification gates and minimum and maximum counts for each Specialist role.

The Director divides the work into Tasks and decides what can run in parallel. Resource groups such as Research, Implementation and Verification impose no sequence unless the Operation requires one. A Specialist may delegate supporting Tasks only if its definition permits it. The Specialist remains accountable and bound by the Operation’s limits.

Supervisors receive concise outcomes, decisions and blockers. Execution details remain available on demand without filling Chief’s working context.

## Authority and intervention

“How would you fix this?” asks for advice. “Fix this” authorises execution without another approval round. Explicit instructions and standing policies define authority. Teg flags opportunities without initiating unrelated work. Scheduled monitoring of authorised sources is desirable but optional.

Agents make routine, reversible decisions and disclose material assumptions. They escalate consequential ambiguity, costly or irreversible choices, unexpected risks and gaps in authority while continuing independent work. Specialists raise blockers with their supervisor first unless you’re working with them directly.

Agents run in the background without requiring visible panes. In Rex you can attach to any agent, answer questions, redirect it and detach without stopping execution. The agent reports changes to scope, dependencies or gates to its supervisor without forwarding the conversation. You may explicitly waive gates you control. Other restrictions remain binding.

## Delivery and acceptance

The default coding deliverable is an open merge request ready for human review, with all required CI checks passing. Instructions or standing policies can set another endpoint, from local changes to deployment. Acceptance alone never authorises merging or deployment.

A Goal is ready for acceptance when the agreed criteria are met. Until acceptance, every contributing Director and Specialist remains available for follow-up with context intact. Idle sessions incur no inference cost. Acceptance is manual unless explicitly automated. Ordinary conversation needs no sign-off.

Your manual checkouts are strictly read-only, available for search and research. Teg manages isolated workspaces in a dedicated location, preferably using Git worktrees. On acceptance or cancellation, it retires affected agents and removes disposable assets, preserving deliverables, user changes and anything of uncertain ownership.

## Continuity and recovery

Teg maintains an authoritative record of execution independently of agent memory and conversations. You can inspect progress, dependencies and failures on demand. Chief interrupts you for decisions, unresolved blockers, material risks, terminal failures and Goals ready for acceptance.

Chief curates durable memory from interactions and agent findings, distinguishing personal preferences from project conventions. Inferred preferences remain provisional. Memory never grants authority. You can inspect, correct, suppress or erase memories. Accepted Goals retain concise outcomes, decisions and links to deliverables.

Teg detects stalls and missing results and attempts recovery autonomously. When retries or review cycles reach their limits or stop making progress, Teg stops the affected work and explains why. It cannot relax gates to claim success.

You can pause, resume or cancel a Goal, Operation or Task. Cancellation stops subordinate work without automatically reversing external effects. Teg reports retained assets and outstanding effects. Cancelled Goals leave active tracking and working context immediately. A minimal historical memory may remain but never triggers resumption.

## Constraints and non-goals

Teg uses Pi as its agent harness and Rex as its primary interactive terminal, reusing existing tools and authentication. Each role has one or more configured combinations of provider, model and reasoning effort. Teg optimises for reliable outcomes within authorised resource limits, not minimum inference cost.

Teg does not reimplement Pi, Rex or model inference. A graphical interface, universal terminal support and general-purpose workflow automation are out of scope.

## Success in practice

- **Recall a decision.** Ask why a library was chosen months ago. Chief retrieves the rationale and original proposal without needing the conversation that produced it.
- **Fix a defect.** A Specialist investigates failing CI, fixes failures caused by the change and retries transient ones within limits. An unavailable runner blocks delivery.
- **Deliver a frontend feature.** A Director coordinates implementation, independent review and QA. You ask an Engineer to change the empty state. The Director ensures Specialists repeat affected checks against the final change.
- **Return after interruption.** Chief checks surviving agents and external results, resumes safe work without duplicating merge requests and leaves deliberately paused work untouched.
