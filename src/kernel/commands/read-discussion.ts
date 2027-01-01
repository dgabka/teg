import type { LaunchIdentity } from "../../protocol/index.ts";
import type { Tx } from "../../record/index.ts";
import type { KernelOptions } from "./launch.ts";
import { repositoryKey } from "./operation.ts";
import { ok, reject } from "./result.ts";
import { deliveryKind } from "./task.ts";

export function discussionTarget(tx: Tx, { agentId, launchNumber }: LaunchIdentity, address: string | undefined,
  options: KernelOptions) {
  const agent = tx.agent(agentId);
  if (agent?.launchNumber !== launchNumber || tx.stopPhase(agentId) || tx.retirement(agentId)) return reject("launch-mismatch");

  let repository: string | null | undefined;
  if (agent.roleKind === "chief") {
    repository = address;
  } else {
    const assignment = agent.roleKind === "specialist" ? tx.unreportedAssignment(agentId) : undefined;
    const task = assignment && tx.task(assignment.taskId);
    const taskRepository = task && tx.taskWorkRepository(task);
    const operationId = agent.roleKind === "director" ? tx.directedOperationId(agentId) : agent.operationId;
    if (address === undefined) repository = taskRepository?.repository;
    else {
      const key = repositoryKey(address);
      const candidates = operationId ? tx.operationWorkRepositories(operationId) : taskRepository ? [taskRepository] : [];
      repository = candidates.find(work => work.repository && (address === work.source ||
        ("address" in work && address === work.address) || key === repositoryKey(work.repository)))?.repository;
    }
  }
  if (!repository || deliveryKind(repository, false, options) !== "github") return reject("repository-unavailable");
  return ok({ repository, agentDir: agent.spec.agentDir });
}
