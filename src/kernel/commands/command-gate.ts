import { isDeepStrictEqual } from "node:util";
import { messages, validate, version } from "../../protocol/index.ts";
import type { JournalReport } from "../../protocol/index.ts";
import type { CommandGateResult, Tx } from "../../record/index.ts";
import type { KernelOptions } from "./launch.ts";
import { repositoryKey } from "./operation.ts";
import { ok, reject } from "./result.ts";

const defaultTimeoutMs = 30 * 60 * 1000;
type Milestone = NonNullable<ReturnType<Tx["currentMilestone"]>>;

export function recordMilestoneBases(tx: Tx, operationId: string, milestone: Milestone) {
  if (!milestone.bases) tx.recordMilestoneBases(operationId, milestone.position, tx.milestoneBases(operationId, milestone.position));
}

export function verifyMilestone(tx: Tx, operationId: string, milestone: Milestone, options: KernelOptions, repeat?: { note?: string }) {
  const { position } = milestone;
  const latest = tx.latestGateRound(operationId, position);
  if (latest?.state === "running") return;
  const repositories = tx.operationWorkRepositories(operationId);
  const heads = repositories.map(({ repository, resultCommit }) => ({ repository: repository!, commit: resultCommit! }));
  // Done Tasks cannot move or be edited, so this also detects a fix that produced no commit.
  const doneTasks = segmentTasks(tx, operationId, position).filter(task => task.state === "done").length;
  const unchanged = latest && isDeepStrictEqual(latest.heads, heads);
  if (unchanged && latest.doneTasks === doneTasks && !repeat) {
    if (latest.state === "passed") tx.passVerifiedMilestone(operationId, position);
    return;
  }
  recordMilestoneBases(tx, operationId, milestone);
  const carriedPasses = new Set(unchanged ? latest.carriedPasses : []);
  if (unchanged) {
    const runs = tx.gateRuns(operationId, position, latest.number);
    const failed = new Set(runs.filter(run => !commandPassed(run)).map(run => run.request.gate));
    for (const { request: { gate } } of runs) if (!failed.has(gate)) carriedPasses.add(gate);
  }
  const { definition, nonApplicableGates, gateRepositories, goalId } = tx.operation(operationId)!;
  const gates = definition.gates.filter(gate => !carriedPasses.has(gate.name));
  const verdicts = gates.filter(gate => gate.kind === "verdict").map(gate => gate.name);
  const targets = gates.flatMap(gate => {
    if (gate.kind !== "command" || nonApplicableGates.includes(gate.name)) return [];
    if (gate.repository === undefined) return [{ gate, heads }];
    const address = Object.hasOwn(gateRepositories, gate.repository) ? gateRepositories[gate.repository] : gate.repository;
    const key = repositoryKey(address);
    const matching = heads.filter((head, index) => repositoryKey(head.repository) === key || repositories[index].address === address);
    // For old Records, an applicable Checkout alias has an unambiguous target only if there is one repository.
    return [{ gate, heads: matching.length || heads.length !== 1 ? matching : heads }];
  });
  // Do not pass an applicable Gate if an old Record has lost its target identity.
  const unresolved = targets.filter(target => !target.heads.length).map(target => target.gate.name);
  const round = tx.startGateRound(operationId, position, { heads, verdicts, unresolved, doneTasks,
    carriedPasses: [...carriedPasses], directorNote: repeat?.note });
  tx.appendEvent({ kind: "gate-round-started", goalId, at: options.clock.now() });
  for (const { gate, heads } of targets) {
    for (const { repository, commit } of heads) {
      tx.requestCommandGate({ kind: "run-command-gate", id: options.newId(), operationId, position, round, gate: gate.name,
        repository, commit, command: gate.command, timeoutMs: gate.timeoutMs ?? defaultTimeoutMs });
    }
  }
  finishGateRound(tx, operationId, milestone, options);
}

export function repeatFailedGates(tx: Tx, directorId: string, { operationId, note }: Extract<JournalReport, { kind: "repeat-failed-gates" }>,
  options: KernelOptions) {
  if (tx.operation(operationId)?.directorId !== directorId) return reject("invalid-message");
  const milestone = tx.currentMilestone(operationId);
  if (milestone?.state !== "reached" || tx.latestGateRound(operationId, milestone.position)?.state !== "failed") {
    return reject("gate-repeat-refused", "The current Milestone has no finished failed round.");
  }
  if (hasOpenTasks(tx, operationId, milestone.position)) return reject("gate-repeat-refused", "A fix Task is still open.");
  verifyMilestone(tx, operationId, milestone, options, { note });
  return ok(undefined);
}

export function commandGateFinished(tx: Tx, id: string, commit: string, result: CommandGateResult, options: KernelOptions) {
  const effect = tx.commandGateEffect(id);
  if (!effect || effect.request.commit !== commit) return reject("invalid-message");
  if (effect.evidence) return isDeepStrictEqual(effect.evidence.result, result) ? ok(undefined) : reject("invalid-message");
  const { operationId, position, round, repository } = effect.request;
  const current = tx.currentMilestone(operationId);
  const latest = tx.latestGateRound(operationId, position);
  if (current?.state !== "reached" || current.position !== position || latest?.number !== round || latest.state !== "running" ||
    !latest.heads.some(head => head.repository === repository && head.commit === commit)) return reject("invalid-message");
  const at = options.clock.now();
  tx.finishCommandGate(id, { at, result });
  tx.appendEvent({ kind: "command-gate-finished", goalId: tx.operation(operationId)!.goalId, at });
  finishGateRound(tx, operationId, current, options);
  return ok(undefined);
}

function finishGateRound(tx: Tx, operationId: string, { position, name }: Milestone, options: KernelOptions) {
  const round = tx.latestGateRound(operationId, position)!;
  if (round.waitingForVerdicts.length || round.unresolvedRepositories.length) return;
  const runs = tx.gateRuns(operationId, position, round.number);
  if (runs.some(run => !run.evidence)) return;
  const failures = runs.filter(run => !commandPassed(run));
  tx.finishGateRound(operationId, position, round.number, !failures.length);
  const { goalId, directorId } = tx.operation(operationId)!;
  tx.appendEvent({ kind: "gate-round-finished", goalId, at: options.clock.now() });
  if (!failures.length) {
    passVerifiedMilestone(tx, operationId, position);
    return;
  }
  const id = options.newId();
  const file = `gate-round-${id}.txt`;
  const outputs = failures.map(({ request, evidence }, index) => {
    const { result } = evidence!;
    const name = `gate-round-${id}-${index + 1}.txt`;
    const reason = "exitCode" in result ? `exit code ${result.exitCode}` : "time limit reached";
    return { name, text: result.tail, description: `${JSON.stringify(request.gate)} in ${JSON.stringify(request.repository)} at ${request.commit}: ${reason}. Output: ${name}` };
  });
  tx.requestMessage(directorId, validate(messages.operationNotice, {
    version, kind: "operation-notice", id, goalId, operationId, file,
    text: "Command Gate verification failed. Read the attached round report and output files.",
  }), [{ name: file, text: `Milestone ${JSON.stringify(name)}, round ${round.number}\n${outputs.map(output => output.description).join("\n")}\n` },
    ...outputs.map(({ name, text }) => ({ name, text }))]);
}

function passVerifiedMilestone(tx: Tx, operationId: string, position: number) {
  const round = tx.latestGateRound(operationId, position);
  if (round?.state !== "passed" || hasOpenTasks(tx, operationId, position)) return;
  const repositories = tx.operationWorkRepositories(operationId);
  if (repositories.length === round.heads.length && repositories.every(work =>
    round.heads.some(head => head.repository === work.repository && head.commit === work.resultCommit))) {
    tx.passVerifiedMilestone(operationId, position);
  }
}

function segmentTasks(tx: Tx, operationId: string, position: number) {
  return tx.planTasks(operationId).filter(task => task.planTask!.milestone === position);
}

function hasOpenTasks(tx: Tx, operationId: string, position: number) {
  return segmentTasks(tx, operationId, position).some(task => task.state !== "done" && task.state !== "cancelled");
}

function commandPassed({ evidence }: ReturnType<Tx["gateRuns"]>[number]) {
  return evidence && "exitCode" in evidence.result && evidence.result.exitCode === 0;
}
