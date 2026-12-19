# Agents reach no local socket unless their Role grants it

With local sockets allowed, a sandboxed process connected to the Rex server's socket. An Agent could then open a pane and run commands outside its sandbox, and the same holds for Docker and the system bus. Agents therefore reach no local socket by default. Their channel to the kernel is a descriptor inherited from the launcher, which needs none. A Role can be granted local sockets, for example to use Docker, and its Agents are then as trusted as an unsandboxed process.

## Considered Options

| Option | Why not |
| --- | --- |
| Local sockets for every Agent | A single mistaken `rex` or `docker` command leaves the sandbox. |
| Hide known sockets one by one | A socket that was not listed stays reachable. On macOS, hiding a socket's directory did not stop a connection to it. |

## Consequences

- Tools that need only credentials and the network, such as `kubectl` and the AWS CLI, are unaffected. What they can do depends on the credential the Role grants.
- Agents without the grant cannot use the `rex` skill.
- On Linux the grant opens every local socket, because the sandbox runtime cannot filter them by path there.
