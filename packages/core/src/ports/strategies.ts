import type { KnowledgeRecord, KnowledgeRevisionInput } from '../domain/knowledge.js';
import type { CompiledContext, HostCoverage } from '../domain/context.js';
import type { HydratedMessage } from '../domain/types.js';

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

export interface ContextSelectionCandidate {
  readonly logicalId: string;
  readonly revisionId: string;
  readonly kind: 'decision' | 'constraint' | 'fact';
  readonly status: 'proposed' | 'disputed' | 'needs_review' | 'accepted' | 'deprecated' | 'superseded';
  readonly statement: string;
  readonly sourceTrust: KnowledgeRecord['sourceTrust'];
  readonly instructionAuthority: KnowledgeRecord['instructionAuthority'];
  readonly critical: boolean;
}

export interface ContextSelectionPolicyInput {
  readonly workspaceId: string;
  readonly commitId: string;
  readonly task: string;
  readonly candidates: readonly ContextSelectionCandidate[];
  readonly limit: number;
}

/**
 * Optional host policy for ordering/filtering version-visible dynamic knowledge.
 * Core still enforces visibility, status and critical-constraint retention afterwards.
 */
export interface ContextSelectionPolicy {
  select(input: ContextSelectionPolicyInput): readonly string[];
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

export interface KnowledgeExtractorInput {
  readonly workspaceId: string;
  readonly commitId: string;
  readonly messages: readonly HydratedMessage[];
  readonly existingRecords: readonly KnowledgeRecord[];
}

/**
 * Optional host-supplied extractor. Its output is always re-validated by Core and
 * may never silently promote untrusted sources to accepted / governed_rule.
 */
export interface KnowledgeExtractor {
  extract(input: KnowledgeExtractorInput): readonly KnowledgeRevisionInput[];
}

/**
 * Pure provider boundary contract. VAW Core never calls any network by itself;
 * hosts may use this shape to connect a real model or an offline deterministic stub.
 */
export interface ProviderAdapter {
  readonly name: string;
  readonly hostCoverage: HostCoverage;
  countTokens?(text: string): number;
  formatContext(compiled: CompiledContext): unknown;
  complete?(formatted: unknown): unknown | Promise<unknown>;
}

