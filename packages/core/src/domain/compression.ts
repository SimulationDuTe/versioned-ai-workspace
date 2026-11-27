import { isTerminalStatus, type KnowledgeRecord, type KnowledgeStatus } from './knowledge.js';

export interface CompressionAnchor {
  readonly baseCommitId: string;
  readonly sourceStartEventId: string;
  readonly sourceEndEventId: string;
  readonly policyRevisionId: string;
}

export type CompressionProposalStatus = 'proposed' | 'accepted' | 'rejected' | 'stale';

export interface CompressionProposalInput {
  readonly proposedSummary: string;
  readonly extractedRecordIds?: readonly string[];
  readonly preservedConstraintIds?: readonly string[];
  readonly referencedRecordStatuses?: Readonly<Record<string, KnowledgeStatus>>;
  readonly omittedTopics?: readonly string[];
  readonly modelAndPromptHash: string;
}

/** Host-facing / durable compression proposal bound to a precise anchor (ADR-003). */
export interface CompressionProposalRecord
  extends Omit<
    CompressionProposalInput,
    'extractedRecordIds' | 'preservedConstraintIds' | 'referencedRecordStatuses' | 'omittedTopics'
  > {
  readonly id: string;
  readonly workspaceId: string;
  readonly branchName: string;
  readonly anchor: CompressionAnchor;
  readonly status: CompressionProposalStatus;
  readonly validationIssues: readonly string[];
  readonly extractedRecordIds: readonly string[];
  readonly preservedConstraintIds: readonly string[];
  readonly referencedRecordStatuses: Readonly<Record<string, KnowledgeStatus>>;
  readonly omittedTopics: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CompressionEntry {
  readonly proposalId: string;
  readonly branchId: string;
  readonly anchor: CompressionAnchor;
  readonly summary: string;
  readonly extractedRecordIds: readonly string[];
  readonly preservedConstraintIds: readonly string[];
  readonly sourceStartEventId: string;
  readonly sourceEndEventId: string;
  readonly appliedAt: string;
}

/** Immutable accepted compression mapping pointed to by WorkCommit.compressionRoot. */
export interface CompressionManifestBody {
  readonly schemaVersion: 2;
  readonly entries: readonly CompressionEntry[];
}

export interface CompressionFidelityInput {
  readonly records: ReadonlyMap<string, KnowledgeRecord>;
  readonly preservedConstraintIds: readonly string[];
  readonly referencedRecordStatuses: Readonly<Record<string, KnowledgeStatus>>;
}

/**
 * Deterministic state-fidelity and critical-constraint retention validation (T11 / T23).
 *
 * - Every active `critical` constraint must be preserved.
 * - A record that is actually `proposed` may never be presented as `accepted`.
 * - A `deprecated` / `superseded` record may never be resurrected to an active status.
 */
export function validateCompressionFidelity(input: CompressionFidelityInput): string[] {
  const violations: string[] = [];
  const preserved = new Set(input.preservedConstraintIds);

  for (const [logicalId, record] of input.records) {
    if (record.kind === 'constraint' && record.critical && !isTerminalStatus(record.status)) {
      if (!preserved.has(logicalId)) {
        violations.push(`critical constraint "${logicalId}" is missing from preservedConstraintIds`);
      }
    }
  }

  for (const [logicalId, claimed] of Object.entries(input.referencedRecordStatuses)) {
    const record = input.records.get(logicalId);
    if (!record) {
      violations.push(`referenced record "${logicalId}" does not exist in the current manifest`);
      continue;
    }
    if (!isTerminalStatus(claimed) && isTerminalStatus(record.status)) {
      violations.push(
        `record "${logicalId}" is actually "${record.status}" but the proposal resurrects it as "${claimed}"`,
      );
      continue;
    }
    if (claimed === 'accepted' && record.status !== 'accepted') {
      violations.push(
        `record "${logicalId}" is actually "${record.status}" but the proposal claims "accepted" (unauthorized status upgrade)`,
      );
    }
  }

  return violations;
}
