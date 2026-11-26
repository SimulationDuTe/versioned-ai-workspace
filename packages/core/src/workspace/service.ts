import {
  CasConflictError,
  IdempotencyMismatchError,
  InvalidStateError,
  InvariantViolationError,
  NotFoundError,
} from '../domain/errors.js';
import {
  createDefaultSchemaRegistry,
  type SchemaDecoderRegistry,
} from '../domain/schema-registry.js';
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

export interface WorkspaceServiceOptions {
  store: WorkspaceStore;
  clock?: ClockPort;
  ids?: IdGeneratorPort;
  schemaRegistry?: SchemaDecoderRegistry;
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

  constructor(opts: WorkspaceServiceOptions) {
    this.store = opts.store;
    this.clock = opts.clock ?? new DefaultClock();
    this.ids = opts.ids ?? new CounterIdGenerator();
    this.registry = opts.schemaRegistry ?? createDefaultSchemaRegistry();
  }

  initWorkspace(input: InitWorkspaceInput): InitWorkspaceResult {
    const workspaceId = input.workspaceId ?? this.ids.nextId('ws');
    const createdAt = input.createdAt ?? this.clock.nowIso();
    const defaultBranch = input.defaultBranch ?? 'main';
    const sessionId = this.ids.nextId('sess');

    return this.store.runInWriteTransaction((tx) => {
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

      return { workspace, branch, rootCommit };
    }, 'initWorkspace');
  }

  forkBranch(input: ForkBranchInput): BranchRef {
    const createdAt = input.createdAt ?? this.clock.nowIso();
    return this.store.runInWriteTransaction((tx) => {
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
    }).hash;

    return this.store.runInWriteTransaction((tx) => {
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
        knowledgeRoot: prevCommit.knowledgeRoot,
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
      return result;
    }, 'beginTurn');
  }

  /**
   * Records a streaming token delta for a running execution.
   * Per ADR-001, streaming chunks NEVER create WorkCommits or mutate branch refs.
   */
  appendExecutionChunk(input: AppendChunkInput): ExecutionChunk {
    const createdAt = input.createdAt ?? this.clock.nowIso();
    return this.store.runInWriteTransaction((tx) => {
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

    return this.store.runInWriteTransaction((tx) => {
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
    return this.store.runInWriteTransaction((tx) => {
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

    return this.store.runInWriteTransaction((tx) => {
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
    const interruptedExecutionIds = this.store.runInWriteTransaction((tx) => {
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

    for (const ref of refs) {
      try {
        const hist = this.reconstructHistory({
          workspaceId: input.workspaceId,
          commitId: ref.headCommitId,
        });
        for (const c of hist.commits) {
          verifiedCommits.add(c.id);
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

  private requireWorkspace(read: StorageReadOps, workspaceId: string): WorkspaceRef {
    const ws = read.getWorkspace(workspaceId);
    if (!ws) throw new NotFoundError('Workspace', workspaceId);
    return ws;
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
}
