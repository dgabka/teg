# The kernel delivers

Delivery must not create duplicate merge requests after a restart, and Agents should hold no credentials that let them push. When the final Milestone passes, the kernel pushes the Operation's branch and opens or updates one merge request per repository through the user's existing forge login. An Agent writes the title and description. The kernel then watches CI and reports failures to the Director.

## Considered Options

| Option | Why not |
| --- | --- |
| An Agent pushes and opens the merge request | Push credentials sit inside the sandbox, the kernel must discover afterwards what was created, and the steps cost inference. |

## Consequences

- The kernel contains forge-specific code for GitHub, Gitea and GitLab.
- Delivery has one shape: one merge request per Operation and repository.
- Repeating delivery finds the existing merge request instead of opening another.
