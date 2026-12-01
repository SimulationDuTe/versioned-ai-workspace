import type { KnowledgeRevisionInput } from './knowledge.js';
import type { PrincipalRef } from './types.js';

export type MergeProposalState =
  | 'draft'
  | 'ready'
  | 'approved'
  | 'changes_requested'
  | 'merged'
  | 'stale'
  | 'closed';

export type MergeConflictType =
  | 'identity_conflict'
  | 'slot_conflict'
  | 'dependency_conflict'
  | 'trust_violation'
  | 'fact_review_escalation'
  | 'possible_conflict';

export type MergeConflictSeverity = 'blocking' | 'review_required';

export type MergeResolutionChoice = 'source' | 'target' | 'both' | 'custom';

export interface MergeConflictResolution {
  readonly chosen: MergeResolutionChoice;
  readonly resolvedAt: string;
  readonly resolvedBy: PrincipalRef;
  readonly note?: string;
  readonly customRevision?: KnowledgeRevisionInput;
  readonly customRevisionDigest?: string;
}

export interface MergeConflict {
  readonly id: string;
  readonly type: MergeConflictType;
  readonly severity: MergeConflictSeverity;
  readonly logicalId?: string;
  readonly otherLogicalId?: string;
  readonly message: string;
  readonly flags?: readonly string[];
  readonly resolution?: MergeConflictResolution;
}

export interface MergeReviewRecord {
  readonly id: string;
  readonly proposalId: string;
  readonly workspaceId: string;
  readonly proposalDigest: string;
  readonly baseCommitId: string;
  readonly sourceHead: string;
  readonly targetHead: string;
  readonly decision: 'approve' | 'request_changes';
  readonly reviewer: PrincipalRef;
  readonly comment?: string;
  readonly createdAt: string;
}

export interface MergeProposalPayload {
  readonly conflicts: readonly MergeConflict[];
  readonly reviewReasons: readonly string[];
  readonly requiresReview: boolean;
  readonly discussionDigest?: string;
}

/**
 * Durable merge proposal record. `proposalDigest` binds the exact three-way heads and
 * conflicts; reviews bind that digest (ADR-002 / ADR-005).
 */
export interface MergeProposalRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly sourceBranch: string;
  readonly targetBranch: string;
  readonly baseCommitId: string;
  readonly sourceHead: string;
  readonly targetHead: string;
  readonly proposalDigest: string;
  readonly state: MergeProposalState;
  readonly conflicts: readonly MergeConflict[];
  readonly reviewReasons: readonly string[];
  readonly requiresReview: boolean;
  readonly discussionDigest?: string;
  readonly mergeCommitId?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}
