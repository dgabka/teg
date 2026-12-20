import type { LaunchSpec } from "../protocol/index.ts";
import type { CopyCommitResult, ModelProvider, ModelTokenResult } from "../record/index.ts";

export interface Sandbox {
  runtimeVersion(): string | null;
  probe(spec: LaunchSpec, argv: string[], expectedChecks: string[]): Promise<string[]>;
}

export interface Host {
  ensureSession(label: string): Promise<string>;
  createBlock(request: { id: string; sessionId: string; command: string[] }): Promise<string>;
}

export interface Git {
  identify(source: string): Promise<{ source: string; repository: string }>;
  fetchCheckout(request: { source: string; gitDir: string }): Promise<void>;
  createWorkspace(request: { path: string; gitDir: string; branch: string; commit: string }):
    Promise<{ path: string; gitDir: string; branch: string }>;
  copyCommit(request: { id: string; gitDir: string; kernelDir: string; commit: string; base: string }): Promise<CopyCommitResult>;
}

export interface ModelLogin {
  issue(request: { provider: ModelProvider; minimumValidityMs: number; agentDirs: string[] }): Promise<ModelTokenResult>;
}

export interface Clock {
  now(): number;
}
