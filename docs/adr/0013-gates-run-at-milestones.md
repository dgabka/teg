# Gates run at Milestones and later Tasks wait

Checking every small Task separately would mean a hundred reviews of changes that mean little alone, while checking only at the end finds structural defects late. Milestones therefore cut a Plan into ordered segments, and the end of the Plan is always a Milestone. Gates run against the Operation's result when a segment's Tasks are done, and no Task of the next segment starts until they pass. When a Gate fails, the Director adds fix Tasks to the same segment.

## Considered Options

| Option | Why not |
| --- | --- |
| Gates per Task | The number of reviews grows with the number of Tasks. |
| Later Tasks continue while a Milestone's Gates run | New work builds on unverified code, and a structural finding can waste it. |

## Consequences

- A Plan that defines no Milestone still gets its Gates at the end.
- Each round covers the range from the commit where the segment began to the current result.
- The review-cycle Limit counts per Milestone and is not reset by amending the Plan.
- During verification only verdict Tasks and fix Tasks run.
- The Operation pauses new work during each round.
