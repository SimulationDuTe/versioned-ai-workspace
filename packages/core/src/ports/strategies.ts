import type { KnowledgeRecord } from '../domain/knowledge.js';

export interface PossibleConflictCandidate {
  readonly logicalId: string;
  readonly otherLogicalId?: string;
  readonly reason: string;
}

export interface SemanticMatcherInput {
  readonly workspaceId: string;
  readonly baseCommitId: string;
  readonly sourceHead: string;
  readonly targetHead: string;
  readonly sourceChanged: readonly KnowledgeRecord[];
  readonly targetChanged: readonly KnowledgeRecord[];
  readonly baseRecords: readonly KnowledgeRecord[];
}

/**
 * Optional second-stage semantic matcher port (ADR-002 / §6.3).
 * It may only propose review-required `possible_conflict` candidates; it can never
 * force-merge or resolve anything by itself.
 */
export interface SemanticMatcher {
  proposePossibleConflicts(input: SemanticMatcherInput): readonly PossibleConflictCandidate[];
}

export interface CompressionGenerateInput {
  readonly branchName: string;
  readonly baseCommitId: string;
  readonly sourceStartEventId: string;
  readonly sourceEndEventId: string;
  readonly policyRevisionId: string;
  readonly records: readonly KnowledgeRecord[];
}

/**
 * Optional host-supplied compressor port (ADR-003). Core always re-validates its output
 * through the deterministic anchor / fidelity checks.
 */
export interface ContextCompressor {
  proposeCompression(input: CompressionGenerateInput): {
    readonly proposedSummary: string;
    readonly extractedRecordIds?: readonly string[];
    readonly preservedConstraintIds?: readonly string[];
    readonly referencedRecordStatuses?: Readonly<Record<string, KnowledgeRecord['status']>>;
    readonly omittedTopics?: readonly string[];
    readonly modelAndPromptHash: string;
  };
}
