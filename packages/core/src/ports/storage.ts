import type {
  AuditEvent,
  BranchRef,
  Execution,
  ExecutionChunk,
  IdempotencyRecord,
  MessageEvent,
  StorageIntegrityReport,
  StoredObject,
  WorkCommit,
  WorkspaceRef,
} from '../domain/types.js';
import type {
  MergeConflict,
  MergeProposalRecord,
  MergeProposalState,
  MergeReviewRecord,
} from '../domain/merge.js';
import type {
  CompressionProposalRecord,
  CompressionProposalStatus,
} from '../domain/compression.js';
import type {
  InputReceipt,
  InputReceiptFilter,
  KnowledgeSearchHit,
} from '../domain/context.js';
import type { KnowledgeKind, KnowledgeStatus } from '../domain/knowledge.js';
import type {
  SensitivePayloadRecord,
  SensitivePayloadStatus,
} from '../domain/privacy.js';

export interface KnowledgeRevisionSearchInput {
  readonly matchQuery: string;
  readonly visibleRevisionIds: readonly string[];
  readonly limit: number;
  readonly kinds?: readonly KnowledgeKind[];
  readonly statuses?: readonly KnowledgeStatus[];
}

export interface StorageReadOps {
  getWorkspace(workspaceId: string): WorkspaceRef | null;
  getObject(hash: string): StoredObject | null;
  getCommitRecord(commitId: string): { id: string; workspaceId: string; bodyHash: string; createdAt: string } | null;
  getCommitParents(commitId: string): string[];
  getRef(workspaceId: string, name: string): BranchRef | null;
  listRefs(workspaceId: string): BranchRef[];
  getMessageEvent(messageId: string): MessageEvent | null;
  getExecution(executionId: string): Execution | null;
  listExecutions(workspaceId: string, status?: Execution['status']): Execution[];
  listExecutionChunks(executionId: string): ExecutionChunk[];
  listAuditEvents(workspaceId: string): AuditEvent[];
  getIdempotency(workspaceId: string, key: string): IdempotencyRecord | null;
  // Gate B1
  getMergeProposal(proposalId: string): MergeProposalRecord | null;
  listMergeProposals(workspaceId: string, state?: MergeProposalState): MergeProposalRecord[];
  listMergeReviews(proposalId: string): MergeReviewRecord[];
  getCompressionProposal(proposalId: string): CompressionProposalRecord | null;
  listCompressionProposals(workspaceId: string, branchName?: string): CompressionProposalRecord[];
  // Gate B2
  searchKnowledgeRevisions(input: KnowledgeRevisionSearchInput): readonly KnowledgeSearchHit[];
  getInputReceipt(workspaceId: string, receiptId: string): InputReceipt | null;
  listInputReceipts(workspaceId: string, filter?: InputReceiptFilter): InputReceipt[];
  // v1.1 — external sensitive payloads
  getSensitivePayload(workspaceId: string, payloadId: string): SensitivePayloadRecord | null;
  listSensitivePayloads(
    workspaceId: string,
    status?: SensitivePayloadStatus,
  ): SensitivePayloadRecord[];
}

export interface MergeProposalPatch {
  readonly state?: MergeProposalState;
  readonly proposalDigest?: string;
  readonly conflicts?: readonly MergeConflict[];
  readonly reviewReasons?: readonly string[];
  readonly requiresReview?: boolean;
  readonly mergeCommitId?: string;
  readonly updatedAt: string;
}

export interface StorageTx extends StorageReadOps {
  insertWorkspace(workspace: WorkspaceRef): void;
  putObjectIfAbsent(obj: StoredObject): void;
  insertCommit(commit: WorkCommit, bodyHash: string): void;
  insertRef(ref: BranchRef): void;
  /**
   * Optimistic CAS ref update. Returns true if exactly 1 row matched expectedHead and updated.
   */
  casUpdateRef(
    workspaceId: string,
    branchName: string,
    expectedHead: string,
    newHead: string,
    updatedAt: string,
  ): boolean;
  insertMessageEvent(event: MessageEvent): void;
  insertExecution(execution: Execution): void;
  updateExecution(
    executionId: string,
    patch: {
      status: Execution['status'];
      endCommitId?: string | null;
      orphanedArtifactHash?: string | null;
      failureReason?: string | null;
      finishedAt: string;
    },
  ): void;
  insertExecutionChunk(chunk: ExecutionChunk): void;
  insertAuditEvent(event: AuditEvent, eventHash: string): void;
  insertIdempotency(record: IdempotencyRecord): void;
  // Gate B1
  insertMergeProposal(proposal: MergeProposalRecord): void;
  updateMergeProposal(proposalId: string, patch: MergeProposalPatch): void;
  insertMergeReview(review: MergeReviewRecord): void;
  insertCompressionProposal(proposal: CompressionProposalRecord): void;
  updateCompressionProposal(
    proposalId: string,
    patch: {
      readonly status: CompressionProposalStatus;
      readonly validationIssues?: readonly string[];
      readonly updatedAt: string;
    },
  ): void;
  // Gate B2
  insertInputReceipt(receipt: InputReceipt): void;
  // v1.1
  insertSensitivePayload(record: SensitivePayloadRecord): void;
  eraseSensitivePayloadRow(
    workspaceId: string,
    payloadId: string,
    reason: string,
    erasedAt: string,
  ): void;
}

export interface WorkspaceStore extends StorageReadOps {
  /** Execute callback inside an atomic write transaction (e.g. BEGIN IMMEDIATE). */
  runInWriteTransaction<T>(fn: (tx: StorageTx) => T, txLabel?: string): T;
  /** Run storage-level integrity checks (e.g. PRAGMA quick_check & foreign_key_check). */
  checkStorageIntegrity(): StorageIntegrityReport;
  /** Rebuild the derived FTS index from authoritative immutable objects. */
  rebuildSearchIndex(): number;
  /** Physically truncate the write-ahead log after sensitive erasure; no-op for in-memory stores. */
  checkpointTruncate(): void;
  close(): void;
}
