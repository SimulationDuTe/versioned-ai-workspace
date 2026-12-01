import {
  AuthorizationError,
  CasConflictError,
  CompressionFidelityError,
  CompressionStaleError,
  ContextBudgetExceededError,
  IdempotencyMismatchError,
  InvalidStateError,
  InvariantViolationError,
  MergeConflictError,
  NotFoundError,
  ProposalStaleError,
  TrustViolationError,
} from '../domain/errors.js';
import {
  createDefaultSchemaRegistry,
  type SchemaDecoderRegistry,
} from '../domain/schema-registry.js';
import type {
  CompressionEntry,
  CompressionManifestBody,
  CompressionProposalInput,
  CompressionProposalRecord,
  CompressionProposalStatus,
  CompressionAnchor,
} from '../domain/compression.js';
import { validateCompressionFidelity } from '../domain/compression.js';
import type {
  BlameStep,
  CompileContextInput,
  CompileContextResult,
  CompiledContext,
  CompiledContextInputBody,
  ContextBudget,
  ContextCompileRequest,
  ContextExclusion,
  ContextPrefixHashes,
  ContextSourceMapEntry,
  DynamicContext,
  DynamicEvidenceEntry,
  DynamicKnowledgeEntry,
  DynamicMessageEntry,
  DynamicSummaryEntry,
  HostCoverage,
  InputReceipt,
  InputReceiptBody,
  InputReceiptFilter,
  InputReceiptWithExactInput,
  KnowledgeSearchHit,
  PreviewContextInput,
  SearchAtResult,
  WorkspacePrefixEntry,
} from '../domain/context.js';
import type { DagReader } from '../domain/dag.js';
import { computeLowestCommonAncestor, isAncestorOrSelf } from '../domain/dag.js';
import type {
  BranchHeadUpdatedEvent,
  DependencyInvalidationChangedEvent,
  DependencyStatusChange,
  KnowledgeRevisionCommittedEvent,
  MergeCompletedEvent,
  MergeProposalCreatedEvent,
  WorkspaceEvent,
  WorkspaceEventListener,
} from '../domain/events.js';
import {
  collectTransitiveUpstream,
  computeDependencyImpact,
  computeEffectiveStatuses,
  type DependencyImpactEntry,
} from '../domain/dependency.js';
import type {
  KnowledgeManifestBody,
  KnowledgeManifestEntry,
  KnowledgeRecord,
  KnowledgeRecordBody,
  KnowledgeRevisionInput,
  KnowledgeKind,
  KnowledgeStatus,
  SourceFreshness,
  TrustAuthorization,
} from '../domain/knowledge.js';
import {
  assertKnowledgeIdentity,
  assertTrustBoundary,
  isTerminalStatus,
  recordsEquivalent,
} from '../domain/knowledge.js';
import { extractKnowledgeProposals } from '../domain/knowledge-extraction.js';
import type {
  EraseSensitivePayloadInput,
  EraseSensitivePayloadResult,
  PutSensitivePayloadInput,
  PutSensitivePayloadResult,
  SensitivePayloadMetadata,
  SensitivePayloadRecord,
  SensitivePayloadStatus,
} from '../domain/privacy.js';
import type {
  MergeConflict,
  MergeConflictResolution,
  MergeProposalRecord,
  MergeProposalState,
  MergeReviewRecord,
  MergeResolutionChoice,
} from '../domain/merge.js';
import type {
  ContextSelectionCandidate,
  ContextSelectionPolicy,
  ContextCompressor,
  KnowledgeExtractor,
  ProviderAdapter,
  SemanticMatcher,
} from '../ports/strategies.js';

interface KnowledgeState {
  readonly root: string;
  readonly records: ReadonlyMap<string, KnowledgeRecord>;
}
import {
  CURRENT_SCHEMA_VERSION,
  type AuditEvent,
  type AuditEventBody,
  type BranchRef,
  type ClockPort,
  type Execution,
  type ExecutionChunk,
  type HistoryReconstruction,
  type HydratedMessage,
  type IdGeneratorPort,
  type IntegrityIssue,
  type MessageContent,
  type MessageEvent,
  type MessageEventBody,
  type PrincipalRef,
  type ReadOnlyWorkspaceView,
  type RecoveryReport,
  type StoredObject,
  type WorkCommit,
  type WorkCommitBody,
  type WorkspaceRef,
} from '../domain/types.js';
import { hashCanonicalObject } from '../hash/sha256.js';
import type { StorageReadOps, StorageTx, WorkspaceStore } from '../ports/storage.js';

export interface RevertCommitInput {
  workspaceId: string;
  branch: string;
  targetCommitId: string;
  expectedHead: string;
  idempotencyKey: string;
  author: PrincipalRef;
  reason?: string;
  createdAt?: string;
}

export interface RevertCommitResult {
  commit: WorkCommit;
  branch: BranchRef;
  knowledgeRoot: string;
  records: KnowledgeRecord[];
  revertedToCommitId: string;
  primaryParentCommitId: string;
  changedLogicalIds: string[];
}

export type ListAuditEventsFilter = {
  commitId?: string;
  branchName?: string;
  type?: string;
};

export interface WorkspaceServiceOptions {
  store: WorkspaceStore;
  clock?: ClockPort;
  ids?: IdGeneratorPort;
  schemaRegistry?: SchemaDecoderRegistry;
  /** Optional second-stage semantic matcher (ADR-002). Never required for Gate B1. */
  semanticMatcher?: SemanticMatcher;
  /** Optional deterministic token counter used by the Context Compiler (Gate B2). */
  tokenCounter?: (text: string) => number;
  /** Optional host selection policy for dynamic knowledge/evidence (Gate B2). */
  contextSelectionPolicy?: ContextSelectionPolicy;
  /** Optional host-supplied compressor port (Gate C composition). */
  contextCompressor?: ContextCompressor;
  /** Default recent-message limit for dynamic context (Gate B2). */
  defaultContextMessageLimit?: number;
  /** Optional knowledge extraction port (Gate C). Never required by Core. */
  knowledgeExtractor?: KnowledgeExtractor;
  /** Optional provider adapter contract; Core never invokes network I/O itself. */
  providerAdapter?: ProviderAdapter;
  /** Optional hook invoked when a subscriber throws; the error never escapes the command. */
  onSubscriberError?: (error: unknown, event: WorkspaceEvent) => void;
}

export interface InitWorkspaceInput {
  workspaceId?: string;
  name: string;
  author: PrincipalRef;
  defaultBranch?: string;
  createdAt?: string;
}

export interface InitWorkspaceResult {
  workspace: WorkspaceRef;
  branch: BranchRef;
  rootCommit: WorkCommit;
}

export interface ForkBranchInput {
  workspaceId: string;
  fromCommitId: string;
  branchName: string;
  author: PrincipalRef;
  protected?: boolean;
  createdAt?: string;
}

export interface AppendMessageInput {
  role: MessageContent['role'];
  text: string;
  metadata?: Readonly<Record<string, unknown>>;
}

export interface BeginTurnInput {
  workspaceId: string;
  branch: string;
  expectedHead: string;
  userMessage: AppendMessageInput;
  idempotencyKey: string;
  author: PrincipalRef;
  executionId?: string;
  createdAt?: string;
  /** Optional explicit user state revisions applied atomically at Turn Open (T16 / §5.1). */
  explicitRevisions?: readonly KnowledgeRevisionInput[];
}

export interface BeginTurnResult {
  commit: WorkCommit;
  message: MessageEvent;
  execution: Execution;
  branch: BranchRef;
}

export interface AppendChunkInput {
  workspaceId: string;
  executionId: string;
  seq: number;
  delta: string;
  createdAt?: string;
}

export interface CompleteTurnInput {
  workspaceId: string;
  executionId: string;
  expectedHead: string;
  assistantMessage: AppendMessageInput;
  idempotencyKey: string;
  author: PrincipalRef;
  createdAt?: string;
}

export type CompleteTurnResult =
  | {
      readonly outcome: 'committed';
      readonly commit: WorkCommit;
      readonly message: MessageEvent;
      readonly execution: Execution;
      readonly branch: BranchRef;
    }
  | {
      readonly outcome: 'orphaned';
      readonly reason: 'head_moved';
      readonly expectedHead: string;
      readonly actualHead: string;
      readonly execution: Execution;
      readonly artifactHash: string;
    };

export interface CommitIntegrationInput {
  workspaceId: string;
  branch: string;
  expectedHead: string;
  additionalParents?: readonly string[];
  reason: string;
  author: PrincipalRef;
  idempotencyKey: string;
  knowledgeRoot?: string;
  contextPolicyRoot?: string;
  compressionRoot?: string;
  evidenceRoot?: string;
  mergeProposalId?: string;
  createdAt?: string;
}

export interface CommitIntegrationResult {
  commit: WorkCommit;
  branch: BranchRef;
}

// ---------------------------------------------------------------------------
// Gate B1 — knowledge state governance, merge and compression APIs
// ---------------------------------------------------------------------------

export interface KnowledgeMutationResult {
  readonly commit: WorkCommit;
  readonly branch: BranchRef;
  readonly knowledgeRoot: string;
  readonly records: readonly KnowledgeRecord[];
}

export interface ApplyExplicitRevisionInput {
  workspaceId: string;
  branch: string;
  expectedHead: string;
  idempotencyKey: string;
  author: PrincipalRef;
  revisions: readonly KnowledgeRevisionInput[];
  reason?: string;
  createdAt?: string;
}

export interface ProposeKnowledgeChangeInput {
  workspaceId: string;
  branch: string;
  expectedHead: string;
  idempotencyKey: string;
  author: PrincipalRef;
  revisions: readonly KnowledgeRevisionInput[];
  reason?: string;
  createdAt?: string;
}

export interface MarkSourceFreshnessInput {
  workspaceId: string;
  branch: string;
  expectedHead: string;
  idempotencyKey: string;
  author: PrincipalRef;
  logicalId: string;
  freshness: SourceFreshness;
  note?: string;
  createdAt?: string;
}

export interface ReverifyRecordInput {
  workspaceId: string;
  branch: string;
  expectedHead: string;
  idempotencyKey: string;
  author: PrincipalRef;
  logicalId: string;
  basis: string;
  sourceFreshness?: SourceFreshness;
  authorization?: TrustAuthorization;
  createdAt?: string;
}

export interface KnowledgeListFilter {
  readonly kind?: KnowledgeRecord['kind'];
  readonly status?: KnowledgeStatus;
  readonly scopeKey?: string;
  readonly slotKey?: string;
  readonly logicalId?: string;
  readonly criticalOnly?: boolean;
}

export interface ListKnowledgeResult {
  readonly workspaceId: string;
  readonly commitId: string;
  readonly records: readonly KnowledgeRecord[];
}

export interface DiffRef {
  readonly workspaceId: string;
  readonly ref: string;
}

export interface KnowledgeDiffEntry {
  readonly logicalId: string;
  readonly changeType: 'added' | 'removed' | 'modified';
  readonly from?: KnowledgeRecord;
  readonly to?: KnowledgeRecord;
  readonly statusChanged: boolean;
  readonly contentChanged: boolean;
  readonly dependencyChanged: boolean;
}

export interface KnowledgeDiffResult {
  readonly workspaceId: string;
  readonly fromCommitId: string;
  readonly toCommitId: string;
  readonly changes: readonly KnowledgeDiffEntry[];
}

export interface DependencyImpactResult {
  readonly workspaceId: string;
  readonly commitId: string;
  readonly logicalId: string;
  readonly impacted: readonly DependencyImpactEntry[];
}

export interface PrepareMergeInput {
  workspaceId: string;
  sourceBranch: string;
  targetBranch: string;
  expectedSourceHead: string;
  expectedTargetHead: string;
  idempotencyKey: string;
  author: PrincipalRef;
  discussionDigest?: string;
  createdAt?: string;
}

export interface ReviewMergeProposalInput {
  workspaceId: string;
  proposalId: string;
  expectedProposalDigest: string;
  decision: 'approve' | 'request_changes';
  reviewer: PrincipalRef;
  comment?: string;
  idempotencyKey: string;
  createdAt?: string;
}

export interface ReviewMergeProposalResult {
  readonly proposal: MergeProposalRecord;
  readonly review: MergeReviewRecord;
}

export interface ResolveMergeConflictInput {
  workspaceId: string;
  proposalId: string;
  conflictId: string;
  chosen: MergeResolutionChoice;
  customRevision?: KnowledgeRevisionInput;
  note?: string;
  idempotencyKey: string;
  author: PrincipalRef;
  createdAt?: string;
}

export interface ExecuteMergeInput {
  workspaceId: string;
  proposalId: string;
  expectedTargetHead: string;
  expectedProposalDigest: string;
  idempotencyKey: string;
  author: PrincipalRef;
  createdAt?: string;
}

export interface ExecuteMergeResult {
  readonly commit: WorkCommit;
  readonly branch: BranchRef;
  readonly proposal: MergeProposalRecord;
}

export interface CloseMergeProposalInput {
  workspaceId: string;
  proposalId: string;
  reason: string;
  idempotencyKey: string;
  author: PrincipalRef;
  createdAt?: string;
}

export interface ProposeCompressionInput {
  workspaceId: string;
  branch: string;
  expectedHead: string;
  idempotencyKey: string;
  author: PrincipalRef;
  anchor: CompressionAnchor;
  /** Optional explicit proposal; when omitted, the injected ContextCompressor is used. */
  proposal?: CompressionProposalInput;
  createdAt?: string;
}

export interface ApplyCompressionInput {
  workspaceId: string;
  branch: string;
  proposalId: string;
  expectedHead: string;
  idempotencyKey: string;
  author: PrincipalRef;
  createdAt?: string;
}

export interface ApplyCompressionResult {
  readonly commit: WorkCommit;
  readonly branch: BranchRef;
  readonly proposal: CompressionProposalRecord;
  readonly compressionRoot: string;
}

export interface RejectCompressionInput {
  workspaceId: string;
  proposalId: string;
  reason: string;
  idempotencyKey: string;
  author: PrincipalRef;
  createdAt?: string;
}

class DefaultClock implements ClockPort {
  nowIso(): string {
    return new Date().toISOString();
  }
}

class CounterIdGenerator implements IdGeneratorPort {
  private counter = 0;

  nextId(prefix: string): string {
    this.counter += 1;
    const ts = Date.now().toString(36);
    const seq = this.counter.toString(36).padStart(4, '0');
    const rand = Math.floor(Math.random() * 0x1000000)
      .toString(36)
      .padStart(5, '0');
    return `${prefix}_${ts}_${seq}_${rand}`;
  }
}

function makeStoredObject(kind: string, schemaVersion: number, payload: unknown): StoredObject {
  const { canonicalJson, hash } = hashCanonicalObject(kind, schemaVersion, payload);
  return {
    hash,
    kind,
    schemaVersion,
    payloadJson: canonicalJson,
  };
}

export class VersionedWorkspaceService {
  private readonly store: WorkspaceStore;
  private readonly clock: ClockPort;
  private readonly ids: IdGeneratorPort;
  private readonly registry: SchemaDecoderRegistry;
  private readonly semanticMatcher?: SemanticMatcher;
  private readonly tokenCounter: (text: string) => number;
  private readonly contextSelectionPolicy?: ContextSelectionPolicy;
  private readonly contextCompressor?: ContextCompressor;
  private readonly defaultContextMessageLimit: number;
  private readonly knowledgeExtractor?: KnowledgeExtractor;
  private readonly onSubscriberError?: (error: unknown, event: WorkspaceEvent) => void;
  private readonly listeners = new Set<WorkspaceEventListener>();
  private pendingEvents: WorkspaceEvent[] = [];
  private writeDepth = 0;
  private eventSequence = 0;

  constructor(opts: WorkspaceServiceOptions) {
    this.store = opts.store;
    this.clock = opts.clock ?? new DefaultClock();
    this.ids = opts.ids ?? new CounterIdGenerator();
    this.registry = opts.schemaRegistry ?? createDefaultSchemaRegistry();
    this.semanticMatcher = opts.semanticMatcher;
    this.tokenCounter =
      opts.tokenCounter ??
      (opts.providerAdapter?.countTokens
        ? (text: string) => opts.providerAdapter!.countTokens!(text)
        : undefined) ??
      defaultTokenCount;
    this.contextSelectionPolicy = opts.contextSelectionPolicy;
    this.contextCompressor = opts.contextCompressor;
    this.defaultContextMessageLimit = Math.max(0, opts.defaultContextMessageLimit ?? 8);
    this.knowledgeExtractor = opts.knowledgeExtractor;
    this.onSubscriberError = opts.onSubscriberError;
  }

  initWorkspace(input: InitWorkspaceInput): InitWorkspaceResult {
    const workspaceId = input.workspaceId ?? this.ids.nextId('ws');
    const createdAt = input.createdAt ?? this.clock.nowIso();
    const defaultBranch = input.defaultBranch ?? 'main';
    const sessionId = this.ids.nextId('sess');

    return this.runWrite((tx) => {
      if (tx.getWorkspace(workspaceId)) {
        throw new InvalidStateError(`Workspace already exists: ${workspaceId}`);
      }
      const workspace: WorkspaceRef = { id: workspaceId, name: input.name, createdAt };
      tx.insertWorkspace(workspace);

      const emptyKnowledge = makeStoredObject('empty_root', CURRENT_SCHEMA_VERSION, { root: 'knowledge' });
      const emptyPolicy = makeStoredObject('empty_root', CURRENT_SCHEMA_VERSION, { root: 'policy' });
      const emptyCompression = makeStoredObject('empty_root', CURRENT_SCHEMA_VERSION, { root: 'compression' });
      const emptyEvidence = makeStoredObject('empty_root', CURRENT_SCHEMA_VERSION, { root: 'evidence' });
      tx.putObjectIfAbsent(emptyKnowledge);
      tx.putObjectIfAbsent(emptyPolicy);
      tx.putObjectIfAbsent(emptyCompression);
      tx.putObjectIfAbsent(emptyEvidence);

      const commitBody: WorkCommitBody = {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        kind: 'knowledge_integration',
        parents: [],
        workspaceId,
        author: input.author,
        createdAt,
        reason: 'init workspace',
        activeSessionId: sessionId,
        knowledgeRoot: emptyKnowledge.hash,
        contextPolicyRoot: emptyPolicy.hash,
        compressionRoot: emptyCompression.hash,
        evidenceRoot: emptyEvidence.hash,
        auditEventIds: [],
      };
      const commitObj = makeStoredObject('work_commit', CURRENT_SCHEMA_VERSION, commitBody);
      const rootCommit: WorkCommit = { id: commitObj.hash, ...commitBody };
      tx.putObjectIfAbsent(commitObj);
      tx.insertCommit(rootCommit, commitObj.hash);

      const branch: BranchRef = {
        workspaceId,
        name: defaultBranch,
        headCommitId: rootCommit.id,
        protected: true,
        version: 1,
        updatedAt: createdAt,
      };
      tx.insertRef(branch);

      this.recordAudit(tx, {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        workspaceId,
        branchName: defaultBranch,
        commitId: rootCommit.id,
        executionId: null,
        type: 'workspace_initialized',
        actor: input.author,
        details: { name: input.name, defaultBranch },
        createdAt,
      });

      this.queueHeadUpdated(workspaceId, defaultBranch, null, rootCommit);
      return { workspace, branch, rootCommit };
    }, 'initWorkspace');
  }

  forkBranch(input: ForkBranchInput): BranchRef {
    const createdAt = input.createdAt ?? this.clock.nowIso();
    return this.runWrite((tx) => {
      this.requireWorkspace(tx, input.workspaceId);
      const fromCommit = this.loadVerifiedCommit(tx, input.workspaceId, input.fromCommitId);
      if (tx.getRef(input.workspaceId, input.branchName)) {
        throw new InvalidStateError(`Branch already exists: ${input.branchName}`);
      }
      const branch: BranchRef = {
        workspaceId: input.workspaceId,
        name: input.branchName,
        headCommitId: fromCommit.id,
        protected: input.protected ?? false,
        version: 1,
        updatedAt: createdAt,
      };
      tx.insertRef(branch);

      this.recordAudit(tx, {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        workspaceId: input.workspaceId,
        branchName: input.branchName,
        commitId: fromCommit.id,
        executionId: null,
        type: 'branch_forked',
        actor: input.author,
        details: { fromCommitId: fromCommit.id },
        createdAt,
      });

      return branch;
    }, 'forkBranch');
  }

  checkout(input: { workspaceId: string; ref: string }): ReadOnlyWorkspaceView {
    const workspace = this.requireWorkspace(this.store, input.workspaceId);
    const branch = this.store.getRef(input.workspaceId, input.ref);
    const targetCommitId = branch ? branch.headCommitId : input.ref;
    const commit = this.loadVerifiedCommit(this.store, input.workspaceId, targetCommitId);
    const messages = this.reconstructMessages(this.store, input.workspaceId, commit.activeConversationHead);
    return {
      workspace,
      ref: input.ref,
      branch,
      commit,
      messages,
    };
  }

  reconstructHistory(input: { workspaceId: string; commitId: string }): HistoryReconstruction {
    this.requireWorkspace(this.store, input.workspaceId);
    const headCommit = this.loadVerifiedCommit(this.store, input.workspaceId, input.commitId);

    // Deterministic DFS post-order (parents before children, first parent first)
    const visited = new Set<string>();
    const ordered: WorkCommit[] = [];

    const visit = (cid: string): void => {
      if (visited.has(cid)) return;
      visited.add(cid);
      const commit = this.loadVerifiedCommit(this.store, input.workspaceId, cid);
      const storedParents = this.store.getCommitParents(cid);
      if (
        storedParents.length !== commit.parents.length ||
        storedParents.some((p, idx) => p !== commit.parents[idx])
      ) {
        throw new InvariantViolationError(
          `Commit parent edge table mismatch for commit ${cid}`,
        );
      }
      for (const parentId of commit.parents) {
        visit(parentId);
      }
      ordered.push(commit);
    };

    visit(headCommit.id);
    const messages = this.reconstructMessages(this.store, input.workspaceId, headCommit.activeConversationHead);
    return { headCommit, commits: ordered, messages };
  }

  /**
   * Turn Open (ADR-001 / P0-1):
   * Atomically persists user MessageEvent + turn_checkpoint WorkCommit + running Execution
   * + CAS branch ref advance + idempotency record.
   */
  beginTurn(input: BeginTurnInput): BeginTurnResult {
    const createdAt = input.createdAt ?? this.clock.nowIso();
    const requestDigest = hashCanonicalObject('idempotency_request', 1, {
      op: 'beginTurn',
      workspaceId: input.workspaceId,
      branch: input.branch,
      expectedHead: input.expectedHead,
      userMessage: input.userMessage,
      author: input.author,
      explicitRevisions: input.explicitRevisions,
    }).hash;

    return this.runWrite((tx) => {
      const replayed = this.checkIdempotency<BeginTurnResult>(
        tx,
        input.workspaceId,
        input.idempotencyKey,
        requestDigest,
      );
      if (replayed) return replayed;

      this.requireWorkspace(tx, input.workspaceId);
      const branch = tx.getRef(input.workspaceId, input.branch);
      if (!branch) throw new NotFoundError('Branch', input.branch);
      if (branch.headCommitId !== input.expectedHead) {
        throw new CasConflictError(input.branch, input.expectedHead, branch.headCommitId);
      }

      const prevCommit = this.loadVerifiedCommit(tx, input.workspaceId, branch.headCommitId);

      let turnKnowledgeRoot = prevCommit.knowledgeRoot;
      let explicitBefore: ReadonlyMap<string, KnowledgeRecord> | null = null;
      let explicitAfter: ReadonlyMap<string, KnowledgeRecord> | null = null;
      let explicitRecords: KnowledgeRecord[] = [];
      if (input.explicitRevisions && input.explicitRevisions.length > 0) {
        const baseState = this.loadKnowledgeState(tx, prevCommit);
        const applied = this.applyKnowledgeRevisions(tx, baseState, input.explicitRevisions, {
          now: createdAt,
          author: input.author,
          forceStatus: null,
          modeLabel: 'turn_open_explicit_revision',
        });
        turnKnowledgeRoot = applied.root;
        explicitBefore = baseState.records;
        explicitAfter = applied.records;
        explicitRecords = this.toSortedRecords(applied.records).filter((record) =>
          applied.touchedLogicalIds.includes(record.identity.logicalId),
        );
      }

      // Persist immutable user message content & event
      const msgContent: MessageContent = {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        role: input.userMessage.role,
        text: input.userMessage.text,
        metadata: input.userMessage.metadata,
      };
      const contentObj = makeStoredObject('message_content', CURRENT_SCHEMA_VERSION, msgContent);
      tx.putObjectIfAbsent(contentObj);

      const msgBody: MessageEventBody = {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        workspaceId: input.workspaceId,
        sessionId: prevCommit.activeSessionId,
        parentMessageId: prevCommit.activeConversationHead ?? null,
        role: input.userMessage.role,
        contentHash: contentObj.hash,
        createdAt,
      };
      const msgObj = makeStoredObject('message_event', CURRENT_SCHEMA_VERSION, msgBody);
      const message: MessageEvent = { id: msgObj.hash, ...msgBody };
      tx.putObjectIfAbsent(msgObj);
      tx.insertMessageEvent(message);

      // Persist turn_checkpoint commit
      const commitBody: WorkCommitBody = {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        kind: 'turn_checkpoint',
        parents: [prevCommit.id],
        workspaceId: input.workspaceId,
        author: input.author,
        createdAt,
        reason: 'turn_open',
        activeSessionId: prevCommit.activeSessionId,
        activeConversationHead: message.id,
        archivedSessionHeads: prevCommit.archivedSessionHeads,
        knowledgeRoot: turnKnowledgeRoot,
        contextPolicyRoot: prevCommit.contextPolicyRoot,
        compressionRoot: prevCommit.compressionRoot,
        evidenceRoot: prevCommit.evidenceRoot,
        auditEventIds: [],
      };
      const commitObj = makeStoredObject('work_commit', CURRENT_SCHEMA_VERSION, commitBody);
      const commit: WorkCommit = { id: commitObj.hash, ...commitBody };
      tx.putObjectIfAbsent(commitObj);
      tx.insertCommit(commit, commitObj.hash);

      // CAS advance branch ref
      const advanced = tx.casUpdateRef(
        input.workspaceId,
        input.branch,
        input.expectedHead,
        commit.id,
        createdAt,
      );
      if (!advanced) {
        const latest = tx.getRef(input.workspaceId, input.branch);
        throw new CasConflictError(input.branch, input.expectedHead, latest?.headCommitId ?? '<missing>');
      }

      const executionId = input.executionId ?? this.ids.nextId('exec');
      const execution: Execution = {
        id: executionId,
        workspaceId: input.workspaceId,
        branchName: input.branch,
        sessionId: prevCommit.activeSessionId,
        startCommitId: commit.id,
        endCommitId: null,
        status: 'running',
        orphanedArtifactHash: null,
        failureReason: null,
        startedAt: createdAt,
        finishedAt: null,
      };
      tx.insertExecution(execution);

      this.recordAudit(tx, {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        workspaceId: input.workspaceId,
        branchName: input.branch,
        commitId: commit.id,
        executionId,
        type: 'turn_opened',
        actor: input.author,
        details: { messageId: message.id, previousHead: input.expectedHead },
        createdAt,
      });

      const updatedBranch: BranchRef = {
        ...branch,
        headCommitId: commit.id,
        version: branch.version + 1,
        updatedAt: createdAt,
      };
      const result: BeginTurnResult = { commit, message, execution, branch: updatedBranch };
      this.saveIdempotency(tx, input.workspaceId, input.idempotencyKey, requestDigest, result, createdAt);
      this.queueHeadUpdated(input.workspaceId, input.branch, prevCommit.id, commit);
      if (explicitRecords.length > 0) {
        this.queueKnowledgeCommitted(input.workspaceId, input.branch, commit, explicitRecords);
        if (explicitBefore && explicitAfter) {
          this.queueDependencyChanged(
            input.workspaceId,
            input.branch,
            commit,
            explicitBefore,
            explicitAfter,
          );
        }
      }
      return result;
    }, 'beginTurn');
  }

  /**
   * Records a streaming token delta for a running execution.
   * Per ADR-001, streaming chunks NEVER create WorkCommits or mutate branch refs.
   */
  appendExecutionChunk(input: AppendChunkInput): ExecutionChunk {
    const createdAt = input.createdAt ?? this.clock.nowIso();
    return this.runWrite((tx) => {
      const exec = tx.getExecution(input.executionId);
      if (!exec || exec.workspaceId !== input.workspaceId) {
        throw new NotFoundError('Execution', input.executionId);
      }
      if (exec.status !== 'running') {
        throw new InvalidStateError(
          `Cannot append chunk to execution ${exec.id} in status "${exec.status}"`,
        );
      }
      const chunk: ExecutionChunk = {
        executionId: input.executionId,
        seq: input.seq,
        delta: input.delta,
        createdAt,
      };
      tx.insertExecutionChunk(chunk);
      return chunk;
    }, 'appendExecutionChunk');
  }

  /**
   * Turn Close (ADR-001 / P0-1 & P0-3):
   * - If branch head still equals expectedHead === execution.startCommitId:
   *   atomically persists assistant MessageEvent + turn_checkpoint WorkCommit
   *   + CAS branch ref advance + marks execution completed.
   * - If branch head moved concurrently during streaming:
   *   DOES NOT mutate refs; records orphaned Execution Artifact bound to startCommitId
   *   and transitions execution to 'orphaned'.
   */
  completeTurn(input: CompleteTurnInput): CompleteTurnResult {
    const createdAt = input.createdAt ?? this.clock.nowIso();
    const requestDigest = hashCanonicalObject('idempotency_request', 1, {
      op: 'completeTurn',
      workspaceId: input.workspaceId,
      executionId: input.executionId,
      expectedHead: input.expectedHead,
      assistantMessage: input.assistantMessage,
      author: input.author,
    }).hash;

    return this.runWrite((tx) => {
      const replayed = this.checkIdempotency<CompleteTurnResult>(
        tx,
        input.workspaceId,
        input.idempotencyKey,
        requestDigest,
      );
      if (replayed) return replayed;

      const exec = tx.getExecution(input.executionId);
      if (!exec || exec.workspaceId !== input.workspaceId) {
        throw new NotFoundError('Execution', input.executionId);
      }
      if (exec.status !== 'running') {
        throw new InvalidStateError(
          `Cannot complete execution ${exec.id} in status "${exec.status}"`,
        );
      }
      if (input.expectedHead !== exec.startCommitId) {
        throw new CasConflictError(exec.branchName, input.expectedHead, exec.startCommitId);
      }

      const branch = tx.getRef(input.workspaceId, exec.branchName);
      if (!branch) throw new NotFoundError('Branch', exec.branchName);

      // Concurrency check: did branch head advance while model was streaming?
      if (branch.headCommitId !== input.expectedHead) {
        const artifactObj = makeStoredObject('orphaned_execution_output', CURRENT_SCHEMA_VERSION, {
          executionId: exec.id,
          startCommitId: exec.startCommitId,
          actualHeadAtClose: branch.headCommitId,
          assistantMessage: input.assistantMessage,
          recordedAt: createdAt,
        });
        tx.putObjectIfAbsent(artifactObj);
        tx.updateExecution(exec.id, {
          status: 'orphaned',
          endCommitId: null,
          orphanedArtifactHash: artifactObj.hash,
          failureReason: `branch head moved from ${input.expectedHead} to ${branch.headCommitId}`,
          finishedAt: createdAt,
        });
        this.recordAudit(tx, {
          schemaVersion: CURRENT_SCHEMA_VERSION,
          workspaceId: input.workspaceId,
          branchName: exec.branchName,
          commitId: branch.headCommitId,
          executionId: exec.id,
          type: 'turn_orphaned_head_moved',
          actor: input.author,
          details: {
            expectedHead: input.expectedHead,
            actualHead: branch.headCommitId,
            artifactHash: artifactObj.hash,
          },
          createdAt,
        });
        const updatedExec: Execution = {
          ...exec,
          status: 'orphaned',
          orphanedArtifactHash: artifactObj.hash,
          failureReason: `branch head moved from ${input.expectedHead} to ${branch.headCommitId}`,
          finishedAt: createdAt,
        };
        const result: CompleteTurnResult = {
          outcome: 'orphaned',
          reason: 'head_moved',
          expectedHead: input.expectedHead,
          actualHead: branch.headCommitId,
          execution: updatedExec,
          artifactHash: artifactObj.hash,
        };
        this.saveIdempotency(tx, input.workspaceId, input.idempotencyKey, requestDigest, result, createdAt);
        return result;
      }

      const startCommit = this.loadVerifiedCommit(tx, input.workspaceId, exec.startCommitId);

      const msgContent: MessageContent = {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        role: input.assistantMessage.role,
        text: input.assistantMessage.text,
        metadata: input.assistantMessage.metadata,
      };
      const contentObj = makeStoredObject('message_content', CURRENT_SCHEMA_VERSION, msgContent);
      tx.putObjectIfAbsent(contentObj);

      const msgBody: MessageEventBody = {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        workspaceId: input.workspaceId,
        sessionId: startCommit.activeSessionId,
        parentMessageId: startCommit.activeConversationHead ?? null,
        role: input.assistantMessage.role,
        contentHash: contentObj.hash,
        createdAt,
      };
      const msgObj = makeStoredObject('message_event', CURRENT_SCHEMA_VERSION, msgBody);
      const message: MessageEvent = { id: msgObj.hash, ...msgBody };
      tx.putObjectIfAbsent(msgObj);
      tx.insertMessageEvent(message);

      const commitBody: WorkCommitBody = {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        kind: 'turn_checkpoint',
        parents: [startCommit.id],
        workspaceId: input.workspaceId,
        author: input.author,
        createdAt,
        reason: 'turn_complete',
        activeSessionId: startCommit.activeSessionId,
        activeConversationHead: message.id,
        archivedSessionHeads: startCommit.archivedSessionHeads,
        knowledgeRoot: startCommit.knowledgeRoot,
        contextPolicyRoot: startCommit.contextPolicyRoot,
        compressionRoot: startCommit.compressionRoot,
        evidenceRoot: startCommit.evidenceRoot,
        auditEventIds: [],
      };
      const commitObj = makeStoredObject('work_commit', CURRENT_SCHEMA_VERSION, commitBody);
      const commit: WorkCommit = { id: commitObj.hash, ...commitBody };
      tx.putObjectIfAbsent(commitObj);
      tx.insertCommit(commit, commitObj.hash);

      const advanced = tx.casUpdateRef(
        input.workspaceId,
        exec.branchName,
        input.expectedHead,
        commit.id,
        createdAt,
      );
      if (!advanced) {
        const latest = tx.getRef(input.workspaceId, exec.branchName);
        throw new CasConflictError(exec.branchName, input.expectedHead, latest?.headCommitId ?? '<missing>');
      }

      tx.updateExecution(exec.id, {
        status: 'completed',
        endCommitId: commit.id,
        orphanedArtifactHash: null,
        failureReason: null,
        finishedAt: createdAt,
      });

      this.recordAudit(tx, {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        workspaceId: input.workspaceId,
        branchName: exec.branchName,
        commitId: commit.id,
        executionId: exec.id,
        type: 'turn_completed',
        actor: input.author,
        details: { messageId: message.id, startCommitId: startCommit.id },
        createdAt,
      });

      const updatedExec: Execution = {
        ...exec,
        status: 'completed',
        endCommitId: commit.id,
        finishedAt: createdAt,
      };
      const updatedBranch: BranchRef = {
        ...branch,
        headCommitId: commit.id,
        version: branch.version + 1,
        updatedAt: createdAt,
      };
      const result: CompleteTurnResult = {
        outcome: 'committed',
        commit,
        message,
        execution: updatedExec,
        branch: updatedBranch,
      };
      this.saveIdempotency(tx, input.workspaceId, input.idempotencyKey, requestDigest, result, createdAt);
      this.queueHeadUpdated(input.workspaceId, exec.branchName, startCommit.id, commit);
      return result;
    }, 'completeTurn');
  }

  markExecutionInterrupted(input: {
    workspaceId: string;
    executionId: string;
    reason: string;
    author: PrincipalRef;
    createdAt?: string;
  }): Execution {
    const createdAt = input.createdAt ?? this.clock.nowIso();
    return this.runWrite((tx) => {
      const exec = tx.getExecution(input.executionId);
      if (!exec || exec.workspaceId !== input.workspaceId) {
        throw new NotFoundError('Execution', input.executionId);
      }
      if (exec.status !== 'running') {
        throw new InvalidStateError(
          `Cannot interrupt execution ${exec.id} in status "${exec.status}"`,
        );
      }
      tx.updateExecution(exec.id, {
        status: 'interrupted',
        failureReason: input.reason,
        finishedAt: createdAt,
      });
      this.recordAudit(tx, {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        workspaceId: input.workspaceId,
        branchName: exec.branchName,
        commitId: exec.startCommitId,
        executionId: exec.id,
        type: 'execution_interrupted',
        actor: input.author,
        details: { reason: input.reason },
        createdAt,
      });
      return {
        ...exec,
        status: 'interrupted',
        failureReason: input.reason,
        finishedAt: createdAt,
      };
    }, 'markExecutionInterrupted');
  }

  /**
   * Creates a knowledge_integration WorkCommit (supports single-parent or dual-parent Context Squash Merge).
   */
  commitIntegration(input: CommitIntegrationInput): CommitIntegrationResult {
    const createdAt = input.createdAt ?? this.clock.nowIso();
    const parents = [input.expectedHead, ...(input.additionalParents ?? [])];
    const requestDigest = hashCanonicalObject('idempotency_request', 1, {
      op: 'commitIntegration',
      workspaceId: input.workspaceId,
      branch: input.branch,
      parents,
      reason: input.reason,
      author: input.author,
      knowledgeRoot: input.knowledgeRoot,
      contextPolicyRoot: input.contextPolicyRoot,
      compressionRoot: input.compressionRoot,
      evidenceRoot: input.evidenceRoot,
      mergeProposalId: input.mergeProposalId,
    }).hash;

    return this.runWrite((tx) => {
      const replayed = this.checkIdempotency<CommitIntegrationResult>(
        tx,
        input.workspaceId,
        input.idempotencyKey,
        requestDigest,
      );
      if (replayed) return replayed;

      this.requireWorkspace(tx, input.workspaceId);
      const branch = tx.getRef(input.workspaceId, input.branch);
      if (!branch) throw new NotFoundError('Branch', input.branch);
      if (branch.headCommitId !== input.expectedHead) {
        throw new CasConflictError(input.branch, input.expectedHead, branch.headCommitId);
      }

      const prevCommit = this.loadVerifiedCommit(tx, input.workspaceId, branch.headCommitId);
      for (const extraParent of input.additionalParents ?? []) {
        this.loadVerifiedCommit(tx, input.workspaceId, extraParent);
      }

      const commitBody: WorkCommitBody = {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        kind: 'knowledge_integration',
        parents,
        workspaceId: input.workspaceId,
        author: input.author,
        createdAt,
        reason: input.reason,
        activeSessionId: prevCommit.activeSessionId,
        activeConversationHead: prevCommit.activeConversationHead,
        archivedSessionHeads: prevCommit.archivedSessionHeads,
        knowledgeRoot: input.knowledgeRoot ?? prevCommit.knowledgeRoot,
        contextPolicyRoot: input.contextPolicyRoot ?? prevCommit.contextPolicyRoot,
        compressionRoot: input.compressionRoot ?? prevCommit.compressionRoot,
        evidenceRoot: input.evidenceRoot ?? prevCommit.evidenceRoot,
        auditEventIds: [],
        mergeProposalId: input.mergeProposalId,
      };
      const commitObj = makeStoredObject('work_commit', CURRENT_SCHEMA_VERSION, commitBody);
      const commit: WorkCommit = { id: commitObj.hash, ...commitBody };
      tx.putObjectIfAbsent(commitObj);
      tx.insertCommit(commit, commitObj.hash);

      const advanced = tx.casUpdateRef(
        input.workspaceId,
        input.branch,
        input.expectedHead,
        commit.id,
        createdAt,
      );
      if (!advanced) {
        const latest = tx.getRef(input.workspaceId, input.branch);
        throw new CasConflictError(input.branch, input.expectedHead, latest?.headCommitId ?? '<missing>');
      }

      this.recordAudit(tx, {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        workspaceId: input.workspaceId,
        branchName: input.branch,
        commitId: commit.id,
        executionId: null,
        type: 'knowledge_integration_committed',
        actor: input.author,
        details: { parents, reason: input.reason, mergeProposalId: input.mergeProposalId ?? null },
        createdAt,
      });

      const updatedBranch: BranchRef = {
        ...branch,
        headCommitId: commit.id,
        version: branch.version + 1,
        updatedAt: createdAt,
      };
      const result: CommitIntegrationResult = { commit, branch: updatedBranch };
      this.saveIdempotency(tx, input.workspaceId, input.idempotencyKey, requestDigest, result, createdAt);
      this.queueHeadUpdated(input.workspaceId, input.branch, prevCommit.id, commit);
      return result;
    }, 'commitIntegration');
  }

  /**
   * Startup crash recovery & full consistency audit (T05 & T17):
   * 1. Runs SQLite PRAGMA quick_check & foreign_key_check.
   * 2. Transitions dangling 'running' executions left by process crashes to 'interrupted'.
   * 3. Verifies every branch ref -> commit DAG hash integrity -> conversation lineage integrity.
   * 4. Verifies no completed execution claims a commit missing from work_commits.
   */
  recoverWorkspace(input: {
    workspaceId: string;
    author?: PrincipalRef;
    recoveredAt?: string;
  }): RecoveryReport {
    const recoveredAt = input.recoveredAt ?? this.clock.nowIso();
    const actor: PrincipalRef = input.author ?? { id: 'system:recovery', kind: 'system' };
    const issues: IntegrityIssue[] = [];

    const storageIntegrity = this.store.checkStorageIntegrity();
    if (!storageIntegrity.ok) {
      issues.push({
        scope: 'storage',
        targetId: input.workspaceId,
        message: `Storage integrity check failed: ${storageIntegrity.details.join('; ')}`,
      });
    }

    // Step 1: Mark dangling running executions as interrupted atomically
    const interruptedExecutionIds = this.runWrite((tx) => {
      this.requireWorkspace(tx, input.workspaceId);
      const running = tx.listExecutions(input.workspaceId, 'running');
      const ids: string[] = [];
      for (const exec of running) {
        tx.updateExecution(exec.id, {
          status: 'interrupted',
          failureReason: 'recovered_after_process_crash',
          finishedAt: recoveredAt,
        });
        this.recordAudit(tx, {
          schemaVersion: CURRENT_SCHEMA_VERSION,
          workspaceId: input.workspaceId,
          branchName: exec.branchName,
          commitId: exec.startCommitId,
          executionId: exec.id,
          type: 'execution_recovered_interrupted',
          actor,
          details: { previousStatus: 'running' },
          createdAt: recoveredAt,
        });
        ids.push(exec.id);
      }
      return ids;
    }, 'recoverWorkspace');

    // Step 2: Verify every branch ref, commit hash DAG, and message chain
    const refs = this.store.listRefs(input.workspaceId);
    const verifiedBranches: string[] = [];
    const verifiedCommits = new Set<string>();
    const checkedRoots = new Set<string>();

    for (const ref of refs) {
      try {
        const hist = this.reconstructHistory({
          workspaceId: input.workspaceId,
          commitId: ref.headCommitId,
        });
        for (const c of hist.commits) {
          verifiedCommits.add(c.id);
          if (!checkedRoots.has(c.id)) {
            checkedRoots.add(c.id);
            this.verifyCommitRoots(this.store, input.workspaceId, c, issues);
          }
        }
        verifiedBranches.push(ref.name);
      } catch (err) {
        issues.push({
          scope: 'ref',
          targetId: ref.name,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // Step 3: Verify completed executions point to valid committed turns
    const completedExecs = this.store.listExecutions(input.workspaceId, 'completed');
    for (const exec of completedExecs) {
      if (!exec.endCommitId) {
        issues.push({
          scope: 'execution',
          targetId: exec.id,
          message: 'Completed execution is missing endCommitId',
        });
        continue;
      }
      try {
        const endCommit = this.loadVerifiedCommit(this.store, input.workspaceId, exec.endCommitId);
        if (!endCommit.parents.includes(exec.startCommitId)) {
          issues.push({
            scope: 'execution',
            targetId: exec.id,
            message: `Completed execution endCommit ${endCommit.id} does not descend from startCommit ${exec.startCommitId}`,
          });
        }
        if (!endCommit.activeConversationHead) {
          issues.push({
            scope: 'execution',
            targetId: exec.id,
            message: `Completed execution endCommit ${endCommit.id} has no activeConversationHead`,
          });
        } else {
          const msg = this.store.getMessageEvent(endCommit.activeConversationHead);
          if (!msg) {
            issues.push({
              scope: 'message_chain',
              targetId: endCommit.activeConversationHead,
              message: `Missing message event for completed execution ${exec.id}`,
            });
          }
        }
      } catch (err) {
        issues.push({
          scope: 'execution',
          targetId: exec.id,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // Step 4: Verify orphaned executions point to durable immutable artifacts
    const orphanedExecs = this.store.listExecutions(input.workspaceId, 'orphaned');
    for (const exec of orphanedExecs) {
      if (!exec.orphanedArtifactHash || !this.store.getObject(exec.orphanedArtifactHash)) {
        issues.push({
          scope: 'execution',
          targetId: exec.id,
          message: `Orphaned execution ${exec.id} is missing immutable artifact object`,
        });
      }
    }

    return {
      ok: issues.length === 0,
      workspaceId: input.workspaceId,
      interruptedExecutionIds,
      verifiedBranches,
      verifiedCommitCount: verifiedCommits.size,
      storageIntegrity,
      issues,
    };
  }

  // -----------------------------------------------------------------------
  // v1.1 — external sensitive payloads and one-way erasure
  // -----------------------------------------------------------------------

  putSensitivePayload(input: PutSensitivePayloadInput): PutSensitivePayloadResult {
    if (typeof input.payloadText !== 'string' || input.payloadText.trim().length === 0) {
      throw new InvalidStateError('Sensitive payload text must be a non-empty string');
    }
    const createdAt = input.createdAt ?? this.clock.nowIso();
    const mediaType = input.mediaType?.trim() || 'text/plain';
    const contentSha256 = hashCanonicalObject('sensitive_payload', CURRENT_SCHEMA_VERSION, {
      payloadText: input.payloadText,
    }).hash;
    const requestDigest = hashCanonicalObject('idempotency_request', 1, {
      op: 'putSensitivePayload',
      workspaceId: input.workspaceId,
      contentSha256,
      mediaType,
      author: input.author,
    }).hash;

    return this.runWrite((tx) => {
      this.requireWorkspace(tx, input.workspaceId);
      const replayed = this.checkIdempotency<PutSensitivePayloadResult>(
        tx,
        input.workspaceId,
        input.idempotencyKey,
        requestDigest,
      );
      if (replayed) return replayed;

      const id = this.ids.nextId('sp');
      const record: SensitivePayloadRecord = {
        id,
        workspaceId: input.workspaceId,
        contentSha256,
        mediaType,
        payloadText: input.payloadText,
        status: 'active',
        createdAt,
        erasedAt: null,
        erasureReason: null,
      };
      tx.insertSensitivePayload(record);
      this.recordAudit(tx, {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        workspaceId: input.workspaceId,
        branchName: null,
        commitId: null,
        executionId: null,
        type: 'sensitive_payload_stored',
        actor: input.author,
        details: { payloadId: id, contentSha256, mediaType },
        createdAt,
      });
      const result: PutSensitivePayloadResult = {
        id,
        workspaceId: input.workspaceId,
        contentSha256,
        mediaType,
        status: 'active',
        uri: sensitivePayloadUri(id),
        createdAt,
      };
      this.saveIdempotency(tx, input.workspaceId, input.idempotencyKey, requestDigest, result, createdAt);
      return result;
    }, 'putSensitivePayload');
  }

  getSensitivePayload(input: { workspaceId: string; payloadId: string }): SensitivePayloadRecord {
    this.requireWorkspace(this.store, input.workspaceId);
    const record = this.store.getSensitivePayload(input.workspaceId, input.payloadId);
    if (!record) throw new NotFoundError('SensitivePayload', input.payloadId);
    return record;
  }

  listSensitivePayloads(input: {
    workspaceId: string;
    status?: SensitivePayloadStatus;
  }): readonly SensitivePayloadMetadata[] {
    this.requireWorkspace(this.store, input.workspaceId);
    return this.store
      .listSensitivePayloads(input.workspaceId, input.status)
      .map(toSensitivePayloadMetadata);
  }

  eraseSensitivePayload(input: EraseSensitivePayloadInput): EraseSensitivePayloadResult {
    if (input.author.kind !== 'human') {
      throw new AuthorizationError(
        `Erasing sensitive payload "${input.payloadId}" requires a human principal`,
      );
    }
    if (typeof input.reason !== 'string' || input.reason.trim().length === 0) {
      throw new InvalidStateError('Sensitive payload erasure requires a non-empty reason');
    }
    const createdAt = input.createdAt ?? this.clock.nowIso();
    const reason = input.reason.trim();
    const requestDigest = hashCanonicalObject('idempotency_request', 1, {
      op: 'eraseSensitivePayload',
      workspaceId: input.workspaceId,
      payloadId: input.payloadId,
      reason,
      author: input.author,
    }).hash;

    const result = this.runWrite((tx) => {
      this.requireWorkspace(tx, input.workspaceId);
      const replayed = this.checkIdempotency<EraseSensitivePayloadResult>(
        tx,
        input.workspaceId,
        input.idempotencyKey,
        requestDigest,
      );
      if (replayed) return replayed;

      const record = tx.getSensitivePayload(input.workspaceId, input.payloadId);
      if (!record) throw new NotFoundError('SensitivePayload', input.payloadId);
      if (record.status !== 'active') {
        throw new InvalidStateError(`Sensitive payload "${input.payloadId}" is already erased`);
      }

      tx.eraseSensitivePayloadRow(input.workspaceId, input.payloadId, reason, createdAt);
      this.recordAudit(tx, {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        workspaceId: input.workspaceId,
        branchName: null,
        commitId: null,
        executionId: null,
        type: 'sensitive_payload_erased',
        actor: input.author,
        details: { payloadId: input.payloadId, contentSha256: record.contentSha256, reason },
        createdAt,
      });
      const erased: EraseSensitivePayloadResult = {
        id: input.payloadId,
        workspaceId: input.workspaceId,
        contentSha256: record.contentSha256,
        status: 'erased',
        erasedAt: createdAt,
        erasureReason: reason,
        walTruncated: true,
      };
      this.saveIdempotency(
        tx,
        input.workspaceId,
        input.idempotencyKey,
        requestDigest,
        erased,
        createdAt,
      );
      return erased;
    }, 'eraseSensitivePayload');

    this.store.checkpointTruncate();
    return result;
  }

  // -----------------------------------------------------------------------
  // Gate B1 — explicit knowledge revisions, freshness, re-verification
  // -----------------------------------------------------------------------

  applyExplicitRevision(input: ApplyExplicitRevisionInput): KnowledgeMutationResult {
    const createdAt = input.createdAt ?? this.clock.nowIso();
    if (!input.revisions || input.revisions.length === 0) {
      throw new InvalidStateError('applyExplicitRevision requires at least one knowledge revision');
    }
    const requestDigest = hashCanonicalObject('idempotency_request', 1, {
      op: 'applyExplicitRevision',
      workspaceId: input.workspaceId,
      branch: input.branch,
      expectedHead: input.expectedHead,
      revisions: input.revisions,
      author: input.author,
      reason: input.reason,
    }).hash;

    return this.runWrite((tx) => {
      const replayed = this.checkIdempotency<KnowledgeMutationResult>(
        tx,
        input.workspaceId,
        input.idempotencyKey,
        requestDigest,
      );
      if (replayed) return replayed;

      this.requireWorkspace(tx, input.workspaceId);
      const branch = tx.getRef(input.workspaceId, input.branch);
      if (!branch) throw new NotFoundError('Branch', input.branch);
      if (branch.headCommitId !== input.expectedHead) {
        throw new CasConflictError(input.branch, input.expectedHead, branch.headCommitId);
      }
      const prevCommit = this.loadVerifiedCommit(tx, input.workspaceId, branch.headCommitId);
      const baseState = this.loadKnowledgeState(tx, prevCommit);
      const applied = this.applyKnowledgeRevisions(tx, baseState, input.revisions, {
        now: createdAt,
        author: input.author,
        forceStatus: null,
        modeLabel: 'explicit_revision',
      });

      const commitBody: WorkCommitBody = {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        kind: 'knowledge_integration',
        parents: [prevCommit.id],
        workspaceId: input.workspaceId,
        author: input.author,
        createdAt,
        reason: input.reason ?? 'explicit_revision',
        activeSessionId: prevCommit.activeSessionId,
        activeConversationHead: prevCommit.activeConversationHead,
        archivedSessionHeads: prevCommit.archivedSessionHeads,
        knowledgeRoot: applied.root,
        contextPolicyRoot: prevCommit.contextPolicyRoot,
        compressionRoot: prevCommit.compressionRoot,
        evidenceRoot: prevCommit.evidenceRoot,
        auditEventIds: [],
      };
      const commitObj = makeStoredObject('work_commit', CURRENT_SCHEMA_VERSION, commitBody);
      const commit: WorkCommit = { id: commitObj.hash, ...commitBody };
      tx.putObjectIfAbsent(commitObj);
      tx.insertCommit(commit, commitObj.hash);

      const advanced = tx.casUpdateRef(
        input.workspaceId,
        input.branch,
        input.expectedHead,
        commit.id,
        createdAt,
      );
      if (!advanced) {
        const latest = tx.getRef(input.workspaceId, input.branch);
        throw new CasConflictError(input.branch, input.expectedHead, latest?.headCommitId ?? '<missing>');
      }

      this.recordAudit(tx, {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        workspaceId: input.workspaceId,
        branchName: input.branch,
        commitId: commit.id,
        executionId: null,
        type: 'knowledge_revision_committed',
        actor: input.author,
        details: {
          logicalIds: applied.touchedLogicalIds,
          mode: 'explicit_revision',
        },
        createdAt,
      });

      const updatedBranch: BranchRef = {
        ...branch,
        headCommitId: commit.id,
        version: branch.version + 1,
        updatedAt: createdAt,
      };
      const result: KnowledgeMutationResult = {
        commit,
        branch: updatedBranch,
        knowledgeRoot: applied.root,
        records: this.toSortedRecords(applied.records),
      };
      this.saveIdempotency(tx, input.workspaceId, input.idempotencyKey, requestDigest, result, createdAt);
      this.queueHeadUpdated(input.workspaceId, input.branch, prevCommit.id, commit);
      this.queueKnowledgeCommitted(
        input.workspaceId,
        input.branch,
        commit,
        result.records.filter((record) => applied.touchedLogicalIds.includes(record.identity.logicalId)),
      );
      this.queueDependencyChanged(
        input.workspaceId,
        input.branch,
        commit,
        baseState.records,
        applied.records,
      );
      return result;
    }, 'applyExplicitRevision');
  }

  proposeKnowledgeChange(input: ProposeKnowledgeChangeInput): KnowledgeMutationResult {
    const createdAt = input.createdAt ?? this.clock.nowIso();
    if (!input.revisions || input.revisions.length === 0) {
      throw new InvalidStateError('proposeKnowledgeChange requires at least one candidate revision');
    }
    const requestDigest = hashCanonicalObject('idempotency_request', 1, {
      op: 'proposeKnowledgeChange',
      workspaceId: input.workspaceId,
      branch: input.branch,
      expectedHead: input.expectedHead,
      revisions: input.revisions,
      author: input.author,
      reason: input.reason,
    }).hash;

    return this.runWrite((tx) => {
      const replayed = this.checkIdempotency<KnowledgeMutationResult>(
        tx,
        input.workspaceId,
        input.idempotencyKey,
        requestDigest,
      );
      if (replayed) return replayed;

      this.requireWorkspace(tx, input.workspaceId);
      const branch = tx.getRef(input.workspaceId, input.branch);
      if (!branch) throw new NotFoundError('Branch', input.branch);
      if (branch.protected) {
        throw new InvalidStateError(
          `Branch "${input.branch}" is protected; candidate knowledge must be proposed on an experimental branch`,
        );
      }
      if (branch.headCommitId !== input.expectedHead) {
        throw new CasConflictError(input.branch, input.expectedHead, branch.headCommitId);
      }
      const prevCommit = this.loadVerifiedCommit(tx, input.workspaceId, branch.headCommitId);
      const baseState = this.loadKnowledgeState(tx, prevCommit);
      const applied = this.applyKnowledgeRevisions(tx, baseState, input.revisions, {
        now: createdAt,
        author: input.author,
        forceStatus: 'proposed',
        modeLabel: 'proposed_change',
      });

      const commitBody: WorkCommitBody = {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        kind: 'knowledge_integration',
        parents: [prevCommit.id],
        workspaceId: input.workspaceId,
        author: input.author,
        createdAt,
        reason: input.reason ?? 'knowledge_proposed',
        activeSessionId: prevCommit.activeSessionId,
        activeConversationHead: prevCommit.activeConversationHead,
        archivedSessionHeads: prevCommit.archivedSessionHeads,
        knowledgeRoot: applied.root,
        contextPolicyRoot: prevCommit.contextPolicyRoot,
        compressionRoot: prevCommit.compressionRoot,
        evidenceRoot: prevCommit.evidenceRoot,
        auditEventIds: [],
      };
      const commitObj = makeStoredObject('work_commit', CURRENT_SCHEMA_VERSION, commitBody);
      const commit: WorkCommit = { id: commitObj.hash, ...commitBody };
      tx.putObjectIfAbsent(commitObj);
      tx.insertCommit(commit, commitObj.hash);

      const advanced = tx.casUpdateRef(
        input.workspaceId,
        input.branch,
        input.expectedHead,
        commit.id,
        createdAt,
      );
      if (!advanced) {
        const latest = tx.getRef(input.workspaceId, input.branch);
        throw new CasConflictError(input.branch, input.expectedHead, latest?.headCommitId ?? '<missing>');
      }

      this.recordAudit(tx, {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        workspaceId: input.workspaceId,
        branchName: input.branch,
        commitId: commit.id,
        executionId: null,
        type: 'knowledge_revision_committed',
        actor: input.author,
        details: {
          logicalIds: applied.touchedLogicalIds,
          mode: 'proposed_change',
        },
        createdAt,
      });

      const updatedBranch: BranchRef = {
        ...branch,
        headCommitId: commit.id,
        version: branch.version + 1,
        updatedAt: createdAt,
      };
      const result: KnowledgeMutationResult = {
        commit,
        branch: updatedBranch,
        knowledgeRoot: applied.root,
        records: this.toSortedRecords(applied.records),
      };
      this.saveIdempotency(tx, input.workspaceId, input.idempotencyKey, requestDigest, result, createdAt);
      this.queueHeadUpdated(input.workspaceId, input.branch, prevCommit.id, commit);
      this.queueKnowledgeCommitted(
        input.workspaceId,
        input.branch,
        commit,
        result.records.filter((record) => applied.touchedLogicalIds.includes(record.identity.logicalId)),
      );
      this.queueDependencyChanged(
        input.workspaceId,
        input.branch,
        commit,
        baseState.records,
        applied.records,
      );
      return result;
    }, 'proposeKnowledgeChange');
  }

  markSourceFreshness(input: MarkSourceFreshnessInput): KnowledgeMutationResult {
    const createdAt = input.createdAt ?? this.clock.nowIso();
    const requestDigest = hashCanonicalObject('idempotency_request', 1, {
      op: 'markSourceFreshness',
      workspaceId: input.workspaceId,
      branch: input.branch,
      expectedHead: input.expectedHead,
      logicalId: input.logicalId,
      freshness: input.freshness,
      note: input.note,
      author: input.author,
    }).hash;

    return this.runWrite((tx) => {
      const replayed = this.checkIdempotency<KnowledgeMutationResult>(
        tx,
        input.workspaceId,
        input.idempotencyKey,
        requestDigest,
      );
      if (replayed) return replayed;

      this.requireWorkspace(tx, input.workspaceId);
      const branch = tx.getRef(input.workspaceId, input.branch);
      if (!branch) throw new NotFoundError('Branch', input.branch);
      if (branch.headCommitId !== input.expectedHead) {
        throw new CasConflictError(input.branch, input.expectedHead, branch.headCommitId);
      }
      const prevCommit = this.loadVerifiedCommit(tx, input.workspaceId, branch.headCommitId);
      const baseState = this.loadKnowledgeState(tx, prevCommit);
      const existing = baseState.records.get(input.logicalId);
      if (!existing) throw new NotFoundError('KnowledgeRecord', input.logicalId);

      const body: KnowledgeRecordBody = {
        ...this.withoutRevision(existing),
        sourceFreshness: input.freshness,
        recordedAt: createdAt,
        statusReason: input.note ? `source freshness marked ${input.freshness}: ${input.note}` : undefined,
        lastReverification: existing.lastReverification,
      };
      const recordObj = makeStoredObject('knowledge_record', CURRENT_SCHEMA_VERSION, body);
      tx.putObjectIfAbsent(recordObj);
      const working = new Map(baseState.records);
      working.set(input.logicalId, { revisionId: recordObj.hash, ...body });
      const state = this.persistKnowledgeState(tx, working, createdAt);

      const commitBody: WorkCommitBody = {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        kind: 'knowledge_integration',
        parents: [prevCommit.id],
        workspaceId: input.workspaceId,
        author: input.author,
        createdAt,
        reason: `mark_source_freshness:${input.freshness}`,
        activeSessionId: prevCommit.activeSessionId,
        activeConversationHead: prevCommit.activeConversationHead,
        archivedSessionHeads: prevCommit.archivedSessionHeads,
        knowledgeRoot: state.root,
        contextPolicyRoot: prevCommit.contextPolicyRoot,
        compressionRoot: prevCommit.compressionRoot,
        evidenceRoot: prevCommit.evidenceRoot,
        auditEventIds: [],
      };
      const commitObj = makeStoredObject('work_commit', CURRENT_SCHEMA_VERSION, commitBody);
      const commit: WorkCommit = { id: commitObj.hash, ...commitBody };
      tx.putObjectIfAbsent(commitObj);
      tx.insertCommit(commit, commitObj.hash);

      const advanced = tx.casUpdateRef(
        input.workspaceId,
        input.branch,
        input.expectedHead,
        commit.id,
        createdAt,
      );
      if (!advanced) {
        const latest = tx.getRef(input.workspaceId, input.branch);
        throw new CasConflictError(input.branch, input.expectedHead, latest?.headCommitId ?? '<missing>');
      }

      this.recordAudit(tx, {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        workspaceId: input.workspaceId,
        branchName: input.branch,
        commitId: commit.id,
        executionId: null,
        type: 'knowledge_source_freshness_changed',
        actor: input.author,
        details: { logicalId: input.logicalId, freshness: input.freshness, note: input.note ?? null },
        createdAt,
      });

      const updatedBranch: BranchRef = {
        ...branch,
        headCommitId: commit.id,
        version: branch.version + 1,
        updatedAt: createdAt,
      };
      const result: KnowledgeMutationResult = {
        commit,
        branch: updatedBranch,
        knowledgeRoot: state.root,
        records: this.toSortedRecords(state.records),
      };
      this.saveIdempotency(tx, input.workspaceId, input.idempotencyKey, requestDigest, result, createdAt);
      this.queueHeadUpdated(input.workspaceId, input.branch, prevCommit.id, commit);
      this.queueKnowledgeCommitted(
        input.workspaceId,
        input.branch,
        commit,
        result.records.filter((record) => record.identity.logicalId === input.logicalId),
      );
      this.queueDependencyChanged(
        input.workspaceId,
        input.branch,
        commit,
        baseState.records,
        state.records,
      );
      return result;
    }, 'markSourceFreshness');
  }

  reverifyRecord(input: ReverifyRecordInput): KnowledgeMutationResult {
    const createdAt = input.createdAt ?? this.clock.nowIso();
    if (!input.basis || !input.basis.trim()) {
      throw new InvalidStateError('reverifyRecord requires a non-empty basis');
    }
    const requestDigest = hashCanonicalObject('idempotency_request', 1, {
      op: 'reverifyRecord',
      workspaceId: input.workspaceId,
      branch: input.branch,
      expectedHead: input.expectedHead,
      logicalId: input.logicalId,
      basis: input.basis,
      sourceFreshness: input.sourceFreshness,
      authorization: input.authorization,
      author: input.author,
    }).hash;

    return this.runWrite((tx) => {
      const replayed = this.checkIdempotency<KnowledgeMutationResult>(
        tx,
        input.workspaceId,
        input.idempotencyKey,
        requestDigest,
      );
      if (replayed) return replayed;

      this.requireWorkspace(tx, input.workspaceId);
      const branch = tx.getRef(input.workspaceId, input.branch);
      if (!branch) throw new NotFoundError('Branch', input.branch);
      if (branch.headCommitId !== input.expectedHead) {
        throw new CasConflictError(input.branch, input.expectedHead, branch.headCommitId);
      }
      const prevCommit = this.loadVerifiedCommit(tx, input.workspaceId, branch.headCommitId);
      const baseState = this.loadKnowledgeState(tx, prevCommit);
      const existing = baseState.records.get(input.logicalId);
      if (!existing) throw new NotFoundError('KnowledgeRecord', input.logicalId);
      if (isTerminalStatus(existing.status)) {
        throw new InvalidStateError(
          `Cannot re-verify "${input.logicalId}" while it is ${existing.status}`,
        );
      }

      const effective = computeEffectiveStatuses(baseState.records);
      const upstreamIds = Array.from(collectTransitiveUpstream(baseState.records, input.logicalId)).sort();
      for (const upstreamId of upstreamIds) {
        const upstream = baseState.records.get(upstreamId);
        if (!upstream) {
          throw new InvalidStateError(`Cannot re-verify: upstream ${upstreamId} is missing`);
        }
        if (isTerminalStatus(upstream.status)) {
          throw new InvalidStateError(
            `Cannot re-verify "${input.logicalId}": upstream ${upstreamId} is ${upstream.status}`,
          );
        }
        if (upstream.sourceFreshness === 'fact_invalidated') {
          throw new InvalidStateError(
            `Cannot re-verify "${input.logicalId}": upstream fact ${upstreamId} is fact_invalidated`,
          );
        }
        const upstreamEffective = effective.get(upstreamId);
        if (upstreamEffective?.status === 'needs_review') {
          throw new InvalidStateError(
            `Cannot re-verify "${input.logicalId}": upstream ${upstreamId} still requires re-verification`,
          );
        }
      }

      const premiseRevisionPins: Record<string, string> = {};
      for (const upstreamId of upstreamIds) {
        const upstream = baseState.records.get(upstreamId);
        if (upstream) premiseRevisionPins[upstreamId] = upstream.revisionId;
      }

      if (existing.sourceTrust !== 'user_direct') {
        if (!input.authorization) {
          throw new TrustViolationError(
            input.logicalId,
            `re-verifying ${existing.sourceTrust} record "${input.logicalId}" requires fresh explicit human authorization`,
          );
        }
        if (input.authorization.approvedBy.kind !== 'human') {
          throw new AuthorizationError(
            `re-verifying ${existing.sourceTrust} record "${input.logicalId}" requires a human approver`,
          );
        }
        if (!input.authorization.basis.trim()) {
          throw new AuthorizationError(
            `re-verifying ${existing.sourceTrust} record "${input.logicalId}" requires a non-empty authorization basis`,
          );
        }
      }
      const authorization: TrustAuthorization | undefined = input.authorization;

      const body: KnowledgeRecordBody = {
        ...this.withoutRevision(existing),
        status: 'accepted',
        sourceFreshness:
          input.sourceFreshness ??
          (existing.sourceFreshness === 'fact_invalidated' ? 'fresh' : existing.sourceFreshness),
        recordedAt: createdAt,
        statusReason: undefined,
        ...(authorization ? { reviewedBy: authorization.approvedBy, approvalBasis: authorization.basis } : {}),
        lastReverification: {
          verifiedAt: createdAt,
          verifiedBy: input.author,
          premiseRevisionPins,
          basis: input.basis,
        },
      };
      assertTrustBoundary(
        {
          identity: body.identity,
          status: body.status,
          sourceTrust: body.sourceTrust,
          instructionAuthority: body.instructionAuthority,
        },
        { author: input.author, authorization },
      );

      const recordObj = makeStoredObject('knowledge_record', CURRENT_SCHEMA_VERSION, body);
      tx.putObjectIfAbsent(recordObj);
      const working = new Map(baseState.records);
      working.set(input.logicalId, { revisionId: recordObj.hash, ...body });
      const state = this.persistKnowledgeState(tx, working, createdAt);

      const commitBody: WorkCommitBody = {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        kind: 'knowledge_integration',
        parents: [prevCommit.id],
        workspaceId: input.workspaceId,
        author: input.author,
        createdAt,
        reason: `reverify:${input.logicalId}`,
        activeSessionId: prevCommit.activeSessionId,
        activeConversationHead: prevCommit.activeConversationHead,
        archivedSessionHeads: prevCommit.archivedSessionHeads,
        knowledgeRoot: state.root,
        contextPolicyRoot: prevCommit.contextPolicyRoot,
        compressionRoot: prevCommit.compressionRoot,
        evidenceRoot: prevCommit.evidenceRoot,
        auditEventIds: [],
      };
      const commitObj = makeStoredObject('work_commit', CURRENT_SCHEMA_VERSION, commitBody);
      const commit: WorkCommit = { id: commitObj.hash, ...commitBody };
      tx.putObjectIfAbsent(commitObj);
      tx.insertCommit(commit, commitObj.hash);

      const advanced = tx.casUpdateRef(
        input.workspaceId,
        input.branch,
        input.expectedHead,
        commit.id,
        createdAt,
      );
      if (!advanced) {
        const latest = tx.getRef(input.workspaceId, input.branch);
        throw new CasConflictError(input.branch, input.expectedHead, latest?.headCommitId ?? '<missing>');
      }

      this.recordAudit(tx, {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        workspaceId: input.workspaceId,
        branchName: input.branch,
        commitId: commit.id,
        executionId: null,
        type: 'knowledge_reverified',
        actor: input.author,
        details: {
          logicalId: input.logicalId,
          basis: input.basis,
          premiseRevisionPins,
        },
        createdAt,
      });

      const updatedBranch: BranchRef = {
        ...branch,
        headCommitId: commit.id,
        version: branch.version + 1,
        updatedAt: createdAt,
      };
      const result: KnowledgeMutationResult = {
        commit,
        branch: updatedBranch,
        knowledgeRoot: state.root,
        records: this.toSortedRecords(state.records),
      };
      this.saveIdempotency(tx, input.workspaceId, input.idempotencyKey, requestDigest, result, createdAt);
      this.queueHeadUpdated(input.workspaceId, input.branch, prevCommit.id, commit);
      this.queueKnowledgeCommitted(
        input.workspaceId,
        input.branch,
        commit,
        result.records.filter((record) => record.identity.logicalId === input.logicalId),
      );
      this.queueDependencyChanged(
        input.workspaceId,
        input.branch,
        commit,
        baseState.records,
        state.records,
      );
      return result;
    }, 'reverifyRecord');
  }

  // -----------------------------------------------------------------------
  // Gate B1 — knowledge queries
  // -----------------------------------------------------------------------

  listKnowledgeAt(input: {
    workspaceId: string;
    ref: string;
    filter?: KnowledgeListFilter;
  }): ListKnowledgeResult {
    this.requireWorkspace(this.store, input.workspaceId);
    const commit = this.resolveCommitAtRef(this.store, input.workspaceId, input.ref);
    const state = this.loadKnowledgeState(this.store, commit);
    let records = this.toSortedRecords(state.records);
    const filter = input.filter;
    if (filter) {
      records = records.filter((record) => {
        if (filter.kind && record.kind !== filter.kind) return false;
        if (filter.status && record.status !== filter.status) return false;
        if (filter.scopeKey && record.identity.scopeKey !== filter.scopeKey) return false;
        if (filter.slotKey && record.identity.slotKey !== filter.slotKey) return false;
        if (filter.logicalId && record.identity.logicalId !== filter.logicalId) return false;
        if (filter.criticalOnly && !record.critical) return false;
        return true;
      });
    }
    return { workspaceId: input.workspaceId, commitId: commit.id, records };
  }

  getKnowledgeRecord(input: {
    workspaceId: string;
    ref: string;
    logicalId: string;
  }): KnowledgeRecord | null {
    this.requireWorkspace(this.store, input.workspaceId);
    const commit = this.resolveCommitAtRef(this.store, input.workspaceId, input.ref);
    const state = this.loadKnowledgeState(this.store, commit);
    return state.records.get(input.logicalId) ?? null;
  }

  diff(input: { from: DiffRef; to: DiffRef }): KnowledgeDiffResult {
    if (input.from.workspaceId !== input.to.workspaceId) {
      throw new InvalidStateError('diff requires both refs to belong to the same workspace');
    }
    this.requireWorkspace(this.store, input.from.workspaceId);
    const fromCommit = this.resolveCommitAtRef(this.store, input.from.workspaceId, input.from.ref);
    const toCommit = this.resolveCommitAtRef(this.store, input.to.workspaceId, input.to.ref);
    const before = this.loadKnowledgeState(this.store, fromCommit);
    const after = this.loadKnowledgeState(this.store, toCommit);

    const logicalIds = Array.from(
      new Set([...before.records.keys(), ...after.records.keys()]),
    ).sort();
    const changes: KnowledgeDiffEntry[] = [];
    for (const logicalId of logicalIds) {
      const fromRecord = before.records.get(logicalId);
      const toRecord = after.records.get(logicalId);
      if (fromRecord?.revisionId === toRecord?.revisionId) continue;
      let changeType: KnowledgeDiffEntry['changeType'];
      if (!fromRecord) changeType = 'added';
      else if (!toRecord) changeType = 'removed';
      else changeType = 'modified';
      changes.push({
        logicalId,
        changeType,
        ...(fromRecord ? { from: fromRecord } : {}),
        ...(toRecord ? { to: toRecord } : {}),
        statusChanged: fromRecord?.status !== toRecord?.status,
        contentChanged: !recordsEquivalent(fromRecord, toRecord),
        dependencyChanged: JSON.stringify(fromRecord?.dependsOn ?? []) !== JSON.stringify(toRecord?.dependsOn ?? []),
      });
    }
    return {
      workspaceId: input.from.workspaceId,
      fromCommitId: fromCommit.id,
      toCommitId: toCommit.id,
      changes,
    };
  }

  getDependencyImpact(input: {
    workspaceId: string;
    ref: string;
    logicalId: string;
  }): DependencyImpactResult {
    this.requireWorkspace(this.store, input.workspaceId);
    const commit = this.resolveCommitAtRef(this.store, input.workspaceId, input.ref);
    const state = this.loadKnowledgeState(this.store, commit);
    if (!state.records.has(input.logicalId)) {
      throw new NotFoundError('KnowledgeRecord', input.logicalId);
    }
    return {
      workspaceId: input.workspaceId,
      commitId: commit.id,
      logicalId: input.logicalId,
      impacted: computeDependencyImpact(state.records, input.logicalId),
    };
  }


  // -----------------------------------------------------------------------
  // Gate B1 — Context Squash Merge proposals and execution
  // -----------------------------------------------------------------------

  prepareMerge(input: PrepareMergeInput): MergeProposalRecord {
    const createdAt = input.createdAt ?? this.clock.nowIso();
    if (input.sourceBranch === input.targetBranch) {
      throw new InvalidStateError('prepareMerge requires distinct source and target branches');
    }
    const requestDigest = hashCanonicalObject('idempotency_request', 1, {
      op: 'prepareMerge',
      workspaceId: input.workspaceId,
      sourceBranch: input.sourceBranch,
      targetBranch: input.targetBranch,
      expectedSourceHead: input.expectedSourceHead,
      expectedTargetHead: input.expectedTargetHead,
      discussionDigest: input.discussionDigest,
      author: input.author,
    }).hash;

    return this.runWrite((tx) => {
      const replayed = this.checkIdempotency<MergeProposalRecord>(
        tx,
        input.workspaceId,
        input.idempotencyKey,
        requestDigest,
      );
      if (replayed) return replayed;

      this.requireWorkspace(tx, input.workspaceId);
      const sourceRef = tx.getRef(input.workspaceId, input.sourceBranch);
      if (!sourceRef) throw new NotFoundError('Branch', input.sourceBranch);
      const targetRef = tx.getRef(input.workspaceId, input.targetBranch);
      if (!targetRef) throw new NotFoundError('Branch', input.targetBranch);
      if (sourceRef.headCommitId !== input.expectedSourceHead) {
        throw new CasConflictError(
          input.sourceBranch,
          input.expectedSourceHead,
          sourceRef.headCommitId,
        );
      }
      if (targetRef.headCommitId !== input.expectedTargetHead) {
        throw new CasConflictError(
          input.targetBranch,
          input.expectedTargetHead,
          targetRef.headCommitId,
        );
      }

      const dag = this.createDagReader(tx);
      const baseCommitId = computeLowestCommonAncestor(
        sourceRef.headCommitId,
        targetRef.headCommitId,
        dag,
      );
      if (!baseCommitId) {
        throw new InvariantViolationError(
          `No common ancestor between ${input.sourceBranch} and ${input.targetBranch}`,
        );
      }
      const baseCommit = this.loadVerifiedCommit(tx, input.workspaceId, baseCommitId);
      const sourceCommit = this.loadVerifiedCommit(tx, input.workspaceId, sourceRef.headCommitId);
      const targetCommit = this.loadVerifiedCommit(tx, input.workspaceId, targetRef.headCommitId);

      const baseState = this.loadKnowledgeState(tx, baseCommit);
      const sourceState = this.loadKnowledgeState(tx, sourceCommit);
      const targetState = this.loadKnowledgeState(tx, targetCommit);

      const analysis = this.analyzeMerge({
        workspaceId: input.workspaceId,
        baseCommitId,
        sourceHead: sourceRef.headCommitId,
        targetHead: targetRef.headCommitId,
        base: baseState.records,
        source: sourceState.records,
        target: targetState.records,
        targetProtected: targetRef.protected,
      });

      const proposalId = this.ids.nextId('merge');
      const state: MergeProposalState = analysis.conflicts.some(
        (conflict) => conflict.severity === 'blocking',
      )
        ? 'changes_requested'
        : 'ready';
      const proposalDigest = this.computeMergeProposalDigest({
        workspaceId: input.workspaceId,
        baseCommitId,
        sourceHead: sourceRef.headCommitId,
        targetHead: targetRef.headCommitId,
        conflicts: analysis.conflicts,
        reviewReasons: analysis.reviewReasons,
        requiresReview: analysis.requiresReview,
      });

      const proposal: MergeProposalRecord = {
        id: proposalId,
        workspaceId: input.workspaceId,
        sourceBranch: input.sourceBranch,
        targetBranch: input.targetBranch,
        baseCommitId,
        sourceHead: sourceRef.headCommitId,
        targetHead: targetRef.headCommitId,
        proposalDigest,
        state,
        conflicts: analysis.conflicts,
        reviewReasons: analysis.reviewReasons,
        requiresReview: analysis.requiresReview,
        ...(input.discussionDigest ? { discussionDigest: input.discussionDigest } : {}),
        createdAt,
        updatedAt: createdAt,
      };
      tx.insertMergeProposal(proposal);

      this.recordAudit(tx, {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        workspaceId: input.workspaceId,
        branchName: input.targetBranch,
        commitId: targetRef.headCommitId,
        executionId: null,
        type: 'merge_proposal_prepared',
        actor: input.author,
        details: {
          proposalId,
          baseCommitId,
          sourceHead: proposal.sourceHead,
          targetHead: proposal.targetHead,
          state,
          conflictTypes: analysis.conflicts.map((conflict) => conflict.type),
        },
        createdAt,
      });

      this.saveIdempotency(tx, input.workspaceId, input.idempotencyKey, requestDigest, proposal, createdAt);
      const proposalEvent: MergeProposalCreatedEvent = {
        ...this.nextEventBase('merge.proposal_created', input.workspaceId, createdAt),
        proposalId,
        sourceBranch: input.sourceBranch,
        targetBranch: input.targetBranch,
        baseCommitId,
        sourceHead: proposal.sourceHead,
        targetHead: proposal.targetHead,
        state,
        author: input.author,
      };
      this.pendingEvents.push(proposalEvent);
      return proposal;
    }, 'prepareMerge');
  }

  reviewMergeProposal(input: ReviewMergeProposalInput): ReviewMergeProposalResult {
    const createdAt = input.createdAt ?? this.clock.nowIso();
    const requestDigest = hashCanonicalObject('idempotency_request', 1, {
      op: 'reviewMergeProposal',
      workspaceId: input.workspaceId,
      proposalId: input.proposalId,
      expectedProposalDigest: input.expectedProposalDigest,
      decision: input.decision,
      reviewer: input.reviewer,
      comment: input.comment,
    }).hash;

    const proposal = this.store.getMergeProposal(input.proposalId);
    if (!proposal || proposal.workspaceId !== input.workspaceId) {
      throw new NotFoundError('MergeProposal', input.proposalId);
    }
    const staleReason = this.detectProposalHeadMovement(this.store, proposal);
    if (staleReason) {
      this.markMergeProposalStale(proposal, staleReason, createdAt);
      throw new ProposalStaleError(proposal.id, staleReason);
    }

    const outcome = this.runWrite((tx) => {
      const replayed = this.checkIdempotency<ReviewMergeProposalResult>(
        tx,
        input.workspaceId,
        input.idempotencyKey,
        requestDigest,
      );
      if (replayed) return { stale: false as const, replayed };
      const current = tx.getMergeProposal(input.proposalId);
      if (!current || current.workspaceId !== input.workspaceId) {
        throw new NotFoundError('MergeProposal', input.proposalId);
      }
      if (current.proposalDigest !== input.expectedProposalDigest) {
        throw new InvalidStateError(
          `Merge proposal ${current.id} digest mismatch: expected ${input.expectedProposalDigest}, actual ${current.proposalDigest}`,
        );
      }
      const moved = this.detectProposalHeadMovement(tx, current);
      if (moved) {
        tx.updateMergeProposal(current.id, { state: 'stale', updatedAt: createdAt });
        return { stale: true as const, reason: moved };
      }
      if (input.decision === 'approve') {
        const targetRefNow = tx.getRef(input.workspaceId, current.targetBranch);
        if (!targetRefNow) throw new NotFoundError('Branch', current.targetBranch);
        const governed =
          targetRefNow.protected ||
          current.conflicts.some((conflict) => conflict.type === 'fact_review_escalation') ||
          this.mergeTouchesGovernedKinds(tx, current);
        if (governed && input.reviewer.kind !== 'human') {
          throw new AuthorizationError(
            `Approving merge ${current.id} on protected branch "${current.targetBranch}" or with decision/constraint changes requires a human reviewer`,
          );
        }
      }
      const blocking = current.conflicts.filter(
        (conflict) => conflict.severity === 'blocking' && !conflict.resolution,
      );
      if (input.decision === 'approve' && blocking.length > 0) {
        throw new MergeConflictError(current.id, blocking.map((conflict) => conflict.type));
      }
      if (input.decision === 'approve' && current.state !== 'ready') {
        throw new InvalidStateError(
          `Merge proposal ${current.id} cannot be approved from state "${current.state}"`,
        );
      }
      if (input.decision === 'request_changes' && !['ready', 'changes_requested'].includes(current.state)) {
        throw new InvalidStateError(
          `Merge proposal ${current.id} cannot be sent to changes_requested from state "${current.state}"`,
        );
      }

      const review: MergeReviewRecord = {
        id: this.ids.nextId('mrev'),
        proposalId: current.id,
        workspaceId: input.workspaceId,
        proposalDigest: current.proposalDigest,
        baseCommitId: current.baseCommitId,
        sourceHead: current.sourceHead,
        targetHead: current.targetHead,
        decision: input.decision,
        reviewer: input.reviewer,
        ...(input.comment ? { comment: input.comment } : {}),
        createdAt,
      };
      tx.insertMergeReview(review);

      const nextState: MergeProposalState =
        input.decision === 'approve' ? 'approved' : 'changes_requested';
      tx.updateMergeProposal(current.id, { state: nextState, updatedAt: createdAt });
      const updated: MergeProposalRecord = { ...current, state: nextState, updatedAt: createdAt };

      this.recordAudit(tx, {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        workspaceId: input.workspaceId,
        branchName: current.targetBranch,
        commitId: current.targetHead,
        executionId: null,
        type: input.decision === 'approve' ? 'merge_proposal_approved' : 'merge_proposal_changes_requested',
        actor: input.reviewer,
        details: { proposalId: current.id, proposalDigest: current.proposalDigest, comment: input.comment ?? null },
        createdAt,
      });

      const result: ReviewMergeProposalResult = { proposal: updated, review };
      this.saveIdempotency(tx, input.workspaceId, input.idempotencyKey, requestDigest, result, createdAt);
      return { stale: false as const, result };
    }, 'reviewMergeProposal');

    if (outcome.stale) {
      throw new ProposalStaleError(proposal.id, outcome.reason);
    }
    if ('replayed' in outcome && outcome.replayed) return outcome.replayed;
    if ('result' in outcome && outcome.result) return outcome.result;
    throw new InvariantViolationError('reviewMergeProposal produced no result');
  }

  resolveMergeConflict(input: ResolveMergeConflictInput): MergeProposalRecord {
    const createdAt = input.createdAt ?? this.clock.nowIso();
    const customRevisionDigest = input.customRevision
      ? hashCanonicalObject(
          'merge_custom_revision',
          CURRENT_SCHEMA_VERSION,
          input.customRevision,
        ).hash
      : undefined;
    const requestDigest = hashCanonicalObject('idempotency_request', 1, {
      op: 'resolveMergeConflict',
      workspaceId: input.workspaceId,
      proposalId: input.proposalId,
      conflictId: input.conflictId,
      chosen: input.chosen,
      ...(customRevisionDigest ? { customRevisionDigest } : {}),
      note: input.note,
      author: input.author,
    }).hash;

    const outcome = this.runWrite((tx) => {
      const replayed = this.checkIdempotency<MergeProposalRecord>(
        tx,
        input.workspaceId,
        input.idempotencyKey,
        requestDigest,
      );
      if (replayed) return { stale: false as const, proposal: replayed };

      const proposal = tx.getMergeProposal(input.proposalId);
      if (!proposal || proposal.workspaceId !== input.workspaceId) {
        throw new NotFoundError('MergeProposal', input.proposalId);
      }
      const targetRefNow = tx.getRef(input.workspaceId, proposal.targetBranch);
      if (!targetRefNow) throw new NotFoundError('Branch', proposal.targetBranch);
      if (targetRefNow.protected && input.author.kind !== 'human') {
        throw new AuthorizationError(
          `Conflict resolution on protected branch "${proposal.targetBranch}" requires a human principal`,
        );
      }
      const moved = this.detectProposalHeadMovement(tx, proposal);
      if (moved) {
        tx.updateMergeProposal(proposal.id, { state: 'stale', updatedAt: createdAt });
        return { stale: true as const, reason: moved };
      }
      const conflict = proposal.conflicts.find((entry) => entry.id === input.conflictId);
      if (!conflict) throw new NotFoundError('MergeConflict', input.conflictId);
      if (conflict.resolution) {
        throw new InvalidStateError(`Merge conflict ${input.conflictId} was already resolved`);
      }
      if (conflict.severity !== 'blocking') {
        throw new InvalidStateError(
          `Merge conflict ${input.conflictId} is ${conflict.severity} and cannot be resolved by choosing a side`,
        );
      }
      if (conflict.type === 'trust_violation') {
        throw new InvalidStateError(
          'Trust violations cannot be resolved by choice; revise the source branch and re-prepare the merge',
        );
      }
      if (conflict.type === 'fact_review_escalation' || conflict.type === 'possible_conflict') {
        throw new InvalidStateError(
          `Conflict ${input.conflictId} of type ${conflict.type} must be reviewed, not side-resolved`,
        );
      }
      if (input.chosen === 'custom') {
        if (conflict.type !== 'identity_conflict' && conflict.type !== 'slot_conflict') {
          throw new InvalidStateError(
            `"custom" is only valid for identity_conflict or slot_conflict resolution`,
          );
        }
        if (!input.customRevision) {
          throw new InvalidStateError(`"custom" resolution requires a customRevision`);
        }
        assertKnowledgeIdentity(input.customRevision.identity);
        if (
          input.customRevision.validFrom &&
          input.customRevision.validUntil &&
          input.customRevision.validUntil <= input.customRevision.validFrom
        ) {
          throw new InvalidStateError(
            `customRevision has validUntil <= validFrom (${input.customRevision.validFrom} .. ${input.customRevision.validUntil})`,
          );
        }
        if (
          conflict.type === 'identity_conflict' &&
          input.customRevision.identity.logicalId !== conflict.logicalId
        ) {
          throw new InvalidStateError(
            `customRevision logicalId "${input.customRevision.identity.logicalId}" must equal "${conflict.logicalId}" for identity_conflict`,
          );
        }
        if (conflict.type === 'slot_conflict') {
          const sourceState = this.loadKnowledgeState(
            tx,
            this.loadVerifiedCommit(tx, proposal.workspaceId, proposal.sourceHead),
          );
          const targetState = this.loadKnowledgeState(
            tx,
            this.loadVerifiedCommit(tx, proposal.workspaceId, proposal.targetHead),
          );
          const left =
            sourceState.records.get(conflict.logicalId!) ??
            targetState.records.get(conflict.logicalId!);
          const right = conflict.otherLogicalId
            ? sourceState.records.get(conflict.otherLogicalId) ??
              targetState.records.get(conflict.otherLogicalId)
            : undefined;
          const expectedSlotKey = left?.identity.slotKey ?? right?.identity.slotKey;
          const expectedScopeKey = left?.identity.scopeKey ?? right?.identity.scopeKey;
          if (
            !expectedSlotKey ||
            !expectedScopeKey ||
            input.customRevision.identity.slotKey !== expectedSlotKey ||
            input.customRevision.identity.scopeKey !== expectedScopeKey
          ) {
            throw new InvalidStateError(
              `customRevision identity must match slotKey "${expectedSlotKey ?? '<missing>'}" and scopeKey "${expectedScopeKey ?? '<missing>'}"`,
            );
          }
        }
        assertTrustBoundary(
          {
            identity: input.customRevision.identity,
            status: input.customRevision.status,
            sourceTrust: input.customRevision.sourceTrust,
            instructionAuthority: input.customRevision.instructionAuthority,
          },
          {
            author: input.author,
            authorization: input.customRevision.authorization,
          },
        );
      } else if (input.customRevision) {
        throw new InvalidStateError(
          `customRevision is only allowed when chosen === 'custom'`,
        );
      }
      if (conflict.type !== 'slot_conflict' && input.chosen === 'both') {
        throw new InvalidStateError(`"both" is only valid for slot_conflict resolution`);
      }

      const resolution: MergeConflictResolution = {
        chosen: input.chosen,
        resolvedAt: createdAt,
        resolvedBy: input.author,
        ...(input.note ? { note: input.note } : {}),
        ...(input.chosen === 'custom'
          ? {
              customRevision: input.customRevision!,
              customRevisionDigest: customRevisionDigest!,
            }
          : {}),
      };
      const conflicts = proposal.conflicts.map((entry) =>
        entry.id === input.conflictId ? { ...entry, resolution } : entry,
      );
      const hasUnresolvedBlocking = conflicts.some(
        (entry) => entry.severity === 'blocking' && !entry.resolution,
      );
      const state: MergeProposalState = hasUnresolvedBlocking ? 'changes_requested' : 'ready';
      const proposalDigest = this.computeMergeProposalDigest({
        workspaceId: proposal.workspaceId,
        baseCommitId: proposal.baseCommitId,
        sourceHead: proposal.sourceHead,
        targetHead: proposal.targetHead,
        conflicts,
        reviewReasons: proposal.reviewReasons,
        requiresReview: proposal.requiresReview,
      });
      tx.updateMergeProposal(proposal.id, {
        state,
        proposalDigest,
        conflicts,
        updatedAt: createdAt,
      });
      const updated: MergeProposalRecord = {
        ...proposal,
        conflicts,
        state,
        proposalDigest,
        updatedAt: createdAt,
      };

      this.recordAudit(tx, {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        workspaceId: input.workspaceId,
        branchName: proposal.targetBranch,
        commitId: proposal.targetHead,
        executionId: null,
        type: 'merge_conflict_resolved',
        actor: input.author,
        details: { proposalId: proposal.id, conflictId: input.conflictId, chosen: input.chosen, note: input.note ?? null },
        createdAt,
      });

      this.saveIdempotency(tx, input.workspaceId, input.idempotencyKey, requestDigest, updated, createdAt);
      return { stale: false as const, proposal: updated };
    }, 'resolveMergeConflict') as
      | { stale: false; proposal: MergeProposalRecord }
      | { stale: true; reason: string };

    if (outcome.stale) {
      throw new ProposalStaleError(input.proposalId, outcome.reason);
    }
    return outcome.proposal;
  }

  executeMerge(input: ExecuteMergeInput): ExecuteMergeResult {
    const createdAt = input.createdAt ?? this.clock.nowIso();
    const requestDigest = hashCanonicalObject('idempotency_request', 1, {
      op: 'executeMerge',
      workspaceId: input.workspaceId,
      proposalId: input.proposalId,
      expectedTargetHead: input.expectedTargetHead,
      expectedProposalDigest: input.expectedProposalDigest,
      author: input.author,
    }).hash;
    const replayed = this.store.getIdempotency(input.workspaceId, input.idempotencyKey);
    if (replayed) {
      if (replayed.requestDigest !== requestDigest) {
        throw new IdempotencyMismatchError(input.idempotencyKey);
      }
      return JSON.parse(replayed.resultJson) as ExecuteMergeResult;
    }

    const proposal = this.store.getMergeProposal(input.proposalId);
    if (!proposal || proposal.workspaceId !== input.workspaceId) {
      throw new NotFoundError('MergeProposal', input.proposalId);
    }
    if (proposal.state !== 'approved') {
      throw new InvalidStateError(
        `executeMerge requires an approved proposal; ${proposal.id} is "${proposal.state}"`,
      );
    }
    if (proposal.proposalDigest !== input.expectedProposalDigest) {
      throw new InvalidStateError(
        `Merge proposal digest mismatch: expected ${input.expectedProposalDigest}, actual ${proposal.proposalDigest}`,
      );
    }
    if (input.expectedTargetHead !== proposal.targetHead) {
      throw new CasConflictError(proposal.targetBranch, input.expectedTargetHead, proposal.targetHead);
    }
    const staleReason = this.detectProposalHeadMovement(this.store, proposal);
    if (staleReason) {
      this.markMergeProposalStale(proposal, staleReason, createdAt);
      throw new ProposalStaleError(proposal.id, staleReason);
    }

    const outcome = this.runWrite((tx) => {
      const replayedInner = this.checkIdempotency<ExecuteMergeResult>(
        tx,
        input.workspaceId,
        input.idempotencyKey,
        requestDigest,
      );
      if (replayedInner) return { stale: false as const, result: replayedInner };

      const current = tx.getMergeProposal(input.proposalId);
      if (!current || current.workspaceId !== input.workspaceId) {
        throw new NotFoundError('MergeProposal', input.proposalId);
      }
      if (current.state !== 'approved' || current.proposalDigest !== input.expectedProposalDigest) {
        throw new InvalidStateError(`Merge proposal ${current.id} is not in an approved, digest-bound state`);
      }
      const targetRef = tx.getRef(input.workspaceId, current.targetBranch);
      if (!targetRef) throw new NotFoundError('Branch', current.targetBranch);
      const sourceRef = tx.getRef(input.workspaceId, current.sourceBranch);
      if (!sourceRef) throw new NotFoundError('Branch', current.sourceBranch);
      if (targetRef.headCommitId !== current.targetHead || sourceRef.headCommitId !== current.sourceHead) {
        const reason = `heads moved (source ${current.sourceHead} -> ${sourceRef.headCommitId}, target ${current.targetHead} -> ${targetRef.headCommitId})`;
        tx.updateMergeProposal(current.id, { state: 'stale', updatedAt: createdAt });
        return { stale: true as const, reason };
      }
      if (current.targetHead !== input.expectedTargetHead) {
        throw new CasConflictError(current.targetBranch, input.expectedTargetHead, current.targetHead);
      }

      const baseCommit = this.loadVerifiedCommit(tx, input.workspaceId, current.baseCommitId);
      const sourceCommit = this.loadVerifiedCommit(tx, input.workspaceId, current.sourceHead);
      const targetCommit = this.loadVerifiedCommit(tx, input.workspaceId, current.targetHead);
      const baseState = this.loadKnowledgeState(tx, baseCommit);
      const sourceState = this.loadKnowledgeState(tx, sourceCommit);
      const targetState = this.loadKnowledgeState(tx, targetCommit);

      const merged = this.buildMergedKnowledgeMap(
        tx,
        current,
        baseState,
        sourceState,
        targetState,
        createdAt,
      );

      for (const record of merged.values()) {
        if (
          record.sourceTrust !== 'user_direct' &&
          (record.status === 'accepted' || record.instructionAuthority === 'governed_rule')
        ) {
          if (!record.reviewedBy || record.reviewedBy.kind !== 'human') {
            throw new TrustViolationError(
              record.identity.logicalId,
              `merged record is ${record.status} with sourceTrust "${record.sourceTrust}" but has no human review authorization`,
            );
          }
        }
      }

      const state = this.persistKnowledgeState(tx, merged, createdAt);

      const commitBody: WorkCommitBody = {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        kind: 'knowledge_integration',
        parents: [current.targetHead, current.sourceHead],
        workspaceId: input.workspaceId,
        author: input.author,
        createdAt,
        reason: `context_squash_merge:${current.sourceBranch}->${current.targetBranch}`,
        activeSessionId: targetCommit.activeSessionId,
        activeConversationHead: targetCommit.activeConversationHead,
        archivedSessionHeads: targetCommit.archivedSessionHeads,
        knowledgeRoot: state.root,
        contextPolicyRoot: targetCommit.contextPolicyRoot,
        compressionRoot: targetCommit.compressionRoot,
        evidenceRoot: targetCommit.evidenceRoot,
        auditEventIds: [],
        mergeProposalId: current.id,
      };
      const commitObj = makeStoredObject('work_commit', CURRENT_SCHEMA_VERSION, commitBody);
      const commit: WorkCommit = { id: commitObj.hash, ...commitBody };
      tx.putObjectIfAbsent(commitObj);
      tx.insertCommit(commit, commitObj.hash);

      const advanced = tx.casUpdateRef(
        input.workspaceId,
        current.targetBranch,
        current.targetHead,
        commit.id,
        createdAt,
      );
      if (!advanced) {
        const latest = tx.getRef(input.workspaceId, current.targetBranch);
        throw new CasConflictError(
          current.targetBranch,
          current.targetHead,
          latest?.headCommitId ?? '<missing>',
        );
      }

      tx.updateMergeProposal(current.id, {
        state: 'merged',
        mergeCommitId: commit.id,
        updatedAt: createdAt,
      });
      const updatedProposal: MergeProposalRecord = {
        ...current,
        state: 'merged',
        mergeCommitId: commit.id,
        updatedAt: createdAt,
      };

      this.recordAudit(tx, {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        workspaceId: input.workspaceId,
        branchName: current.targetBranch,
        commitId: commit.id,
        executionId: null,
        type: 'merge_merged',
        actor: input.author,
        details: {
          proposalId: current.id,
          sourceBranch: current.sourceBranch,
          sourceHead: current.sourceHead,
          targetHead: current.targetHead,
          mergeProposalId: current.id,
        },
        createdAt,
      });

      const updatedBranch: BranchRef = {
        ...targetRef,
        headCommitId: commit.id,
        version: targetRef.version + 1,
        updatedAt: createdAt,
      };
      const result: ExecuteMergeResult = { commit, branch: updatedBranch, proposal: updatedProposal };
      this.saveIdempotency(tx, input.workspaceId, input.idempotencyKey, requestDigest, result, createdAt);
      this.queueHeadUpdated(input.workspaceId, current.targetBranch, current.targetHead, commit);
      const changedRecords = this.toSortedRecords(state.records).filter((record) => {
        const before = targetState.records.get(record.identity.logicalId);
        return before?.revisionId !== record.revisionId || before?.status !== record.status;
      });
      this.queueKnowledgeCommitted(input.workspaceId, current.targetBranch, commit, changedRecords);
      this.queueDependencyChanged(
        input.workspaceId,
        current.targetBranch,
        commit,
        targetState.records,
        state.records,
      );
      const mergedEvent: MergeCompletedEvent = {
        ...this.nextEventBase('merge.completed', input.workspaceId, createdAt),
        proposalId: current.id,
        targetBranch: current.targetBranch,
        sourceBranch: current.sourceBranch,
        mergeCommitId: commit.id,
        author: input.author,
      };
      this.pendingEvents.push(mergedEvent);
      return { stale: false as const, result };
    }, 'executeMerge') as { stale: false; result: ExecuteMergeResult } | { stale: true; reason: string };

    if (outcome.stale) {
      throw new ProposalStaleError(proposal.id, outcome.reason);
    }
    return outcome.result;
  }

  closeMergeProposal(input: CloseMergeProposalInput): MergeProposalRecord {
    const createdAt = input.createdAt ?? this.clock.nowIso();
    const requestDigest = hashCanonicalObject('idempotency_request', 1, {
      op: 'closeMergeProposal',
      workspaceId: input.workspaceId,
      proposalId: input.proposalId,
      reason: input.reason,
      author: input.author,
    }).hash;

    return this.runWrite((tx) => {
      const replayed = this.checkIdempotency<MergeProposalRecord>(
        tx,
        input.workspaceId,
        input.idempotencyKey,
        requestDigest,
      );
      if (replayed) return replayed;
      const proposal = tx.getMergeProposal(input.proposalId);
      if (!proposal || proposal.workspaceId !== input.workspaceId) {
        throw new NotFoundError('MergeProposal', input.proposalId);
      }
      if (proposal.state === 'merged') {
        throw new InvalidStateError('A merged proposal cannot be closed');
      }
      tx.updateMergeProposal(proposal.id, { state: 'closed', updatedAt: createdAt });
      const updated: MergeProposalRecord = { ...proposal, state: 'closed', updatedAt: createdAt };
      this.recordAudit(tx, {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        workspaceId: input.workspaceId,
        branchName: proposal.targetBranch,
        commitId: proposal.targetHead,
        executionId: null,
        type: 'merge_proposal_closed',
        actor: input.author,
        details: { proposalId: proposal.id, reason: input.reason },
        createdAt,
      });
      this.saveIdempotency(tx, input.workspaceId, input.idempotencyKey, requestDigest, updated, createdAt);
      return updated;
    }, 'closeMergeProposal');
  }

  getMergeProposal(input: { workspaceId: string; proposalId: string }): MergeProposalRecord {
    const proposal = this.store.getMergeProposal(input.proposalId);
    if (!proposal || proposal.workspaceId !== input.workspaceId) {
      throw new NotFoundError('MergeProposal', input.proposalId);
    }
    return proposal;
  }

  listMergeProposals(input: {
    workspaceId: string;
    state?: MergeProposalState;
  }): readonly MergeProposalRecord[] {
    this.requireWorkspace(this.store, input.workspaceId);
    return this.store.listMergeProposals(input.workspaceId, input.state);
  }

  listConflicts(input: { workspaceId: string; proposalId: string }): readonly MergeConflict[] {
    return this.getMergeProposal(input).conflicts;
  }

  listMergeReviews(input: { workspaceId: string; proposalId: string }): readonly MergeReviewRecord[] {
    this.getMergeProposal(input);
    return this.store.listMergeReviews(input.proposalId);
  }

  // -----------------------------------------------------------------------
  // Gate B1 — compression proposals and concurrent anchor protocol
  // -----------------------------------------------------------------------

  proposeCompression(input: ProposeCompressionInput): CompressionProposalRecord {
    const createdAt = input.createdAt ?? this.clock.nowIso();
    if (!input.anchor.policyRevisionId || !input.anchor.policyRevisionId.trim()) {
      throw new InvalidStateError('CompressionAnchor requires a non-empty policyRevisionId');
    }
    const requestDigest = hashCanonicalObject('idempotency_request', 1, {
      op: 'proposeCompression',
      workspaceId: input.workspaceId,
      branch: input.branch,
      expectedHead: input.expectedHead,
      anchor: input.anchor,
      proposal: input.proposal,
      author: input.author,
    }).hash;

    return this.runWrite((tx) => {
      const replayed = this.checkIdempotency<CompressionProposalRecord>(
        tx,
        input.workspaceId,
        input.idempotencyKey,
        requestDigest,
      );
      if (replayed) return replayed;

      this.requireWorkspace(tx, input.workspaceId);
      const branch = tx.getRef(input.workspaceId, input.branch);
      if (!branch) throw new NotFoundError('Branch', input.branch);
      if (branch.headCommitId !== input.expectedHead) {
        throw new CasConflictError(input.branch, input.expectedHead, branch.headCommitId);
      }
      const dag = this.createDagReader(tx);
      if (!isAncestorOrSelf(input.anchor.baseCommitId, branch.headCommitId, dag)) {
        throw new InvalidStateError(
          `Compression anchor base ${input.anchor.baseCommitId} is not on branch "${input.branch}"`,
        );
      }
      const baseCommit = this.loadVerifiedCommit(tx, input.workspaceId, input.anchor.baseCommitId);
      const messages = this.reconstructMessages(tx, input.workspaceId, baseCommit.activeConversationHead);
      const ids = messages.map((message) => message.event.id);
      const startIndex = ids.indexOf(input.anchor.sourceStartEventId);
      const endIndex = ids.indexOf(input.anchor.sourceEndEventId);
      if (startIndex < 0 || endIndex < 0 || startIndex > endIndex) {
        throw new InvalidStateError(
          'CompressionAnchor range must reference an ordered pair of messages visible at baseCommitId',
        );
      }

      const baseState = this.loadKnowledgeState(tx, baseCommit);
      let proposalInput = input.proposal;
      if (!proposalInput) {
        if (!this.contextCompressor) {
          throw new InvalidStateError(
            'proposeCompression requires an explicit proposal or an injected contextCompressor',
          );
        }
        proposalInput = this.contextCompressor.proposeCompression({
          branchName: input.branch,
          baseCommitId: baseCommit.id,
          sourceStartEventId: input.anchor.sourceStartEventId,
          sourceEndEventId: input.anchor.sourceEndEventId,
          policyRevisionId: input.anchor.policyRevisionId,
          records: this.toSortedRecords(baseState.records),
        });
        if (
          typeof proposalInput.proposedSummary !== 'string' ||
          typeof proposalInput.modelAndPromptHash !== 'string'
        ) {
          throw new InvalidStateError(
            'ContextCompressor returned an invalid compression proposal',
          );
        }
      }
      const validationIssues = validateCompressionFidelity({
        records: baseState.records,
        preservedConstraintIds: proposalInput.preservedConstraintIds ?? [],
        referencedRecordStatuses: proposalInput.referencedRecordStatuses ?? {},
      });

      const proposal: CompressionProposalRecord = {
        id: this.ids.nextId('compress'),
        workspaceId: input.workspaceId,
        branchName: input.branch,
        anchor: input.anchor,
        proposedSummary: proposalInput.proposedSummary,
        extractedRecordIds: proposalInput.extractedRecordIds ?? [],
        preservedConstraintIds: proposalInput.preservedConstraintIds ?? [],
        referencedRecordStatuses: proposalInput.referencedRecordStatuses ?? {},
        omittedTopics: proposalInput.omittedTopics ?? [],
        modelAndPromptHash: proposalInput.modelAndPromptHash,
        status: 'proposed',
        validationIssues,
        createdAt,
        updatedAt: createdAt,
      };
      tx.insertCompressionProposal(proposal);

      this.recordAudit(tx, {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        workspaceId: input.workspaceId,
        branchName: input.branch,
        commitId: baseCommit.id,
        executionId: null,
        type: 'compression_proposal_created',
        actor: input.author,
        details: {
          proposalId: proposal.id,
          anchor: input.anchor,
          validationIssues,
        },
        createdAt,
      });

      this.saveIdempotency(tx, input.workspaceId, input.idempotencyKey, requestDigest, proposal, createdAt);
      return proposal;
    }, 'proposeCompression');
  }

  applyCompression(input: ApplyCompressionInput): ApplyCompressionResult {
    const createdAt = input.createdAt ?? this.clock.nowIso();
    const requestDigest = hashCanonicalObject('idempotency_request', 1, {
      op: 'applyCompression',
      workspaceId: input.workspaceId,
      branch: input.branch,
      proposalId: input.proposalId,
      expectedHead: input.expectedHead,
      author: input.author,
    }).hash;
    const replayed = this.store.getIdempotency(input.workspaceId, input.idempotencyKey);
    if (replayed) {
      if (replayed.requestDigest !== requestDigest) {
        throw new IdempotencyMismatchError(input.idempotencyKey);
      }
      return JSON.parse(replayed.resultJson) as ApplyCompressionResult;
    }

    const proposal = this.store.getCompressionProposal(input.proposalId);
    if (!proposal || proposal.workspaceId !== input.workspaceId) {
      throw new NotFoundError('CompressionProposal', input.proposalId);
    }
    if (proposal.status !== 'proposed') {
      throw new InvalidStateError(
        `Compression proposal ${proposal.id} cannot be applied from status "${proposal.status}"`,
      );
    }
    if (proposal.branchName !== input.branch) {
      throw new InvalidStateError(
        `Compression proposal ${proposal.id} belongs to branch "${proposal.branchName}", not "${input.branch}"`,
      );
    }
    const branch = this.store.getRef(input.workspaceId, input.branch);
    if (!branch) throw new NotFoundError('Branch', input.branch);
    if (branch.headCommitId !== input.expectedHead) {
      throw new CasConflictError(input.branch, input.expectedHead, branch.headCommitId);
    }

    const staleReason = this.detectCompressionStaleness(this.store, proposal, branch.headCommitId);
    if (staleReason) {
      this.setCompressionStatus(proposal, 'stale', staleReason, createdAt);
      throw new CompressionStaleError(proposal.id, staleReason);
    }

    const outcome = this.runWrite((tx) => {
      const replayedInner = this.checkIdempotency<ApplyCompressionResult>(
        tx,
        input.workspaceId,
        input.idempotencyKey,
        requestDigest,
      );
      if (replayedInner) return { stale: false as const, fidelity: false as const, result: replayedInner };

      const current = tx.getCompressionProposal(input.proposalId);
      if (!current || current.workspaceId !== input.workspaceId) {
        throw new NotFoundError('CompressionProposal', input.proposalId);
      }
      if (current.status !== 'proposed') {
        throw new InvalidStateError(
          `Compression proposal ${current.id} is already "${current.status}"`,
        );
      }
      const branchNow = tx.getRef(input.workspaceId, input.branch);
      if (!branchNow) throw new NotFoundError('Branch', input.branch);
      if (branchNow.headCommitId !== input.expectedHead) {
        throw new CasConflictError(input.branch, input.expectedHead, branchNow.headCommitId);
      }
      const insideStaleReason = this.detectCompressionStaleness(
        tx,
        current,
        branchNow.headCommitId,
      );
      if (insideStaleReason) {
        tx.updateCompressionProposal(current.id, { status: 'stale', updatedAt: createdAt });
        return { stale: true as const, reason: insideStaleReason };
      }

      const headCommit = this.loadVerifiedCommit(tx, input.workspaceId, branchNow.headCommitId);
      const headState = this.loadKnowledgeState(tx, headCommit);
      const violations = validateCompressionFidelity({
        records: headState.records,
        preservedConstraintIds: current.preservedConstraintIds,
        referencedRecordStatuses: current.referencedRecordStatuses,
      });
      if (violations.length > 0) {
        return { fidelity: true as const, violations };
      }

      const compressionRoot = this.loadCompressionManifest(tx, headCommit);
      const entry: CompressionEntry = {
        proposalId: current.id,
        branchId: input.branch,
        anchor: current.anchor,
        summary: current.proposedSummary,
        extractedRecordIds: current.extractedRecordIds,
        preservedConstraintIds: current.preservedConstraintIds,
        sourceStartEventId: current.anchor.sourceStartEventId,
        sourceEndEventId: current.anchor.sourceEndEventId,
        appliedAt: createdAt,
      };
      const nextManifest: CompressionManifestBody = {
        schemaVersion: 2,
        entries: [...compressionRoot.entries, entry].sort((a, b) =>
          a.appliedAt === b.appliedAt
            ? a.proposalId.localeCompare(b.proposalId)
            : a.appliedAt.localeCompare(b.appliedAt),
        ),
      };
      const manifestObj = makeStoredObject('compression_manifest', CURRENT_SCHEMA_VERSION, nextManifest);
      tx.putObjectIfAbsent(manifestObj);

      const commitBody: WorkCommitBody = {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        kind: 'knowledge_integration',
        parents: [headCommit.id],
        workspaceId: input.workspaceId,
        author: input.author,
        createdAt,
        reason: `compression_applied:${current.id}`,
        activeSessionId: headCommit.activeSessionId,
        activeConversationHead: headCommit.activeConversationHead,
        archivedSessionHeads: headCommit.archivedSessionHeads,
        knowledgeRoot: headCommit.knowledgeRoot,
        contextPolicyRoot: headCommit.contextPolicyRoot,
        compressionRoot: manifestObj.hash,
        evidenceRoot: headCommit.evidenceRoot,
        auditEventIds: [],
      };
      const commitObj = makeStoredObject('work_commit', CURRENT_SCHEMA_VERSION, commitBody);
      const commit: WorkCommit = { id: commitObj.hash, ...commitBody };
      tx.putObjectIfAbsent(commitObj);
      tx.insertCommit(commit, commitObj.hash);

      const advanced = tx.casUpdateRef(
        input.workspaceId,
        input.branch,
        input.expectedHead,
        commit.id,
        createdAt,
      );
      if (!advanced) {
        const latest = tx.getRef(input.workspaceId, input.branch);
        throw new CasConflictError(input.branch, input.expectedHead, latest?.headCommitId ?? '<missing>');
      }

      tx.updateCompressionProposal(current.id, { status: 'accepted', updatedAt: createdAt });
      const updatedProposal: CompressionProposalRecord = {
        ...current,
        status: 'accepted',
        updatedAt: createdAt,
      };

      this.recordAudit(tx, {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        workspaceId: input.workspaceId,
        branchName: input.branch,
        commitId: commit.id,
        executionId: null,
        type: 'compression_applied',
        actor: input.author,
        details: {
          proposalId: current.id,
          anchor: current.anchor,
          preservedConstraintIds: current.preservedConstraintIds,
        },
        createdAt,
      });

      const updatedBranch: BranchRef = {
        ...branchNow,
        headCommitId: commit.id,
        version: branchNow.version + 1,
        updatedAt: createdAt,
      };
      const result: ApplyCompressionResult = {
        commit,
        branch: updatedBranch,
        proposal: updatedProposal,
        compressionRoot: manifestObj.hash,
      };
      this.saveIdempotency(tx, input.workspaceId, input.idempotencyKey, requestDigest, result, createdAt);
      this.queueHeadUpdated(input.workspaceId, input.branch, headCommit.id, commit);
      return { stale: false as const, fidelity: false as const, result };
    }, 'applyCompression') as
      | { stale: false; fidelity: false; result: ApplyCompressionResult }
      | { stale: true; reason: string }
      | { fidelity: true; violations: string[] };

    if ('stale' in outcome && outcome.stale) {
      throw new CompressionStaleError(proposal.id, outcome.reason);
    }
    if ('fidelity' in outcome && outcome.fidelity) {
      throw new CompressionFidelityError(proposal.id, outcome.violations);
    }
    if ('result' in outcome) return outcome.result;
    throw new InvariantViolationError('applyCompression produced no result');
  }

  rejectCompression(input: RejectCompressionInput): CompressionProposalRecord {
    const createdAt = input.createdAt ?? this.clock.nowIso();
    const requestDigest = hashCanonicalObject('idempotency_request', 1, {
      op: 'rejectCompression',
      workspaceId: input.workspaceId,
      proposalId: input.proposalId,
      reason: input.reason,
      author: input.author,
    }).hash;

    return this.runWrite((tx) => {
      const replayed = this.checkIdempotency<CompressionProposalRecord>(
        tx,
        input.workspaceId,
        input.idempotencyKey,
        requestDigest,
      );
      if (replayed) return replayed;
      const proposal = tx.getCompressionProposal(input.proposalId);
      if (!proposal || proposal.workspaceId !== input.workspaceId) {
        throw new NotFoundError('CompressionProposal', input.proposalId);
      }
      if (proposal.status === 'accepted') {
        throw new InvalidStateError('An accepted compression proposal cannot be rejected');
      }
      tx.updateCompressionProposal(proposal.id, { status: 'rejected', updatedAt: createdAt });
      const updated: CompressionProposalRecord = { ...proposal, status: 'rejected', updatedAt: createdAt };
      this.recordAudit(tx, {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        workspaceId: input.workspaceId,
        branchName: proposal.branchName,
        commitId: proposal.anchor.baseCommitId,
        executionId: null,
        type: 'compression_rejected',
        actor: input.author,
        details: { proposalId: proposal.id, reason: input.reason },
        createdAt,
      });
      this.saveIdempotency(tx, input.workspaceId, input.idempotencyKey, requestDigest, updated, createdAt);
      return updated;
    }, 'rejectCompression');
  }

  getCompressionProposal(input: {
    workspaceId: string;
    proposalId: string;
  }): CompressionProposalRecord {
    const proposal = this.store.getCompressionProposal(input.proposalId);
    if (!proposal || proposal.workspaceId !== input.workspaceId) {
      throw new NotFoundError('CompressionProposal', input.proposalId);
    }
    return proposal;
  }

  listCompressionProposals(input: {
    workspaceId: string;
    branch?: string;
  }): readonly CompressionProposalRecord[] {
    this.requireWorkspace(this.store, input.workspaceId);
    return this.store.listCompressionProposals(input.workspaceId, input.branch);
  }

  // -----------------------------------------------------------------------
  // Gate B2 — version-safe search, context compiler, receipts and blame
  // -----------------------------------------------------------------------

  searchAt(input: {
    workspaceId: string;
    ref: string;
    query: string;
    limit?: number;
    kinds?: readonly KnowledgeKind[];
    statuses?: readonly KnowledgeStatus[];
  }): SearchAtResult {
    this.requireWorkspace(this.store, input.workspaceId);
    const commit = this.resolveCommitAtRef(this.store, input.workspaceId, input.ref);
    const state = this.loadKnowledgeState(this.store, commit);
    const effective = computeEffectiveStatuses(state.records);
    const byRevision = new Map<string, KnowledgeSearchHit>();
    for (const record of state.records.values()) {
      const status = effective.get(record.identity.logicalId)?.status ?? record.status;
      if (input.kinds && input.kinds.length > 0 && !input.kinds.includes(record.kind)) continue;
      if (input.statuses && input.statuses.length > 0 && !input.statuses.includes(status)) continue;
      byRevision.set(record.revisionId, {
        logicalId: record.identity.logicalId,
        revisionId: record.revisionId,
        kind: record.kind,
        status,
        statement: record.statement,
        score: 0,
      });
    }
    const limit = Math.max(0, Math.floor(input.limit ?? 10));
    const matchQuery = buildFtsMatchQuery(input.query);
    if (!matchQuery || limit === 0 || byRevision.size === 0) {
      return { workspaceId: input.workspaceId, commitId: commit.id, query: input.query, hits: [] };
    }
    const rawHits = this.store.searchKnowledgeRevisions({
      matchQuery,
      visibleRevisionIds: Array.from(byRevision.keys()).sort(),
      limit,
    });
    const hits: KnowledgeSearchHit[] = [];
    for (const hit of rawHits) {
      const visibleRecord = byRevision.get(hit.revisionId);
      if (!visibleRecord) continue;
      hits.push({ ...visibleRecord, score: hit.score });
      if (hits.length >= limit) break;
    }
    return { workspaceId: input.workspaceId, commitId: commit.id, query: input.query, hits };
  }

  previewContext(input: PreviewContextInput): CompiledContext {
    this.requireWorkspace(this.store, input.workspaceId);
    const target = this.resolveContextTarget(this.store, input.workspaceId, input.ref);
    return this.compileContextAt(this.store, input, target, 'managed_portion_only');
  }

  compileContext(input: CompileContextInput): CompileContextResult {
    const requestDigest = hashCanonicalObject('idempotency_request', 1, {
      op: 'compileContext',
      workspaceId: input.workspaceId,
      ref: input.ref,
      task: input.task,
      hostPrefix: input.hostPrefix,
      budget: input.budget,
      executionId: input.executionId ?? null,
      query: input.query ?? null,
      kinds: input.kinds ?? [],
      statuses: input.statuses ?? [],
      limit: input.limit ?? null,
      expectedHead: input.expectedHead ?? null,
      hostCoverage: input.hostCoverage ?? 'managed_portion_only',
      author: input.author,
    }).hash;
    const replayed = this.store.getIdempotency(input.workspaceId, input.idempotencyKey);
    if (replayed) {
      if (replayed.requestDigest !== requestDigest) {
        throw new IdempotencyMismatchError(input.idempotencyKey);
      }
      return JSON.parse(replayed.resultJson) as CompileContextResult;
    }

    const createdAt = input.createdAt ?? this.clock.nowIso();
    const result = this.runWrite((tx) => {
      this.requireWorkspace(tx, input.workspaceId);
      const target = this.resolveContextTarget(tx, input.workspaceId, input.ref);
      if (input.expectedHead && target.commit.id !== input.expectedHead) {
        throw new CasConflictError(input.ref, input.expectedHead, target.commit.id);
      }
      if (input.idempotencyKey) {
        const existing = this.checkIdempotency<CompileContextResult>(
          tx,
          input.workspaceId,
          input.idempotencyKey,
          requestDigest,
        );
        if (existing) return existing;
      }

      const hostCoverage: HostCoverage = input.hostCoverage ?? 'managed_portion_only';
      const compiled = this.compileContextAt(tx, input, target, hostCoverage);
      const exactInputBody: CompiledContextInputBody = {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        workspaceId: input.workspaceId,
        ref: input.ref,
        branchName: target.branchName,
        workspaceCommitId: target.commit.id,
        executionId: input.executionId ?? null,
        task: input.task,
        hostPrefix: input.hostPrefix,
        budget: input.budget,
        hostCoverage,
        limit: Math.max(0, Math.floor(input.limit ?? this.defaultContextMessageLimit)),
        ...(input.query !== undefined ? { query: input.query } : {}),
        ...(input.kinds ? { kinds: input.kinds } : {}),
        ...(input.statuses ? { statuses: input.statuses } : {}),
        workspacePrefix: compiled.workspacePrefix,
        dynamicContext: compiled.dynamicContext,
        prefixHashes: compiled.prefixHashes,
        sourceMap: compiled.sourceMap,
        excluded: compiled.excluded,
      };
      const exactInputObj = makeStoredObject(
        'compiled_context_input',
        CURRENT_SCHEMA_VERSION,
        exactInputBody,
      );
      tx.putObjectIfAbsent(exactInputObj);

      const inputHash = hashCanonicalObject(
        'compiled_context_input',
        CURRENT_SCHEMA_VERSION,
        exactInputBody,
      ).hash;

      const receiptBody: InputReceiptBody = {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        workspaceId: input.workspaceId,
        branchName: target.branchName,
        workspaceCommitId: target.commit.id,
        executionId: input.executionId ?? null,
        prefixHashes: compiled.prefixHashes,
        inputHash,
        exactInputRef: exactInputObj.hash,
        sourceMap: compiled.sourceMap,
        excluded: compiled.excluded,
        hostCoverage,
        usage: compiled.usage,
        author: input.author,
        createdAt,
      };
      const receiptObj = makeStoredObject('input_receipt', CURRENT_SCHEMA_VERSION, receiptBody);
      tx.putObjectIfAbsent(receiptObj);
      const receipt: InputReceipt = {
        id: this.ids.nextId('rcpt'),
        ...receiptBody,
      };
      tx.insertInputReceipt(receipt);

      this.recordAudit(tx, {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        workspaceId: input.workspaceId,
        branchName: target.branchName,
        commitId: target.commit.id,
        executionId:
          input.executionId && tx.getExecution(input.executionId) ? input.executionId : null,
        type: 'context_compiled',
        actor: input.author,
        details: {
          receiptId: receipt.id,
          inputHash,
          exactInputRef: exactInputObj.hash,
          hostCoverage,
          excludedCount: compiled.excluded.length,
        },
        createdAt,
      });

      const output: CompileContextResult = { context: compiled, receipt };
      this.saveIdempotency(tx, input.workspaceId, input.idempotencyKey, requestDigest, output, createdAt);
      return output;
    }, 'compileContext');
    return result;
  }

  getInputReceipt(input: {
    workspaceId: string;
    receiptId: string;
  }): InputReceiptWithExactInput {
    this.requireWorkspace(this.store, input.workspaceId);
    const receipt = this.store.getInputReceipt(input.workspaceId, input.receiptId);
    if (!receipt) throw new NotFoundError('InputReceipt', input.receiptId);
    const exactObj = this.store.getObject(receipt.exactInputRef);
    let exactInput: CompiledContextInputBody | null = null;
    if (exactObj) {
      exactInput = this.registry.decode<CompiledContextInputBody>(exactObj, true);
    }
    return { receipt, exactInput };
  }

  listInputReceipts(input: {
    workspaceId: string;
    commitId?: string;
    branchName?: string;
    executionId?: string;
  }): readonly InputReceipt[] {
    this.requireWorkspace(this.store, input.workspaceId);
    const filter: InputReceiptFilter = {
      ...(input.commitId ? { commitId: input.commitId } : {}),
      ...(input.branchName ? { branchName: input.branchName } : {}),
      ...(input.executionId ? { executionId: input.executionId } : {}),
    };
    return this.store.listInputReceipts(input.workspaceId, filter);
  }

  blame(input: { workspaceId: string; ref: string; logicalId: string }): readonly BlameStep[] {
    this.requireWorkspace(this.store, input.workspaceId);
    const target = this.resolveCommitAtRef(this.store, input.workspaceId, input.ref);
    const order = this.collectCommitOrder(this.store, input.workspaceId, target);
    const stateCache = new Map<string, KnowledgeState>();
    const auditEvents = this.store.listAuditEvents(input.workspaceId);
    const receipts = this.store.listInputReceipts(input.workspaceId);
    const steps: BlameStep[] = [];

    for (const commit of order) {
      const state = this.loadKnowledgeStateCached(this.store, commit, stateCache);
      const record = state.records.get(input.logicalId);
      if (!record) continue;
      const parentStates = commit.parents.map((parentId) => {
        const parentCommit = this.loadVerifiedCommit(this.store, input.workspaceId, parentId);
        return this.loadKnowledgeStateCached(this.store, parentCommit, stateCache);
      });
      const parentRevisionIds = parentStates.map(
        (parentState) => parentState.records.get(input.logicalId)?.revisionId,
      );
      const changedFromAnyParent = parentRevisionIds.some(
        (revisionId) => revisionId !== record.revisionId,
      );
      // A merge commit is a blame step whenever its resolved revision differs from ANY
      // parent (including a conflict resolution that keeps the target side).
      const isStep =
        commit.parents.length === 0
          ? true
          : commit.parents.length > 1
            ? changedFromAnyParent
            : parentRevisionIds.length === 0 || changedFromAnyParent;
      if (!isStep) continue;
      steps.push({
        commitId: commit.id,
        commitKind: commit.kind,
        author: commit.author,
        createdAt: commit.createdAt,
        revisionId: record.revisionId,
        status: record.status,
        ...(record.statusReason ? { statusReason: record.statusReason } : {}),
        ...(record.reviewedBy ? { reviewedBy: record.reviewedBy } : {}),
        ...(record.approvalBasis ? { approvalBasis: record.approvalBasis } : {}),
        ...(commit.mergeProposalId ? { mergeProposalId: commit.mergeProposalId } : {}),
        auditEventIds: auditEvents.filter((event) => event.commitId === commit.id).map((event) => event.id),
        inputReceiptIds: receipts.filter((receipt) => receipt.workspaceCommitId === commit.id).map((receipt) => receipt.id),
      });
    }
    return steps;
  }

  // ------------------------------------------------------------------
  // Gate C public query / event / revert surface
  // ------------------------------------------------------------------

  getWorkspace(input: { workspaceId: string }): WorkspaceRef {
    return this.requireWorkspace(this.store, input.workspaceId);
  }

  listBranches(input: { workspaceId: string }): BranchRef[] {
    this.requireWorkspace(this.store, input.workspaceId);
    return this.store.listRefs(input.workspaceId);
  }

  getCommit(input: { workspaceId: string; commitId: string }): WorkCommit {
    this.requireWorkspace(this.store, input.workspaceId);
    return this.loadVerifiedCommit(this.store, input.workspaceId, input.commitId);
  }

  listAuditEvents(input: { workspaceId: string } & ListAuditEventsFilter): AuditEvent[] {
    this.requireWorkspace(this.store, input.workspaceId);
    return this.store.listAuditEvents(input.workspaceId).filter((event) => {
      if (input.commitId !== undefined && event.commitId !== input.commitId) return false;
      if (input.branchName !== undefined && event.branchName !== input.branchName) return false;
      if (input.type !== undefined && event.type !== input.type) return false;
      return true;
    });
  }

  subscribe(listener: WorkspaceEventListener): () => void {
    if (typeof listener !== 'function') throw new InvalidStateError('subscribe requires a listener function');
    this.listeners.add(listener);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      this.listeners.delete(listener);
    };
  }

  /**
   * Core-side bridge for an optional KnowledgeExtractor. Extractor output is
   * untrusted: every candidate is schema-checked, forced to `proposed`, and
   * downgraded to advisory unless it carries user_direct provenance.
   */
  extractKnowledgeProposals(input: {
    workspaceId: string;
    commitId: string;
    messages: readonly HydratedMessage[];
    existingRecords?: readonly KnowledgeRecord[];
  }): KnowledgeRevisionInput[] {
    if (!this.knowledgeExtractor) return [];
    this.requireWorkspace(this.store, input.workspaceId);
    const commit = this.loadVerifiedCommit(this.store, input.workspaceId, input.commitId);
    const existing =
      input.existingRecords ?? [...this.loadKnowledgeState(this.store, commit).records.values()];
    const candidates = extractKnowledgeProposals(this.knowledgeExtractor, {
      workspaceId: input.workspaceId,
      commitId: input.commitId,
      messages: input.messages,
      existingRecords: existing,
    });
    return candidates;
  }

  revertCommit(input: RevertCommitInput): RevertCommitResult {
    const createdAt = input.createdAt ?? this.clock.nowIso();
    const reason = input.reason ?? `revert_to:${input.targetCommitId}`;
    const requestDigest = hashCanonicalObject('idempotency_request', 1, {
      op: 'revertCommit',
      workspaceId: input.workspaceId,
      branch: input.branch,
      targetCommitId: input.targetCommitId,
      expectedHead: input.expectedHead,
      author: input.author,
      reason,
    }).hash;

    return this.runWrite((tx) => {
      const replayed = this.checkIdempotency<RevertCommitResult>(
        tx,
        input.workspaceId,
        input.idempotencyKey,
        requestDigest,
      );
      if (replayed) return replayed;

      this.requireWorkspace(tx, input.workspaceId);
      const branch = tx.getRef(input.workspaceId, input.branch);
      if (!branch) throw new NotFoundError('Branch', input.branch);
      if (branch.headCommitId !== input.expectedHead) {
        throw new CasConflictError(input.branch, input.expectedHead, branch.headCommitId);
      }

      const headCommit = this.loadVerifiedCommit(tx, input.workspaceId, input.expectedHead);
      const target = this.loadVerifiedCommit(tx, input.workspaceId, input.targetCommitId);
      const primaryParentId = target.parents[0];
      if (!primaryParentId) {
        throw new InvalidStateError(`Cannot revert root commit ${target.id}: it has no parent`);
      }
      if (!isAncestorOrSelf(target.id, headCommit.id, this.createDagReader(tx))) {
        throw new InvalidStateError(
          `Target commit ${target.id} is not an ancestor of branch "${input.branch}" head ${headCommit.id}`,
        );
      }
      const primaryParent = this.loadVerifiedCommit(tx, input.workspaceId, primaryParentId);

      const headState = this.loadKnowledgeState(tx, headCommit);
      const targetState = this.loadKnowledgeState(tx, target);
      const primaryState = this.loadKnowledgeState(tx, primaryParent);

      const candidateIds = new Set<string>([
        ...targetState.records.keys(),
        ...primaryState.records.keys(),
      ]);
      const changedLogicalIds: string[] = [];
      const intended = new Map(headState.records);
      for (const logicalId of [...candidateIds].sort()) {
        const targetRecord = targetState.records.get(logicalId);
        const primaryRecord = primaryState.records.get(logicalId);
        if ((targetRecord?.revisionId ?? null) === (primaryRecord?.revisionId ?? null)) continue;

        const currentRecord = headState.records.get(logicalId);
        if ((currentRecord?.revisionId ?? null) !== (targetRecord?.revisionId ?? null)) {
          throw new InvalidStateError(
            `Cannot revert "${logicalId}": current head revision ` +
              `${currentRecord?.revisionId ?? '<absent>'} is not the target revision ` +
              `${targetRecord?.revisionId ?? '<absent>'}`,
          );
        }
        changedLogicalIds.push(logicalId);
        // Revert the change introduced by the target commit: restore its primary
        // parent revision, or remove records the target newly introduced.
        if (primaryRecord) intended.set(logicalId, primaryRecord);
        else intended.delete(logicalId);
      }

      if (branch.protected && changedLogicalIds.length > 0) {
        const touchesProtectedKind = changedLogicalIds.some((logicalId) => {
          const records = [
            targetState.records.get(logicalId),
            primaryState.records.get(logicalId),
          ].filter((record): record is KnowledgeRecord => Boolean(record));
          return records.some(
            (record) => record.kind === 'decision' || record.kind === 'constraint',
          );
        });
        if (touchesProtectedKind && input.author.kind !== 'human') {
          throw new AuthorizationError(
            'Reverting decisions or constraints on a protected branch requires a human author',
          );
        }
      }

      const persisted = this.persistKnowledgeState(tx, intended, createdAt);
      for (const record of persisted.records.values()) {
        if (
          (record.status === 'accepted' || record.instructionAuthority === 'governed_rule') &&
          hasUntrustedSource(record)
        ) {
          throw new TrustViolationError(
            record.identity.logicalId,
            'revert would restore an accepted/governed record from an untrusted source',
          );
        }
      }

      const commitBody: WorkCommitBody = {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        kind: 'knowledge_integration',
        parents: [headCommit.id],
        workspaceId: input.workspaceId,
        author: input.author,
        createdAt,
        reason,
        activeSessionId: headCommit.activeSessionId,
        activeConversationHead: headCommit.activeConversationHead,
        archivedSessionHeads: headCommit.archivedSessionHeads,
        knowledgeRoot: persisted.root,
        contextPolicyRoot: headCommit.contextPolicyRoot,
        compressionRoot: headCommit.compressionRoot,
        evidenceRoot: headCommit.evidenceRoot,
        auditEventIds: [],
      };
      const commitObj = makeStoredObject('work_commit', CURRENT_SCHEMA_VERSION, commitBody);
      const commit: WorkCommit = { id: commitObj.hash, ...commitBody };
      tx.putObjectIfAbsent(commitObj);
      tx.insertCommit(commit, commitObj.hash);

      if (
        !tx.casUpdateRef(
          input.workspaceId,
          input.branch,
          input.expectedHead,
          commit.id,
          createdAt,
        )
      ) {
        const latest = tx.getRef(input.workspaceId, input.branch);
        throw new CasConflictError(
          input.branch,
          input.expectedHead,
          latest?.headCommitId ?? '<missing>',
        );
      }

      this.recordAudit(tx, {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        workspaceId: input.workspaceId,
        branchName: input.branch,
        commitId: commit.id,
        executionId: null,
        type: 'commit_reverted',
        actor: input.author,
        details: {
          targetCommitId: target.id,
          primaryParentCommitId: primaryParent.id,
          previousHead: headCommit.id,
          changedLogicalIds,
        },
        createdAt,
      });

      const updatedBranch: BranchRef = {
        ...branch,
        headCommitId: commit.id,
        version: branch.version + 1,
        updatedAt: createdAt,
      };
      const records = this.toSortedRecords(persisted.records);
      const result: RevertCommitResult = {
        commit,
        branch: updatedBranch,
        knowledgeRoot: persisted.root,
        records,
        revertedToCommitId: target.id,
        primaryParentCommitId: primaryParent.id,
        changedLogicalIds,
      };
      this.saveIdempotency(
        tx,
        input.workspaceId,
        input.idempotencyKey,
        requestDigest,
        result,
        createdAt,
      );

      this.queueHeadUpdated(input.workspaceId, input.branch, headCommit.id, commit);
      this.queueKnowledgeCommitted(
        input.workspaceId,
        input.branch,
        commit,
        records.filter((record) => changedLogicalIds.includes(record.identity.logicalId)),
      );
      this.queueDependencyChanged(
        input.workspaceId,
        input.branch,
        commit,
        headState.records,
        persisted.records,
        changedLogicalIds,
      );
      return result;
    }, 'revertCommit');
  }

  private runWrite<T>(fn: (tx: StorageTx) => T, txLabel = 'workspaceCommand'): T {
    const outer = this.writeDepth === 0;
    this.writeDepth += 1;
    try {
      const result = this.store.runInWriteTransaction(fn, txLabel);
      this.writeDepth -= 1;
      if (outer) {
        const events = this.pendingEvents;
        this.pendingEvents = [];
        this.dispatchEvents(events);
      }
      return result;
    } catch (error) {
      this.writeDepth -= 1;
      if (outer) this.pendingEvents = [];
      throw error;
    }
  }

  private dispatchEvents(events: readonly WorkspaceEvent[]): void {
    if (events.length === 0) return;
    for (const queued of events) {
      this.eventSequence += 1;
      const event: WorkspaceEvent = { ...queued, sequence: this.eventSequence };
      if (this.listeners.size === 0) continue;
      for (const listener of [...this.listeners]) {
        try {
          listener(event);
        } catch (error) {
          try {
            this.onSubscriberError?.(error, event);
          } catch {
            // Subscriber error handling must never affect the command result.
          }
        }
      }
    }
  }

  private nextEventBase<T extends WorkspaceEvent['type']>(
    type: T,
    workspaceId: string,
    occurredAt: string,
  ): { id: string; sequence: number; type: T; workspaceId: string; occurredAt: string } {
    return {
      id: this.ids.nextId('evt'),
      sequence: 0,
      type,
      workspaceId,
      occurredAt,
    };
  }

  private queueHeadUpdated(
    workspaceId: string,
    branchName: string,
    previousHeadCommitId: string | null,
    commit: WorkCommit,
  ): void {
    const event: BranchHeadUpdatedEvent = {
      ...this.nextEventBase('branch.head_updated', workspaceId, commit.createdAt),
      branchName,
      previousHeadCommitId,
      headCommitId: commit.id,
      commitId: commit.id,
      commitKind: commit.kind,
      author: commit.author,
    };
    this.pendingEvents.push(event);
  }

  private queueKnowledgeCommitted(
    workspaceId: string,
    branchName: string,
    commit: WorkCommit,
    records: readonly KnowledgeRecord[],
  ): void {
    if (records.length === 0) return;
    const sorted = [...records].sort((a, b) =>
      a.identity.logicalId < b.identity.logicalId
        ? -1
        : a.identity.logicalId > b.identity.logicalId
          ? 1
          : 0,
    );
    const event: KnowledgeRevisionCommittedEvent = {
      ...this.nextEventBase('knowledge.revision_committed', workspaceId, commit.createdAt),
      branchName,
      commitId: commit.id,
      logicalIds: sorted.map((r) => r.identity.logicalId),
      revisions: sorted.map((r) => ({
        logicalId: r.identity.logicalId,
        revisionId: r.revisionId,
        status: r.status,
      })),
      author: commit.author,
    };
    this.pendingEvents.push(event);
  }

  private queueDependencyChanged(
    workspaceId: string,
    branchName: string,
    commit: WorkCommit,
    before: ReadonlyMap<string, KnowledgeRecord>,
    after: ReadonlyMap<string, KnowledgeRecord>,
    logicalIds?: readonly string[],
  ): void {
    const ids = new Set<string>([...before.keys(), ...after.keys()]);
    if (logicalIds) for (const id of logicalIds) ids.add(id);
    const changes: DependencyStatusChange[] = [];
    for (const logicalId of [...ids].sort()) {
      const beforeRecord = before.get(logicalId);
      const afterRecord = after.get(logicalId);
      const prev = beforeRecord?.status ?? null;
      const next = afterRecord?.status ?? null;
      if (prev === next) continue;
      if (prev !== 'needs_review' && next !== 'needs_review') continue;
      const reason = afterRecord?.statusReason;
      changes.push({
        logicalId,
        previousStatus: prev,
        status: next,
        ...(reason ? { reason } : {}),
      });
    }
    if (changes.length === 0) return;
    const event: DependencyInvalidationChangedEvent = {
      ...this.nextEventBase('dependency.invalidation_changed', workspaceId, commit.createdAt),
      branchName,
      commitId: commit.id,
      changes,
    };
    this.pendingEvents.push(event);
  }

  private requireWorkspace(read: StorageReadOps, workspaceId: string): WorkspaceRef {
    const ws = read.getWorkspace(workspaceId);
    if (!ws) throw new NotFoundError('Workspace', workspaceId);
    return ws;
  }

  private resolveContextTarget(
    read: StorageReadOps,
    workspaceId: string,
    ref: string,
  ): { commit: WorkCommit; branchName: string | null } {
    const branch = read.getRef(workspaceId, ref);
    if (branch) {
      return {
        commit: this.loadVerifiedCommit(read, workspaceId, branch.headCommitId),
        branchName: branch.name,
      };
    }
    return { commit: this.loadVerifiedCommit(read, workspaceId, ref), branchName: null };
  }

  private loadKnowledgeStateCached(
    read: StorageReadOps,
    commit: WorkCommit,
    cache: Map<string, KnowledgeState>,
  ): KnowledgeState {
    const hit = cache.get(commit.id);
    if (hit) return hit;
    const state = this.loadKnowledgeState(read, commit);
    cache.set(commit.id, state);
    return state;
  }

  private collectCommitOrder(
    read: StorageReadOps,
    workspaceId: string,
    target: WorkCommit,
  ): readonly WorkCommit[] {
    const ordered: WorkCommit[] = [];
    const visited = new Set<string>();
    const stack: Array<{ commitId: string; expanded: boolean }> = [{ commitId: target.id, expanded: false }];
    while (stack.length > 0) {
      const item = stack.pop()!;
      if (item.expanded) {
        if (!visited.has(item.commitId)) {
          visited.add(item.commitId);
          ordered.push(this.loadVerifiedCommit(read, workspaceId, item.commitId));
        }
        continue;
      }
      if (visited.has(item.commitId)) continue;
      stack.push({ commitId: item.commitId, expanded: true });
      const parents = read.getCommitParents(item.commitId);
      for (let index = parents.length - 1; index >= 0; index -= 1) {
        if (!visited.has(parents[index]!)) {
          stack.push({ commitId: parents[index]!, expanded: false });
        }
      }
    }
    return ordered;
  }

  private countTokens(value: unknown): number {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    return Math.max(0, this.tokenCounter(text));
  }

  private compileContextAt(
    read: StorageReadOps,
    request: ContextCompileRequest,
    target: { commit: WorkCommit; branchName: string | null },
    hostCoverage: HostCoverage,
  ): CompiledContext {
    const startedAt = Date.now();
    const budget = Math.max(0, Math.floor(request.budget.maxInputTokens));
    const state = this.loadKnowledgeState(read, target.commit);
    const effective = computeEffectiveStatuses(state.records);
    const excluded: ContextExclusion[] = [];
    const sourceMap: ContextSourceMapEntry[] = [];
    sourceMap.push({ sourceId: 'host:prefix', section: 'hostPrefix' });
    const workspacePrefix: WorkspacePrefixEntry[] = [];
    const protectedConstraintIds: string[] = [];

    const sortedRecords = Array.from(state.records.values()).sort((left, right) =>
      left.identity.logicalId.localeCompare(right.identity.logicalId),
    );
    for (const record of sortedRecords) {
      const status = effective.get(record.identity.logicalId)?.status ?? record.status;
      if (isUntrustedRule(record)) {
        excluded.push({
          section: 'workspacePrefix',
          reason: 'untrusted_rule_blocked',
          logicalId: record.identity.logicalId,
          revisionId: record.revisionId,
          detail: `governed rule with sourceTrust ${record.sourceTrust} lacks human authorization`,
        });
        continue;
      }
      if (status === 'accepted') {
        const untrusted =
          record.sourceTrust !== 'user_direct' &&
          (!record.reviewedBy || record.reviewedBy.kind !== 'human');
        if (untrusted) {
          excluded.push({
            section: 'workspacePrefix',
            reason: 'untrusted_rule_blocked',
            logicalId: record.identity.logicalId,
            revisionId: record.revisionId,
            detail: `status accepted with sourceTrust ${record.sourceTrust} but no human authorization`,
          });
          continue;
        }
        workspacePrefix.push({
          logicalId: record.identity.logicalId,
          revisionId: record.revisionId,
          kind: record.kind,
          statement: record.statement,
          instructionAuthority: record.instructionAuthority,
          sourceTrust: record.sourceTrust,
          critical: record.critical === true,
        });
        if (record.critical) protectedConstraintIds.push(record.identity.logicalId);
        sourceMap.push({
          sourceId: `knowledge:${record.revisionId}`,
          section: 'workspacePrefix',
          logicalId: record.identity.logicalId,
          revisionId: record.revisionId,
        });
        continue;
      }
      if (status === 'needs_review') {
        excluded.push({
          section: 'workspacePrefix',
          reason: 'needs_review',
          logicalId: record.identity.logicalId,
          revisionId: record.revisionId,
          detail: record.statusReason ?? 'derived dependency invalidation',
        });
      } else if (isTerminalStatus(status)) {
        excluded.push({
          section: 'workspacePrefix',
          reason: 'deprecated_or_superseded',
          logicalId: record.identity.logicalId,
          revisionId: record.revisionId,
        });
      }
    }
    const kindRank: Record<string, number> = { constraint: 0, decision: 1, fact: 2 };
    workspacePrefix.sort((left, right) => {
      const rank = (kindRank[left.kind] ?? 3) - (kindRank[right.kind] ?? 3);
      return rank !== 0 ? rank : left.logicalId.localeCompare(right.logicalId);
    });
    protectedConstraintIds.sort();

    const hostPrefixHash = hashCanonicalObject('context_host_prefix', CURRENT_SCHEMA_VERSION, request.hostPrefix)
      .hash;
    const workspacePrefixHash = hashCanonicalObject(
      'context_workspace_prefix',
      CURRENT_SCHEMA_VERSION,
      workspacePrefix,
    ).hash;

    const hostTokens = this.countTokens(request.hostPrefix);
    const workspaceTokens = workspacePrefix.reduce(
      (sum, entry) => sum + this.countTokens(entry),
      0,
    );
    const requiredTokens = hostTokens + workspaceTokens;
    if (requiredTokens > budget) {
      throw new ContextBudgetExceededError(requiredTokens, budget, protectedConstraintIds);
    }
    let remaining = budget - requiredTokens;

    const dynamic: {
      task: string | null;
      summaries: DynamicSummaryEntry[];
      knowledge: DynamicKnowledgeEntry[];
      evidence: DynamicEvidenceEntry[];
      messages: DynamicMessageEntry[];
    } = {
      task: null,
      summaries: [],
      knowledge: [],
      evidence: [],
      messages: [],
    };

    const taskTokens = this.countTokens(request.task);
    if (taskTokens <= remaining) {
      dynamic.task = request.task;
      remaining -= taskTokens;
      sourceMap.push({ sourceId: 'task', section: 'dynamicContext', note: 'current task' });
    } else {
      excluded.push({
        section: 'dynamicContext',
        reason: 'over_budget',
        detail: `task requires ${taskTokens} tokens`,
      });
    }

    const compression = this.loadCompressionManifest(read, target.commit);
    const messages = this.reconstructMessages(read, request.workspaceId, target.commit.activeConversationHead);
    const coveredMessageIds = new Set<string>();
    for (const entry of compression.entries) {
      const startIndex = messages.findIndex((message) => message.event.id === entry.sourceStartEventId);
      const endIndex = messages.findIndex((message) => message.event.id === entry.sourceEndEventId);
      if (startIndex >= 0 && endIndex >= startIndex) {
        for (let index = startIndex; index <= endIndex; index += 1) {
          coveredMessageIds.add(messages[index]!.event.id);
        }
      }
      const summaryTokens = this.countTokens(entry.summary);
      if (summaryTokens <= remaining) {
        dynamic.summaries.push({
          proposalId: entry.proposalId,
          summary: entry.summary,
          sourceStartEventId: entry.sourceStartEventId,
          sourceEndEventId: entry.sourceEndEventId,
        });
        remaining -= summaryTokens;
        sourceMap.push({
          sourceId: `compression:${entry.proposalId}`,
          section: 'dynamicContext',
          proposalId: entry.proposalId,
        });
      } else {
        excluded.push({
          section: 'dynamicContext',
          reason: 'over_budget',
          proposalId: entry.proposalId,
          detail: `summary requires ${summaryTokens} tokens`,
        });
      }
    }

    const candidates: ContextSelectionCandidate[] = sortedRecords
      .map((record) => ({
        record,
        status: effective.get(record.identity.logicalId)?.status ?? record.status,
      }))
      .filter(({ status }) => status === 'proposed' || status === 'disputed' || status === 'needs_review')
      .map(({ record, status }) => ({
        logicalId: record.identity.logicalId,
        revisionId: record.revisionId,
        kind: record.kind,
        status,
        statement: record.statement,
        sourceTrust: record.sourceTrust,
        instructionAuthority: record.instructionAuthority,
        critical: record.critical === true,
      }));
    const candidateById = new Map(candidates.map((candidate) => [candidate.revisionId, candidate]));
    const recordByRevision = new Map(sortedRecords.map((record) => [record.revisionId, record]));
    const allStatusesByRevision = new Map<string, { logicalId: string; status: KnowledgeStatus }>();
    for (const record of sortedRecords) {
      allStatusesByRevision.set(record.revisionId, {
        logicalId: record.identity.logicalId,
        status: effective.get(record.identity.logicalId)?.status ?? record.status,
      });
    }
    const injectedWorkspaceRevisions = new Set(workspacePrefix.map((entry) => entry.revisionId));
    let selectedRevisionIds: string[] = [];
    if (this.contextSelectionPolicy) {
      selectedRevisionIds = Array.from(
        this.contextSelectionPolicy.select({
          workspaceId: request.workspaceId,
          commitId: target.commit.id,
          task: request.task,
          candidates,
          limit: Math.max(0, Math.floor(request.limit ?? this.defaultContextMessageLimit)),
        }),
      );
    } else {
      selectedRevisionIds = candidates
        .filter((candidate) => {
          if (candidate.status !== 'proposed') return false;
          const record = recordByRevision.get(candidate.revisionId);
          if (!record) return false;
          if (candidate.sourceTrust !== 'user_direct' && !hasHumanAuthorization(record)) {
            return false;
          }
          if (candidate.instructionAuthority === 'governed_rule' && candidate.sourceTrust !== 'user_direct') {
            return false;
          }
          return true;
        })
        .map((candidate) => candidate.revisionId);
    }
    selectedRevisionIds = Array.from(new Set(selectedRevisionIds));
    for (const revisionId of selectedRevisionIds) {
      if (injectedWorkspaceRevisions.has(revisionId)) continue;
      const candidate = candidateById.get(revisionId);
      if (!candidate) {
        const known = allStatusesByRevision.get(revisionId);
        if (known) {
          excluded.push({
            section: 'dynamicContext',
            reason: known.status === 'needs_review'
              ? 'needs_review'
              : isTerminalStatus(known.status)
                ? 'deprecated_or_superseded'
                : 'policy_visibility_blocked',
            logicalId: known.logicalId,
            revisionId,
            detail: `selection policy returned a revision with status ${known.status}`,
          });
        } else {
          excluded.push({
            section: 'dynamicContext',
            reason: 'policy_visibility_blocked',
            revisionId,
            detail: 'selection policy returned a revision not visible at the target commit',
          });
        }
        continue;
      }
      if (candidate.status === 'needs_review') {
        excluded.push({
          section: 'dynamicContext',
          reason: 'needs_review',
          logicalId: candidate.logicalId,
          revisionId,
        });
        continue;
      }
      if (isTerminalStatus(candidate.status)) {
        excluded.push({
          section: 'dynamicContext',
          reason: 'deprecated_or_superseded',
          logicalId: candidate.logicalId,
          revisionId,
        });
        continue;
      }
      if (candidate.status !== 'proposed' && candidate.status !== 'disputed') continue;
      const record = recordByRevision.get(candidate.revisionId);
      if (record && isUntrustedRule(record)) {
        excluded.push({
          section: 'dynamicContext',
          reason: 'untrusted_rule_blocked',
          logicalId: candidate.logicalId,
          revisionId: candidate.revisionId,
          detail: `sourceTrust ${candidate.sourceTrust} cannot supply ${candidate.instructionAuthority} without human authorization`,
        });
        continue;
      }
      const entry: DynamicKnowledgeEntry = {
        logicalId: candidate.logicalId,
        revisionId: candidate.revisionId,
        kind: candidate.kind,
        status: candidate.status,
        statement: candidate.statement,
        sourceTrust: candidate.sourceTrust,
        instructionAuthority: candidate.instructionAuthority,
        critical: candidate.critical,
      };
      const tokens = this.countTokens(entry);
      if (tokens <= remaining) {
        dynamic.knowledge.push(entry);
        remaining -= tokens;
        sourceMap.push({
          sourceId: `knowledge:${candidate.revisionId}`,
          section: 'dynamicContext',
          logicalId: candidate.logicalId,
          revisionId: candidate.revisionId,
        });
      } else {
        excluded.push({
          section: 'dynamicContext',
          reason: 'over_budget',
          logicalId: candidate.logicalId,
          revisionId: candidate.revisionId,
          detail: `dynamic knowledge requires ${tokens} tokens`,
        });
      }
    }
    // Critical constraints may never be silently dropped by a host policy.
    for (const candidate of candidates) {
      if (!candidate.critical) continue;
      if (candidate.status === 'needs_review') continue;
      if (dynamic.knowledge.some((entry) => entry.revisionId === candidate.revisionId)) continue;
      const record = recordByRevision.get(candidate.revisionId);
      if (record && hasUntrustedSource(record)) {
        excluded.push({
          section: 'dynamicContext',
          reason: 'untrusted_rule_blocked',
          logicalId: candidate.logicalId,
          revisionId: candidate.revisionId,
          detail: 'critical rule cannot bypass the human authorization trust boundary',
        });
        continue;
      }
      const entry: DynamicKnowledgeEntry = {
        logicalId: candidate.logicalId,
        revisionId: candidate.revisionId,
        kind: candidate.kind,
        status: candidate.status,
        statement: candidate.statement,
        sourceTrust: candidate.sourceTrust,
        instructionAuthority: candidate.instructionAuthority,
        critical: true,
      };
      const tokens = this.countTokens(entry);
      if (tokens <= remaining) {
        dynamic.knowledge.push(entry);
        remaining -= tokens;
        sourceMap.push({
          sourceId: `knowledge:${candidate.revisionId}`,
          section: 'dynamicContext',
          logicalId: candidate.logicalId,
          revisionId: candidate.revisionId,
          note: 'critical retained despite selection policy',
        });
      } else {
        excluded.push({
          section: 'dynamicContext',
          reason: 'over_budget',
          logicalId: candidate.logicalId,
          revisionId: candidate.revisionId,
          detail: `critical dynamic knowledge requires ${tokens} tokens`,
        });
      }
    }

    if (request.query) {
      const visibleRevisionIds = sortedRecords.map((record) => record.revisionId);
      const matchQuery = buildFtsMatchQuery(request.query);
      if (matchQuery) {
        const hits = read.searchKnowledgeRevisions({
          matchQuery,
          visibleRevisionIds,
          limit: Math.max(1, Math.floor(request.limit ?? 10)),
          kinds: request.kinds,
          statuses: request.statuses,
        });
        for (const hit of hits) {
          const record = recordByRevision.get(hit.revisionId);
          if (!record) continue;
          if (injectedWorkspaceRevisions.has(record.revisionId)) continue;
          const status = effective.get(record.identity.logicalId)?.status ?? record.status;
          if (status === 'needs_review') {
            excluded.push({
              section: 'dynamicContext',
              reason: 'needs_review',
              logicalId: record.identity.logicalId,
              revisionId: record.revisionId,
            });
            continue;
          }
          if (isTerminalStatus(status)) continue;
          if (hasUntrustedSource(record)) {
            excluded.push({
              section: 'dynamicContext',
              reason: 'untrusted_rule_blocked',
              logicalId: record.identity.logicalId,
              revisionId: record.revisionId,
              detail: 'search evidence cannot bypass the human authorization trust boundary',
            });
            continue;
          }
          if (dynamic.evidence.some((entry) => entry.revisionId === record.revisionId)) continue;
          if (dynamic.knowledge.some((entry) => entry.revisionId === record.revisionId)) continue;
          const entry: DynamicEvidenceEntry = {
            logicalId: record.identity.logicalId,
            revisionId: record.revisionId,
            kind: record.kind,
            status,
            statement: record.statement,
            sourceTrust: record.sourceTrust,
            instructionAuthority: record.instructionAuthority,
            critical: record.critical === true,
            score: hit.score,
          };
          const tokens = this.countTokens(entry);
          if (tokens <= remaining) {
            dynamic.evidence.push(entry);
            remaining -= tokens;
            sourceMap.push({
              sourceId: `search:${record.revisionId}`,
              section: 'dynamicContext',
              logicalId: record.identity.logicalId,
              revisionId: record.revisionId,
            });
          } else {
            excluded.push({
              section: 'dynamicContext',
              reason: 'over_budget',
              logicalId: record.identity.logicalId,
              revisionId: record.revisionId,
              detail: `evidence requires ${tokens} tokens`,
            });
          }
        }
      }
    }

    const messageLimit = Math.max(0, Math.floor(request.limit ?? this.defaultContextMessageLimit));
    const uncovered = messages.filter((message) => !coveredMessageIds.has(message.event.id));
    const tail = messageLimit > 0 ? uncovered.slice(-messageLimit) : [];
    // Newest first: older messages are dropped before newer ones under budget pressure.
    for (let index = tail.length - 1; index >= 0; index -= 1) {
      const message = tail[index]!;
      const entry: DynamicMessageEntry = {
        messageId: message.event.id,
        role: message.content.role,
        text: message.content.text,
      };
      const tokens = this.countTokens(entry);
      if (tokens <= remaining) {
        dynamic.messages.unshift(entry);
        remaining -= tokens;
        sourceMap.push({
          sourceId: `message:${message.event.id}`,
          section: 'dynamicContext',
          messageId: message.event.id,
        });
      } else {
        excluded.push({
          section: 'dynamicContext',
          reason: 'over_budget',
          messageId: message.event.id,
          detail: `message requires ${tokens} tokens`,
        });
      }
    }

    const dynamicContext: DynamicContext = dynamic;
    const injectedRevisionIds = new Set<string>([
      ...workspacePrefix.map((entry) => entry.revisionId),
      ...dynamic.knowledge.map((entry) => entry.revisionId),
      ...dynamic.evidence.map((entry) => entry.revisionId),
    ]);
    for (const candidate of candidates) {
      if (candidate.status !== 'proposed' && candidate.status !== 'disputed') continue;
      if (injectedRevisionIds.has(candidate.revisionId)) continue;
      if (excluded.some((entry) => entry.revisionId === candidate.revisionId)) continue;
      excluded.push({
        section: 'dynamicContext',
        reason: 'unaccepted_status',
        logicalId: candidate.logicalId,
        revisionId: candidate.revisionId,
        detail: `status ${candidate.status} was not selected for injection`,
      });
    }
    const dynamicContextHash = hashCanonicalObject(
      'context_dynamic',
      CURRENT_SCHEMA_VERSION,
      dynamicContext,
    ).hash;
    const prefixHashes: ContextPrefixHashes = {
      hostPrefixHash,
      workspacePrefixHash,
      dynamicContextHash,
    };
    const inputTokens = budget - remaining;
    const context: CompiledContext = {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      workspaceId: request.workspaceId,
      branchName: target.branchName,
      workspaceCommitId: target.commit.id,
      task: dynamic.task,
      hostPrefix: request.hostPrefix,
      workspacePrefix,
      dynamicContext,
      prefixHashes,
      excluded,
      sourceMap,
      usage: {
        inputTokens,
        budgetTokens: budget,
        cachedInputTokens: 0,
        compileLatencyMs: Math.max(0, Date.now() - startedAt),
      },
    };
    void hostCoverage;
    return context;
  }

  private loadVerifiedCommit(read: StorageReadOps, workspaceId: string, commitId: string): WorkCommit {
    const rec = read.getCommitRecord(commitId);
    if (!rec || rec.workspaceId !== workspaceId) {
      throw new NotFoundError('WorkCommit', commitId);
    }
    const obj = read.getObject(rec.bodyHash);
    if (!obj) {
      throw new InvariantViolationError(`Missing object ${rec.bodyHash} for WorkCommit ${commitId}`);
    }
    const body = this.registry.decode<WorkCommitBody>(obj, true);
    if (rec.id !== obj.hash) {
      throw new InvariantViolationError(`WorkCommit id ${rec.id} does not match object hash ${obj.hash}`);
    }
    return { id: rec.id, ...body };
  }

  private reconstructMessages(
    read: StorageReadOps,
    workspaceId: string,
    headMessageId?: string,
  ): HydratedMessage[] {
    if (!headMessageId) return [];
    const seen = new Set<string>();
    const chain: HydratedMessage[] = [];
    let currentId: string | null = headMessageId;

    while (currentId !== null) {
      if (seen.has(currentId)) {
        throw new InvariantViolationError(`Cycle detected in message chain at ${currentId}`);
      }
      seen.add(currentId);
      const evt = read.getMessageEvent(currentId);
      if (!evt || evt.workspaceId !== workspaceId) {
        throw new InvariantViolationError(`Broken message chain: missing MessageEvent ${currentId}`);
      }
      const eventObj = read.getObject(evt.id);
      if (!eventObj) {
        throw new InvariantViolationError(`Missing immutable object for MessageEvent ${evt.id}`);
      }
      this.registry.decode<MessageEventBody>(eventObj, true);

      const contentObj = read.getObject(evt.contentHash);
      if (!contentObj) {
        throw new InvariantViolationError(`Missing content object ${evt.contentHash} for MessageEvent ${evt.id}`);
      }
      const content = this.registry.decode<MessageContent>(contentObj, true);
      chain.push({ event: evt, content });
      currentId = evt.parentMessageId;
    }

    chain.reverse();
    return chain;
  }

  private checkIdempotency<T>(
    tx: StorageReadOps,
    workspaceId: string,
    key: string,
    requestDigest: string,
  ): T | null {
    const existing = tx.getIdempotency(workspaceId, key);
    if (!existing) return null;
    if (existing.requestDigest !== requestDigest) {
      throw new IdempotencyMismatchError(key);
    }
    return JSON.parse(existing.resultJson) as T;
  }

  private saveIdempotency(
    tx: StorageTx,
    workspaceId: string,
    key: string,
    requestDigest: string,
    result: unknown,
    createdAt: string,
  ): void {
    tx.insertIdempotency({
      workspaceId,
      key,
      requestDigest,
      resultJson: JSON.stringify(result),
      createdAt,
    });
  }

  private recordAudit(tx: StorageTx, body: AuditEventBody): AuditEvent {
    const obj = makeStoredObject('audit_event', CURRENT_SCHEMA_VERSION, body);
    const event: AuditEvent = { id: obj.hash, ...body };
    tx.putObjectIfAbsent(obj);
    tx.insertAuditEvent(event, obj.hash);
    return event;
  }

  // -----------------------------------------------------------------------
  // Gate B1 — internal knowledge helpers
  // -----------------------------------------------------------------------

  private verifyCommitRoots(
    read: StorageReadOps,
    workspaceId: string,
    commit: WorkCommit,
    issues: IntegrityIssue[],
  ): void {
    try {
      const knowledgeObj = read.getObject(commit.knowledgeRoot);
      if (!knowledgeObj) {
        issues.push({
          scope: 'knowledge',
          targetId: commit.id,
          message: `knowledgeRoot object ${commit.knowledgeRoot} is missing`,
        });
      } else if (knowledgeObj.kind === 'knowledge_manifest') {
        const manifest = this.registry.decode<KnowledgeManifestBody>(knowledgeObj, true);
        for (const entry of manifest.entries) {
          const recordObj = read.getObject(entry.revisionId);
          if (!recordObj || recordObj.kind !== 'knowledge_record') {
            issues.push({
              scope: 'knowledge',
              targetId: commit.id,
              message: `knowledge revision ${entry.revisionId} for "${entry.logicalId}" is missing`,
            });
            continue;
          }
          try {
            const body = this.registry.decode<KnowledgeRecordBody>(recordObj, true);
            if (body.identity.logicalId !== entry.logicalId) {
              issues.push({
                scope: 'knowledge',
                targetId: commit.id,
                message: `knowledge revision ${entry.revisionId} identity "${body.identity.logicalId}" mismatches "${entry.logicalId}"`,
              });
            }
          } catch (err) {
            issues.push({
              scope: 'knowledge',
              targetId: commit.id,
              message: err instanceof Error ? err.message : String(err),
            });
          }
        }
      } else if (knowledgeObj.kind !== 'empty_root') {
        issues.push({
          scope: 'knowledge',
          targetId: commit.id,
          message: `knowledgeRoot ${commit.knowledgeRoot} has unexpected kind "${knowledgeObj.kind}"`,
        });
      }
    } catch (err) {
      issues.push({
        scope: 'knowledge',
        targetId: commit.id,
        message: err instanceof Error ? err.message : String(err),
      });
    }

    try {
      const compressionObj = read.getObject(commit.compressionRoot);
      if (!compressionObj) {
        issues.push({
          scope: 'compression',
          targetId: commit.id,
          message: `compressionRoot object ${commit.compressionRoot} is missing`,
        });
      } else if (compressionObj.kind === 'compression_manifest') {
        const manifest = this.registry.decode<CompressionManifestBody>(compressionObj, true);
        for (const entry of manifest.entries) {
          if (!entry.proposalId || !entry.sourceStartEventId || !entry.sourceEndEventId) {
            issues.push({
              scope: 'compression',
              targetId: commit.id,
              message: 'compression manifest entry is missing required anchor fields',
            });
          }
        }
      } else if (compressionObj.kind !== 'empty_root') {
        issues.push({
          scope: 'compression',
          targetId: commit.id,
          message: `compressionRoot ${commit.compressionRoot} has unexpected kind "${compressionObj.kind}"`,
        });
      }
    } catch (err) {
      issues.push({
        scope: 'compression',
        targetId: commit.id,
        message: err instanceof Error ? err.message : String(err),
      });
    }
    void workspaceId;
  }

  private resolveCommitAtRef(read: StorageReadOps, workspaceId: string, ref: string): WorkCommit {    const branch = read.getRef(workspaceId, ref);
    const targetCommitId = branch ? branch.headCommitId : ref;
    return this.loadVerifiedCommit(read, workspaceId, targetCommitId);
  }

  private loadKnowledgeState(read: StorageReadOps, commit: WorkCommit): KnowledgeState {
    const rootObj = read.getObject(commit.knowledgeRoot);
    if (!rootObj) {
      throw new InvariantViolationError(
        `Missing knowledgeRoot object ${commit.knowledgeRoot} for commit ${commit.id}`,
      );
    }
    if (rootObj.kind === 'empty_root') {
      return { root: commit.knowledgeRoot, records: new Map() };
    }
    if (rootObj.kind !== 'knowledge_manifest') {
      throw new InvariantViolationError(
        `knowledgeRoot ${commit.knowledgeRoot} has unexpected kind "${rootObj.kind}"`,
      );
    }
    const manifest = this.registry.decode<KnowledgeManifestBody>(rootObj, true);
    const records = new Map<string, KnowledgeRecord>();
    let previousLogicalId = '';
    for (const entry of manifest.entries) {
      if (entry.logicalId <= previousLogicalId) {
        throw new InvariantViolationError(
          `Knowledge manifest entries are not deterministically ordered at "${entry.logicalId}"`,
        );
      }
      previousLogicalId = entry.logicalId;
      const recordObj = read.getObject(entry.revisionId);
      if (!recordObj || recordObj.kind !== 'knowledge_record') {
        throw new InvariantViolationError(
          `Missing knowledge_record object ${entry.revisionId} for logicalId ${entry.logicalId}`,
        );
      }
      const body = this.registry.decode<KnowledgeRecordBody>(recordObj, true);
      if (body.identity.logicalId !== entry.logicalId) {
        throw new InvariantViolationError(
          `Knowledge record ${entry.revisionId} identity "${body.identity.logicalId}" mismatches manifest entry "${entry.logicalId}"`,
        );
      }
      records.set(entry.logicalId, { revisionId: entry.revisionId, ...body });
    }
    return { root: commit.knowledgeRoot, records };
  }

  private persistKnowledgeState(
    tx: StorageTx,
    records: ReadonlyMap<string, KnowledgeRecord>,
    now: string,
  ): KnowledgeState {
    const working = new Map(records);
    const effective = computeEffectiveStatuses(records);
    for (const [logicalId, record] of records) {
      const derived = effective.get(logicalId);
      if (!derived || derived.status === record.status) continue;
      const body: KnowledgeRecordBody = {
        ...this.withoutRevision(record),
        status: derived.status,
        statusReason: derived.reason ?? `derived status ${derived.status}`,
        recordedAt: now,
      };
      const obj = makeStoredObject('knowledge_record', CURRENT_SCHEMA_VERSION, body);
      tx.putObjectIfAbsent(obj);
      working.set(logicalId, { revisionId: obj.hash, ...body });
    }

    const entries: KnowledgeManifestEntry[] = Array.from(working.keys())
      .sort()
      .map((logicalId) => ({
        logicalId,
        revisionId: working.get(logicalId)!.revisionId,
      }));
    const manifestBody: KnowledgeManifestBody = { schemaVersion: 2, entries };
    const manifestObj = makeStoredObject('knowledge_manifest', CURRENT_SCHEMA_VERSION, manifestBody);
    tx.putObjectIfAbsent(manifestObj);

    for (const entry of entries) {
      if (!working.get(entry.logicalId)?.revisionId) {
        throw new InvariantViolationError(`Knowledge manifest entry ${entry.logicalId} lost its revision`);
      }
    }
    return { root: manifestObj.hash, records: working };
  }

  private applyKnowledgeRevisions(
    tx: StorageTx,
    base: KnowledgeState,
    revisions: readonly KnowledgeRevisionInput[],
    ctx: {
      readonly now: string;
      readonly author: PrincipalRef;
      readonly forceStatus: KnowledgeStatus | null;
      readonly modeLabel: string;
    },
  ): KnowledgeState & { readonly touchedLogicalIds: readonly string[] } {
    const working = new Map(base.records);
    const touchedLogicalIds: string[] = [];
    const seen = new Set<string>();
    for (const revision of revisions) {
      assertKnowledgeIdentity(revision.identity);
      if (seen.has(revision.identity.logicalId)) {
        throw new InvalidStateError(
          `Duplicate knowledge revision for logicalId "${revision.identity.logicalId}" in one command`,
        );
      }
      seen.add(revision.identity.logicalId);
      const existing = working.get(revision.identity.logicalId);
      const built = this.buildKnowledgeRecord(revision, existing, ctx);
      tx.putObjectIfAbsent(built.object);
      working.set(revision.identity.logicalId, built.record);
      touchedLogicalIds.push(revision.identity.logicalId);
    }
    const state = this.persistKnowledgeState(tx, working, ctx.now);
    return { ...state, touchedLogicalIds };
  }

  private buildKnowledgeRecord(
    input: KnowledgeRevisionInput,
    existing: KnowledgeRecord | undefined,
    ctx: {
      readonly now: string;
      readonly author: PrincipalRef;
      readonly forceStatus: KnowledgeStatus | null;
    },
  ): { readonly record: KnowledgeRecord; readonly object: StoredObject } {
    if (input.validFrom && input.validUntil && input.validUntil <= input.validFrom) {
      throw new InvariantViolationError(
        `Knowledge "${input.identity.logicalId}" has validUntil <= validFrom (${input.validFrom} .. ${input.validUntil})`,
      );
    }
    const status = ctx.forceStatus ?? input.status;
    if (existing && existing.sourceTrust !== 'user_direct') {
      const nextDependsOn = input.dependsOn ?? existing.dependsOn ?? [];
      const materialChange =
        input.statement !== existing.statement ||
        input.instructionAuthority !== existing.instructionAuthority ||
        status !== existing.status ||
        JSON.stringify(nextDependsOn) !== JSON.stringify(existing.dependsOn ?? []);
      if (materialChange && !input.authorization) {
        throw new TrustViolationError(
          input.identity.logicalId,
          `modifying ${existing.sourceTrust} record "${input.identity.logicalId}" requires fresh explicit human authorization`,
        );
      }
      if (materialChange && input.authorization && input.authorization.approvedBy.kind !== 'human') {
        throw new AuthorizationError(
          `modifying ${existing.sourceTrust} record "${input.identity.logicalId}" requires a human approver`,
        );
      }
      if (materialChange && input.authorization && !input.authorization.basis.trim()) {
        throw new AuthorizationError(
          `modifying ${existing.sourceTrust} record "${input.identity.logicalId}" requires a non-empty authorization basis`,
        );
      }
    }
    const promotion = assertTrustBoundary(
      {
        identity: input.identity,
        status,
        sourceTrust: input.sourceTrust,
        instructionAuthority: input.instructionAuthority,
      },
      { author: ctx.author, authorization: input.authorization },
    );

    const body: KnowledgeRecordBody = {
      schemaVersion: 2,
      identity: input.identity,
      kind: input.kind,
      status,
      ...((input.critical ?? existing?.critical)
        ? { critical: input.critical ?? existing?.critical }
        : {}),
      statement: input.statement,
      ...((input.tags ?? existing?.tags) ? { tags: input.tags ?? existing?.tags } : {}),
      branchScope: input.branchScope ?? existing?.branchScope ?? 'workspace',
      sourceTrust: input.sourceTrust,
      instructionAuthority: input.instructionAuthority,
      sourceRefs: input.sourceRefs ?? existing?.sourceRefs ?? [],
      ...((input.sourceFreshness ?? existing?.sourceFreshness)
        ? { sourceFreshness: input.sourceFreshness ?? existing?.sourceFreshness }
        : {}),
      recordedAt: ctx.now,
      ...((input.validFrom ?? existing?.validFrom)
        ? { validFrom: input.validFrom ?? existing?.validFrom }
        : {}),
      ...((input.validUntil ?? existing?.validUntil)
        ? { validUntil: input.validUntil ?? existing?.validUntil }
        : {}),
      dependsOn: input.dependsOn ?? existing?.dependsOn ?? [],
      ...((input.applicability ?? existing?.applicability)
        ? { applicability: input.applicability ?? existing?.applicability }
        : {}),
      ...((input.supersedes ?? existing?.revisionId)
        ? { supersedes: input.supersedes ?? existing?.revisionId }
        : {}),
      proposedBy: existing?.proposedBy ?? ctx.author,
      ...(promotion.reviewedBy ? { reviewedBy: promotion.reviewedBy } : {}),
      ...(promotion.approvalBasis ? { approvalBasis: promotion.approvalBasis } : {}),
      ...(existing?.lastReverification ? { lastReverification: existing.lastReverification } : {}),
    };

    const obj = makeStoredObject('knowledge_record', CURRENT_SCHEMA_VERSION, body);
    const record: KnowledgeRecord = { revisionId: obj.hash, ...body };
    return { record, object: obj };
  }

  private withoutRevision(record: KnowledgeRecord): KnowledgeRecordBody {
    const { revisionId: _revisionId, ...body } = record;
    return body;
  }

  private toSortedRecords(records: ReadonlyMap<string, KnowledgeRecord>): KnowledgeRecord[] {
    return Array.from(records.values()).sort((a, b) =>
      a.identity.logicalId.localeCompare(b.identity.logicalId),
    );
  }

  // -----------------------------------------------------------------------
  // Gate B1 — merge internals
  // -----------------------------------------------------------------------

  private createDagReader(read: StorageReadOps): DagReader {
    return {
      getCommitParents: (commitId) => read.getCommitParents(commitId),
      getCommitCreatedAt: (commitId) => read.getCommitRecord(commitId)?.createdAt,
    };
  }

  private mergeTouchesGovernedKinds(
    read: StorageReadOps,
    proposal: MergeProposalRecord,
  ): boolean {
    const baseCommit = this.loadVerifiedCommit(read, proposal.workspaceId, proposal.baseCommitId);
    const sourceCommit = this.loadVerifiedCommit(read, proposal.workspaceId, proposal.sourceHead);
    const targetCommit = this.loadVerifiedCommit(read, proposal.workspaceId, proposal.targetHead);
    const base = this.loadKnowledgeState(read, baseCommit).records;
    const source = this.loadKnowledgeState(read, sourceCommit).records;
    const target = this.loadKnowledgeState(read, targetCommit).records;
    const governed = (record: KnowledgeRecord | undefined) =>
      record?.kind === 'decision' || record?.kind === 'constraint';
    for (const [logicalId, baseRecord] of base) {
      const sourceRecord = source.get(logicalId);
      const targetRecord = target.get(logicalId);
      const changed =
        sourceRecord?.revisionId !== baseRecord.revisionId ||
        targetRecord?.revisionId !== baseRecord.revisionId;
      if (changed && (governed(baseRecord) || governed(sourceRecord) || governed(targetRecord))) {
        return true;
      }
    }
    for (const [logicalId, record] of source) {
      if (!base.has(logicalId) && governed(record)) return true;
    }
    for (const [logicalId, record] of target) {
      if (!base.has(logicalId) && governed(record)) return true;
    }
    return false;
  }

  private analyzeMerge(args: {
    readonly workspaceId: string;
    readonly baseCommitId: string;
    readonly sourceHead: string;
    readonly targetHead: string;
    readonly base: ReadonlyMap<string, KnowledgeRecord>;
    readonly source: ReadonlyMap<string, KnowledgeRecord>;
    readonly target: ReadonlyMap<string, KnowledgeRecord>;
    readonly targetProtected: boolean;
  }): MergeAnalysis {
    const { base, source, target } = args;
    const allIds = Array.from(
      new Set([...base.keys(), ...source.keys(), ...target.keys()]),
    ).sort();
    const sourceChanged = new Set<string>();
    const targetChanged = new Set<string>();
    for (const logicalId of allIds) {
      if (source.get(logicalId)?.revisionId !== base.get(logicalId)?.revisionId) {
        sourceChanged.add(logicalId);
      }
      if (target.get(logicalId)?.revisionId !== base.get(logicalId)?.revisionId) {
        targetChanged.add(logicalId);
      }
    }

    const conflicts: KnowledgeConflictDraft[] = [];

    // Step 1a — same logicalId changed divergently on both sides.
    for (const logicalId of allIds) {
      const baseRecord = base.get(logicalId);
      const sourceRecord = source.get(logicalId);
      const targetRecord = target.get(logicalId);
      const sourceMoved = sourceChanged.has(logicalId);
      const targetMoved = targetChanged.has(logicalId);
      if (!sourceMoved || !targetMoved) continue;
      if (sourceRecord?.revisionId === targetRecord?.revisionId) continue;
      if (sourceRecord && targetRecord && recordsEquivalent(sourceRecord, targetRecord)) continue;
      conflicts.push({
        type: 'identity_conflict',
        severity: 'blocking',
        logicalId,
        message: `Logical identity "${logicalId}" was modified to different revisions on both branches`,
      });
    }

    // Step 1b — different logicalIds sharing slotKey + scopeKey with mutually exclusive content.
    // A side's changed record must be compared against every active record on the other side,
    // including records that already existed on the target before the fork.
    const slotPairs = new Set<string>();
    const pushSlotConflict = (sourceId: string, targetId: string, slotKey: string, scopeKey: string) => {
      const pairKey = [sourceId, targetId].sort().join('\u0000');
      if (slotPairs.has(pairKey)) return;
      slotPairs.add(pairKey);
      conflicts.push({
        type: 'slot_conflict',
        severity: 'blocking',
        logicalId: sourceId,
        otherLogicalId: targetId,
        message: `Slot "${slotKey}" in scope "${scopeKey}" received mutually exclusive values from both branches`,
      });
    };
    const slotConflictBetween = (leftId: string, leftRecord: KnowledgeRecord, rightId: string, rightRecord: KnowledgeRecord) => {
      if (leftId === rightId) return false;
      if (isTerminalStatus(leftRecord.status) || isTerminalStatus(rightRecord.status)) return false;
      const leftSlot = leftRecord.identity.slotKey;
      const rightSlot = rightRecord.identity.slotKey;
      if (!leftSlot || !rightSlot) return false;
      if (leftSlot !== rightSlot) return false;
      if (leftRecord.identity.scopeKey !== rightRecord.identity.scopeKey) return false;
      if (leftRecord.statement.trim() === rightRecord.statement.trim()) return false;
      if (timeWindowsDisjoint(leftRecord, rightRecord)) return false;
      if (supersedesRelated(leftRecord, rightRecord)) return false;
      pushSlotConflict(leftId, rightId, leftSlot, leftRecord.identity.scopeKey);
      return true;
    };

    for (const sourceId of sourceChanged) {
      const sourceRecord = source.get(sourceId);
      if (!sourceRecord || !sourceRecord.identity.slotKey) continue;
      for (const [targetId, targetRecord] of target) {
        if (!targetRecord.identity.slotKey) continue;
        if (sourceChanged.has(targetId) && !targetChanged.has(targetId)) {
          const sourceVersion = source.get(targetId);
          if (sourceVersion && isTerminalStatus(sourceVersion.status)) continue;
        }
        slotConflictBetween(sourceId, sourceRecord, targetId, targetRecord);
      }
    }
    for (const targetId of targetChanged) {
      const targetRecord = target.get(targetId);
      if (!targetRecord || !targetRecord.identity.slotKey) continue;
      for (const [sourceId, sourceRecord] of source) {
        if (!sourceRecord.identity.slotKey) continue;
        if (targetChanged.has(sourceId) && !sourceChanged.has(sourceId)) {
          const targetVersion = target.get(sourceId);
          if (targetVersion && isTerminalStatus(targetVersion.status)) continue;
        }
        slotConflictBetween(sourceId, sourceRecord, targetId, targetRecord);
      }
    }

    // Step 1c — one side deprecates/supersedes an upstream the other side still depends on.
    const sourceDeprecations = allIds.filter((logicalId) => {
      const sourceRecord = source.get(logicalId);
      const baseRecord = base.get(logicalId);
      const targetRecord = target.get(logicalId);
      return (
        sourceChanged.has(logicalId) &&
        !!sourceRecord &&
        isTerminalStatus(sourceRecord.status) &&
        (!baseRecord || !isTerminalStatus(baseRecord.status)) &&
        (!targetRecord || !isTerminalStatus(targetRecord.status))
      );
    });
    for (const upstreamId of sourceDeprecations) {
      for (const [dependentId, dependent] of target) {
        if (dependentId === upstreamId || isTerminalStatus(dependent.status)) continue;
        if (!collectTransitiveUpstream(target, dependentId).has(upstreamId)) continue;
        conflicts.push({
          type: 'dependency_conflict',
          severity: 'blocking',
          logicalId: upstreamId,
          otherLogicalId: dependentId,
          message: `Source branch ${source.get(upstreamId)!.status}s upstream "${upstreamId}" while target branch still relies on it via "${dependentId}"`,
        });
      }
    }
    const targetDeprecations = allIds.filter((logicalId) => {
      const targetRecord = target.get(logicalId);
      const baseRecord = base.get(logicalId);
      const sourceRecord = source.get(logicalId);
      return (
        targetChanged.has(logicalId) &&
        !!targetRecord &&
        isTerminalStatus(targetRecord.status) &&
        (!baseRecord || !isTerminalStatus(baseRecord.status)) &&
        (!sourceRecord || !isTerminalStatus(sourceRecord.status))
      );
    });
    for (const upstreamId of targetDeprecations) {
      for (const [dependentId, dependent] of source) {
        if (dependentId === upstreamId || isTerminalStatus(dependent.status)) continue;
        if (!collectTransitiveUpstream(source, dependentId).has(upstreamId)) continue;
        conflicts.push({
          type: 'dependency_conflict',
          severity: 'blocking',
          logicalId: upstreamId,
          otherLogicalId: dependentId,
          message: `Target branch ${target.get(upstreamId)!.status}s upstream "${upstreamId}" while source branch still relies on it via "${dependentId}"`,
        });
      }
    }

    // Step 1d — resulting records must not cross the trust boundary.
    for (const logicalId of allIds) {
      const chosen = mergeCandidate(base, source, target, logicalId, sourceChanged, targetChanged);
      if (!chosen) continue;
      if (
        chosen.sourceTrust !== 'user_direct' &&
        (chosen.status === 'accepted' || chosen.instructionAuthority === 'governed_rule')
      ) {
        if (!chosen.reviewedBy || chosen.reviewedBy.kind !== 'human') {
          conflicts.push({
            type: 'trust_violation',
            severity: 'blocking',
            logicalId,
            message: `Merged record "${logicalId}" would be ${chosen.status} with sourceTrust "${chosen.sourceTrust}" without human authorization`,
          });
        }
      }
    }

    // Step 1e — risk-driven review escalation for high-risk facts (ADR-009).
    const reviewReasons: string[] = [];
    for (const logicalId of Array.from(sourceChanged)) {
      const sourceRecord = source.get(logicalId);
      if (!sourceRecord || sourceRecord.kind !== 'fact' || isTerminalStatus(sourceRecord.status)) continue;
      const flags: string[] = [];
      for (const [dependentId, dependent] of target) {
        if (dependentId === logicalId || dependent.status !== 'accepted') continue;
        if (collectTransitiveUpstream(target, dependentId).has(logicalId)) {
          flags.push('depended_on_by_formal_decision');
          break;
        }
      }
      const slotKey = sourceRecord.identity.slotKey;
      if (slotKey) {
        for (const [otherId, other] of target) {
          if (otherId === logicalId || other.kind !== 'fact' || other.status !== 'accepted') continue;
          if (
            other.identity.slotKey === slotKey &&
            other.identity.scopeKey === sourceRecord.identity.scopeKey &&
            other.statement.trim() !== sourceRecord.statement.trim()
          ) {
            flags.push('conflicts_with_formal_fact');
            break;
          }
        }
      }
      if (sourceRecord.sourceRefs.length === 0) flags.push('missing_source');
      if (sourceRecord.sourceTrust !== 'user_direct') flags.push('untrusted_source');
      const baseRecord = base.get(logicalId);
      const targetRecord = target.get(logicalId);
      const previousAuthority = targetRecord?.instructionAuthority ?? baseRecord?.instructionAuthority;
      if (
        sourceRecord.instructionAuthority === 'governed_rule' &&
        previousAuthority !== 'governed_rule'
      ) {
        flags.push('instruction_authority_promotion');
      }
      if (flags.length > 0 && args.targetProtected) {
        const uniqueFlags = Array.from(new Set(flags)).sort();
        conflicts.push({
          type: 'fact_review_escalation',
          severity: 'review_required',
          logicalId,
          flags: uniqueFlags,
          message: `High-risk fact "${logicalId}" requires blocking review: ${uniqueFlags.join(', ')}`,
        });
        reviewReasons.push(`fact_review_escalation:${logicalId}:${uniqueFlags.join(',')}`);
      }
    }

    // Step 2 — optional semantic matcher: review-required candidates only.
    if (this.semanticMatcher) {
      const sourceChangedRecords = Array.from(sourceChanged)
        .map((id) => source.get(id))
        .filter((record): record is KnowledgeRecord => !!record);
      const targetChangedRecords = Array.from(targetChanged)
        .map((id) => target.get(id))
        .filter((record): record is KnowledgeRecord => !!record);
      const candidates = this.semanticMatcher.proposePossibleConflicts({
        workspaceId: args.workspaceId,
        baseCommitId: args.baseCommitId,
        sourceHead: args.sourceHead,
        targetHead: args.targetHead,
        sourceChanged: sourceChangedRecords,
        targetChanged: targetChangedRecords,
        baseRecords: Array.from(base.values()),
      });
      for (const candidate of candidates) {
        const duplicate = conflicts.some(
          (conflict) =>
            conflict.logicalId === candidate.logicalId ||
            conflict.otherLogicalId === candidate.logicalId,
        );
        if (duplicate) continue;
        conflicts.push({
          type: 'possible_conflict',
          severity: 'review_required',
          logicalId: candidate.logicalId,
          ...(candidate.otherLogicalId ? { otherLogicalId: candidate.otherLogicalId } : {}),
          message: candidate.reason,
        });
        reviewReasons.push(`possible_conflict:${candidate.logicalId}`);
      }
    }

    // Deterministic conflict ids.
    conflicts.sort((a, b) =>
      `${a.type}|${a.logicalId ?? ''}|${a.otherLogicalId ?? ''}`.localeCompare(
        `${b.type}|${b.logicalId ?? ''}|${b.otherLogicalId ?? ''}`,
      ),
    );
    const withIds: MergeConflict[] = conflicts.map((conflict, index) => ({
      id: `cf_${index + 1}`,
      ...conflict,
    }));

    if (args.targetProtected) reviewReasons.push('protected_target_branch');
    const uniqueReasons = Array.from(new Set(reviewReasons)).sort();
    const requiresReview = args.targetProtected || uniqueReasons.some((reason) => !reason.startsWith('protected_target'));

    return {
      conflicts: withIds,
      reviewReasons: uniqueReasons,
      requiresReview,
    };
  }

  private computeMergeProposalDigest(input: {
    readonly workspaceId: string;
    readonly baseCommitId: string;
    readonly sourceHead: string;
    readonly targetHead: string;
    readonly conflicts: readonly MergeConflict[];
    readonly reviewReasons: readonly string[];
    readonly requiresReview: boolean;
  }): string {
    return hashCanonicalObject('merge_proposal', 1, {
      workspaceId: input.workspaceId,
      baseCommitId: input.baseCommitId,
      sourceHead: input.sourceHead,
      targetHead: input.targetHead,
      conflicts: input.conflicts.map((conflict) => ({
        type: conflict.type,
        severity: conflict.severity,
        logicalId: conflict.logicalId,
        otherLogicalId: conflict.otherLogicalId,
        flags: conflict.flags ?? [],
        resolution: conflict.resolution
          ? {
              chosen: conflict.resolution.chosen,
              ...(conflict.resolution.customRevisionDigest
                ? { customRevisionDigest: conflict.resolution.customRevisionDigest }
                : {}),
            }
          : null,
      })),
      reviewReasons: input.reviewReasons,
      requiresReview: input.requiresReview,
    }).hash;
  }

  private detectProposalHeadMovement(
    read: StorageReadOps,
    proposal: MergeProposalRecord,
  ): string | null {
    const sourceRef = read.getRef(proposal.workspaceId, proposal.sourceBranch);
    if (!sourceRef) return `source branch "${proposal.sourceBranch}" no longer exists`;
    const targetRef = read.getRef(proposal.workspaceId, proposal.targetBranch);
    if (!targetRef) return `target branch "${proposal.targetBranch}" no longer exists`;
    const moved: string[] = [];
    if (sourceRef.headCommitId !== proposal.sourceHead) {
      moved.push(`source head ${proposal.sourceHead} -> ${sourceRef.headCommitId}`);
    }
    if (targetRef.headCommitId !== proposal.targetHead) {
      moved.push(`target head ${proposal.targetHead} -> ${targetRef.headCommitId}`);
    }
    return moved.length > 0 ? moved.join('; ') : null;
  }

  private markMergeProposalStale(
    proposal: MergeProposalRecord,
    reason: string,
    at: string,
  ): void {
    this.runWrite((tx) => {
      const current = tx.getMergeProposal(proposal.id);
      if (!current || current.state === 'merged' || current.state === 'closed') return;
      tx.updateMergeProposal(current.id, { state: 'stale', updatedAt: at });
      this.recordAudit(tx, {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        workspaceId: proposal.workspaceId,
        branchName: proposal.targetBranch,
        commitId: proposal.targetHead,
        executionId: null,
        type: 'merge_proposal_stale',
        actor: { id: 'system:merge-guard', kind: 'system' },
        details: { proposalId: proposal.id, reason },
        createdAt: at,
      });
    }, 'markMergeProposalStale');
  }

  private buildMergedKnowledgeMap(
    tx: StorageTx,
    proposal: MergeProposalRecord,
    base: KnowledgeState,
    source: KnowledgeState,
    target: KnowledgeState,
    now: string,
  ): Map<string, KnowledgeRecord> {
    const allIds = Array.from(
      new Set([...base.records.keys(), ...source.records.keys(), ...target.records.keys()]),
    ).sort();
    const result = new Map<string, KnowledgeRecord>();
    const droppedIds = new Map<string, string>();
    for (const conflict of proposal.conflicts) {
      if (!conflict.resolution) continue;
      if (conflict.type === 'slot_conflict' && conflict.resolution.chosen === 'target' && conflict.logicalId) {
        droppedIds.set(
          conflict.logicalId,
          'merge_resolution: superseded by an explicitly chosen slot value',
        );
      }
      if (conflict.type === 'slot_conflict' && conflict.resolution.chosen === 'source' && conflict.otherLogicalId) {
        droppedIds.set(
          conflict.otherLogicalId,
          'merge_resolution: superseded by an explicitly chosen slot value',
        );
      }
      if (conflict.resolution.chosen === 'custom' && conflict.resolution.customRevision) {
        const customId = conflict.resolution.customRevision.identity.logicalId;
        if (conflict.logicalId && conflict.logicalId !== customId) {
          droppedIds.set(
            conflict.logicalId,
            'merge_resolution: superseded by a custom synthesized slot value',
          );
        }
        if (conflict.otherLogicalId && conflict.otherLogicalId !== customId) {
          droppedIds.set(
            conflict.otherLogicalId,
            'merge_resolution: superseded by a custom synthesized slot value',
          );
        }
      }
    }

    for (const logicalId of allIds) {
      const baseRecord = base.records.get(logicalId);
      const sourceRecord = source.records.get(logicalId);
      const targetRecord = target.records.get(logicalId);
      const sourceMoved = sourceRecord?.revisionId !== baseRecord?.revisionId;
      const targetMoved = targetRecord?.revisionId !== baseRecord?.revisionId;

      let chosen: KnowledgeRecord | undefined = targetRecord ?? baseRecord;
      if (sourceMoved && targetMoved) {
        if (sourceRecord?.revisionId === targetRecord?.revisionId) {
          chosen = sourceRecord;
        } else {
          const conflict = proposal.conflicts.find(
            (entry) => entry.type === 'identity_conflict' && entry.logicalId === logicalId,
          );
          if (!conflict?.resolution) {
            throw new MergeConflictError(proposal.id, ['identity_conflict']);
          }
          chosen = conflict.resolution.chosen === 'source' ? sourceRecord : targetRecord;
        }
      } else if (sourceMoved) {
        const dependencyConflict = proposal.conflicts.find(
          (entry) =>
            entry.type === 'dependency_conflict' &&
            entry.logicalId === logicalId &&
            entry.resolution,
        );
        if (dependencyConflict?.resolution?.chosen === 'target') {
          chosen = targetRecord ?? baseRecord;
        } else {
          chosen = sourceRecord;
        }
      } else if (targetMoved) {
        const dependencyConflict = proposal.conflicts.find(
          (entry) =>
            entry.type === 'dependency_conflict' &&
            entry.logicalId === logicalId &&
            entry.resolution,
        );
        if (dependencyConflict?.resolution?.chosen === 'source') {
          chosen = sourceRecord ?? baseRecord;
        } else {
          chosen = targetRecord;
        }
      } else {
        chosen = targetRecord ?? baseRecord;
      }

      if (chosen) result.set(logicalId, chosen);
    }

    for (const conflict of proposal.conflicts) {
      const resolution = conflict.resolution;
      if (!resolution || resolution.chosen !== 'custom') continue;
      const customRevision = resolution.customRevision;
      if (!customRevision) {
        throw new InvariantViolationError(
          `Custom merge conflict ${conflict.id} is missing its customRevision`,
        );
      }
      const customId = customRevision.identity.logicalId;
      if (conflict.type === 'identity_conflict') {
        if (customId !== conflict.logicalId) {
          throw new InvariantViolationError(
            `Custom identity revision "${customId}" does not match conflict logicalId "${conflict.logicalId}"`,
          );
        }
        const built = this.buildKnowledgeRecord(
          customRevision,
          target.records.get(conflict.logicalId!) ??
            source.records.get(conflict.logicalId!) ??
            base.records.get(conflict.logicalId!),
          { now, author: resolution.resolvedBy, forceStatus: null },
        );
        tx.putObjectIfAbsent(built.object);
        result.set(customId, built.record);
      } else if (conflict.type === 'slot_conflict') {
        const built = this.buildKnowledgeRecord(
          customRevision,
          target.records.get(customId) ??
            source.records.get(customId) ??
            base.records.get(customId),
          { now, author: resolution.resolvedBy, forceStatus: null },
        );
        tx.putObjectIfAbsent(built.object);
        result.set(customId, built.record);
      }
    }

    for (const [droppedId, reason] of droppedIds) {
      const record = result.get(droppedId);
      if (!record) continue;
      result.set(
        droppedId,
        this.createStatusAdjustedRevision(tx, record, 'deprecated', reason, now),
      );
    }

    return result;
  }

  private createStatusAdjustedRevision(
    tx: StorageTx,
    record: KnowledgeRecord,
    status: KnowledgeStatus,
    reason: string,
    now: string,
  ): KnowledgeRecord {
    const body: KnowledgeRecordBody = {
      ...this.withoutRevision(record),
      status,
      statusReason: reason,
      recordedAt: now,
    };
    const obj = makeStoredObject('knowledge_record', CURRENT_SCHEMA_VERSION, body);
    tx.putObjectIfAbsent(obj);
    return { revisionId: obj.hash, ...body };
  }

  // -----------------------------------------------------------------------
  // Gate B1 — compression internals
  // -----------------------------------------------------------------------

  private loadCompressionManifest(read: StorageReadOps, commit: WorkCommit): CompressionManifestBody {
    const obj = read.getObject(commit.compressionRoot);
    if (!obj) {
      throw new InvariantViolationError(
        `Missing compressionRoot object ${commit.compressionRoot} for commit ${commit.id}`,
      );
    }
    if (obj.kind === 'empty_root') {
      return { schemaVersion: 2, entries: [] };
    }
    if (obj.kind !== 'compression_manifest') {
      throw new InvariantViolationError(
        `compressionRoot ${commit.compressionRoot} has unexpected kind "${obj.kind}"`,
      );
    }
    return this.registry.decode<CompressionManifestBody>(obj, true);
  }

  private detectCompressionStaleness(
    read: StorageReadOps,
    proposal: CompressionProposalRecord,
    headCommitId: string,
  ): string | null {
    if (headCommitId === proposal.anchor.baseCommitId) return null;
    const dag = this.createDagReader(read);
    if (!isAncestorOrSelf(proposal.anchor.baseCommitId, headCommitId, dag)) {
      return `branch head ${headCommitId} diverged from compression anchor ${proposal.anchor.baseCommitId}`;
    }
    const baseCommit = this.loadVerifiedCommit(read, proposal.workspaceId, proposal.anchor.baseCommitId);
    const headCommit = this.loadVerifiedCommit(read, proposal.workspaceId, headCommitId);
    if (baseCommit.knowledgeRoot === headCommit.knowledgeRoot) return null;

    const baseState = this.loadKnowledgeState(read, baseCommit);
    const headState = this.loadKnowledgeState(read, headCommit);
    const related = new Set<string>([
      ...proposal.preservedConstraintIds,
      ...Object.keys(proposal.referencedRecordStatuses),
      ...proposal.extractedRecordIds,
    ]);
    for (const logicalId of Array.from(related)) {
      for (const upstreamId of collectTransitiveUpstream(baseState.records, logicalId)) {
        related.add(upstreamId);
      }
    }

    const logicalIds = Array.from(
      new Set([...baseState.records.keys(), ...headState.records.keys()]),
    ).sort();
    const changedRelated: string[] = [];
    const changedGoverned: string[] = [];
    for (const logicalId of logicalIds) {
      if (baseState.records.get(logicalId)?.revisionId === headState.records.get(logicalId)?.revisionId) {
        continue;
      }
      if (related.has(logicalId)) {
        changedRelated.push(logicalId);
        continue;
      }
      const kind =
        headState.records.get(logicalId)?.kind ?? baseState.records.get(logicalId)?.kind;
      if (kind === 'constraint' || kind === 'decision') {
        changedGoverned.push(logicalId);
      }
    }
    if (changedRelated.length > 0) {
      return `knowledge referenced by the compressed range changed: ${changedRelated.join(', ')}`;
    }
    if (changedGoverned.length > 0) {
      return `constraint/decision knowledge changed concurrently with the compressed range: ${changedGoverned.join(', ')}`;
    }
    return null;
  }

  private setCompressionStatus(
    proposal: CompressionProposalRecord,
    status: CompressionProposalStatus,
    reason: string,
    at: string,
  ): void {
    this.runWrite((tx) => {
      const current = tx.getCompressionProposal(proposal.id);
      if (!current || current.status === 'accepted') return;
      tx.updateCompressionProposal(current.id, { status, updatedAt: at });
      this.recordAudit(tx, {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        workspaceId: proposal.workspaceId,
        branchName: proposal.branchName,
        commitId: proposal.anchor.baseCommitId,
        executionId: null,
        type: `compression_proposal_${status}`,
        actor: { id: 'system:compression-guard', kind: 'system' },
        details: { proposalId: proposal.id, reason },
        createdAt: at,
      });
    }, 'setCompressionStatus');
  }
}

interface MergeAnalysis {
  readonly conflicts: readonly MergeConflict[];
  readonly reviewReasons: readonly string[];
  readonly requiresReview: boolean;
}

type KnowledgeConflictDraft = Omit<MergeConflict, 'id'>;

function mergeCandidate(
  base: ReadonlyMap<string, KnowledgeRecord>,
  source: ReadonlyMap<string, KnowledgeRecord>,
  target: ReadonlyMap<string, KnowledgeRecord>,
  logicalId: string,
  sourceChanged: ReadonlySet<string>,
  targetChanged: ReadonlySet<string>,
): KnowledgeRecord | undefined {
  const baseRecord = base.get(logicalId);
  const sourceRecord = source.get(logicalId);
  const targetRecord = target.get(logicalId);
  const sourceMoved = sourceChanged.has(logicalId);
  const targetMoved = targetChanged.has(logicalId);
  if (sourceMoved && targetMoved) return sourceRecord ?? targetRecord ?? baseRecord;
  if (sourceMoved) return sourceRecord;
  if (targetMoved) return targetRecord;
  return baseRecord ?? targetRecord;
}

function timeWindowsDisjoint(a: KnowledgeRecord, b: KnowledgeRecord): boolean {
  if (a.validUntil && b.validFrom && a.validUntil <= b.validFrom) return true;
  if (b.validUntil && a.validFrom && b.validUntil <= a.validFrom) return true;
  return false;
}

function supersedesRelated(a: KnowledgeRecord, b: KnowledgeRecord): boolean {
  return (
    a.supersedes === b.identity.logicalId ||
    b.supersedes === a.identity.logicalId ||
    a.supersedes === b.revisionId ||
    b.supersedes === a.revisionId
  );
}



/** Deterministic dependency-free token estimate used when no counter is injected. */
function defaultTokenCount(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * Turns a user query into a conservative FTS5 MATCH expression.
 * Every Unicode word is quoted so operators such as C++, env:prod, foo-bar and
 * unbalanced quotes are treated as data; tokens are OR-combined.
 */
function buildFtsMatchQuery(query: string): string | null {
  const words = query
    .split(/[^\p{L}\p{N}_+#]+/u)
    .map((word) => word.trim())
    .filter((word) => word.length > 0);
  if (words.length === 0) return null;
  return words
    .map((word) => `"${word.replace(/"/g, '""')}"`)
    .join(' OR ');
}

function hasHumanAuthorization(record: KnowledgeRecord): boolean {
  return record.reviewedBy?.kind === 'human';
}

function sensitivePayloadUri(payloadId: string): string {
  return `sensitive://${payloadId}`;
}

function toSensitivePayloadMetadata(record: SensitivePayloadRecord): SensitivePayloadMetadata {
  const { payloadText: _payloadText, ...metadata } = record;
  return metadata;
}

/** Any non-user-direct record without explicit human authorization is untrusted. */
function hasUntrustedSource(record: KnowledgeRecord): boolean {
  return record.sourceTrust !== 'user_direct' && !hasHumanAuthorization(record);
}

/** Governed rules from an untrusted source require explicit human authorization. */
function isUntrustedRule(record: KnowledgeRecord): boolean {
  return hasUntrustedSource(record) && record.instructionAuthority === 'governed_rule';
}
