# TASK-068: Run M3 end to end

Status: ready
Dependencies: TASK-061, TASK-065, TASK-067, TASK-070, TASK-071, TASK-076

## Objective

A request in Chief's tab becomes an Operation that plans, implements, verifies and delivers pull requests in two repositories with one Engineer, as in WALKTHROUGH steps 2, 5 and 7.

## Context

Implements: the ROADMAP M3 exit. TESTING "Rules": a manual check on scratch repositories, because TASK-067 changes the forge adapter, and one manual run with a real model. TASK-035 has the scenario runner.

Modules: `tests/scenarios/`, `testkit`, README.

## Scope

- Scenarios with the scripted model and the fake Forge. The definition has a Planner, one Engineer, a reviewer, a QA Role without a browser, two verdict Gates and a command Gate.
- README: how a command Gate sets its `PATH`, Director and Specialist Roles, an Operation definition with a review and a QA Gate, starting an Operation in several repositories, and `teg accept`, `teg waive` and `teg raise-limit`.

## Acceptance criteria

- Scenario, two repositories: the Director returns the first Plan and accepts the second, which has two segments. At the first Milestone the reviewer rejects with two findings. A fix Task follows in each repository, and all Gates pass at the new commits before the second segment starts.
- In the same run CI then fails in one repository. The Director gets the log and adds a fix Task. Every Gate passes again, the same pull requests are marked ready together, and `teg accept` leaves only Chief's block and no Workspace.
- The pushed commits are exactly those verified, and nothing published mentions Teg or an identifier.
- Scenario, one repository: a Milestone at its review-cycle Limit stops until `teg raise-limit`, and a reviewer that never reports does not hold up its round.
- Scenario, one repository: the kernel restarts during an Engineer's Task, and the Operation still delivers.
- Manual, on two scratch GitHub repositories with a real model: Chief starts an Operation from a real issue, an Agent reads a review comment, QA runs the projects' own tests, a command Gate runs on NixOS, and CI fails once.
- The full suite passes on Linux. The backlog records the manual runs: date, host, model, Goal and pull requests.

## Validation

Scenario tests, the full suite, the manual check and the manual run.
