# The kernel issues short-lived model tokens to Agents

The user's model logins are OAuth credentials that Pi refreshes and rewrites in one file. Sharing that file with every sandboxed Agent would let any Agent read or damage the logins, and many processes would refresh them at once. The kernel instead takes access tokens from the user's own Pi profile and writes them, without the refresh token, into each Agent's private Pi credential file. It renews them before they expire. Pi accepts such a file for `openai-codex` and `github-copilot`, and a running Pi reads the file again when it changes.

## Considered Options

| Option | Why not |
| --- | --- |
| Share the user's credential file, writable, with every Agent | Any Agent can read the refresh tokens or corrupt the file. |
| Set the token on each request from the extension | Pi's `openai-codex` provider reads the stored token before it sends anything, so a placeholder fails. |

## Consequences

- Only the kernel refreshes logins, one at a time.
- An Agent whose token expires while the kernel is down fails its next model request until the kernel returns.
- A provider whose access tokens cannot be used without their refresh token needs its own solution.
