import { isDeepStrictEqual } from "node:util";
import { messages, validate, version } from "../../protocol/index.ts";
import type { JournalReport, ReportVerdict, WaiveMilestoneGateRequest } from "../../protocol/index.ts";
import type { CommandGateResult, Tx, VerdictResult } from "../../record/index.ts";
import type { KernelOptions } from "./launch.ts";
import { requestOperationNotice } from "./notice.ts";
import { requestOperationOutcome } from "./delivery.ts";
import { remainingNonApplicableGates, repositoryKey } from "./operation.ts";
import { ok, reject } from "./result.ts";
import { stopAtReviewCycleLimit } from "./review-cycle-limit.ts";

const defaultTimeoutMs = 30 * 60 * 1000;
type Milestone = NonNullable<ReturnType<Tx["currentMilestone"]>>;

export function recordMilestoneBases(tx: Tx, operationId: string, milestone: Milestone) {
  if (!milestone.bases) tx.recordMilestoneBases(operationId, milestone.position, tx.milestoneBases(operationId, milestone.position));
}

export function verifyMilestone(tx: Tx, operationId: string, milestone: Milestone, options: KernelOptions, repeat?: { note?: string }) {
  const { position } = milestone;
  const latest = tx.latestGateRound(operationId, position);
  if (latest?.state === "running" || tx.pendingAdditions(operationId).length) return;
  const repositories = tx.operationWorkRepositories(operationId);
  const heads = repositoryHeads(repositories);
  const unchanged = latest && isDeepStrictEqual(latest.heads, heads);
  const waivers = tx.gateWaivers(operationId, position, heads);
  // A waiver still holds if the open Tasks are cancelled or finish without changing the heads.
  if (unchanged && latest.state === "passed" && waivers.length) {
    passVerifiedMilestone(tx, operationId, milestone, options);
    return;
  }
  // Done Tasks cannot move or be edited, so this also detects a fix that produced no commit.
  const doneTasks = segmentTasks(tx, operationId, position).filter(task => task.state === "done").length;
  if (unchanged && latest.doneTasks === doneTasks && !repeat) {
    if (latest.state === "passed") passVerifiedMilestone(tx, operationId, milestone, options);
    return;
  }
  if (milestone.stopCause) return;
  if (latest && stopAtReviewCycleLimit(tx, operationId, milestone, latest.number,
    latest.state === "failed" ? "failed-round" : "open-tasks", options)) return;
  recordMilestoneBases(tx, operationId, milestone);
  const carriedPasses = new Set(unchanged ? latest.carriedPasses : []);
  if (unchanged) {
    const runs = tx.gateRuns(operationId, position, latest.number);
    const failed = new Set(runs.filter(run => !commandPassed(run)).map(run => run.request.gate));
    for (const { request: { gate } } of runs) if (!failed.has(gate)) carriedPasses.add(gate);
    for (const { gate, evidence } of tx.verdictTasks(operationId, position, latest.number)) {
      if (evidence && verdictPassed(evidence.result)) carriedPasses.add(gate);
    }
  }
  const operation = tx.operation(operationId)!;
  const { definition, gateRepositories, goalId } = operation;
  const nonApplicableGates = remainingNonApplicableGates(operation, repositories);
  const waived = new Set(waivers.map(waiver => waiver.gate));
  const gates = definition.gates.filter(gate => !carriedPasses.has(gate.name) && !waived.has(gate.name));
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
  ensureVerdictTasks(tx, operationId, position, options);
  for (const { gate, heads } of targets) {
    for (const { repository, commit } of heads) {
      tx.requestCommandGate({ kind: "run-command-gate", id: options.newId(), operationId, position, round, gate: gate.name,
        repository, commit, command: gate.command, timeoutMs: gate.timeoutMs ?? defaultTimeoutMs });
    }
  }
  finishGateRound(tx, operationId, milestone, options);
}

export function waiveMilestoneGate(tx: Tx, { goalId, gate, commits }: WaiveMilestoneGateRequest, options: KernelOptions) {
  if (!tx.goalById(goalId)) return reject("unknown-goal");
  const operationId = tx.operationIdForGoal(goalId);
  if (!operationId) return reject("no-milestone-round");
  const milestone = tx.currentMilestone(operationId);
  if (milestone?.state !== "reached") return reject("no-milestone-round");
  const { position } = milestone;
  const round = tx.latestGateRound(operationId, position);
  if (!round) return reject("no-milestone-round");
  if (round.state === "running") return reject("gate-round-running");
  const operation = tx.operation(operationId)!;
  if (!operation.definition.gates.some(candidate => candidate.name === gate)) return reject("unknown-gate");
  const heads = repositoryHeads(tx.operationWorkRepositories(operationId));
  const expected = heads.map(head => head.commit);
  if (commits.length < expected.length) return reject("commit-required");
  if (!isDeepStrictEqual([...commits].sort(), [...expected].sort()) || !isDeepStrictEqual(round.heads, heads)) return reject("commit-mismatch");
  const waived = new Set(tx.gateWaivers(operationId, position, heads).map(waiver => waiver.gate));
  if (waived.has(gate)) return reject("gate-already-waived");
  if (round.state !== "failed") return reject("gate-not-failed");
  const failed = new Set([
    ...tx.gateRuns(operationId, position, round.number).filter(run => run.evidence && !commandPassed(run)).map(run => run.request.gate),
    ...tx.verdictTasks(operationId, position, round.number).filter(verdict => verdict.evidence && !verdictPassed(verdict.evidence.result))
      .map(verdict => verdict.gate),
  ]);
  if (!failed.has(gate)) return reject("gate-not-failed");
  tx.recordGateWaiver(operationId, position, heads, gate, options.clock.now());
  waived.add(gate);
  if ([...failed].every(name => waived.has(name))) {
    tx.finishGateRound(operationId, position, round.number, true);
    if (hasOpenTasks(tx, operationId, position)) tx.reviewCycleStopAfterWaiving(operationId, position);
    else passVerifiedMilestone(tx, operationId, milestone, options);
  }
  return ok({ goalId, gate, commits: expected });
}

export function repeatFailedGates(tx: Tx, directorId: string, { operationId, note }: Extract<JournalReport, { kind: "repeat-failed-gates" }>,
  options: KernelOptions) {
  if (tx.operation(operationId)?.directorId !== directorId) return reject("invalid-message");
  const milestone = tx.currentMilestone(operationId);
  const round = milestone && tx.latestGateRound(operationId, milestone.position);
  if (milestone?.state !== "reached" || round?.state !== "failed") {
    return reject("gate-repeat-refused", "The current Milestone has no finished failed round.");
  }
  if (milestone.stopCause || round.number >= tx.reviewCycleLimit(operationId)) {
    return reject("gate-repeat-refused", "The review-cycle Limit has stopped this Milestone.");
  }
  if (tx.pendingAdditions(operationId).length) return reject("gate-repeat-refused", "A repository checkout is pending.");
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

export function ensureVerdictTasks(tx: Tx, operationId: string, position: number, options: KernelOptions) {
  const round = tx.latestGateRound(operationId, position)!;
  const existing = new Set(tx.verdictTasks(operationId, position, round.number).map(task => task.gate));
  for (const name of round.verdictGates) {
    if (existing.has(name)) continue;
    const { definition, instructions: request, goalId } = tx.operation(operationId)!;
    const gate = definition.gates.find(gate => gate.name === name);
    if (gate?.kind !== "verdict") throw new Error("Missing verdict Gate in the Operation definition");
    const bases = tx.currentMilestone(operationId)!.bases!;
    const ranges = round.heads.map(({ repository, commit }) => {
      const base = bases.find(base => base.repository === repository)?.base;
      if (!base) throw new Error("Verdict Gate has no Milestone base for a repository");
      return `${JSON.stringify(repository)}: ${base}..${commit}`;
    });
    const instructions = `Verdict Gate ${JSON.stringify(name)}, round ${round.number}. Examine every range below. Do not commit. ` +
      `Use report_verdict to accept or reject with findings, or report_task_outcome if blocked or failed.\n\n` +
      `Gate instructions:\n${gate.instructions}\n\nGoal request (${JSON.stringify(tx.goalById(goalId)!.title)}):\n${request}\n\n` +
      `Milestone ranges (base..head):\n${ranges.join("\n")}` +
      (round.directorNote ? `\n\nDirector's note:\n${round.directorNote}` : "");
    const taskId = options.newId();
    tx.insertTask({ id: taskId, operationId, role: gate.role, state: "ready", instructions });
    tx.insertVerdictTask(taskId, operationId, position, round.number, name);
    tx.appendEvent({ kind: "task-created", taskId, at: options.clock.now() });
  }
}

export function recordVerdict(tx: Tx, agentId: string, { attemptId, decision, findings }: ReportVerdict, options: KernelOptions) {
  const attempt = tx.attempt(attemptId);
  const task = attempt && tx.task(attempt.taskId);
  if (attempt?.agentId !== agentId || task?.attemptId !== attemptId) return reject("not-current-attempt");
  const verdict = tx.verdictTask(task.id);
  if (!verdict || tx.stopPhase(agentId) || tx.milestoneContributor(verdict.operationId, verdict.position, agentId)) return reject("invalid-message");
  if (verdict.evidence) return reject("already-reported");
  if (task.state !== "assigned") return reject("not-current-attempt");
  tx.finishOutcome(attemptId, "done");
  tx.appendEvent({ kind: "outcome-reported", taskId: task.id, agentId, at: options.clock.now() });
  finishVerdictTask(tx, verdict, { decision, findings }, options);
  return ok(undefined);
}

export function finishVerdictTask(tx: Tx, { taskId, operationId, position, round }: NonNullable<ReturnType<Tx["verdictTask"]>>,
  result: VerdictResult, options: KernelOptions) {
  const milestone = tx.currentMilestone(operationId);
  const current = tx.latestGateRound(operationId, position);
  if (milestone?.position !== position || current?.number !== round || current.state !== "running") {
    throw new Error("Verdict attempt does not belong to the running round");
  }
  tx.finishTask(taskId, "reason" in result ? "failed" : "done");
  tx.finishVerdictTask(taskId, result, options.clock.now());
  finishGateRound(tx, operationId, milestone, options);
}

function verdictPassed(result: VerdictResult) {
  return "decision" in result && result.decision === "accept";
}

function finishGateRound(tx: Tx, operationId: string, milestone: Milestone, options: KernelOptions) {
  const { position, name } = milestone;
  const round = tx.latestGateRound(operationId, position)!;
  const verdicts = tx.verdictTasks(operationId, position, round.number);
  if (verdicts.length !== round.verdictGates.length || verdicts.some(verdict => !verdict.evidence) || round.unresolvedRepositories.length) return;
  const runs = tx.gateRuns(operationId, position, round.number);
  if (runs.some(run => !run.evidence)) return;
  const failures = runs.filter(run => !commandPassed(run));
  const passed = !failures.length && verdicts.every(verdict => verdictPassed(verdict.evidence!.result));
  tx.finishGateRound(operationId, position, round.number, passed);
  const { goalId, directorId } = tx.operation(operationId)!;
  tx.appendEvent({ kind: "gate-round-finished", goalId, at: options.clock.now() });
  if (!passed || hasOpenTasks(tx, operationId, position)) {
    stopAtReviewCycleLimit(tx, operationId, milestone, round.number, passed ? "open-tasks" : "failed-round", options);
  } else passVerifiedMilestone(tx, operationId, milestone, options);
  if (passed && !verdicts.length) return;
  const id = options.newId();
  const file = `gate-round-${id}.txt`;
  const outputs = failures.map(({ request, evidence }, index) => {
    const { result } = evidence!;
    const name = `gate-round-${id}-${index + 1}.txt`;
    const reason = "exitCode" in result ? `exit code ${result.exitCode}` : "time limit reached";
    return { name, text: result.tail, description: `${JSON.stringify(request.gate)} in ${JSON.stringify(request.repository)} at ${request.commit}: ${reason}. Output: ${name}` };
  });
  const findings = verdicts.map(({ gate, evidence }) => {
    const result = evidence!.result;
    return `Verdict Gate ${JSON.stringify(gate)}: ${"reason" in result ? `failed\n${result.reason}` : `${result.decision}\n${result.findings}`}`;
  });
  tx.requestMessage(directorId, validate(messages.operationNotice, {
    version, kind: "operation-notice", id, goalId, operationId, file,
    text: verdicts.length ? `Gate verification ${passed ? "passed" : "failed"}. Read the attached round report.`
      : "Command Gate verification failed. Read the attached round report and output files.",
  }), [{ name: file, text: [`Milestone ${JSON.stringify(name)}, round ${round.number}`, ...outputs.map(output => output.description),
    ...findings, ""].join("\n") }, ...outputs.map(({ name, text }) => ({ name, text }))]);
}

function repositoryHeads(repositories: ReturnType<Tx["operationWorkRepositories"]>) {
  return repositories.map(({ repository, resultCommit }) => ({ repository: repository!, commit: resultCommit! }));
}

function passVerifiedMilestone(tx: Tx, operationId: string, { position, name }: Milestone, options: KernelOptions) {
  const round = tx.latestGateRound(operationId, position);
  if (round?.state !== "passed" || tx.pendingAdditions(operationId).length || hasOpenTasks(tx, operationId, position) ||
    !isDeepStrictEqual(round.heads, repositoryHeads(tx.operationWorkRepositories(operationId)))) return;
  tx.passVerifiedMilestone(operationId, position);
  requestOperationOutcome(tx, operationId, options);
  if (tx.gateWaivers(operationId, position, round.heads).length) {
    const { directorId, goalId } = tx.operation(operationId)!;
    requestOperationNotice(tx, { operationId, goalId }, `Milestone ${JSON.stringify(name)} passed with user-waived Gates.`, options, directorId);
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
