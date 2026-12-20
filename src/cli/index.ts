import { createConnection } from "node:net";
import { tegPaths } from "../paths.ts";
import { encode, lines, messages, receive, version } from "../protocol/index.ts";
import type { Status } from "../protocol/index.ts";

async function status(): Promise<Status> {
  const socket = createConnection(tegPaths().userSocket);
  socket.setTimeout(5000, () => socket.destroy(new Error("Status query timed out")));
  try {
    socket.write(encode({ version, kind: "status-request" }));
    // The local kernel's snapshot can contain more than one Agent frame's worth of data.
    return await receive(messages.statusReply, lines(socket, Infinity));
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ECONNREFUSED") throw new Error("Teg kernel is not running (user socket unavailable)");
    throw error;
  } finally { socket.destroy(); }
}

function printStatus({ tasks, agents, probe }: Status) {
  console.log("Tasks:");
  for (const task of tasks) {
    console.log(`  ${task.id}: ${task.state} | Role: ${task.role} | Agent: ${task.agentId ?? "—"} | Attempt: ${task.attemptId ?? "—"} | Result commit: ${task.resultCommit ?? "—"}`);
  }
  console.log("Agents:");
  for (const agent of agents) console.log(`  ${agent.agentId}: ${agent.state} | Launch: ${agent.launchNumber}`);
  if (!probe) {
    console.log("Startup probe: no result yet");
  } else {
    const passed = probe.runtimeVersion !== null && probe.failures.length === 0;
    console.log(`Startup probe: ${passed ? "passed" : "failed"} (${probe.runtimeVersion ?? "runtime version unavailable"})`);
    for (const failure of probe.failures) console.log(`- ${failure}`);
  }
}

if (import.meta.main) {
  try {
    if (process.argv.length !== 3 || process.argv[2] !== "status") throw new Error("Usage: teg status");
    printStatus(await status());
  } catch (error) {
    console.error(`teg: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
