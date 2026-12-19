# Memory is Markdown files in a folder Teg owns

The user must be able to inspect, correct, suppress and erase memories without special tools. Each memory is one small Markdown file in a folder that Teg owns, outside the user's notes. Its header gives the scope (personal or a named project), the status (confirmed, provisional or suppressed) and the Goal it came from. Chief writes and searches memories through the kernel, which runs ripgrep over the files and leaves out suppressed ones. Other Agents do not write Memory: they report findings to their Supervisor and receive relevant project memories in their Task brief.

## Considered Options

| Option | Why not |
| --- | --- |
| Notes inside the user's Obsidian vault | Agent-written text mixes into personal notes, and sync conflicts become possible. |
| Rows in the Record database | The user could inspect and correct them only through `teg` commands. |
| A search index beside the files | Not needed while ripgrep is fast enough. |

## Consequences

- Editing or deleting a file with any editor is a valid correction.
- Erasing a memory deletes its file. The kernel then offers to delete the source Goal's stored summary and archived Conversations, and to replace the current Chief Conversation, any of which could otherwise reintroduce it.
- A suppressed memory stays on disk and is never returned by a search.
- The folder is outside every sandbox, so Chief cannot read it except through the kernel.
