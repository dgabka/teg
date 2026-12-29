# Execution permissions do not grant governance authority

No Agent may exercise a user-only action, directly or indirectly, regardless of its Role or execution permissions. Refuse any permission for which Teg cannot enforce that separation. The explicitly authorized Supervisor waiver of a forge Gate under GOV-5 is unchanged.

This decision supersedes ADR 0021. The sandbox runtime cannot selectively grant local sockets: enabling them would expose the user socket or other host services that can act outside the sandbox. Teg therefore rejects `localSockets: true` for every Role. The Agent-to-kernel channel continues to use the launcher's inherited descriptor.

A Record containing an older launch specification with the grant prevents startup before either command socket opens. The kernel does not rewrite the specification, discard work or resume the Agent. Socket-dependent tools are unavailable within Agents.
