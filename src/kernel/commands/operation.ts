import { encode, maxFrameBytes, messages, validate, version } from "../../protocol/index.ts";
import type { JournalReport, LaunchIdentity, OperationStarted } from "../../protocol/index.ts";
import type { Tx } from "../../record/index.ts";
import type { Git } from "../ports.ts";
import { launch } from "./launch.ts";
import type { KernelOptions } from "./launch.ts";
import { requestOperationNotice } from "./notice.ts";
import { ok, reject } from "./result.ts";
import { deliveryKind, mentionsInternalReference } from "./task.ts";

type StartOperation = Extract<JournalReport, { kind: "start-operation" }>;
export type OperationRepositories = {
  repositories: readonly Awaited<ReturnType<Git["identify"]>>[];
  gateRepositories: Readonly<Record<string, string>>;
};

// Comparison only. Git and the Record still use the address returned by identification.
export function repositoryKey(address: string) {
  const url = address.includes("://") ? URL.parse(address) : null;
  const scp = !url && !address.startsWith("/") ? /^(?:[^/@:]+@)?(\[[^\]]+\]|[^/:]+):(.+)$/.exec(address) : null;
  const host = url?.hostname || scp?.[1];
  if (!host) return `local:${address}`;
  const path = (url?.pathname ?? scp![2]).replace(/^\/+|\/+$/g, "").replace(/\.git$/, "");
  return `remote:${host.toLowerCase().replace(/\.$/, "")}/${path}`;
}

// Preserve the original list for replay of the start receipt, including its attachment.
export function remainingNonApplicableGates(operation: NonNullable<ReturnType<Tx["operation"]>>,
  repositories: ReturnType<Tx["operationWorkRepositories"]>) {
  const { definition, gateRepositories, nonApplicableGates } = operation;
  const keys = new Set(repositories.map(work => repositoryKey(work.repository ?? work.address)));
  const applicable = new Set(definition.gates.flatMap(gate => {
    if (gate.kind !== "command" || !gate.repository) return [];
    const address = Object.hasOwn(gateRepositories, gate.repository) ? gateRepositories[gate.repository] : gate.repository;
    return keys.has(repositoryKey(address)) ? [gate.name] : [];
  }));
  return nonApplicableGates.filter(name => !applicable.has(name));
}

export function startOperation(tx: Tx, input: StartOperation, preflight: OperationRepositories, options: KernelOptions) {
  const { title, instructions, repositories, sequence } = input;
  if (!title.trim() || title.includes("\0") || mentionsInternalReference(title, [...tx.goalWorkIds(), ...tx.attemptAndAgentIds()])) {
    return reject("invalid-title");
  }
  if (Buffer.byteLength(JSON.stringify(instructions)) > maxFrameBytes / 2 || Buffer.byteLength(encode(input)) - 1 > maxFrameBytes ||
    repositories.length !== preflight.repositories.length) return reject("invalid-message");
  if ((input.definition === undefined) === (input.composedDefinition === undefined)) return reject("invalid-message", "definition: supply exactly one definition or composedDefinition");
  const composed = input.composedDefinition;
  if (composed) {
    const requireRole = (name: string, kind: "director" | "specialist", field: string) => {
      const role = options.roles.get(name);
      if (!role || (role.kind ?? "specialist") !== kind) return `${field}: expected a ${kind} Role`;
    };
    const directorError = requireRole(composed.director, "director", "composedDefinition/director");
    if (directorError) return reject("invalid-message", directorError);
    for (const name of Object.keys(composed.staffing)) {
      const error = requireRole(name, "specialist", `composedDefinition/staffing/${name}`);
      if (error) return reject("invalid-message", error.slice(0, 2048));
    }
    const staffed = (name: string, field: string) => requireRole(name, "specialist", field) ??
      (Object.hasOwn(composed.staffing, name) ? undefined : `${field}: Role is not in staffing`);
    const plannerError = staffed(composed.planner, "composedDefinition/planner");
    if (plannerError) return reject("invalid-message", plannerError);
    const names = new Set<string>();
    for (const [i, gate] of composed.gates.entries()) {
      const field = `composedDefinition/gates/${i}`;
      if (names.has(gate.name)) return reject("invalid-message", `${field}/name: Duplicate Gate name`);
      names.add(gate.name);
      if (gate.kind === "verdict") {
        const error = staffed(gate.role, `${field}/role`);
        if (error) return reject("invalid-message", error);
        if (!gate.instructions.trim() || Buffer.byteLength(gate.instructions) > 65536) return reject("invalid-message", `${field}/instructions: Expected nonempty text of at most 64 KiB`);
      }
    }
  }
  const definition = composed ? { ...composed, name: "composed", composed: true as const }
    : options.operationDefinitions?.find(candidate => candidate.name === input.definition);
  if (!definition || options.roles.get(definition.director)?.kind !== "director") return reject("invalid-message", "definition: Unknown definition");
  const keys = new Set(repositories.map(({ address }, i) => {
    const resolved = preflight.repositories[i];
    return repositoryKey("repository" in resolved ? resolved.repository : address);
  }));
  if (keys.size !== repositories.length) return reject("invalid-message");
  const nonApplicableGates = definition.gates.flatMap(gate => gate.kind === "command" && gate.repository !== undefined &&
    !keys.has(repositoryKey(Object.hasOwn(preflight.gateRepositories, gate.repository)
      ? preflight.gateRepositories[gate.repository] : gate.repository)) ? [gate.name] : []);
  const goalId = options.newId();
  const operationId = options.newId();
  if (mentionsInternalReference(title, [goalId, operationId])) return reject("invalid-title");
  const director = launch(tx, { role: definition.director }, options, false);
  if (!director.ok) return director;
  const directorId = director.value.agentId;
  tx.insertGoal({ id: goalId, taskId: null, title });
  const gateRepositories = Object.fromEntries(definition.gates.flatMap(gate => gate.kind === "command" && gate.repository !== undefined &&
    Object.hasOwn(preflight.gateRepositories, gate.repository) ? [[gate.repository, preflight.gateRepositories[gate.repository]]] : []));
  tx.insertOperation({ id: operationId, goalId, directorId, instructions, definition, nonApplicableGates, gateRepositories });
  const at = options.clock.now();
  tx.appendEvent({ kind: "operation-started", goalId, at });
  const text = JSON.stringify({ title, instructions, repositories, definition }, null, 2);
  const message = { version, kind: "operation-message", id: options.newId(), goalId, operationId, text } as const;
  if (Buffer.byteLength(encode(message)) - 1 <= maxFrameBytes) {
    tx.requestMessage(directorId, validate(messages.operationMessage, message));
  } else {
    const file = "operation-request.json";
    tx.requestMessage(directorId, validate(messages.operationMessage, { ...message, file, text: "Read the attached Operation request." }),
      { name: file, text });
  }
  repositories.forEach((request, i) => prepareRepository(tx, { goalId, operationId }, request, preflight.repositories[i], options));
  let result: OperationStarted = { goalId, operationId, nonApplicableGates };
  if (Buffer.byteLength(encode({ version, kind: "report-receipt", sequence, status: "applied", result })) - 1 > maxFrameBytes) {
    result = { goalId, operationId, nonApplicableGateCount: nonApplicableGates.length, nonApplicableGatesFile: `operation-${sequence}-gates.json` };
  }
  return ok(result);
}

function prepareRepository(tx: Tx, target: { goalId: string; operationId: string }, { address, keepLocal }: StartOperation["repositories"][number],
  resolved: Awaited<ReturnType<Git["identify"]>>, options: KernelOptions, addingForDirector?: string) {
  // Unlike initial repositories, additions join the Goal only after checkout succeeds.
  const repository = "repository" in resolved ? resolved.repository : null;
  const workRepositoryId = tx.insertWorkRepository(null, { goalId: addingForDirector ? null : target.goalId, address, repository,
    source: "source" in resolved ? resolved.source : address, branch: null, startCommit: null,
    deliveryKind: deliveryKind(repository, keepLocal, options) });
  if ("error" in resolved) {
    tx.appendEvent({ kind: "checkout-failed", workRepositoryId, error: resolved.error, at: options.clock.now() });
    const text = `Checkout failed for ${JSON.stringify(address)}: ${resolved.error}.`;
    requestOperationNotice(tx, target, text, options);
    if (addingForDirector) requestOperationNotice(tx, target, text, options, addingForDirector);
  } else tx.requestGit({ kind: "fetch-checkout", id: options.newId(), workRepositoryId,
    ...(addingForDirector && { addToOperation: target.operationId }) });
}

export function addOperationRepository(tx: Tx, { operationId, repository }: Extract<JournalReport, { kind: "add-operation-repository" }>,
  resolved: Awaited<ReturnType<Git["identify"]>>, options: KernelOptions) {
  const operation = tx.operation(operationId);
  if (!operation || operation.state === "ready" || operation.state === "accepted") return reject("invalid-message");
  const key = repositoryKey("repository" in resolved ? resolved.repository : repository.address);
  const known = [...tx.operationWorkRepositories(operationId), ...tx.pendingAdditions(operationId)];
  if (known.some(work => work.address === repository.address || repositoryKey(work.repository ?? work.address) === key)) return reject("invalid-message");
  prepareRepository(tx, { goalId: operation.goalId, operationId }, repository, resolved, options, operation.directorId);
  return ok(undefined);
}

export function preparePlanningTasks(tx: Tx, options: KernelOptions) {
  for (const { operationId } of tx.operationsReadyForPlanning()) {
    const { definition, instructions } = tx.operation(operationId)!;
    const repositories = tx.operationWorkRepositories(operationId);
    const workRepositoryId = repositories.length === 1 ? repositories[0].id : undefined;
    const id = options.newId();
    tx.insertTask({ id, role: definition.planner, instructions, operationId, workRepositoryId, planning: true, state: "ready" });
    tx.appendEvent({ kind: "task-created", taskId: id, at: options.clock.now() });
  }
  return ok(undefined);
}

export function sendOperationInstruction(tx: Tx, { operationId, text }: Extract<JournalReport, { kind: "send-operation-instruction" }>, options: KernelOptions) {
  const operation = tx.operation(operationId);
  if (!operation || operation.state === "ready" || operation.state === "accepted") return reject("invalid-message");
  const message = { version, kind: "operation-notice", id: options.newId(), goalId: operation.goalId, operationId, text } as const;
  if (Buffer.byteLength(encode(message)) - 1 > maxFrameBytes) return reject("invalid-message");
  tx.requestMessage(operation.directorId, validate(messages.operationNotice, message));
  return ok(undefined);
}

export function escalateOperation(tx: Tx, identity: LaunchIdentity, { operationId, text }: Extract<JournalReport, { kind: "escalate-operation" }>, options: KernelOptions) {
  const operation = tx.operation(operationId);
  if (operation?.directorId !== identity.agentId) return reject("invalid-message");
  requestOperationNotice(tx, { goalId: operation.goalId, operationId }, text, options);
  tx.appendEvent({ kind: "operation-escalated", goalId: operation.goalId, agentId: identity.agentId, at: options.clock.now() });
  return ok(undefined);
}
