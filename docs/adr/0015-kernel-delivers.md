# The kernel delivers

Delivery must not create duplicate merge requests after a restart, and Agents should hold no credentials that let them push. When the final Milestone's command and verdict Gates pass, the kernel pushes the Operation's result and opens or updates one merge request per repository through the user's existing forge login. An Agent names the branch and writes the title and description. The kernel then reads CI ([ADR 0023](0023-draft-until-ci-passes.md)).

## Considered Options

| Option | Why not |
| --- | --- |
| An Agent pushes and opens the merge request | Push credentials sit inside the sandbox, the kernel must discover afterwards what was created, and the steps cost inference. |

## Consequences

- The kernel contains forge-specific code for GitHub, Gitea and GitLab.
- Delivery has one shape: one merge request per Operation and repository.
- Until a merge request is recorded, delivery adopts the open one for its branch name, so repeating delivery opens no second one. A closed one belongs to earlier work and is ignored. Once recorded, a merge request is found by its number, and one the user closed is reported, not replaced. An Operation's Director can then deliver again on a new branch, which opens a new one.
- A push states the remote commit the kernel last pushed. If the remote holds something else, delivery stops.
