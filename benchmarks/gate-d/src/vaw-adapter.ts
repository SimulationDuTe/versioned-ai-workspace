import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  VersionedWorkspaceService,
  type AuditEvent,
  type BeginTurnResult,
  type CompileContextResult,
  type CompleteTurnResult,
  type CompressionProposalInput,
  type CompileContextInput,
  type ForkBranchInput,
  type HistoryReconstruction,
  type HostCoverage,
  type KnowledgeMutationResult,
  type KnowledgeRevisionInput,
  type MergeProposalRecord,
  type PrincipalRef,
  type ReadOnlyWorkspaceView,
  type RecoveryReport,
  type SourceFreshness,
} from '@vaw/core';
import { SqliteWorkspaceStore } from '@vaw/sqlite';

export const HUMAN: PrincipalRef = { id: 'user:gate-d', kind: 'human', displayName: 'Gate D host' };
export const AGENT: PrincipalRef = { id: 'agent:gate-d', kind: 'agent', displayName: 'Gate D agent' };
export const HOST_PREFIX = {
  systemInstructions: 'Gate D deterministic engineering host. No network or model calls.',
} as const;

export interface CompileOptions {
  readonly task: string;
  readonly maxInputTokens: number;
  readonly limit?: number;
  readonly idempotencyKey: string;
  readonly ref?: string;
  readonly hostCoverage?: HostCoverage;
  readonly expectedHead?: string;
  readonly query?: string;
}

/**
 * Thin host-side adapter around @vaw/core + @vaw/sqlite.
 * All scenario decisions remain in the host; this class only forwards commands.
 */
export class EmbeddedVaw {
  readonly directory: string;
  readonly dbPath: string;
  readonly store: SqliteWorkspaceStore;
  readonly svc: VersionedWorkspaceService;

  private constructor(
    directory: string,
    dbPath: string,
    store: SqliteWorkspaceStore,
    svc: VersionedWorkspaceService,
  ) {
    this.directory = directory;
    this.dbPath = dbPath;
    this.store = store;
    this.svc = svc;
  }

  static create(prefix: string): EmbeddedVaw {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));
    const dbPath = path.join(directory, 'workspace.db');
    return EmbeddedVaw.open(directory, dbPath);
  }

  static open(directory: string, dbPath: string): EmbeddedVaw {
    const store = new SqliteWorkspaceStore({ dbPath });
    const svc = new VersionedWorkspaceService({ store });
    return new EmbeddedVaw(directory, dbPath, store, svc);
  }

  init(name: string): { workspaceId: string; rootCommitId: string } {
    const initialized = this.svc.initWorkspace({ name, author: HUMAN });
    return {
      workspaceId: initialized.workspace.id,
      rootCommitId: initialized.rootCommit.id,
    };
  }

  fork(workspaceId: string, fromCommitId: string, branchName: string): string {
    return this.svc.forkBranch({
      workspaceId,
      fromCommitId,
      branchName,
      author: HUMAN,
    } satisfies ForkBranchInput).headCommitId;
  }

  begin(
    workspaceId: string,
    branch: string,
    expectedHead: string,
    text: string,
    idempotencyKey: string,
  ): BeginTurnResult {
    return this.svc.beginTurn({
      workspaceId,
      branch,
      expectedHead,
      userMessage: { role: 'user', text },
      idempotencyKey,
      author: HUMAN,
    });
  }

  complete(
    workspaceId: string,
    executionId: string,
    expectedHead: string,
    text: string,
    idempotencyKey: string,
  ): CompleteTurnResult {
    return this.svc.completeTurn({
      workspaceId,
      executionId,
      expectedHead,
      assistantMessage: { role: 'assistant', text },
      idempotencyKey,
      author: HUMAN,
    });
  }

  applyKnowledge(
    workspaceId: string,
    branch: string,
    expectedHead: string,
    revisions: readonly KnowledgeRevisionInput[],
    idempotencyKey: string,
  ): KnowledgeMutationResult {
    return this.svc.applyExplicitRevision({
      workspaceId,
      branch,
      expectedHead,
      revisions,
      idempotencyKey,
      author: HUMAN,
    });
  }

  proposeKnowledge(
    workspaceId: string,
    branch: string,
    expectedHead: string,
    revisions: readonly KnowledgeRevisionInput[],
    idempotencyKey: string,
  ): KnowledgeMutationResult {
    return this.svc.proposeKnowledgeChange({
      workspaceId,
      branch,
      expectedHead,
      revisions,
      idempotencyKey,
      author: HUMAN,
      reason: 'Gate D extracted candidate',
    });
  }

  markFreshness(
    workspaceId: string,
    expectedHead: string,
    logicalId: string,
    freshness: SourceFreshness,
    idempotencyKey: string,
  ): KnowledgeMutationResult {
    return this.svc.markSourceFreshness({
      workspaceId,
      branch: 'main',
      expectedHead,
      logicalId,
      freshness,
      idempotencyKey,
      author: HUMAN,
      note: 'Gate D deterministic invalidation',
    });
  }

  proposeCompression(
    workspaceId: string,
    branch: string,
    expectedHead: string,
    anchor: {
      baseCommitId: string;
      sourceStartEventId: string;
      sourceEndEventId: string;
      policyRevisionId: string;
    },
    proposal: CompressionProposalInput,
    idempotencyKey: string,
  ) {
    return this.svc.proposeCompression({
      workspaceId,
      branch,
      expectedHead,
      anchor,
      proposal,
      idempotencyKey,
      author: HUMAN,
    });
  }

  applyCompression(
    workspaceId: string,
    branch: string,
    proposalId: string,
    expectedHead: string,
    idempotencyKey: string,
  ) {
    return this.svc.applyCompression({
      workspaceId,
      branch,
      proposalId,
      expectedHead,
      idempotencyKey,
      author: HUMAN,
    });
  }

  prepareMerge(
    workspaceId: string,
    sourceBranch: string,
    targetBranch: string,
    expectedSourceHead: string,
    expectedTargetHead: string,
    idempotencyKey: string,
  ): MergeProposalRecord {
    return this.svc.prepareMerge({
      workspaceId,
      sourceBranch,
      targetBranch,
      expectedSourceHead,
      expectedTargetHead,
      idempotencyKey,
      author: HUMAN,
    });
  }

  compile(workspaceId: string, options: CompileOptions): CompileContextResult {
    const input: CompileContextInput = {
      workspaceId,
      ref: options.ref ?? 'main',
      task: options.task,
      hostPrefix: HOST_PREFIX,
      budget: { maxInputTokens: options.maxInputTokens },
      idempotencyKey: options.idempotencyKey,
      author: HUMAN,
      ...(options.limit !== undefined ? { limit: options.limit } : {}),
      ...(options.hostCoverage !== undefined ? { hostCoverage: options.hostCoverage } : {}),
      ...(options.expectedHead !== undefined ? { expectedHead: options.expectedHead } : {}),
      ...(options.query !== undefined ? { query: options.query } : {}),
    };
    return this.svc.compileContext(input);
  }

  preview(
    workspaceId: string,
    ref: string,
    task: string,
    maxInputTokens: number,
    limit = 10,
  ): CompileContextResult['context'] {
    return this.svc.previewContext({
      workspaceId,
      ref,
      task,
      hostPrefix: HOST_PREFIX,
      budget: { maxInputTokens },
      limit,
    });
  }

  checkout(workspaceId: string, ref: string): ReadOnlyWorkspaceView {
    return this.svc.checkout({ workspaceId, ref });
  }

  recoverWorkspace(workspaceId: string): RecoveryReport {
    return this.svc.recoverWorkspace({ workspaceId, author: HUMAN });
  }

  reconstruct(workspaceId: string, commitId: string): HistoryReconstruction {
    return this.svc.reconstructHistory({ workspaceId, commitId });
  }

  audit(workspaceId: string): AuditEvent[] {
    return this.svc.listAuditEvents({ workspaceId });
  }

  close(): void {
    this.store.close();
  }

  dispose(): void {
    this.store.close();
    fs.rmSync(this.directory, { recursive: true, force: true });
  }
}
