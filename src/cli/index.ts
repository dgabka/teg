import { createConnection } from "node:net";
import { resolve } from "node:path";
import type { Static, TSchema } from "@sinclair/typebox";
import { tegPaths } from "../paths.ts";
import { acceptGoalResponse, attemptFailureText, createGoalResponse, encode, lines, messages, raiseLimitResponse, receive, reviewCycleStopText, statusResponse, validate, version, waiveForgeGateResponse, waiveMilestoneGateResponse } from "../protocol/index.ts";
import type { Status } from "../protocol/index.ts";

async function request<T extends TSchema>(command: object, schema: T, limit?: number): Promise<Static<T>> {
  const socket = createConnection(tegPaths().userSocket);
  socket.setTimeout(5000, () => socket.destroy(new Error("Teg request timed out")));
  try {
    socket.write(encode(command));
    return await receive(schema, lines(socket, limit));
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ECONNREFUSED") throw new Error("Teg kernel is not running (user socket unavailable)");
    throw error;
  } finally { socket.destroy(); }
}

function printStatus({ goals, operations, tasks, agents, keptWorkspaces, probe }: Status) {
  console.log("Goals:");
  for (const goal of goals) {
    console.log(`  ${goal.id}: ${goal.state} | Title: ${goal.title} | Task: ${goal.taskId} | Result commit: ${goal.resultCommit ?? "—"} | Branch: ${goal.delivery?.branch ?? "—"} | Teg checkout: ${goal.delivery?.checkout ?? "—"}`);
    if (goal.deliveryError !== undefined) console.log(`    Branch delivery failed: ${JSON.stringify(goal.deliveryError)} | retry scheduled`);
    printAcceptance(goal.id, goal.acceptCommits);
  }
  if (operations?.length) {
    console.log("Operations:");
    for (const operation of operations) {
      console.log(`  ${operation.id}: ${operation.state} | Goal: ${operation.goalId} | Title: ${operation.title} | Definition: ${operation.definition} | Director: ${operation.directorId}`);
      if (operation.composedDefinition) {
        const { director, planner, staffing, gates, reviewCycleLimit } = operation.composedDefinition;
        console.log(`    Composed definition | Director: ${director} | Planner: ${planner} | Staffing: ${JSON.stringify(staffing)} | Review-cycle Limit: ${reviewCycleLimit}`);
        for (const gate of gates) console.log(`    Gate: ${JSON.stringify(gate)}`);
      }
      printAcceptance(operation.goalId, operation.acceptCommits);
      for (const repository of operation.repositories) {
        const checkout = repository.checkoutError ? `Checkout failed: ${repository.checkoutError}`
          : repository.startCommit ? `${repository.baseBranch} at ${repository.startCommit}` : "Checkout pending";
        console.log(`    Repository: ${JSON.stringify(repository.address)} | ${repository.deliveryKind} | ${checkout}`);
        if (repository.localBranch) {
          const { branch, commit, checkout, error } = repository.localBranch;
          console.log(`      Local branch: ${branch} at ${commit} | ${checkout ?? (error ? error + "; retry scheduled" : "pending")}`);
        }
        printForgeDelivery(repository, line => console.log("  " + line));
      }
      for (const gate of operation.nonApplicableGates) console.log(`    Command Gate does not apply: ${JSON.stringify(gate)}`);
      const operationTasks = tasks.filter(task => task.operationId === operation.id);
      for (const task of operationTasks) if (!task.planTask) printTask(task, "  ");
      if (operation.planVersion !== undefined) console.log(`    Plan version ${operation.planVersion} accepted`);
      for (const milestone of operation.milestones ?? []) {
        console.log(`    Milestone ${milestone.position}: ${JSON.stringify(milestone.name)}`);
        for (const task of operationTasks) if (task.planTask?.milestone === milestone.position) printTask(task, "    ");
        console.log(`      State: ${milestone.state}`);
        for (const { repository, base } of milestone.bases ?? []) console.log(`      Base: ${JSON.stringify(repository)} at ${base}`);
        const { round } = milestone;
        if (!round) continue;
        console.log(`      Round ${round.number}: ${round.state} (${round.number} ${round.number === 1 ? "round" : "rounds"} total)`);
        if (milestone.reviewCycleStop) {
          const { cause, limit, commits } = milestone.reviewCycleStop;
          console.log(`      Stopped at the review-cycle Limit (cycles used: ${round.number}; Limit: ${limit}): ${reviewCycleStopText[cause]}.`);
          const next = Math.max(limit, round.number) + 1;
          if (Number.isSafeInteger(next)) console.log(`        teg raise-limit ${operation.goalId} ${next} ${commits.join(" ")}`);
        }
        for (const { repository, commit } of round.heads) console.log(`        Head: ${JSON.stringify(repository)} at ${commit}`);
        const waived = new Set(round.waivers?.map(({ gate }) => gate));
        const failed = new Set<string>();
        for (const { gate, author, at } of round.waivers ?? []) {
          console.log(`        Gate ${JSON.stringify(gate)}: waived by ${author} at ${new Date(at).toISOString()} for these heads`);
        }
        for (const gate of round.waitingForVerdicts) console.log(`        Verdict Gate ${JSON.stringify(gate)}: waiting`);
        for (const { gate, result } of round.verdicts ?? []) if (result && !waived.has(gate)) {
          if (result !== "accept") failed.add(gate);
          console.log(`        Verdict Gate ${JSON.stringify(gate)}: ${result === "accept" ? "passed" : "failed"}`);
        }
        for (const gate of round.unresolvedRepositories) console.log(`        Command Gate ${JSON.stringify(gate)}: repository identity unavailable`);
        for (const gate of round.carriedPasses ?? []) console.log(`        Gate ${JSON.stringify(gate)}: passed at these heads in an earlier round`);
        for (const { gate, repository, commit, evidence } of round.runs) {
          if (waived.has(gate)) continue;
          const result = evidence?.result;
          if (result && ("timedOut" in result || result.exitCode !== 0)) failed.add(gate);
          const outcome = !result ? "pending" : "timedOut" in result ? "failed (time limit reached)"
            : result.exitCode === 0 ? "passed" : `failed (exit code ${result.exitCode})`;
          console.log(`        Command Gate ${JSON.stringify(gate)}: ${outcome} | ${JSON.stringify(repository)} at ${commit}`);
        }
        if (milestone.state === "reached" && round.state === "failed") {
          const commits = round.heads.map(head => head.commit).join(" ");
          for (const gate of failed) {
            const quoted = "'" + gate.replaceAll("'", "'\\''") + "'";
            console.log(`        teg waive ${operation.goalId} ${commits} --gate ${quoted}`);
          }
        }
      }
    }
  }
  console.log("Tasks:");
  for (const task of tasks) if (task.operationId === undefined) printTask(task);

  function printAcceptance(goalId: string, commits: string[] | undefined) {
    if (commits) console.log(`    teg accept ${[goalId, ...commits].join(" ")}`);
  }
  function printTask(task: Status["tasks"][number], indent = "") {
    const print = (line: string) => console.log(indent + line);
    const error = task.checkoutError ? ` | Checkout error: ${task.checkoutError}` : "";
    const attempt = task.reportedResult || task.outcome
      ? ` | Reported: ${task.reportedResult ?? "—"} | Outcome: ${task.outcome ?? "—"}` : "";
    const plan = task.planTask ? ` | Key: ${JSON.stringify(task.planTask.key)} | Repository: ${JSON.stringify(task.planTask.repository)}` : "";
    print(`  ${task.id}: ${task.state} | Role: ${task.role}${plan} | Agent: ${task.agentId ?? "—"} | Attempt: ${task.attemptId ?? "—"} | Result commit: ${task.resultCommit ?? "—"}${error}${attempt} | Base branch: ${task.baseBranch ?? "—"} | Start commit: ${task.startCommit ?? "—"}`);
    if (task.failureReason) print(`    Attempt failed: ${attemptFailureText[task.failureReason]}`);
    printForgeDelivery(task, print);
  }
  function printForgeDelivery(task: Pick<Status["tasks"][number], "push" | "pullRequest">, print: (line: string) => void) {
    if (task.push) {
      const { branch, commit, state } = task.push;
      const detail = { pending: "pending", pushed: "pushed", retrying: "Git push failed; retry scheduled",
        stopped: "stopped; the remote branch was changed or deleted outside Teg" };
      print(`    GitHub delivery: ${branch} at ${commit} | ${detail[state]}`);
    }
    const pr = task.pullRequest;
    const gate = pr && "forgeGate" in pr && pr.forgeGate ? ` | forge Gate ${pr.forgeGate}` : "";
    if (pr && "url" in pr) print(`    Pull request: ${pr.url} | ${pr.state}${gate}`);
    else if (pr?.state === "pending") print("    Pull request: pending");
    else if (pr) print(`    Pull request: ${pr.error} | ${pr.state === "retrying" ? "retry scheduled" : "stopped"}${gate}`);
    if (pr && "forgeGateError" in pr) print(`      CI read failed: ${pr.forgeGateError} | retry scheduled`);
    if (pr && "forgeGateWaiver" in pr) {
      const waiver = pr.forgeGateWaiver;
      const author = waiver.author === "director" ? `Director ${waiver.directorId}` : "user";
      const reason = waiver.author === "director" ? `: ${JSON.stringify(waiver.reason)}` : "";
      print(`      Waived by ${author} at ${new Date(waiver.at).toISOString()} for ${waiver.commit}${reason}`);
    }
    if (pr && "forgeRerun" in pr && pr.forgeRerun) {
      const rerun = pr.forgeRerun;
      const error = "error" in rerun && rerun.error ? ` | ${rerun.error}` : "";
      print(`      CI rerun ${rerun.state}${error}`);
    }
    if (pr && "forgeGateFailure" in pr) {
      const { reason, results } = pr.forgeGateFailure;
      if (reason === "first-result-timeout") print("      No CI result arrived before the first-result limit");
      if (reason === "completion-timeout") print("      CI did not finish before the completion limit");
      for (const { name, url } of results) print(`      ${JSON.stringify(name)}: ${JSON.stringify(url)}`);
    }
  }
  console.log("Agents:");
  for (const agent of agents) {
    const error = agent.launchRetry ? ` | Login error: ${agent.launchRetry.error} | Next try: ${new Date(agent.launchRetry.nextAt).toISOString()}`
      : agent.launchError ? ` | Error: ${agent.launchError}` : "";
    const renewal = agent.renewalError === undefined ? "" : ` | Renewal error: ${agent.renewalError}`;
    console.log(`  ${agent.agentId}: ${agent.state} | Launch: ${agent.launchNumber}${error} | Role kind: ${agent.roleKind}${renewal}`);
  }
  if (keptWorkspaces.length) {
    console.log("Kept Workspaces:");
    for (const { path, branch, agentId, changes } of keptWorkspaces) {
      console.log(`  ${path} | Branch: ${branch} | Agent: ${agentId}`);
      for (const change of changes) console.log(`    ${JSON.stringify(change)}`);
    }
  }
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
    const [command, ...args] = process.argv.slice(2);
    if (command === "status" && args.length === 0) {
      // A full status snapshot can be larger than an Agent frame.
      const reply = await request({ version, kind: "status-request" }, statusResponse, Infinity);
      if (reply.kind === "reject") throw new Error(reply.reason);
      printStatus(reply);
    } else if (command === "accept" && args.length >= 1) {
      const [goalId, ...commits] = args;
      const reply = await request({ version, kind: "accept-goal", goalId, commits }, acceptGoalResponse);
      if (reply.kind === "reject") throw new Error(reply.reason);
      console.log(`Goal ${reply.goalId} accepted`);
    } else if (command === "waive" && args.length >= 3 && args.at(-2) === "--gate") {
      const [goalId, ...commits] = args.slice(0, -2);
      const gate = args.at(-1)!;
      const reply = await request({ version, kind: "waive-milestone-gate", goalId, gate, commits }, waiveMilestoneGateResponse);
      if (reply.kind === "reject") throw new Error(reply.reason);
      console.log(`Goal ${reply.goalId}: Gate ${JSON.stringify(reply.gate)} waived for ${reply.commits.join(" ")}`);
    } else if (command === "waive" && args.length === 2) {
      const [goalId, commit] = args;
      const reply = await request({ version, kind: "waive-forge-gate", goalId, commit }, waiveForgeGateResponse);
      if (reply.kind === "reject") throw new Error(reply.reason);
      console.log(`Goal ${reply.goalId}: forge Gate waived for ${reply.commit}`);
    } else if (command === "raise-limit" && args.length >= 2) {
      const [goalId, count, ...commits] = args;
      const cycles = /^[0-9]+$/.test(count) ? Number(count) : NaN;
      if (!Number.isSafeInteger(cycles) || cycles < 1) throw new Error("CYCLES must be a positive integer");
      const reply = await request({ version, kind: "raise-limit", goalId, cycles, commits }, raiseLimitResponse);
      if (reply.kind === "reject") throw new Error(reply.reason);
      console.log(`Goal ${reply.goalId}: review-cycle Limit raised to ${reply.cycles}`);
    } else if (command === "dev-create-task" && (args.length === 4 || args.length === 5)) {
      const [role, address] = args;
      const [branch, instructions] = args.slice(-2);
      const startCommit = args.length === 5 ? args[2] : undefined;
      // Resolve local paths in the caller's shell, not the kernel's working directory.
      const source = address && !/^[^/]+:/.test(address) ? resolve(address) : address;
      const title = instructions.split(/\r?\n/, 1)[0];
      const goal = validate(messages.createGoal, { version, kind: "create-goal", title, role, instructions,
        repository: { address: source, branch, ...(startCommit === undefined ? {} : { startCommit }) } });
      const reply = await request(goal, createGoalResponse);
      if (reply.kind === "reject") throw new Error(reply.reason);
      console.log(`Goal ${reply.goalId} created\nTask ${reply.taskId} created`);
    } else {
      throw new Error("Usage: teg status | teg accept GOAL [COMMIT...] | teg waive GOAL COMMIT | teg waive GOAL COMMIT... --gate NAME | teg raise-limit GOAL CYCLES COMMIT...");
    }
  } catch (error) {
    console.error(`teg: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
