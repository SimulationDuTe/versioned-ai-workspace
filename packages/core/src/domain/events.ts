import type { KnowledgeStatus } from './knowledge.js';
import type { CommitKind, PrincipalRef } from './types.js';

export type WorkspaceEventType =
  | 'branch.head_updated'
  | 'knowledge.revision_committed'
  | 'merge.proposal_created'
  | 'merge.completed'
  | 'dependency.invalidation_changed';

export interface WorkspaceEventBase {
  readonly id: string;
  readonly sequence: number;
  readonly type: WorkspaceEventType;
  readonly workspaceId: string;
  readonly occurredAt: string;
}

export interface BranchHeadUpdatedEvent extends WorkspaceEventBase {
  readonly type: 'branch.head_updated';
  readonly branchName: string;
  readonly previousHeadCommitId: string | null;
  readonly headCommitId: string;
  readonly commitId: string;
  readonly commitKind: CommitKind;
  readonly author: PrincipalRef;
}

export interface KnowledgeRevisionCommittedEvent extends WorkspaceEventBase {
  readonly type: 'knowledge.revision_committed';
  readonly branchName: string;
  readonly commitId: string;
  readonly logicalIds: readonly string[];
  readonly revisions: readonly {
    readonly logicalId: string;
    readonly revisionId: string;
    readonly status: KnowledgeStatus;
  }[];
  readonly author: PrincipalRef;
}

export interface MergeProposalCreatedEvent extends WorkspaceEventBase {
  readonly type: 'merge.proposal_created';
  readonly proposalId: string;
  readonly sourceBranch: string;
  readonly targetBranch: string;
  readonly baseCommitId: string;
  readonly sourceHead: string;
  readonly targetHead: string;
  readonly state: string;
  readonly author: PrincipalRef;
}

export interface MergeCompletedEvent extends WorkspaceEventBase {
  readonly type: 'merge.completed';
  readonly proposalId: string;
  readonly targetBranch: string;
  readonly sourceBranch: string;
  readonly mergeCommitId: string;
  readonly author: PrincipalRef;
}

export interface DependencyStatusChange {
  readonly logicalId: string;
  readonly previousStatus: KnowledgeStatus | null;
  readonly status: KnowledgeStatus | null;
  readonly reason?: string;
}

export interface DependencyInvalidationChangedEvent extends WorkspaceEventBase {
  readonly type: 'dependency.invalidation_changed';
  readonly branchName: string;
  readonly commitId: string;
  readonly changes: readonly DependencyStatusChange[];
}

/** Non-authoritative in-process notification. Never a substitute for audit_events. */
export type WorkspaceEvent =
  | BranchHeadUpdatedEvent
  | KnowledgeRevisionCommittedEvent
  | MergeProposalCreatedEvent
  | MergeCompletedEvent
  | DependencyInvalidationChangedEvent;

export type WorkspaceEventListener = (event: WorkspaceEvent) => void;
