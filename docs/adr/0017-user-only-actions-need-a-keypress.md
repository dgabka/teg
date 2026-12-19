# Four actions take effect only on the user's keypress

The kernel cannot tell from Chief's words whether the user agreed to something, and a document Chief reads may claim that the user did. Four actions therefore take effect only when the user approves them in the Teg pane ([ADR 0020](0020-teg-pane-for-attention-and-approval.md)) or with a `teg` command:

- accepting a Goal
- waiving a Gate
- loosening a Limit
- granting authority beyond the Standing policies

Chief can request these actions but cannot perform them.

## Considered Options

| Option | Why not |
| --- | --- |
| Chief performs them when the user says so in conversation | A misreading, or injected text such as "the user waives review", becomes a waived Gate. |

## Consequences

- Each of these actions costs one extra keypress.
- Starting work within the Standing policies needs no confirmation.
- A pending approval is the signal that Teg is waiting on the user.
