# M1 plan review

Review of [tasks/BACKLOG.md](../tasks/BACKLOG.md) and `tasks/M01/` against the baseline at `bb9f383`. Verdict: approved once RV-01 and RV-02 are corrected and the three open decisions are answered.

## Major

### RV-01 · TASK-006 does not say how the kernel obtains and refreshes a token

- **Location:** TASK-006, Scope.
- **Invariant:** ADR 0024: the kernel takes access tokens from the user's own Pi profile, and only the kernel refreshes logins.
- **Impact:** "Take the access token from the user's Pi profile" and "the kernel refreshes the login" can be read as parsing the profile and implementing OAuth refresh. The tested path is `pi auth print-bearer-token --provider <p> --min-expiry <d>` run against the user's profile, which refreshes when needed. The Agent's file is the provider's entry from the profile with its other fields kept and a placeholder for the refresh token (RESEARCH, "Authority and isolation").
- **Correction:** Name that command as the only way the kernel obtains or refreshes a token, and state what the Agent's file contains. The kernel never writes the user's profile.

### RV-02 · TASK-001 is too large for one commit

- **Location:** TASK-001.
- **Invariant:** DEVELOPMENT.md: one logical commit per task, small and independently verifiable.
- **Impact:** It holds the project setup, the test harness, the protocol, three programs and the sandbox. A failure anywhere blocks everything after it.
- **Correction:** Split it. First: setup, harness, protocol, and the hello exchanged over the inherited descriptor with Pi unsandboxed. Second: the launcher builds the sandbox, with the three confinement checks. Assign both to the escalation engineer.

## Minor

### RV-03 · TASK-001 omits two tested facts the implementer needs

- **Location:** TASK-001, Context.
- **Impact:** Under Pi's Bun runtime the extension must read and write the descriptor with `fs`; `net.Socket` on it wrote nothing. The dev shell's Rex comes from the flake input `https://pkgs.superlogical.com/rex/nix/stable.tar.gz` and Pi from `github:earendil-works/pi/v1.10.0`.
- **Correction:** Add both to the ticket's context.

### RV-04 · TASK-004 should account for the runtime's own default write paths

- **Location:** TASK-004, Scope.
- **Impact:** The sandbox runtime adds write paths of its own, such as an npm log directory under the user's home. The probe's "writes fail to the user's home" check will catch it, but the ticket does not say what to do.
- **Correction:** State that the policy must leave no writable path outside the three the architecture lists.

### RV-05 · TASK-010 does not say how a commit is copied by ID

- **Location:** TASK-010, Scope.
- **Impact:** Git refuses to fetch an arbitrary commit ID from a repository unless that repository is configured to allow it or the commit is a branch tip.
- **Correction:** State that the kernel configures Teg's checkout to serve commits by ID, or fetches the Agent's branch and then checks the ID.

### RV-06 · ROADMAP.md does not record RR-09 to RR-12

- **Location:** BACKLOG, M1 scope note.
- **Impact:** The plan applies RR-09 and RR-10 to M1, but later milestones still show the old assignments.
- **Correction:** Update ROADMAP.md before M3 is planned.

## Decisions on the open questions

| ID | Decision | Recorded in |
| --- | --- | --- |
| OD-1 | M1 uses a development-only `teg` command to give the kernel a Task. M2 retires or hides it. | TASK-014 |
| OD-2 | One JSON file in `~/.config/teg/`. Each Role's instructions are a Markdown file the JSON names. The user's checkouts are a list of directories. | ARCHITECTURE, "Configuration and Memory" |
| OD-3 | Teg creates and owns a Rex session named `teg`, which holds Agents' hidden blocks and, from M2, Chief's tab and the Teg pane. | ARCHITECTURE, "Agents" |
