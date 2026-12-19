# Gates run at Milestones and later Tasks wait

Checking every small Task separately would mean a hundred reviews of changes that mean little alone, while checking only at the end finds structural defects late. Gates therefore run against the Operation's branch at each Milestone of the Plan, and the end of the Plan is always a Milestone. Tasks that follow a Milestone do not start until its Gates pass. When a Gate fails, the Director adds fix Tasks to the Plan and the Gate runs again.

## Considered Options

| Option | Why not |
| --- | --- |
| Gates per Task | The number of reviews grows with the number of Tasks. |
| Later Tasks continue while a Milestone's Gates run | New work builds on unverified code, and a structural finding can waste it. |

## Consequences

- A Plan that defines no Milestone still gets its Gates at the end.
- Each round checks the changes since the previous Milestone.
- The review-cycle Limit counts per Milestone.
- The Operation pauses new work during each round.
