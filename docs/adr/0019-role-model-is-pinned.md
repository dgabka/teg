# A Role's model is pinned and enforced

Pi can fall back to another model when one is unavailable, and a model can be changed from inside a running Pi. An Agent could then run on a model its Role never named, for example a junior engineer's Tasks on an expensive model. A Role therefore lists its model combinations in order, and the first is used. Before every model request the extension checks provider, model and reasoning effort and stops the run if any differs. When a provider keeps failing, the kernel moves the Agent to the next combination. The user changes an Agent's model with a `teg` command.

## Considered Options

| Option | Why not |
| --- | --- |
| The Role sets a starting model that Pi or the user can change freely | A silent fallback or a stray change decides cost and quality without anyone noticing. |

## Consequences

- Changing the model from inside an attached Pi does not stick.
- The kernel stores the combination in use, its place in the Role's list and any change the user made, and a relaunch restores them.
- The Record shows which model combination every Agent ran on.
