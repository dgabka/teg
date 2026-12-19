# Standing policies bound all work

Operation definitions carry Limits and Gates. Chief may compose a definition when none fits, and may manage simple one-off Tasks itself outside any Operation. Left alone, that lets Chief avoid a Gate by composing a weaker Operation or by skipping Operations. Standing policies are therefore floors and ceilings that the kernel enforces on every path:

- The kernel rejects an Operation definition that omits a Gate a policy requires or exceeds a Limit a policy caps.
- Tasks that Chief manages itself carry no Gates and take default Limits from configuration, so work that a policy gates must run as an Operation.
- Once an Operation starts, only the user can loosen its Limits or waive its Gates.

## Considered Options

| Option | Why not |
| --- | --- |
| Trust Chief's judgment | "Cannot relax gates to claim success" would not hold for work Chief organises itself. |
| The user approves every composed Operation definition | It adds the approval round that "Fix this" is meant to skip. |

## Consequences

- With no Standing policies written, nothing constrains how Chief organises work.
- A policy's scope and conditions must be facts the kernel can evaluate without judgment ([ADR 0001](0001-deterministic-kernel.md)).
