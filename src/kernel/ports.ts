import type { CheckoutError, CIResultRef, Discussion, LaunchSpec } from "../protocol/index.ts";
import type { BranchDelivery, CopyCommitResult, GitIdentity, ModelProvider, ModelTokenResult, PushBranch, PushResult, RerunResult, WorkflowRun, Workspace, WorkspaceMove, WorkspaceRemoval } from "../record/index.ts";

export interface Sandbox {
  runtimeVersion(): string | null;
  probe(spec: LaunchSpec, argv: string[], expectedChecks: readonly string[]): Promise<string[]>;
  /** Consumes and removes the disposable copy at path, even on failure. Abort rejects with signal.reason. */
  run(request: { path: string; hidden: readonly string[]; command: string; timeoutMs: number; signal: AbortSignal }):
    Promise<({ exitCode: number } | { timedOut: true }) & { tail: string }>;
}

export interface Host {
  ensureSession(label: string): Promise<string>;
  createBlock(request: { id: string; sessionId: string; command: string[]; visible: boolean; replaceBlockId?: string }): Promise<string>;
  closeBlock(request: { id: string; sessionLabel: string; blockId: string | null }): Promise<void>;
}

type RepositoryUnavailable = { error: "repository-unavailable" };

export interface Git {
  identify(source: string): Promise<{ source: string; repository: string } | RepositoryUnavailable>;
  checkBranch(request: { repository: string; branch: string }): Promise<"available" | "repository-unavailable" | "branch-in-use">;
  fetchCheckout(request: { source: string; repository: string; branch?: string; gitDir: string; fetchFromAddress?: boolean }):
    Promise<{ baseBranch: string; head: string; identity: GitIdentity } | { error: Exclude<CheckoutError, "missing-start-commit"> }>;
  createWorkspace(request: { path: string; gitDir: string; branch: string; commit: string; identity?: GitIdentity }):
    Promise<{ path: string; gitDir: string; branch: string }>;
  /** The caller must stop the Agent before moving its Workspace. */
  moveWorkspace(request: Workspace & { kernelDir: string; commit: string }): Promise<WorkspaceMove>;
  removeWorkspace(workspace: Workspace): Promise<WorkspaceRemoval>;
  copyCommit(request: { id: string; gitDir: string; kernelDir: string; commit: string; base: string }): Promise<CopyCommitResult>;
  deliverBranch(request: BranchDelivery & { kernelDir: string }): Promise<BranchDelivery | { error: string }>;
  pushBranch(request: PushBranch & { kernelDir: string }): Promise<PushResult>;
  /** The caller supplies an empty directory reserved for this copy. */
  exportCommit(request: { kernelDir: string; commit: string; path: string }): Promise<void>;
  readWorkflows(request: { kernelDir: string; commit: string }): Promise<(string | null)[]>;
}

export type ForgePullRequest = {
  number: number; nodeId: string; url: string; body: string | null; baseBranch: string; draft: boolean; open: boolean;
};
type ForgeError = { error: string };
export type CIResult = CIResultRef & {
  status: "passed" | "failed" | "pending";
  run?: WorkflowRun;
  conclusion?: string;
  description?: string;
  failingJobs?: readonly { id: number; name: string }[];
};
export type CIReadResult = { commit: string; results: readonly CIResult[] } | (ForgeError & { closed?: true });

export interface Forge {
  readDiscussion(request: { repository: string; number: number }): Promise<{ discussion: Discussion } | ForgeError>;
  /** Finds the open pull request for a branch. Closed ones can belong to earlier work. */
  findPullRequest(request: { repository: string; branch: string }): Promise<ForgePullRequest | null | ForgeError>;
  readPullRequest(request: { repository: string; number: number }): Promise<ForgePullRequest | ForgeError>;
  openDraft(request: { repository: string; branch: string; baseBranch: string; title: string; body: string }):
    Promise<ForgePullRequest | ForgeError>;
  updateDescription(request: { repository: string; number: number; body: string }): Promise<ForgePullRequest | ForgeError>;
  setDraft(request: { repository: string; nodeId: string; draft: boolean }): Promise<{ draft: boolean } | ForgeError>;
  readCI(request: { repository: string; commit: string }): Promise<CIReadResult>;
  rerunFailedJobs(request: { repository: string; commit: string; run: WorkflowRun }): Promise<RerunResult>;
  readJobLogTail(request: { repository: string; jobId: number }): Promise<{ tail: string } | ForgeError>;
}

export interface ModelLogin {
  issue(request: { provider: ModelProvider; minimumValidityMs: number; agentDirs: string[] }): Promise<ModelTokenResult>;
}

export interface Clock {
  now(): number;
}
