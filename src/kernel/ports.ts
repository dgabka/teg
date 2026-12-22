import type { CheckoutError, LaunchSpec } from "../protocol/index.ts";
import type { BranchDelivery, CopyCommitResult, ModelProvider, ModelTokenResult, Workspace, WorkspaceRemoval } from "../record/index.ts";

export interface Sandbox {
  runtimeVersion(): string | null;
  probe(spec: LaunchSpec, argv: string[], expectedChecks: readonly string[]): Promise<string[]>;
}

export interface Host {
  ensureSession(label: string): Promise<string>;
  createBlock(request: { id: string; sessionId: string; command: string[]; visible: boolean; replaceBlockId?: string }): Promise<string>;
  closeBlock(request: { id: string; sessionLabel: string; blockId: string | null }): Promise<void>;
}

type RepositoryUnavailable = { error: "repository-unavailable" };

export interface Git {
  identify(source: string): Promise<{ source: string; repository: string } | RepositoryUnavailable>;
  fetchCheckout(request: { source: string; repository: string; branch?: string; gitDir: string }):
    Promise<{ baseBranch: string; head: string } | { error: Exclude<CheckoutError, "missing-start-commit"> }>;
  createWorkspace(request: { path: string; gitDir: string; branch: string; commit: string }):
    Promise<{ path: string; gitDir: string; branch: string }>;
  removeWorkspace(workspace: Workspace): Promise<WorkspaceRemoval>;
  copyCommit(request: { id: string; gitDir: string; kernelDir: string; commit: string; base: string }): Promise<CopyCommitResult>;
  deliverBranch(request: BranchDelivery & { kernelDir: string }): Promise<BranchDelivery>;
}

export interface ModelLogin {
  issue(request: { provider: ModelProvider; minimumValidityMs: number; agentDirs: string[] }): Promise<ModelTokenResult>;
}

export interface Clock {
  now(): number;
}
