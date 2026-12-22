import type { LaunchSpec } from "../protocol/index.ts";
import type { BranchDelivery, CopyCommitResult, ModelProvider, ModelTokenResult } from "../record/index.ts";

export interface Sandbox {
  runtimeVersion(): string | null;
  probe(spec: LaunchSpec, argv: string[], expectedChecks: readonly string[]): Promise<string[]>;
}

export interface Host {
  ensureSession(label: string): Promise<string>;
  createBlock(request: { id: string; sessionId: string; command: string[]; visible: boolean; replaceBlockId?: string }): Promise<string>;
}

type RepositoryUnavailable = { error: "repository-unavailable" };

export interface Git {
  identify(source: string): Promise<{ source: string; repository: string } | RepositoryUnavailable>;
  fetchCheckout(request: { source: string; gitDir: string }): Promise<RepositoryUnavailable | undefined>;
  createWorkspace(request: { path: string; gitDir: string; branch: string; commit: string }):
    Promise<{ path: string; gitDir: string; branch: string }>;
  copyCommit(request: { id: string; gitDir: string; kernelDir: string; commit: string; base: string }): Promise<CopyCommitResult>;
  deliverBranch(request: BranchDelivery & { kernelDir: string }): Promise<BranchDelivery>;
}

export interface ModelLogin {
  issue(request: { provider: ModelProvider; minimumValidityMs: number; agentDirs: string[] }): Promise<ModelTokenResult>;
}

export interface Clock {
  now(): number;
}
