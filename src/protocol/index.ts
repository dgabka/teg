import { Type } from "@sinclair/typebox";
import type { Static, TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";

export const version = 1;
export const maxFrameBytes = 16 * 1024;
const id = Type.String({ minLength: 1, maxLength: 256 });
export const identitySchema = Type.Object({
  agentId: id,
  launchNumber: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
}, { additionalProperties: false });
export type LaunchIdentity = Static<typeof identitySchema>;

const launch = <K extends "launch-request" | "hello" | "hello-reply" | "agent-settled">(kind: K) => ({
  version: Type.Literal(version), kind: Type.Literal(kind), ...identitySchema.properties,
});
const exact = { additionalProperties: false };
export const roleKind = Type.Union([Type.Literal("chief"), Type.Literal("director"), Type.Literal("specialist")]);
const absolutePath = Type.String({ pattern: "^/[^\\u0000]+$" });
const sequence = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const commitId = Type.String({ pattern: "^(?:[0-9a-f]{40}|[0-9a-f]{64})$" });
const reportResult = Type.Union([Type.Literal("done"), Type.Literal("failed"), Type.Literal("blocked")]);
const copyRejection = Type.Union([Type.Literal("missing-commit"), Type.Literal("not-descendant"), Type.Literal("invalid-commit-metadata"),
  Type.Literal("invalid-commit-identity"), Type.Literal("invalid-commit-message")]);
export type CopyRejection = Static<typeof copyRejection>;
export const reportOutcome = Type.Object({
  attemptId: id,
  result: reportResult,
  summary: Type.String({ minLength: 1, maxLength: 1000 }),
  commit: Type.Optional(commitId),
}, exact);
const checkoutError = Type.Union([Type.Literal("repository-unavailable"), Type.Literal("missing-start-commit"),
  Type.Literal("no-default-branch"), Type.Literal("remote-branch-in-use"), Type.Literal("missing-git-identity")]);
export type CheckoutError = Static<typeof checkoutError>;
const attemptFailure = Type.Union([Type.Literal("kernel-restart"), Type.Literal("stopped-without-report"), Type.Literal("run-error"), Type.Literal("context-full")]);
export type AttemptFailure = Static<typeof attemptFailure>;
export const attemptFailureText: Record<AttemptFailure, string> = {
  "kernel-restart": "Kernel restarted before the Agent reported an outcome",
  "stopped-without-report": "Agent stopped without reporting an outcome",
  "run-error": "Agent run ended in an error",
  "context-full": "Agent run ended in an error: model context is full",
};
const taskState = Type.Union([Type.Literal("pending"), Type.Literal("ready"), Type.Literal("assigned"),
  Type.Literal("done"), Type.Literal("failed"), Type.Literal("cancelled")]);
export type TaskState = Static<typeof taskState>;
const sandboxProbeResult = Type.Object({
  runtimeVersion: Type.Union([Type.String(), Type.Null()]), failures: Type.Array(Type.String()),
}, exact);
export const modelCombination = Type.Object({
  provider: Type.Union([Type.Literal("openai-codex"), Type.Literal("github-copilot")]),
  id: Type.String({ pattern: "^[^\\u0000\\s]+$" }),
  thinking: Type.Union([Type.Literal("off"), Type.Literal("minimal"), Type.Literal("low"), Type.Literal("medium"),
    Type.Literal("high"), Type.Literal("xhigh"), Type.Literal("max")]),
}, exact);
const rejectionReason = Type.Union([Type.Literal("invalid-message"), Type.Literal("launch-mismatch"),
  Type.Literal("sandbox-probe-failed"), Type.Literal("model-login-failed"),
  Type.Literal("not-current-attempt"), Type.Literal("already-reported"),
  Type.Literal("invalid-plan"), Type.Literal("use-submit-plan"), Type.Literal("use-report-verdict"), Type.Literal("plan-not-pending"), Type.Literal("plan-version-mismatch"),
  Type.Literal("gate-repeat-refused"), Type.Literal("milestone-not-stopped"), Type.Literal("limit-not-increased"),
  Type.Literal("no-milestone-round"), Type.Literal("gate-round-running"), Type.Literal("unknown-gate"),
  Type.Literal("gate-not-failed"), Type.Literal("gate-already-waived"),
  Type.Literal("invalid-title"), Type.Literal("pull-request-summary-mentions-teg-or-id"),
  Type.Literal("invalid-branch"), Type.Literal("branch-in-use"), Type.Literal("repository-unavailable"),
  Type.Literal("operation-not-deliverable"), Type.Literal("invalid-deliveries"),
  Type.Literal("unknown-goal"), Type.Literal("goal-not-ready"), Type.Literal("goal-already-accepted"),
  Type.Literal("commit-required"), Type.Literal("commit-mismatch"), Type.Literal("unexpected-commit"), Type.Literal("ci-not-rerunnable"),
  Type.Literal("forge-gate-unavailable"), Type.Literal("forge-gate-waiting"), Type.Literal("forge-gate-pending"),
  Type.Literal("forge-gate-passed"), Type.Literal("forge-gate-already-waived"), Type.Literal("forge-gate-waiver-not-granted")]);
const receipt = { version: Type.Literal(version), kind: Type.Literal("report-receipt"), sequence };
const goalIds = Type.Object({ goalId: id, taskId: id }, exact);
const goalFields = { title: Type.String(), role: id, instructions: Type.String() };
const repositoryFields = { address: Type.String({ pattern: "^[^\\u0000]+$" }), branch: Type.String() };
const chiefRepositoryAddress = Type.String({ pattern: "^(?:/|[^/\\u0000]+:)[^\\u0000]+$" });
export const chiefGoal = Type.Object({ ...goalFields, repository: Type.Optional(Type.Object({
  ...repositoryFields, address: chiefRepositoryAddress,
  keepLocal: Type.Optional(Type.Boolean({ description: "Keep the result as a local branch even on a known forge." })),
}, exact)) }, exact);
export const readDiscussion = Type.Object({
  number: sequence, repository: Type.Optional(chiefRepositoryAddress),
}, exact);
const discussionEntry = { author: Type.String({ minLength: 1 }), body: Type.Union([Type.String(), Type.Null()]) };
const discussionState = [Type.Literal("open"), Type.Literal("closed")] as const;
const discussionFields = { ...discussionEntry, number: sequence, title: Type.String(),
  comments: Type.Array(Type.Object(discussionEntry, exact)) };
const discussion = Type.Union([
  Type.Object({ kind: Type.Literal("issue"), ...discussionFields, state: Type.Union([...discussionState]) }, exact),
  Type.Object({ kind: Type.Literal("pull-request"), ...discussionFields, state: Type.Union([...discussionState, Type.Literal("merged")]),
    reviews: Type.Array(Type.Object({ ...discussionEntry, state: Type.String() }, exact)),
    reviewComments: Type.Array(Type.Object({ ...discussionEntry, path: Type.String(),
      line: Type.Union([Type.Integer({ minimum: 1 }), Type.Null()]) }, exact)),
  }, exact),
]);
export type Discussion = Static<typeof discussion>;
const discussionReply = { version: Type.Literal(version), kind: Type.Literal("discussion-reply") };
const nonblank = Type.String({ pattern: "\\S" });
const verdictDecision = Type.Union([Type.Literal("accept"), Type.Literal("reject")]);
export const reportVerdict = Type.Object({ attemptId: id, decision: verdictDecision,
  findings: Type.String({ pattern: "\\S", maxLength: 2000 }) }, exact);
export type ReportVerdict = Static<typeof reportVerdict>;
const positiveLimit = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
export const verdictGateSummary = Type.Object({ kind: Type.Literal("verdict"), name: nonblank, role: id }, exact);
const commandGateSummary = Type.Object({ kind: Type.Literal("command"), name: nonblank,
  command: Type.String({ pattern: "^(?=[^\\u0000]*\\S)[^\\u0000]+$" }),
  repository: Type.Optional(repositoryFields.address),
}, exact);
export const commandGate = Type.Object({ ...commandGateSummary.properties,
  timeoutMs: Type.Optional(Type.Integer({ minimum: 1, maximum: 2_147_483_647 })),
}, exact);
export const operationDefinitionSummary = Type.Object({
  name: nonblank, director: id, planner: id,
  staffing: Type.Record(Type.String({ pattern: "^[\\s\\S]*$" }), positiveLimit, exact),
  gates: Type.Array(Type.Union([verdictGateSummary, commandGateSummary])),
  reviewCycleLimit: positiveLimit,
  allowForgeGateWaiver: Type.Optional(Type.Boolean()),
}, exact);
export const operationDefinition = Type.Object({ ...operationDefinitionSummary.properties,
  gates: Type.Array(Type.Union([Type.Object({ ...verdictGateSummary.properties, instructions: repositoryFields.address }, exact), commandGate])),
}, exact);
export type OperationDefinition = Static<typeof operationDefinition>;
export const composedOperationDefinition = Type.Omit(operationDefinition, ["name", "allowForgeGateWaiver"]);
const operationRepository = Type.Object({ address: chiefRepositoryAddress, keepLocal: Type.Optional(Type.Boolean()) }, exact);
export const addOperationRepository = Type.Object({ operationId: id, repository: operationRepository }, exact);
export const startOperation = Type.Object({ title: Type.String(), instructions: Type.String(), definition: Type.Optional(nonblank),
  composedDefinition: Type.Optional(composedOperationDefinition),
  repositories: Type.Array(operationRepository, { minItems: 1 }),
}, exact);
export const escalateOperation = Type.Object({ operationId: id, text: nonblank }, exact);
export const sendOperationInstruction = Type.Object({ operationId: id, text: nonblank }, exact);
const planTask = Type.Object({ key: id, role: id, instructions: Type.String(), dependencies: Type.Array(id),
  repository: Type.Optional(repositoryFields.address) }, exact);
const segments = Type.Array(Type.Object({ milestone: Type.Optional(nonblank), tasks: Type.Array(planTask) }, exact));
export const submitPlan = Type.Object({ attemptId: id, segments }, exact);
export type PlanTask = Static<typeof planTask> & { cancelled?: true };
export type Plan = { segments: { milestone: string; tasks: PlanTask[] }[] };
const placement = Type.Object({ segment: positiveLimit, position: Type.Optional(positiveLimit) }, exact);
export const amendPlan = Type.Object({ operationId: id, planVersion: positiveLimit, changes: Type.Array(Type.Union([
  Type.Object({ kind: Type.Literal("add-segment"), milestone: nonblank }, exact),
  Type.Object({ kind: Type.Literal("add-task"), task: planTask, at: placement }, exact),
  Type.Object({ kind: Type.Literal("update-task"), key: id, role: Type.Optional(id), instructions: Type.Optional(Type.String()),
    dependencies: Type.Optional(Type.Array(id)), repository: Type.Optional(Type.Union([repositoryFields.address, Type.Null()])),
    at: Type.Optional(placement) }, exact),
  Type.Object({ kind: Type.Literal("cancel-task"), key: id }, exact),
]), { minItems: 1 }) }, exact);
export const repeatFailedGates = Type.Object({ operationId: id, note: Type.Optional(nonblank) }, exact);
export const acceptPlan = Type.Object({ operationId: id, planVersion: positiveLimit }, exact);
export const deliverAgain = Type.Object({
  operationId: id, repository: repositoryFields.address, branch: Type.Optional(nonblank),
}, exact);
export const reportOperationOutcome = Type.Object({
  operationId: id, planVersion: positiveLimit, summary: nonblank,
  deliveries: Type.Array(Type.Object({ repository: repositoryFields.address, branch: nonblank, title: nonblank,
    description: Type.String({ pattern: "\\S", maxLength: 1000 }) }, exact)),
}, exact);
export const returnPlan = Type.Object({ operationId: id, planVersion: Type.Optional(positiveLimit), instructions: nonblank }, exact);
const attachmentName = Type.String({ pattern: "^[a-zA-Z0-9][a-zA-Z0-9._-]*$" });
const operationStarted = Type.Union([
  Type.Object({ goalId: id, operationId: id, nonApplicableGates: Type.Array(nonblank) }, exact),
  Type.Object({ goalId: id, operationId: id, nonApplicableGateCount: positiveLimit, nonApplicableGatesFile: attachmentName }, exact),
]);
export type OperationStarted = Static<typeof operationStarted>;
const operationOverview = Type.Object({
  id, goalId: id, title: Type.String(), definition: nonblank, directorId: id,
  state: Type.Union([Type.Literal("planning"), Type.Literal("running")]), planVersion: Type.Optional(positiveLimit),
  repositories: Type.Array(Type.Object({ address: chiefRepositoryAddress, baseBranch: Type.Union([Type.String(), Type.Null()]),
    startCommit: Type.Union([commitId, Type.Null()]), deliveryKind: Type.Union([Type.Literal("local"), Type.Literal("github")]),
    checkoutError: Type.Optional(checkoutError) }, exact)),
}, exact);
export const reviewCycleStopCause = Type.Union([Type.Literal("failed-round"), Type.Literal("open-tasks"), Type.Literal("failed-ci")]);
export const reviewCycleStopText = {
  "failed-round": "Gate verification failed",
  "open-tasks": "Fix Tasks require another round",
  "failed-ci": "The forge Gate failed",
} as const;
const milestoneGateWaiver = Type.Object({ gate: nonblank, author: Type.Literal("user"), at: Type.Integer() }, exact);
export type MilestoneGateWaiver = Static<typeof milestoneGateWaiver>;
const milestoneStatus = Type.Object({ position: positiveLimit, name: nonblank,
  state: Type.Union([Type.Literal("pending"), Type.Literal("reached"), Type.Literal("passed")]),
  bases: Type.Optional(Type.Array(Type.Object({ repository: repositoryFields.address, base: commitId }, exact))),
  reviewCycleStop: Type.Optional(Type.Object({ cause: reviewCycleStopCause, limit: positiveLimit,
    commits: Type.Array(commitId, { minItems: 1 }) }, exact)),
  round: Type.Optional(Type.Object({ number: positiveLimit,
    state: Type.Union([Type.Literal("running"), Type.Literal("passed"), Type.Literal("failed")]),
    heads: Type.Array(Type.Object({ repository: repositoryFields.address, commit: commitId }, exact)),
    waitingForVerdicts: Type.Array(nonblank),
    verdicts: Type.Optional(Type.Array(Type.Object({ gate: nonblank, taskId: id,
      result: Type.Optional(Type.Union([verdictDecision, Type.Literal("failed")])) }, exact))),
    unresolvedRepositories: Type.Array(nonblank),
    carriedPasses: Type.Optional(Type.Array(nonblank)),
    waivers: Type.Optional(Type.Array(milestoneGateWaiver)),
    runs: Type.Array(Type.Object({ gate: nonblank, repository: repositoryFields.address, commit: commitId,
      evidence: Type.Optional(Type.Object({ at: Type.Integer(), result: Type.Union([
        Type.Object({ exitCode: Type.Integer() }, exact), Type.Object({ timedOut: Type.Literal(true) }, exact),
      ]) }, exact)),
    }, exact)),
  }, exact)),
}, exact);
export const sendBackTask = Type.Object({ taskId: id, instructions: Type.String() }, exact);
export const rerunFailedCI = Type.Object({ taskId: id }, exact);
export const rerunOperationCI = Type.Object({ operationId: id, repository: repositoryFields.address }, exact);
export const waiveOperationForgeGate = Type.Object({ operationId: id, commit: commitId,
  reason: Type.String({ pattern: "\\S", maxLength: 2000 }) }, exact);
export const listGoals = Type.Object({}, exact);
const ciResultRef = Type.Object({ name: Type.String(), url: Type.String() }, exact);
const forgeGateFailure = Type.Object({
  reason: Type.Union([Type.Literal("ci-failed"), Type.Literal("first-result-timeout"), Type.Literal("completion-timeout")]),
  results: Type.Array(ciResultRef),
}, exact);
export type CIResultRef = Static<typeof ciResultRef>;
export type ForgeGateFailure = Static<typeof forgeGateFailure>;
const forgeWaiverFields = { commit: commitId, at: Type.Integer() };
const forgeGateWaiver = Type.Union([
  Type.Object({ ...forgeWaiverFields, author: Type.Literal("user") }, exact),
  Type.Object({ ...forgeWaiverFields, author: Type.Literal("director"), directorId: id, reason: waiveOperationForgeGate.properties.reason }, exact),
]);
export type ForgeGateWaiver = Static<typeof forgeGateWaiver>;
const waivedGate = { forgeGate: Type.Literal("waived"), forgeGateWaiver };
const rerunStatus = { forgeRerun: Type.Optional(Type.Union([
  Type.Object({ state: Type.Literal("requested") }, exact),
  Type.Object({ state: Type.Literal("started"), at: Type.Integer(), error: Type.Optional(Type.String()) }, exact),
  Type.Object({ state: Type.Literal("refused"), error: Type.String() }, exact),
])) };
const forgeDeliveryStatus = {
  push: Type.Optional(Type.Object({ branch: Type.String(), commit: commitId,
    state: Type.Union([Type.Literal("pending"), Type.Literal("pushed"), Type.Literal("retrying"), Type.Literal("stopped")]),
  }, exact)),
  pullRequest: Type.Optional(Type.Union([
    Type.Object({ state: Type.Literal("pending") }, exact),
    Type.Object({ state: Type.Literal("draft"), url: Type.String(),
      forgeGate: Type.Optional(Type.Union([Type.Literal("waiting"), Type.Literal("pending"), Type.Literal("passed")])),
      forgeGateError: Type.Optional(Type.String()), ...rerunStatus,
    }, exact),
    Type.Object({ state: Type.Literal("draft"), url: Type.String(), forgeGate: Type.Literal("failed"), forgeGateFailure, ...rerunStatus }, exact),
    Type.Object({ state: Type.Literal("ready"), url: Type.String(), forgeGate: Type.Optional(Type.Literal("passed")), ...rerunStatus }, exact),
    Type.Object({ state: Type.Literal("retrying"), error: Type.String(), forgeGate: Type.Optional(Type.Literal("passed")), ...rerunStatus }, exact),
    Type.Object({ state: Type.Union([Type.Literal("draft"), Type.Literal("ready")]), url: Type.String(), ...waivedGate, ...rerunStatus }, exact),
    Type.Object({ state: Type.Literal("retrying"), error: Type.String(), ...waivedGate, ...rerunStatus }, exact),
    Type.Object({ state: Type.Literal("stopped"), error: Type.String() }, exact),
  ])),
};
const baseMessages = {
  statusRequest: Type.Object({ version: Type.Literal(version), kind: Type.Literal("status-request") }, exact),
  createGoal: Type.Object({ version: Type.Literal(version), kind: Type.Literal("create-goal"),
    ...goalFields, repository: Type.Optional(Type.Object({ ...repositoryFields, startCommit: Type.Optional(commitId) }, exact)),
  }, exact),
  chiefCreateGoal: Type.Object({ version: Type.Literal(version), kind: Type.Literal("create-goal"),
    sequence, ...chiefGoal.properties,
  }, exact),
  chiefStartOperation: Type.Object({ version: Type.Literal(version), kind: Type.Literal("start-operation"),
    sequence, ...startOperation.properties }, exact),
  chiefAddOperationRepository: Type.Object({ version: Type.Literal(version), kind: Type.Literal("add-operation-repository"),
    sequence, ...addOperationRepository.properties }, exact),
  chiefSendOperationInstruction: Type.Object({ version: Type.Literal(version), kind: Type.Literal("send-operation-instruction"),
    sequence, ...sendOperationInstruction.properties }, exact),
  directorEscalateOperation: Type.Object({ version: Type.Literal(version), kind: Type.Literal("escalate-operation"),
    sequence, ...escalateOperation.properties }, exact),
  directorAcceptPlan: Type.Object({ version: Type.Literal(version), kind: Type.Literal("accept-plan"), sequence, ...acceptPlan.properties }, exact),
  directorReturnPlan: Type.Object({ version: Type.Literal(version), kind: Type.Literal("return-plan"), sequence, ...returnPlan.properties }, exact),
  directorAmendPlan: Type.Object({ version: Type.Literal(version), kind: Type.Literal("amend-plan"), sequence, ...amendPlan.properties }, exact),
  directorDeliverAgain: Type.Object({ version: Type.Literal(version), kind: Type.Literal("deliver-again"), sequence,
    ...deliverAgain.properties }, exact),
  directorReportOperationOutcome: Type.Object({ version: Type.Literal(version), kind: Type.Literal("report-operation-outcome"),
    sequence, ...reportOperationOutcome.properties }, exact),
  directorRepeatFailedGates: Type.Object({ version: Type.Literal(version), kind: Type.Literal("repeat-failed-gates"), sequence,
    ...repeatFailedGates.properties }, exact),
  chiefSendBackTask: Type.Object({ version: Type.Literal(version), kind: Type.Literal("send-back-task"),
    sequence, ...sendBackTask.properties }, exact),
  chiefRerunFailedCI: Type.Object({ version: Type.Literal(version), kind: Type.Literal("rerun-failed-ci"),
    sequence, ...rerunFailedCI.properties }, exact),
  directorRerunFailedCI: Type.Object({ version: Type.Literal(version), kind: Type.Literal("rerun-operation-ci"),
    sequence, ...rerunOperationCI.properties }, exact),
  directorWaiveForgeGate: Type.Object({ version: Type.Literal(version), kind: Type.Literal("waive-operation-forge-gate"),
    sequence, ...waiveOperationForgeGate.properties }, exact),
  goalCreated: Type.Object({ version: Type.Literal(version), kind: Type.Literal("goal-created"), ...goalIds.properties }, exact),
  acceptGoal: Type.Union([
    Type.Object({ version: Type.Literal(version), kind: Type.Literal("accept-goal"), goalId: id, commit: Type.Optional(commitId) }, exact),
    Type.Object({ version: Type.Literal(version), kind: Type.Literal("accept-goal"), goalId: id, commits: Type.Array(commitId) }, exact),
  ]),
  goalAccepted: Type.Object({ version: Type.Literal(version), kind: Type.Literal("goal-accepted"), goalId: id }, exact),
  waiveForgeGate: Type.Object({ version: Type.Literal(version), kind: Type.Literal("waive-forge-gate"), goalId: id, commit: commitId }, exact),
  forgeGateWaived: Type.Object({ version: Type.Literal(version), kind: Type.Literal("forge-gate-waived"), goalId: id, commit: commitId }, exact),
  waiveMilestoneGate: Type.Object({ version: Type.Literal(version), kind: Type.Literal("waive-milestone-gate"), goalId: id,
    gate: nonblank, commits: Type.Array(commitId) }, exact),
  milestoneGateWaived: Type.Object({ version: Type.Literal(version), kind: Type.Literal("milestone-gate-waived"), goalId: id,
    gate: nonblank, commits: Type.Array(commitId, { minItems: 1 }) }, exact),
  raiseLimit: Type.Object({ version: Type.Literal(version), kind: Type.Literal("raise-limit"), goalId: id,
    cycles: positiveLimit, commits: Type.Array(commitId) }, exact),
  limitRaised: Type.Object({ version: Type.Literal(version), kind: Type.Literal("limit-raised"), goalId: id, cycles: positiveLimit }, exact),
  statusReply: Type.Object({
    version: Type.Literal(version), kind: Type.Literal("status-reply"),
    goals: Type.Array(Type.Object({
      id, title: Type.String(), taskId: id, state: Type.Union([Type.Literal("open"), Type.Literal("ready"), Type.Literal("accepted")]),
      resultCommit: Type.Union([commitId, Type.Null()]),
      delivery: Type.Union([Type.Object({ branch: Type.String(), checkout: absolutePath }, exact), Type.Null()]),
      deliveryError: Type.Optional(Type.String()),
      acceptCommits: Type.Optional(Type.Array(commitId)),
    }, exact)),
    operations: Type.Optional(Type.Array(Type.Object({ ...operationOverview.properties, nonApplicableGates: Type.Array(nonblank),
      composedDefinition: Type.Optional(composedOperationDefinition),
      state: Type.Union([operationOverview.properties.state, Type.Literal("verifying"), Type.Literal("delivering"),
        Type.Literal("ready"), Type.Literal("accepted")]),
      acceptCommits: Type.Optional(Type.Array(commitId)),
      repositories: Type.Array(Type.Object({ ...operationOverview.properties.repositories.items.properties, ...forgeDeliveryStatus,
        localBranch: Type.Optional(Type.Object({ branch: Type.String(), commit: commitId,
          checkout: Type.Optional(absolutePath), error: Type.Optional(Type.String()) }, exact)),
      }, exact)),
      milestones: Type.Optional(Type.Array(milestoneStatus)),
    }, exact))),
    tasks: Type.Array(Type.Object({
      id, role: Type.String(), state: taskState, operationId: Type.Optional(id),
      planTask: Type.Optional(Type.Object({ key: id, milestone: positiveLimit,
        repository: Type.Union([repositoryFields.address, Type.Null()]) }, exact)),
      agentId: Type.Union([id, Type.Null()]), attemptId: Type.Union([id, Type.Null()]),
      baseBranch: Type.Union([Type.String(), Type.Null()]), startCommit: Type.Union([commitId, Type.Null()]),
      resultCommit: Type.Union([commitId, Type.Null()]), checkoutError: Type.Optional(checkoutError),
      reportedResult: Type.Union([reportResult, Type.Null()]),
      outcome: Type.Union([reportResult, copyRejection, Type.Null()]),
      failureReason: Type.Optional(attemptFailure),
      ...forgeDeliveryStatus,
    }, exact)),
    agents: Type.Array(Type.Object({
      ...identitySchema.properties, roleKind,
      state: Type.Union([Type.Literal("starting"), Type.Literal("idle"), Type.Literal("working"),
        Type.Literal("waiting-on-user"), Type.Literal("stopped"), Type.Literal("retired")]),
      launchError: Type.Optional(Type.Literal("model-login-failed")),
      launchRetry: Type.Optional(Type.Object({ error: Type.String(), nextAt: Type.Integer() }, exact)),
      renewalError: Type.Optional(Type.String()),
    }, exact)),
    keptWorkspaces: Type.Array(Type.Object({ agentId: id, path: absolutePath, branch: Type.String(),
      changes: Type.Array(Type.String(), { minItems: 1 }) }, exact)),
    probe: Type.Union([sandboxProbeResult, Type.Null()]),
  }, exact),
  launchRequest: Type.Object(launch("launch-request"), exact),
  launchSpec: Type.Intersect([Type.Object({
    version: Type.Literal(version), kind: Type.Literal("launch-spec"),
    sessionId: Type.String({ pattern: "^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$" }),
    agentDir: absolutePath,
    model: Type.Optional(modelCombination),
    instructions: Type.Optional(Type.String()),
    extensions: Type.Optional(Type.Array(absolutePath)),
    mcpServers: Type.Optional(Type.Record(Type.String({ pattern: "^[A-Za-z0-9_-]+$" }), Type.Object({
      command: Type.String({ pattern: "^[^\\u0000]+$" }),
      args: Type.Optional(Type.Array(Type.String({ pattern: "^[^\\u0000]*$" }))),
    }, exact), exact)),
    workspace: Type.Optional(Type.Object({ path: absolutePath, gitDir: absolutePath }, exact)),
    workspaces: Type.Optional(Type.Array(Type.Object({ repository: nonblank, path: absolutePath, gitDir: absolutePath }, exact), { minItems: 2 })),
    confinement: Type.Object({
      hidden: Type.Array(absolutePath),
      readOnly: Type.Array(absolutePath),
      writable: Type.Array(absolutePath),
      writeProtected: Type.Array(absolutePath),
      localSockets: Type.Boolean(),
      env: Type.Record(Type.String({ pattern: "^[A-Za-z_][A-Za-z0-9_]*$" }), Type.String({ pattern: "^[^\\u0000]*$" }), exact),
    }, exact),
  }, exact), Type.Union([
    Type.Object({ workspace: Type.Optional(Type.Never()) }),
    Type.Object({ workspaces: Type.Optional(Type.Never()) }),
  ])]),
  hello: Type.Object(launch("hello"), exact),
  helloReply: Type.Object({ ...launch("hello-reply"), roleKind }, exact),
  taskMessage: Type.Object({
    version: Type.Literal(version), kind: Type.Literal("task-message"),
    id, taskId: id, attemptId: id, workspace: Type.Union([absolutePath, Type.Null()]), instructions: Type.String(),
  }, exact),
  notice: Type.Object({
    version: Type.Literal(version), kind: Type.Literal("notice"), id, ...goalIds.properties,
    text: Type.String({ minLength: 1, maxLength: maxFrameBytes }),
  }, exact),
  operationMessage: Type.Object({ version: Type.Literal(version), kind: Type.Literal("operation-message"), id, goalId: id,
    operationId: id, text: nonblank, file: Type.Optional(attachmentName) }, exact),
  operationNotice: Type.Object({ version: Type.Literal(version), kind: Type.Literal("operation-notice"), id, goalId: id,
    operationId: id, text: nonblank, file: Type.Optional(attachmentName) }, exact),
  messageAck: Type.Object({ version: Type.Literal(version), kind: Type.Literal("message-ack"), id }, exact),
  reportOutcome: Type.Object({ version: Type.Literal(version), kind: Type.Literal("report-outcome"),
    sequence, ...reportOutcome.properties }, exact),
  submitPlan: Type.Object({ version: Type.Literal(version), kind: Type.Literal("submit-plan"), sequence, ...submitPlan.properties }, exact),
  reportVerdict: Type.Object({ version: Type.Literal(version), kind: Type.Literal("report-verdict"), sequence, ...reportVerdict.properties }, exact),
  agentSettled: Type.Object({ ...launch("agent-settled"), sequence, lastMessageId: Type.Union([id, Type.Null()]),
    error: Type.Boolean(), contextFull: Type.Optional(Type.Literal(true)) }, exact),
  reportReceipt: Type.Union([
    Type.Object({ ...receipt, status: Type.Literal("applied"), result: Type.Optional(Type.Union([goalIds, operationStarted])) }, exact),
    Type.Object({ ...receipt, status: Type.Literal("rejected"), reason: rejectionReason,
      detail: Type.Optional(Type.String({ maxLength: 2048 })) }, exact),
  ]),
  rejection: Type.Object({ version: Type.Literal(version), kind: Type.Literal("reject"), reason: rejectionReason }, exact),
};
const status = baseMessages.statusReply.properties;
const { failureReason: _, operationId: _operationId, planTask: _planTask, ...chiefTaskStatus } = status.tasks.items.properties;
const count = Type.Integer({ minimum: 0 });
const taskCounts = Type.Object({ pending: count, ready: count, assigned: count, done: count, failed: count }, exact);
// Leaves out errors and failing results, which could fill the frame.
const chiefPullRequest = Type.Object({
  state: Type.Union([Type.Literal("pending"), Type.Literal("draft"), Type.Literal("ready"), Type.Literal("retrying"), Type.Literal("stopped")]),
  url: Type.Optional(Type.String()),
  forgeGate: Type.Optional(Type.Union([Type.Literal("waiting"), Type.Literal("pending"), Type.Literal("passed"),
    Type.Literal("failed"), Type.Literal("waived")])),
}, exact);
export const messages = {
  ...baseMessages,
  readDiscussion: Type.Object({ version: Type.Literal(version), kind: Type.Literal("read-discussion"), ...readDiscussion.properties }, exact),
  discussionReply: Type.Union([
    Type.Object({ ...discussionReply, discussion }, exact),
    Type.Object({ ...discussionReply, file: absolutePath }, exact),
    Type.Object({ ...discussionReply, error: Type.String({ minLength: 1 }) }, exact),
  ]),
  listGoals: Type.Object({ version: Type.Literal(version), kind: Type.Literal("list-goals"),
    includeOperationDefinitions: Type.Optional(Type.Boolean()), includeOperations: Type.Optional(Type.Boolean()) }, exact),
  goalsReply: Type.Object({ version: Type.Literal(version), kind: Type.Literal("goals-reply"),
    roles: Type.Array(Type.String()), truncated: Type.Boolean(),
    operationDefinitions: Type.Optional(Type.Array(operationDefinitionSummary)),
    operations: Type.Optional(Type.Array(Type.Object({ ...operationOverview.properties, taskCounts: Type.Optional(taskCounts) }, exact))),
    goals: Type.Array(Type.Object({ ...status.goals.items.properties,
      state: Type.Union([Type.Literal("open"), Type.Literal("ready")]),
      task: Type.Object({ ...chiefTaskStatus, pullRequest: Type.Optional(chiefPullRequest) }, exact), summary: Type.Union([Type.String(), Type.Null()]),
    }, exact)),
  }, exact),
};
export type ReadDiscussion = Static<typeof readDiscussion>;
export type DiscussionReply = Static<typeof messages.discussionReply>;
export type GoalsReply = Static<typeof messages.goalsReply>;
export const userCommand = Type.Union([messages.statusRequest, messages.createGoal, messages.acceptGoal, messages.waiveForgeGate,
  messages.waiveMilestoneGate, messages.raiseLimit]);
export const waiveMilestoneGateResponse = Type.Union([messages.milestoneGateWaived, messages.rejection]);
export type WaiveMilestoneGateRequest = Omit<Static<typeof messages.waiveMilestoneGate>, "kind" | "version">;
export const raiseLimitResponse = Type.Union([messages.limitRaised, messages.rejection]);
export type RaiseLimitRequest = Omit<Static<typeof messages.raiseLimit>, "kind" | "version" | "commits"> & { commits: readonly string[] };
export const waiveForgeGateResponse = Type.Union([messages.forgeGateWaived, messages.rejection]);
export type WaiveForgeGateRequest = Omit<Static<typeof messages.waiveForgeGate>, "kind" | "version">;
export const acceptGoalResponse = Type.Union([messages.goalAccepted, messages.rejection]);
export type AcceptGoalRequest =
  | (Omit<Static<typeof messages.acceptGoal.anyOf[0]>, "kind" | "version"> & { commits?: never })
  | (Omit<Static<typeof messages.acceptGoal.anyOf[1]>, "kind" | "version"> & { commit?: never });
export const statusResponse = Type.Union([messages.statusReply, messages.rejection]);
export const createGoalResponse = Type.Union([messages.goalCreated, messages.rejection]);
export type CreateGoalRequest = Omit<Static<typeof messages.createGoal>, "kind" | "version">;
export const launchResponse = Type.Union([messages.launchSpec, messages.rejection]);
export const helloResponse = Type.Union([messages.helloReply, messages.rejection]);
export const agentDelivery = Type.Union([
  messages.taskMessage, messages.notice, messages.operationMessage, messages.operationNotice, messages.reportReceipt, messages.goalsReply, messages.discussionReply, messages.rejection,
]);
export const journalReport = Type.Union([
  messages.reportOutcome, messages.agentSettled, messages.chiefCreateGoal, messages.chiefSendBackTask, messages.chiefRerunFailedCI,
  messages.chiefStartOperation, messages.chiefAddOperationRepository, messages.chiefSendOperationInstruction, messages.directorEscalateOperation, messages.submitPlan, messages.directorAcceptPlan, messages.directorReturnPlan,
  messages.directorAmendPlan, messages.directorDeliverAgain, messages.directorReportOperationOutcome, messages.directorRepeatFailedGates,
  messages.directorRerunFailedCI, messages.directorWaiveForgeGate, messages.reportVerdict,
]);
export type RerunFailedCI = Static<typeof rerunFailedCI>;
export type SendBackTask = Static<typeof sendBackTask>;
export const agentCommand = Type.Union([messages.messageAck, messages.listGoals, messages.readDiscussion, journalReport]);
export type ReportOutcome = Static<typeof reportOutcome>;
export type JournalReport = Static<typeof journalReport>;
export type ReportReceipt = Static<typeof messages.reportReceipt>;
export type TaskMessage = Static<typeof messages.taskMessage>;
export type Notice = Static<typeof messages.notice>;
export type OperationMessage = Static<typeof messages.operationMessage> | Static<typeof messages.operationNotice>;
export type LaunchSpec = Omit<Static<typeof messages.launchSpec>, "kind" | "version">;
export type Hello = Static<typeof messages.hello>;
export type RejectionReason = Static<typeof messages.rejection>["reason"];
export type SandboxProbeResult = Static<typeof sandboxProbeResult>;
export type Status = Omit<Static<typeof messages.statusReply>, "kind" | "version">;
export const requiredSandboxProbeChecks = [
  "environment", "list user home", "write user home", "read user Checkout", "read Git config", "read user home",
  "read Pi profile", "read other Agent", "write user Checkout", "write user Git directory", "write other Agent",
  "write kernel repository", "write host temporary directory", "write host TMPDIR", "write runtime temporary directory",
  "write alternate runtime temporary directory", "write npm logs", "write Claude debug logs", "add hook", "write Record",
  "write Git config", "write Workspace", "write private directory", "Rex socket", "launcher socket", "user socket", "canary socket",
  "git config denied", "git commit", "git rebase conflicts", "git rebase abort", "git stash", "git gc", "git fetch",
] as const;
export const sandboxProbeCheck = Type.Object({
  name: Type.String({ minLength: 1 }),
  status: Type.Union([Type.Literal("pass"), Type.Literal("fail"), Type.Literal("masked")]),
  detail: Type.Optional(Type.String()),
}, exact);

export const rexResults = {
  session: Type.Object({ session_id: Type.String({ minLength: 1 }) }),
  sessions: Type.Object({ sessions: Type.Union([Type.Null(), Type.Array(Type.Object({
    session_id: Type.String({ minLength: 1 }), label: Type.String(),
  }))]) }),
  window: Type.Object({ block_ids: Type.Tuple([Type.String({ minLength: 1 })]) }),
  block: Type.Object({ block_id: Type.String({ minLength: 1 }) }),
  blocks: Type.Object({ blocks: Type.Union([Type.Null(), Type.Array(Type.Object({
    block_id: Type.String({ minLength: 1 }), label: Type.String(), placement: Type.String(),
    window_id: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  }))]) }),
};
export const channelFd = 3;
export const channelEnv = "TEG_CHANNEL_FD";
export const launchEnv = "TEG_LAUNCH_IDENTITY";

export class ProtocolError extends Error {}

export function composedDefinitionError(value: unknown): string | undefined {
  let error = Value.Errors(composedOperationDefinition, value).First();
  if (!error) return undefined;
  if (error.errors.length && error.value && typeof error.value === "object") {
    const kind = "kind" in error.value ? error.value.kind : undefined;
    const index = kind === "verdict" ? 0 : kind === "command" ? 1 : -1;
    if (index < 0) return `composedDefinition${error.path}/kind: Expected verdict or command`;
    error = error.errors[index].First() ?? error;
  }
  return `composedDefinition${error.path}: ${error.message}`;
}

export function validate<T extends TSchema>(schema: T, value: unknown): Static<T> {
  const raw: unknown = value;
  if (!Value.Check(schema, value)) {
    const detail = (schema as TSchema) === startOperation && raw && typeof raw === "object" && "composedDefinition" in raw
      ? composedDefinitionError(raw.composedDefinition) : undefined;
    const error = Value.Errors(schema, value).First();
    throw new ProtocolError(`Message does not match its schema${detail ? `: ${detail}` : error ? `: ${error.path || "/"}: ${error.message}` : ""}`);
  }
  return value;
}

export function decode<T extends TSchema>(schema: T, line: string): Static<T> {
  let value: unknown;
  try { value = JSON.parse(line); } catch { throw new ProtocolError("Invalid JSON"); }
  return validate(schema, value);
}

export function sameLaunch(a: LaunchIdentity, b: LaunchIdentity): boolean {
  return a.agentId === b.agentId && a.launchNumber === b.launchNumber;
}

export function encode(message: object): string {
  return JSON.stringify(message) + "\n";
}

export const maxLaunchFrameBytes = 1024 * 1024;

export function agentCommandFrameLimit(kind: Static<typeof agentCommand>["kind"]) {
  return kind === "submit-plan" || kind === "report-operation-outcome" ? maxLaunchFrameBytes : maxFrameBytes;
}

export function decodeAgentCommand(line: string) {
  const command = decode(agentCommand, line);
  if (Buffer.byteLength(line) > agentCommandFrameLimit(command.kind)) throw new ProtocolError("Message too large");
  return command;
}

export async function* lines(chunks: AsyncIterable<Buffer>, limit = maxFrameBytes, firstFrameLimit = limit): AsyncGenerator<string> {
  const utf8 = new TextDecoder("utf-8", { fatal: true });
  let frameLimit = firstFrameLimit;
  let pending: Buffer[] = [];
  let size = 0;
  for await (const chunk of chunks) {
    let start = 0;
    for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, start)) {
      const tail = chunk.subarray(start, end);
      if (size + tail.length > frameLimit) throw new ProtocolError("Message too large");
      let line: string;
      try { line = utf8.decode(size ? Buffer.concat([...pending, tail], size + tail.length) : tail); }
      catch { throw new ProtocolError("Invalid UTF-8"); }
      pending = [];
      size = 0;
      frameLimit = limit;
      yield line;
      start = end + 1;
    }
    if (start < chunk.length) {
      size += chunk.length - start;
      if (size > frameLimit) throw new ProtocolError("Message too large");
      // The producer may reuse its buffer on the next read.
      pending.push(Buffer.from(chunk.subarray(start)));
    }
  }
  if (size) throw new ProtocolError("Unterminated message");
}

export async function receive<T extends TSchema>(schema: T, reader: AsyncIterator<string>, limit?: number): Promise<Static<T>> {
  const frame = await reader.next();
  if (frame.done) throw new ProtocolError("Channel closed before message");
  if (limit !== undefined && Buffer.byteLength(frame.value) > limit) throw new ProtocolError("Message too large");
  return decode(schema, frame.value);
}
