import type { LaunchIdentity } from "../protocol/index.ts";
import type { Checkout, RecordStore, Workspace } from "../record/index.ts";
import { blockCreated, hello, launch } from "./commands/launch.ts";
import { ok, reject } from "./commands/result.ts";
import { checkoutFetched, createTask, requestWorkspace, workspaceCreated } from "./commands/task.ts";
import type { CreateTask } from "./commands/task.ts";
import type { KernelOptions, Launch } from "./commands/launch.ts";

export type { KernelOptions, Launch } from "./commands/launch.ts";
export type { CreateTask } from "./commands/task.ts";
export type { Clock, Git, Host } from "./ports.ts";

export function createKernel(record: RecordStore, options: KernelOptions) {
  return {
    createTask: (input: CreateTask) => record.transaction(tx => createTask(tx, input, options)),
    checkoutFetched: (id: string, checkout: Checkout) => record.transaction(tx => checkoutFetched(tx, id, checkout, options)),
    requestWorkspace: (taskId: string, agentId: string) => record.transaction(tx => {
      const task = tx.task(taskId);
      return task ? requestWorkspace(tx, task, agentId, options) : reject("invalid-message");
    }),
    workspaceCreated: (id: string, workspace: Workspace) => record.transaction(tx => workspaceCreated(tx, id, workspace, options)),
    launch: (input: Launch, launcherConnected = false) =>
      record.transaction(tx => launch(tx, input, options, launcherConnected)),
    launchSpec({ agentId, launchNumber }: LaunchIdentity) {
      const agent = record.agent(agentId);
      return agent?.launchNumber === launchNumber && !record.waitingForWorkspace(agentId)
        ? ok(agent.spec) : reject("launch-mismatch");
    },
    hello: (identity: LaunchIdentity) => record.transaction(tx => hello(tx, identity, options.clock)),
    blockCreated: (effectId: string, blockId: string) => record.transaction(tx => blockCreated(tx, effectId, blockId, options.clock)),
  };
}

export type Kernel = ReturnType<typeof createKernel>;
