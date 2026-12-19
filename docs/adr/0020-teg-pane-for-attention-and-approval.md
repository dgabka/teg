# Attention and approval happen in a pane that Teg runs

A dialog inside Chief's Pi runs inside Chief's sandbox, so the kernel cannot tell the user's keypress from a message sent by Chief's own code. The dialog would also block the user from talking to Chief while it waits. The kernel therefore keeps Chief running in a visible tab and puts a small pane beside it that `teg` runs outside any sandbox. The pane lists what needs the user, reports itself to Rex as waiting, and takes the keypress for user-only actions over the user socket.

## Considered Options

| Option | Why not |
| --- | --- |
| A dialog in Chief's Pi | Its answer arrives over Chief's own channel and cannot be trusted. It blocks conversation with Chief. |
| `teg` commands only | Nothing to build, but typing a command for every approval is clumsy on a phone. |

## Consequences

- An approval names one exact action and the commits it applies to, works once, and is void if the Goal has changed.
- Chief is never stopped for being idle.
- The pane is a program of Teg's own, the only one besides the `teg` command.
