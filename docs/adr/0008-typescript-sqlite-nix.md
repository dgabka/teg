# TypeScript on Node, SQLite for the Record, Nix for packaging

The Teg extension inside each Agent must be TypeScript. The kernel and the `teg` command are TypeScript on Node 24 as well, so all three share one definition of the messages they exchange. The Record is a single SQLite database, accessed through Node's built-in module and written only by the kernel. Teg ships as a Nix flake with a Home Manager module for Linux and a nix-darwin module for macOS.

## Considered Options

| Option | Why not |
| --- | --- |
| Kernel in Go or Rust | A sturdier single binary, at the price of two languages and duplicated message definitions. |
| Record as plain files | Easier to read and diff, but a crash can leave half a state change, and files invite edits behind the kernel's back. |

## Consequences

- The Record is inspected through `teg` and never edited directly.
- Code shared with the extension must run on both Node and Bun, because Pi runs extensions on Bun.
