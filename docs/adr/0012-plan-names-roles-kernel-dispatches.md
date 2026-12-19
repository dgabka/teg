# The Plan names each Task's Role and the kernel dispatches

A Plan can hold a hundred Tasks for several Roles, such as a frontend engineer, a senior engineer and a junior engineer on a cheaper model. Choosing the Role for a Task is a judgment, so the Plan states it for every Task: the Planner proposes it and the Director confirms it by accepting the Plan. Handing Tasks out is mechanics, so the kernel does it. It gives each Task whose dependencies are done to a free Agent of the named Role, preferring one that just finished a Task this one depends on, and launches Agents up to the staffing maximum. The Director hears about blockers, failures and completion, and can amend the Plan at any time.

## Considered Options

| Option | Why not |
| --- | --- |
| The Director dispatches every Task | A hundred Tasks cost over a hundred Director turns, routine traffic fills its context, and a stalled Director stalls the Operation. |
| The kernel chooses the Role | It would have to judge what a Task needs. |

## Consequences

- A Plan is data the kernel validates: every Role is in the Operation's staffing and the dependencies contain no cycle.
- When a Task fails or exhausts its retries, the Director decides what happens next, for example moving it to a stronger Role.
