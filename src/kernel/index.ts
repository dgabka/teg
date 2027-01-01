import { maxFrameBytes, version } from "../protocol/index.ts";
import type { AcceptGoalRequest, GoalsReply, JournalReport, LaunchIdentity, OperationStarted, RaiseLimitRequest, ReportOutcome, SandboxProbeResult, Status, WaiveForgeGateRequest, WaiveMilestoneGateRequest } from "../protocol/index.ts";
import type { BranchDelivery, CheckoutResult, CommandGateResult, CopyCommitResult, DraftResult, ForgeLogTails, ModelTokenResult, PullRequestResult, PushResult, RecordStore, RerunResult, Workspace, WorkspaceMove, WorkspaceRemoval } from "../record/index.ts";
import { acceptGoal, agentBlockClosed, agentDisconnected, workspaceRemovalFinished } from "./commands/accept-goal.ts";
import { recoverAgents, requestIdleStops, resumeWaitingAgents, stopBlockClosed, stopDisconnected } from "./commands/agent-stop.ts";
import { commandGateFinished, waiveMilestoneGate } from "./commands/command-gate.ts";
import { acknowledgeMessage, dispatch, messageSent } from "./commands/dispatch.ts";
import { ciReadFinished, ciRerunFinished, forgeLogsFetched, waiveForgeGate } from "./commands/forge-gate.ts";
import { blockCreated, ensureChief, hello, launch } from "./commands/launch.ts";
import { preparePlanningTasks, remainingNonApplicableGates } from "./commands/operation.ts";
import { dispatchPlanTasks, workspaceMoved } from "./commands/plan-execution.ts";
import { prepareDeliveries, pullRequestChecked } from "./commands/delivery.ts";
import { discussionTarget } from "./commands/read-discussion.ts";
import type { ReportPreflight } from "./commands/report-outcome.ts";
import { authenticationRejection, modelTokenFinished, prepareAuthenticatedBlock, recoverFailedLaunches, renewModelTokens, retryLaunchLogins, waitingLaunchRetries } from "./commands/model-token.ts";
import { applyReport, branchDelivered, copyCommitFinished, pullRequestDraftFinished, pullRequestFinished, pushBranchFinished, reportOutcome, workflowsInspected } from "./commands/report-outcome.ts";
import { ok, reject } from "./commands/result.ts";
import { raiseLimit } from "./commands/review-cycle-limit.ts";
import { requestSandboxProbe, sandboxProbeFinished } from "./commands/sandbox-probe.ts";
import { checkoutFinished, createGoal, requestWorkspace, workspaceCreated } from "./commands/task.ts";
import type { CreateGoal } from "./commands/task.ts";
import type { KernelOptions, Launch } from "./commands/launch.ts";
import type { CIReadResult } from "./ports.ts";

export { parseConfiguration } from "./configuration.ts";
export type { OperationDefinition } from "./configuration.ts";
export { minimumValidityMs } from "./commands/model-token.ts";
export { agentConfinement } from "./commands/launch.ts";
export type { KernelOptions, Launch } from "./commands/launch.ts";
export type { CreateGoal } from "./commands/task.ts";
export type { CIReadResult, CIResult, Clock, Forge, ForgePullRequest, Git, Host, ModelLogin, Sandbox } from "./ports.ts";

export function createKernel(record: RecordStore, options: KernelOptions) {
  let probeId: string | undefined;
  function launchesAllowed() {
    const probe = record.sandboxProbe();
    return probe !== undefined && probe.id === probeId && probe.result?.runtimeVersion != null &&
      probe.result.failures.length === 0;
  }
  return {
    status: (): Status => {
      const withAcceptance = <T extends { state: string }>(item: T, goalId: string) =>
        item.state === "ready" ? { ...item, acceptCommits: record.deliveredCommits(goalId) } : item;
      const operations = record.operationStatuses().map(operation => {
        if (operation.nonApplicableGates.length) operation.nonApplicableGates =
          remainingNonApplicableGates(record.operation(operation.id)!, record.operationWorkRepositories(operation.id));
        return withAcceptance(operation, operation.goalId);
      });
      const retries = new Map(waitingLaunchRetries(record).map(({ agentId, retry }) => [agentId, retry]));
      return {
        ...(operations.length && { operations }),
        goals: record.goalStatuses().map(goal => withAcceptance(goal, goal.id)), tasks: record.taskStatuses().map(task => {
          const push = record.pushStatus(task.id);
          const pullRequest = record.pullRequestStatus(task.id);
          return { ...task, ...(push && { push }), ...(pullRequest && { pullRequest }) };
        }), agents: record.agentStatuses().map(agent => {
          const launchRetry = retries.get(agent.agentId);
          return launchRetry ? { ...agent, launchRetry } : agent;
        }),
        keptWorkspaces: record.keptWorkspaces(), probe: record.sandboxProbe()?.result ?? null,
      };
    },
    discussionTarget: (identity: LaunchIdentity, repository?: string) =>
      record.transaction(tx => discussionTarget(tx, identity, repository, options)),
    listGoals({ agentId, launchNumber }: LaunchIdentity, includeOperationDefinitions = false, includeOperations = false) {
      const agent = record.agent(agentId);
      if (agent?.launchNumber !== launchNumber) return reject("launch-mismatch");
      if (agent.roleKind !== "chief") return reject("invalid-message");
      const reply: GoalsReply = { version, kind: "goals-reply", roles: [], goals: [], truncated: false };
      const tooLarge = () => Buffer.byteLength(JSON.stringify(reply)) > maxFrameBytes;
      // Previous-release extensions validate the reply without this field.
      if (includeOperationDefinitions) reply.operationDefinitions = [];
      if (includeOperations) reply.operations = [];
      for (const [name, role] of options.roles) {
        if (role.kind && role.kind !== "specialist") continue;
        reply.roles.push(name);
        if (tooLarge()) { reply.roles.pop(); reply.truncated = true; break; }
      }
      const tasks = new Map(record.taskStatuses().map(task => [task.id, task]));
      for (const goal of record.goalStatuses()) {
        if (goal.state === "accepted") continue;
        const { failureReason: _, operationId: _operationId, ...task } = tasks.get(goal.taskId)!;
        const summary = task.attemptId ? record.attempt(task.attemptId)?.reported?.summary ?? null : null;
        const push = record.pushStatus(task.id);
        const pullRequest = record.pullRequestStatus(task.id);
        const url = record.pullRequestUrl(task.id);
        reply.goals.push({ ...goal, state: goal.state, summary, task: { ...task, ...(push && { push }),
          ...(pullRequest && { pullRequest: { state: pullRequest.state, ...(url !== undefined && { url }),
            ...("forgeGate" in pullRequest && { forgeGate: pullRequest.forgeGate }) } }) } });
        if (tooLarge()) { reply.goals.pop(); reply.truncated = true; break; }
      }
      if (reply.operations) {
        for (const { nonApplicableGates: _, milestones: _milestones, composedDefinition: _composedDefinition, state, ...operation } of record.operationStatuses(false)) {
          if (state === "accepted") continue;
          // Older extensions only understand the planning/running projection.
          const legacyState = state === "planning" ? "planning" : "running";
          const taskCounts = { pending: 0, ready: 0, assigned: 0, done: 0, failed: 0 };
          if (legacyState === "running") {
            for (const task of tasks.values()) {
              if (task.operationId === operation.id && task.planTask && task.state !== "cancelled") taskCounts[task.state]++;
            }
          }
          reply.operations.push({ ...operation, state: legacyState, ...(legacyState === "running" && { taskCounts }) });
          if (tooLarge()) { reply.operations.pop(); reply.truncated = true; break; }
        }
      }
      if (reply.operationDefinitions) {
        for (const definition of options.operationDefinitions ?? []) {
          reply.operationDefinitions.push({ ...definition, gates: definition.gates.map(gate => {
            if (gate.kind === "command") {
              const { timeoutMs: _, ...summary } = gate;
              return summary;
            }
            const { name, kind, role } = gate;
            return { name, kind, role };
          }) });
          if (tooLarge()) { reply.operationDefinitions.pop(); reply.truncated = true; break; }
        }
      }
      return ok(reply);
    },
    launchesAllowed,
    pendingEffects: () => record.pendingEffects(options.clock.now()),
    recoverAgents: () => record.transaction(tx => recoverAgents(tx, options)),
    requestIdleStops: () => record.transaction(tx => requestIdleStops(tx, options)),
    resumeWaitingAgents: (connected: readonly string[]) => record.transaction(tx => {
      if (!launchesAllowed()) return reject("sandbox-probe-failed");
      retryLaunchLogins(tx, connected, options.clock);
      return resumeWaitingAgents(tx, connected, options);
    }),
    stopBlockClosed: (identity: LaunchIdentity) => record.transaction(tx => stopBlockClosed(tx, identity, options)),
    stopDisconnected: (identity: LaunchIdentity) => record.transaction(tx => stopDisconnected(tx, identity, options)),
    requestSandboxProbe() {
      const intent = record.transaction(tx => requestSandboxProbe(tx, options.clock, options.newId));
      probeId = intent.value;
      return intent;
    },
    sandboxProbeFinished: (id: string, result: SandboxProbeResult) =>
      record.transaction(tx => sandboxProbeFinished(tx, id, result, options.clock)),
    createGoal: (input: CreateGoal) => record.transaction(tx => createGoal(tx, input, options)),
    acceptGoal: (input: AcceptGoalRequest) => record.transaction(tx => acceptGoal(tx, input, options)),
    waiveForgeGate: (input: WaiveForgeGateRequest) => record.transaction(tx => waiveForgeGate(tx, input, options)),
    waiveMilestoneGate: (input: WaiveMilestoneGateRequest) => record.transaction(tx => waiveMilestoneGate(tx, input, options)),
    raiseLimit: (input: RaiseLimitRequest) => record.transaction(tx => raiseLimit(tx, input, options)),
    agentBlockClosed: (agentId: string) => record.transaction(tx => agentBlockClosed(tx, agentId, options)),
    agentDisconnected: (agentId: string) => record.transaction(tx => agentDisconnected(tx, agentId, options)),
    workspaceRemovalFinished: (id: string, result: WorkspaceRemoval) =>
      record.transaction(tx => workspaceRemovalFinished(tx, id, result, options)),
    checkoutFinished: (id: string, result: CheckoutResult) => record.transaction(tx => checkoutFinished(tx, id, result, options)),
    reportOutcome: (identity: LaunchIdentity, input: ReportOutcome) =>
      record.transaction(tx => reportOutcome(tx, identity, input, options)),
    needsOperationIdentification: ({ agentId, launchNumber }: LaunchIdentity, input: Extract<JournalReport, { kind: "start-operation" }>) =>
      record.transaction(tx => ok(launchesAllowed() && tx.agent(agentId)?.launchNumber === launchNumber &&
        input.sequence > (tx.lastAppliedReport(agentId) ?? 0) &&
        (input.composedDefinition !== undefined || (options.operationDefinitions?.some(definition => definition.name === input.definition) ?? false)))).value,
    operationBranches: ({ agentId, launchNumber }: LaunchIdentity, input: Extract<JournalReport, { kind: "report-operation-outcome" | "deliver-again" }>) =>
      record.transaction(tx => {
        if (tx.agent(agentId)?.launchNumber !== launchNumber || input.sequence <= (tx.lastAppliedReport(agentId) ?? 0)) return ok([]);
        const prepared = prepareDeliveries(tx, agentId, input);
        return ok(prepared.ok ? prepared.value.filter(entry => entry.checkBranch).map(({ repository, branch }) => ({ repository, branch })) : []);
      }).value,
    applyReport: (identity: LaunchIdentity, input: JournalReport, identified?: ReportPreflight) =>
      record.transaction(tx => applyReport(tx, identity, input, options, identified, launchesAllowed())),
    operationReceiptFile(result: Extract<OperationStarted, { nonApplicableGatesFile: string }>) {
      const operation = record.operation(result.operationId);
      if (!operation || operation.goalId !== result.goalId) throw new Error("Operation receipt missing its recorded Gate names");
      return { name: result.nonApplicableGatesFile, text: JSON.stringify(operation.nonApplicableGates, null, 2) };
    },
    commandGateFinished: (id: string, commit: string, result: CommandGateResult) =>
      record.transaction(tx => commandGateFinished(tx, id, commit, result, options)),
    copyCommitFinished: (id: string, result: CopyCommitResult) =>
      record.transaction(tx => copyCommitFinished(tx, id, result, options)),
    branchDelivered: (id: string, result: BranchDelivery | { error: string }) =>
      record.transaction(tx => branchDelivered(tx, id, result, options)),
    pushBranchFinished: (id: string, result: PushResult) =>
      record.transaction(tx => pushBranchFinished(tx, id, result, options)),
    pullRequestFinished: (id: string, result: PullRequestResult) =>
      record.transaction(tx => pullRequestFinished(tx, id, result, options)),
    workflowsInspected: (id: string, files: readonly (string | null)[]) =>
      record.transaction(tx => workflowsInspected(tx, id, files, options)),
    pullRequestChecked: (id: string, readAt: number, reply: Parameters<typeof pullRequestChecked>[3]) =>
      record.transaction(tx => pullRequestChecked(tx, id, readAt, reply, options)),
    ciReadFinished: (id: string, readAt: number, reply: CIReadResult) =>
      record.transaction(tx => ciReadFinished(tx, id, readAt, reply, options)),
    ciRerunFinished: (id: string, rerunId: string, results: readonly RerunResult[]) =>
      record.transaction(tx => ciRerunFinished(tx, id, rerunId, results, options)),
    forgeLogsFetched: (id: string, tails: ForgeLogTails) =>
      record.transaction(tx => forgeLogsFetched(tx, id, tails, options)),
    pullRequestDraftFinished: (id: string, draft: boolean, result: DraftResult) =>
      record.transaction(tx => pullRequestDraftFinished(tx, id, draft, result, options)),
    preparePlanningTasks: () => record.transaction(tx => preparePlanningTasks(tx, options)),
    dispatchPlanTasks: () => record.transaction(tx => launchesAllowed()
      ? dispatchPlanTasks(tx, options) : reject("sandbox-probe-failed")),
    dispatch: (taskId: string, connected: readonly string[]) => record.transaction(tx => launchesAllowed()
      ? dispatch(tx, taskId, connected, options) : reject("sandbox-probe-failed")),
    messageSent: (identity: LaunchIdentity, id: string) => record.transaction(tx => messageSent(tx, identity, id, options.clock)),
    acknowledgeMessage: (identity: LaunchIdentity, id: string) =>
      record.transaction(tx => acknowledgeMessage(tx, identity, id, options.clock)),
    requestWorkspace: (taskId: string, agentId: string) => record.transaction(tx => {
      const task = tx.task(taskId);
      return task ? requestWorkspace(tx, task, agentId) : reject("invalid-message");
    }),
    workspaceCreated: (id: string, workspace: Workspace) => record.transaction(tx => workspaceCreated(tx, id, workspace, options)),
    workspaceMoved: (id: string, result: WorkspaceMove) => record.transaction(tx => workspaceMoved(tx, id, result)),
    ensureChief: (connected: readonly string[]) => record.transaction(tx => launchesAllowed()
      ? ensureChief(tx, connected, options) : reject("sandbox-probe-failed")),
    launch: (input: Launch, launcherConnected = false) => record.transaction(tx => launchesAllowed()
      ? launch(tx, input, options, launcherConnected) : reject("sandbox-probe-failed")),
    prepareAuthenticatedBlock: (id: string) => record.transaction(tx => prepareAuthenticatedBlock(tx, id, options.clock)),
    modelTokenFinished: (id: string, result: ModelTokenResult) =>
      record.transaction(tx => modelTokenFinished(tx, id, result, options)),
    recoverFailedLaunches: () => record.transaction(tx => recoverFailedLaunches(tx, options)),
    renewModelTokens: (running: readonly string[]) =>
      record.transaction(tx => renewModelTokens(tx, running, options.clock, options.newId)),
    launchSpec({ agentId, launchNumber }: LaunchIdentity) {
      if (!launchesAllowed()) return reject("sandbox-probe-failed");
      const agent = record.agent(agentId);
      if (agent?.launchNumber !== launchNumber || agent.spec.confinement.localSockets || record.waitingForWorkspace(agentId) ||
        record.retirement(agentId) || record.stopPhase(agentId)) return reject("launch-mismatch");
      const rejection = authenticationRejection(record.launchModelStatus(agent));
      if (rejection) return reject(rejection);
      return agent.modelExpires !== null ? ok(agent.spec) : reject("launch-mismatch");
    },
    hello: (identity: LaunchIdentity) => record.transaction(tx => hello(tx, identity, options.clock)),
    blockCreated: (effectId: string, blockId: string) => record.transaction(tx => blockCreated(tx, effectId, blockId, options.clock)),
  };
}

export type Kernel = ReturnType<typeof createKernel>;
