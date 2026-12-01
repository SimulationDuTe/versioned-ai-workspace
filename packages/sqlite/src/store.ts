import { DatabaseSync } from 'node:sqlite';
import {
  CURRENT_SCHEMA_VERSION,
  InvariantViolationError,
  type AuditEvent,
  type BranchRef,
  type CompressionProposalRecord,
  type CompressionProposalStatus,
  type InputReceipt,
  type InputReceiptFilter,
  type KnowledgeRevisionSearchInput,
  type KnowledgeSearchHit,
  type Execution,
  type ExecutionChunk,
  type IdempotencyRecord,
  type MergeProposalPatch,
  type MergeProposalRecord,
  type MergeProposalState,
  type MergeReviewRecord,
  type MessageEvent,
  type SensitivePayloadRecord,
  type SensitivePayloadStatus,
  type StorageIntegrityReport,
  type StorageTx,
  type StoredObject,
  type WorkCommit,
  type WorkspaceRef,
  type WorkspaceStore,
} from '@vaw/core';
import { GATE_B0_SCHEMA_SQL } from './schema.js';

export type FaultPoint =
  | 'after_put_object'
  | 'after_insert_message'
  | 'after_insert_commit'
  | 'before_cas_ref'
  | 'after_cas_ref'
  | 'after_update_execution'
  | 'before_commit';

export interface SqliteStoreOptions {
  /** File path or ':memory:' */
  dbPath: string;
  /** Busy timeout in ms (default 5000). */
  busyTimeoutMs?: number;
  /** Max retries when SQLITE_BUSY / SQLITE_BUSY_SNAPSHOT occurs (default 5). */
  maxBusyRetries?: number;
  /** Optional test-only fault injection hook. Never set in production. */
  onFaultPoint?: (point: FaultPoint, txLabel?: string) => void;
}

export interface SqlitePragmaSnapshot {
  readonly foreignKeys: number;
  readonly journalMode: string;
  readonly synchronous: number;
  readonly busyTimeout: number;
  readonly secureDelete: number;
}

function isBusySqliteError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message.toUpperCase();
  const code = (err as { errcode?: number; code?: string }).code?.toUpperCase() ?? '';
  return (
    msg.includes('SQLITE_BUSY') ||
    msg.includes('DATABASE IS LOCKED') ||
    code.includes('SQLITE_BUSY')
  );
}

function sleepSync(ms: number): void {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // short synchronous spin for rare busy backoff inside sync node:sqlite driver
  }
}

export class SqliteWorkspaceStore implements WorkspaceStore {
  private readonly db: DatabaseSync;
  private readonly dbPath: string;
  private readonly maxBusyRetries: number;
  private onFaultPoint?: (point: FaultPoint, txLabel?: string) => void;
  private closed = false;

  constructor(opts: SqliteStoreOptions) {
    this.db = new DatabaseSync(opts.dbPath);
    this.dbPath = opts.dbPath;
    this.maxBusyRetries = opts.maxBusyRetries ?? 5;
    this.onFaultPoint = opts.onFaultPoint;

    const busyTimeout = opts.busyTimeoutMs ?? 5000;
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.floor(busyTimeout))};`);
    if (opts.dbPath !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL;');
    }
    this.db.exec('PRAGMA synchronous = FULL;');
    this.db.exec('PRAGMA secure_delete = ON;');
    this.db.exec(GATE_B0_SCHEMA_SQL);
  }

  /** Allows tests to attach/clear a fault injector on an open store. */
  setFaultInjector(fn?: (point: FaultPoint, txLabel?: string) => void): void {
    this.onFaultPoint = fn;
  }

  getRuntimePragmas(): SqlitePragmaSnapshot {
    const fk = this.db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number };
    const jm = this.db.prepare('PRAGMA journal_mode').get() as { journal_mode: string };
    const sy = this.db.prepare('PRAGMA synchronous').get() as { synchronous: number };
    const bt = this.db.prepare('PRAGMA busy_timeout').get() as { timeout?: number; busy_timeout?: number };
    const sd = this.db.prepare('PRAGMA secure_delete').get() as { secure_delete: number };
    return {
      foreignKeys: fk.foreign_keys,
      journalMode: jm.journal_mode,
      synchronous: sy.synchronous,
      busyTimeout: bt.timeout ?? bt.busy_timeout ?? 0,
      secureDelete: sd.secure_delete,
    };
  }

  close(): void {
    if (!this.closed) {
      this.db.close();
      this.closed = true;
    }
  }

  checkStorageIntegrity(): StorageIntegrityReport {
    const qcRow = this.db.prepare('PRAGMA quick_check').get() as { quick_check: string } | undefined;
    const quickCheck = qcRow?.quick_check ?? 'unknown';
    const fkRows = this.db.prepare('PRAGMA foreign_key_check').all() as Array<Record<string, unknown>>;
    const details: string[] = [];
    if (quickCheck !== 'ok') {
      details.push(`quick_check=${quickCheck}`);
    }
    if (fkRows.length > 0) {
      details.push(`foreign_key_violations=${fkRows.length}`);
    }
    return {
      ok: quickCheck === 'ok' && fkRows.length === 0,
      quickCheck,
      foreignKeyViolations: fkRows.length,
      details,
    };
  }

  runInWriteTransaction<T>(fn: (tx: StorageTx) => T, txLabel?: string): T {
    let attempt = 0;
    for (;;) {
      try {
        this.db.exec('BEGIN IMMEDIATE;');
      } catch (err) {
        if (isBusySqliteError(err) && attempt < this.maxBusyRetries) {
          attempt += 1;
          sleepSync(10 * attempt);
          continue;
        }
        throw err;
      }

      const tx = this.createTxHandle(txLabel);
      try {
        const result = fn(tx);
        this.triggerFault('before_commit', txLabel);
        this.db.exec('COMMIT;');
        return result;
      } catch (err) {
        try {
          this.db.exec('ROLLBACK;');
        } catch {
          // Ignore rollback error if transaction was already aborted by SQLite
        }
        if (isBusySqliteError(err) && attempt < this.maxBusyRetries) {
          attempt += 1;
          sleepSync(10 * attempt);
          continue;
        }
        throw err;
      }
    }
  }

  // --- StorageReadOps ---

  getWorkspace(workspaceId: string): WorkspaceRef | null {
    const row = this.db
      .prepare('SELECT id, name, created_at FROM workspaces WHERE id = ?')
      .get(workspaceId) as { id: string; name: string; created_at: string } | undefined;
    if (!row) return null;
    return { id: row.id, name: row.name, createdAt: row.created_at };
  }

  getObject(hash: string): StoredObject | null {
    const row = this.db
      .prepare('SELECT hash, kind, schema_version, payload_json FROM objects WHERE hash = ?')
      .get(hash) as
      | { hash: string; kind: string; schema_version: number; payload_json: string }
      | undefined;
    if (!row) return null;
    return {
      hash: row.hash,
      kind: row.kind,
      schemaVersion: row.schema_version,
      payloadJson: row.payload_json,
    };
  }

  getCommitRecord(
    commitId: string,
  ): { id: string; workspaceId: string; bodyHash: string; createdAt: string } | null {
    const row = this.db
      .prepare('SELECT id, workspace_id, body_hash, created_at FROM work_commits WHERE id = ?')
      .get(commitId) as
      | { id: string; workspace_id: string; body_hash: string; created_at: string }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      workspaceId: row.workspace_id,
      bodyHash: row.body_hash,
      createdAt: row.created_at,
    };
  }

  getCommitParents(commitId: string): string[] {
    const rows = this.db
      .prepare('SELECT parent_id FROM commit_parents WHERE commit_id = ? ORDER BY ordinal ASC')
      .all(commitId) as Array<{ parent_id: string }>;
    return rows.map((r) => r.parent_id);
  }

  getRef(workspaceId: string, name: string): BranchRef | null {
    const row = this.db
      .prepare(
        'SELECT workspace_id, name, head_commit_id, protected, version, updated_at FROM refs WHERE workspace_id = ? AND name = ?',
      )
      .get(workspaceId, name) as
      | {
          workspace_id: string;
          name: string;
          head_commit_id: string;
          protected: number;
          version: number;
          updated_at: string;
        }
      | undefined;
    if (!row) return null;
    return {
      workspaceId: row.workspace_id,
      name: row.name,
      headCommitId: row.head_commit_id,
      protected: row.protected === 1,
      version: row.version,
      updatedAt: row.updated_at,
    };
  }

  listRefs(workspaceId: string): BranchRef[] {
    const rows = this.db
      .prepare(
        'SELECT workspace_id, name, head_commit_id, protected, version, updated_at FROM refs WHERE workspace_id = ? ORDER BY name ASC',
      )
      .all(workspaceId) as Array<{
      workspace_id: string;
      name: string;
      head_commit_id: string;
      protected: number;
      version: number;
      updated_at: string;
    }>;
    return rows.map((row) => ({
      workspaceId: row.workspace_id,
      name: row.name,
      headCommitId: row.head_commit_id,
      protected: row.protected === 1,
      version: row.version,
      updatedAt: row.updated_at,
    }));
  }

  getMessageEvent(messageId: string): MessageEvent | null {
    const row = this.db
      .prepare(
        'SELECT id, workspace_id, session_id, parent_message_id, role, content_hash, created_at FROM message_events WHERE id = ?',
      )
      .get(messageId) as
      | {
          id: string;
          workspace_id: string;
          session_id: string;
          parent_message_id: string | null;
          role: MessageEvent['role'];
          content_hash: string;
          created_at: string;
        }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      workspaceId: row.workspace_id,
      sessionId: row.session_id,
      parentMessageId: row.parent_message_id,
      role: row.role,
      contentHash: row.content_hash,
      createdAt: row.created_at,
    };
  }

  getExecution(executionId: string): Execution | null {
    const row = this.db
      .prepare(
        `SELECT id, workspace_id, branch_name, session_id, start_commit_id, end_commit_id,
                status, orphaned_artifact_hash, failure_reason, started_at, finished_at
         FROM executions WHERE id = ?`,
      )
      .get(executionId) as
      | {
          id: string;
          workspace_id: string;
          branch_name: string;
          session_id: string;
          start_commit_id: string;
          end_commit_id: string | null;
          status: Execution['status'];
          orphaned_artifact_hash: string | null;
          failure_reason: string | null;
          started_at: string;
          finished_at: string | null;
        }
      | undefined;
    if (!row) return null;
    return this.mapExecution(row);
  }

  listExecutions(workspaceId: string, status?: Execution['status']): Execution[] {
    const rows = (
      status
        ? this.db
            .prepare(
              `SELECT id, workspace_id, branch_name, session_id, start_commit_id, end_commit_id,
                      status, orphaned_artifact_hash, failure_reason, started_at, finished_at
               FROM executions WHERE workspace_id = ? AND status = ? ORDER BY started_at ASC, id ASC`,
            )
            .all(workspaceId, status)
        : this.db
            .prepare(
              `SELECT id, workspace_id, branch_name, session_id, start_commit_id, end_commit_id,
                      status, orphaned_artifact_hash, failure_reason, started_at, finished_at
               FROM executions WHERE workspace_id = ? ORDER BY started_at ASC, id ASC`,
            )
            .all(workspaceId)
    ) as Array<{
      id: string;
      workspace_id: string;
      branch_name: string;
      session_id: string;
      start_commit_id: string;
      end_commit_id: string | null;
      status: Execution['status'];
      orphaned_artifact_hash: string | null;
      failure_reason: string | null;
      started_at: string;
      finished_at: string | null;
    }>;
    return rows.map((r) => this.mapExecution(r));
  }

  listExecutionChunks(executionId: string): ExecutionChunk[] {
    const rows = this.db
      .prepare(
        'SELECT execution_id, seq, delta, created_at FROM execution_chunks WHERE execution_id = ? ORDER BY seq ASC',
      )
      .all(executionId) as Array<{
      execution_id: string;
      seq: number;
      delta: string;
      created_at: string;
    }>;
    return rows.map((r) => ({
      executionId: r.execution_id,
      seq: r.seq,
      delta: r.delta,
      createdAt: r.created_at,
    }));
  }

  listAuditEvents(workspaceId: string): AuditEvent[] {
    const rows = this.db
      .prepare(
        `SELECT a.id, o.payload_json
         FROM audit_events a
         JOIN objects o ON o.hash = a.event_hash
         WHERE a.workspace_id = ?
         ORDER BY a.created_at ASC, a.id ASC`,
      )
      .all(workspaceId) as Array<{ id: string; payload_json: string }>;
    return rows.map((r) => {
      const body = JSON.parse(r.payload_json) as Omit<AuditEvent, 'id'>;
      return { id: r.id, ...body };
    });
  }

  getIdempotency(workspaceId: string, key: string): IdempotencyRecord | null {
    const row = this.db
      .prepare(
        'SELECT workspace_id, key, request_digest, result_json, created_at FROM idempotency WHERE workspace_id = ? AND key = ?',
      )
      .get(workspaceId, key) as
      | {
          workspace_id: string;
          key: string;
          request_digest: string;
          result_json: string;
          created_at: string;
        }
      | undefined;
    if (!row) return null;
    return {
      workspaceId: row.workspace_id,
      key: row.key,
      requestDigest: row.request_digest,
      resultJson: row.result_json,
      createdAt: row.created_at,
    };
  }

  getMergeProposal(proposalId: string): MergeProposalRecord | null {
    const row = this.db
      .prepare('SELECT payload_json FROM merge_proposals WHERE id = ?')
      .get(proposalId) as { payload_json: string } | undefined;
    if (!row) return null;
    return JSON.parse(row.payload_json) as MergeProposalRecord;
  }

  listMergeProposals(workspaceId: string, state?: MergeProposalState): MergeProposalRecord[] {
    const rows = (
      state
        ? this.db
            .prepare(
              'SELECT payload_json FROM merge_proposals WHERE workspace_id = ? AND state = ? ORDER BY created_at ASC, id ASC',
            )
            .all(workspaceId, state)
        : this.db
            .prepare(
              'SELECT payload_json FROM merge_proposals WHERE workspace_id = ? ORDER BY created_at ASC, id ASC',
            )
            .all(workspaceId)
    ) as Array<{ payload_json: string }>;
    return rows.map((row) => JSON.parse(row.payload_json) as MergeProposalRecord);
  }

  listMergeReviews(proposalId: string): MergeReviewRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, proposal_id, workspace_id, proposal_digest, base_commit_id, source_head, target_head,
                decision, reviewer_json, comment, created_at
         FROM merge_reviews WHERE proposal_id = ? ORDER BY created_at ASC, id ASC`,
      )
      .all(proposalId) as Array<{
      id: string;
      proposal_id: string;
      workspace_id: string;
      proposal_digest: string;
      base_commit_id: string;
      source_head: string;
      target_head: string;
      decision: MergeReviewRecord['decision'];
      reviewer_json: string;
      comment: string | null;
      created_at: string;
    }>;
    return rows.map((row) => ({
      id: row.id,
      proposalId: row.proposal_id,
      workspaceId: row.workspace_id,
      proposalDigest: row.proposal_digest,
      baseCommitId: row.base_commit_id,
      sourceHead: row.source_head,
      targetHead: row.target_head,
      decision: row.decision,
      reviewer: JSON.parse(row.reviewer_json) as MergeReviewRecord['reviewer'],
      ...(row.comment !== null ? { comment: row.comment } : {}),
      createdAt: row.created_at,
    }));
  }

  getCompressionProposal(proposalId: string): CompressionProposalRecord | null {
    const row = this.db
      .prepare('SELECT payload_json FROM compression_proposals WHERE id = ?')
      .get(proposalId) as { payload_json: string } | undefined;
    if (!row) return null;
    return JSON.parse(row.payload_json) as CompressionProposalRecord;
  }

  listCompressionProposals(workspaceId: string, branchName?: string): CompressionProposalRecord[] {
    const rows = (
      branchName
        ? this.db
            .prepare(
              'SELECT payload_json FROM compression_proposals WHERE workspace_id = ? AND branch_name = ? ORDER BY created_at ASC, id ASC',
            )
            .all(workspaceId, branchName)
        : this.db
            .prepare(
              'SELECT payload_json FROM compression_proposals WHERE workspace_id = ? ORDER BY created_at ASC, id ASC',
            )
            .all(workspaceId)
    ) as Array<{ payload_json: string }>;
    return rows.map((row) => JSON.parse(row.payload_json) as CompressionProposalRecord);
  }

  // --- Gate B2 ---

  searchKnowledgeRevisions(input: KnowledgeRevisionSearchInput): readonly KnowledgeSearchHit[] {
    if (!input.matchQuery.trim() || input.limit <= 0 || input.visibleRevisionIds.length === 0) {
      return [];
    }
    const where: string[] = [
      'knowledge_revision_fts MATCH ?',
      'revision_id IN (SELECT value FROM json_each(?))',
    ];
    const params: Array<string | number> = [input.matchQuery, JSON.stringify(input.visibleRevisionIds)];
    if (input.kinds && input.kinds.length > 0) {
      where.push('kind IN (SELECT value FROM json_each(?))');
      params.push(JSON.stringify(input.kinds));
    }
    if (input.statuses && input.statuses.length > 0) {
      where.push('status IN (SELECT value FROM json_each(?))');
      params.push(JSON.stringify(input.statuses));
    }
    params.push(Math.max(0, Math.floor(input.limit)));
    const rows = this.db
      .prepare(
        `SELECT revision_id, logical_id, kind, status, statement, bm25(knowledge_revision_fts) AS score
         FROM knowledge_revision_fts
         WHERE ${where.join(' AND ')}
         ORDER BY score ASC, logical_id ASC, revision_id ASC
         LIMIT ?`,
      )
      .all(...params) as Array<{
      revision_id: string;
      logical_id: string;
      kind: KnowledgeSearchHit['kind'];
      status: KnowledgeSearchHit['status'];
      statement: string;
      score: number;
    }>;
    return rows.map((row) => ({
      logicalId: row.logical_id,
      revisionId: row.revision_id,
      kind: row.kind,
      status: row.status,
      statement: row.statement,
      score: row.score,
    }));
  }

  getInputReceipt(workspaceId: string, receiptId: string): InputReceipt | null {
    const row = this.db
      .prepare('SELECT id, payload_json FROM input_receipts WHERE workspace_id = ? AND id = ?')
      .get(workspaceId, receiptId) as { id: string; payload_json: string } | undefined;
    if (!row) return null;
    const body = JSON.parse(row.payload_json) as Omit<InputReceipt, 'id'>;
    return { id: row.id, ...body };
  }

  listInputReceipts(workspaceId: string, filter?: InputReceiptFilter): InputReceipt[] {
    const where: string[] = ['workspace_id = ?'];
    const params: string[] = [workspaceId];
    if (filter?.commitId) {
      where.push('workspace_commit_id = ?');
      params.push(filter.commitId);
    }
    if (filter?.branchName) {
      where.push('branch_name = ?');
      params.push(filter.branchName);
    }
    if (filter?.executionId) {
      where.push('execution_id = ?');
      params.push(filter.executionId);
    }
    const rows = this.db
      .prepare(
        `SELECT id, payload_json FROM input_receipts
         WHERE ${where.join(' AND ')}
         ORDER BY created_at ASC, id ASC`,
      )
      .all(...params) as Array<{ id: string; payload_json: string }>;
    return rows.map((row) => ({
      id: row.id,
      ...(JSON.parse(row.payload_json) as Omit<InputReceipt, 'id'>),
    }));
  }

  getSensitivePayload(workspaceId: string, payloadId: string): SensitivePayloadRecord | null {
    const row = this.db
      .prepare(
        `SELECT id, workspace_id, content_sha256, media_type, payload_text, status,
                created_at, erased_at, erasure_reason
         FROM sensitive_payloads WHERE workspace_id = ? AND id = ?`,
      )
      .get(workspaceId, payloadId) as
      | {
          id: string;
          workspace_id: string;
          content_sha256: string;
          media_type: string;
          payload_text: string | null;
          status: SensitivePayloadStatus;
          created_at: string;
          erased_at: string | null;
          erasure_reason: string | null;
        }
      | undefined;
    return row ? this.mapSensitivePayload(row) : null;
  }

  listSensitivePayloads(
    workspaceId: string,
    status?: SensitivePayloadStatus,
  ): SensitivePayloadRecord[] {
    const rows = (
      status
        ? this.db
            .prepare(
              `SELECT id, workspace_id, content_sha256, media_type, payload_text, status,
                      created_at, erased_at, erasure_reason
               FROM sensitive_payloads WHERE workspace_id = ? AND status = ?
               ORDER BY created_at ASC, id ASC`,
            )
            .all(workspaceId, status)
        : this.db
            .prepare(
              `SELECT id, workspace_id, content_sha256, media_type, payload_text, status,
                      created_at, erased_at, erasure_reason
               FROM sensitive_payloads WHERE workspace_id = ?
               ORDER BY created_at ASC, id ASC`,
            )
            .all(workspaceId)
    ) as Array<{
      id: string;
      workspace_id: string;
      content_sha256: string;
      media_type: string;
      payload_text: string | null;
      status: SensitivePayloadStatus;
      created_at: string;
      erased_at: string | null;
      erasure_reason: string | null;
    }>;
    return rows.map((row) => this.mapSensitivePayload(row));
  }

  rebuildSearchIndex(): number {
    return this.runInWriteTransaction(() => {
      this.db.exec('DELETE FROM knowledge_revision_fts;');
      this.db.exec('DELETE FROM knowledge_revision_indexed;');
      const rows = this.db
        .prepare("SELECT hash, payload_json FROM objects WHERE kind = 'knowledge_record' ORDER BY hash ASC")
        .all() as Array<{ hash: string; payload_json: string }>;
      let count = 0;
      for (const row of rows) {
        if (this.indexKnowledgeRevision(row.hash, row.payload_json)) count += 1;
      }
      return count;
    }, 'rebuildSearchIndex');
  }

  checkpointTruncate(): void {
    if (this.dbPath === ':memory:') return;
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  }

  private indexKnowledgeRevision(revisionId: string, payloadJson: string): boolean {
    const meta = this.db
      .prepare('INSERT OR IGNORE INTO knowledge_revision_indexed (revision_id) VALUES (?)')
      .run(revisionId);
    if (Number(meta.changes) !== 1) return false;
    const body = JSON.parse(payloadJson) as {
      identity?: { logicalId?: string; slotKey?: string; scopeKey?: string };
      kind?: string;
      status?: string;
      statement?: string;
      tags?: readonly string[];
    };
    this.db
      .prepare(
        `INSERT INTO knowledge_revision_fts
           (revision_id, logical_id, slot_key, scope_key, kind, statement, tags_text, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        revisionId,
        body.identity?.logicalId ?? '',
        body.identity?.slotKey ?? '',
        body.identity?.scopeKey ?? '',
        body.kind ?? '',
        body.statement ?? '',
        (body.tags ?? []).join(' '),
        body.status ?? '',
      );
    return true;
  }

  private createTxHandle(txLabel?: string): StorageTx {
    return {
      getWorkspace: (id) => this.getWorkspace(id),
      getObject: (hash) => this.getObject(hash),
      getCommitRecord: (id) => this.getCommitRecord(id),
      getCommitParents: (id) => this.getCommitParents(id),
      getRef: (ws, name) => this.getRef(ws, name),
      listRefs: (ws) => this.listRefs(ws),
      getMessageEvent: (id) => this.getMessageEvent(id),
      getExecution: (id) => this.getExecution(id),
      listExecutions: (ws, status) => this.listExecutions(ws, status),
      listExecutionChunks: (id) => this.listExecutionChunks(id),
      listAuditEvents: (ws) => this.listAuditEvents(ws),
      getIdempotency: (ws, key) => this.getIdempotency(ws, key),
      getMergeProposal: (id) => this.getMergeProposal(id),
      listMergeProposals: (ws, state) => this.listMergeProposals(ws, state),
      listMergeReviews: (id) => this.listMergeReviews(id),
      getCompressionProposal: (id) => this.getCompressionProposal(id),
      listCompressionProposals: (ws, branch) => this.listCompressionProposals(ws, branch),
      searchKnowledgeRevisions: (input) => this.searchKnowledgeRevisions(input),
      getInputReceipt: (ws, id) => this.getInputReceipt(ws, id),
      listInputReceipts: (ws, filter) => this.listInputReceipts(ws, filter),
      getSensitivePayload: (ws, id) => this.getSensitivePayload(ws, id),
      listSensitivePayloads: (ws, status) => this.listSensitivePayloads(ws, status),

      insertWorkspace: (ws) => {
        this.db
          .prepare('INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)')
          .run(ws.id, ws.name, ws.createdAt);
      },

      putObjectIfAbsent: (obj) => {
        const existing = this.getObject(obj.hash);
        if (existing) {
          if (
            existing.kind !== obj.kind ||
            existing.schemaVersion !== obj.schemaVersion ||
            existing.payloadJson !== obj.payloadJson
          ) {
            throw new InvariantViolationError(
              `Hash collision or tampered object for ${obj.hash}`,
            );
          }
          if (obj.kind === 'knowledge_record') {
            this.indexKnowledgeRevision(obj.hash, obj.payloadJson);
          }
          return;
        }
        this.db
          .prepare(
            'INSERT INTO objects (hash, kind, schema_version, payload_json) VALUES (?, ?, ?, ?)',
          )
          .run(obj.hash, obj.kind, obj.schemaVersion, obj.payloadJson);
        if (obj.kind === 'knowledge_record') {
          this.indexKnowledgeRevision(obj.hash, obj.payloadJson);
        }
        this.triggerFault('after_put_object', txLabel);
      },

      insertCommit: (commit, bodyHash) => {
        this.db
          .prepare(
            'INSERT INTO work_commits (id, workspace_id, kind, body_hash, created_at) VALUES (?, ?, ?, ?, ?)',
          )
          .run(commit.id, commit.workspaceId, commit.kind, bodyHash, commit.createdAt);
        const parentStmt = this.db.prepare(
          'INSERT INTO commit_parents (commit_id, parent_id, ordinal) VALUES (?, ?, ?)',
        );
        for (let ordinal = 0; ordinal < commit.parents.length; ordinal += 1) {
          parentStmt.run(commit.id, commit.parents[ordinal]!, ordinal);
        }
        this.triggerFault('after_insert_commit', txLabel);
      },

      insertRef: (ref) => {
        this.db
          .prepare(
            `INSERT INTO refs (workspace_id, name, head_commit_id, protected, version, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(
            ref.workspaceId,
            ref.name,
            ref.headCommitId,
            ref.protected ? 1 : 0,
            ref.version,
            ref.updatedAt,
          );
      },

      casUpdateRef: (workspaceId, branchName, expectedHead, newHead, updatedAt) => {
        this.triggerFault('before_cas_ref', txLabel);
        const res = this.db
          .prepare(
            `UPDATE refs
             SET head_commit_id = ?, version = version + 1, updated_at = ?
             WHERE workspace_id = ? AND name = ? AND head_commit_id = ?`,
          )
          .run(newHead, updatedAt, workspaceId, branchName, expectedHead);
        const ok = Number(res.changes) === 1;
        if (ok) {
          this.triggerFault('after_cas_ref', txLabel);
        }
        return ok;
      },

      insertMessageEvent: (event) => {
        this.db
          .prepare(
            `INSERT INTO message_events (id, workspace_id, session_id, parent_message_id, role, content_hash, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            event.id,
            event.workspaceId,
            event.sessionId,
            event.parentMessageId,
            event.role,
            event.contentHash,
            event.createdAt,
          );
        this.triggerFault('after_insert_message', txLabel);
      },

      insertExecution: (exec) => {
        this.db
          .prepare(
            `INSERT INTO executions (
               id, workspace_id, branch_name, session_id, start_commit_id, end_commit_id,
               status, orphaned_artifact_hash, failure_reason, started_at, finished_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            exec.id,
            exec.workspaceId,
            exec.branchName,
            exec.sessionId,
            exec.startCommitId,
            exec.endCommitId,
            exec.status,
            exec.orphanedArtifactHash,
            exec.failureReason,
            exec.startedAt,
            exec.finishedAt,
          );
      },

      updateExecution: (executionId, patch) => {
        const res = this.db
          .prepare(
            `UPDATE executions
             SET status = ?,
                 end_commit_id = COALESCE(?, end_commit_id),
                 orphaned_artifact_hash = COALESCE(?, orphaned_artifact_hash),
                 failure_reason = ?,
                 finished_at = ?
             WHERE id = ? AND status = 'running'`,
          )
          .run(
            patch.status,
            patch.endCommitId ?? null,
            patch.orphanedArtifactHash ?? null,
            patch.failureReason ?? null,
            patch.finishedAt,
            executionId,
          );
        if (Number(res.changes) !== 1) {
          throw new InvariantViolationError(
            `Failed to transition execution ${executionId} from running to ${patch.status}`,
          );
        }
        this.triggerFault('after_update_execution', txLabel);
      },

      insertExecutionChunk: (chunk) => {
        this.db
          .prepare(
            'INSERT INTO execution_chunks (execution_id, seq, delta, created_at) VALUES (?, ?, ?, ?)',
          )
          .run(chunk.executionId, chunk.seq, chunk.delta, chunk.createdAt);
      },

      insertAuditEvent: (event, eventHash) => {
        this.db
          .prepare(
            `INSERT INTO audit_events (id, workspace_id, branch_name, commit_id, execution_id, type, event_hash, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            event.id,
            event.workspaceId,
            event.branchName,
            event.commitId,
            event.executionId,
            event.type,
            eventHash,
            event.createdAt,
          );
      },

      insertIdempotency: (record) => {
        this.db
          .prepare(
            `INSERT INTO idempotency (workspace_id, key, request_digest, result_json, created_at)
             VALUES (?, ?, ?, ?, ?)`,
          )
          .run(
            record.workspaceId,
            record.key,
            record.requestDigest,
            record.resultJson,
            record.createdAt,
          );
      },

      insertInputReceipt: (receipt) => {
        const { id, ...body } = receipt;
        this.db
          .prepare(
            `INSERT INTO input_receipts (
               id, workspace_id, branch_name, workspace_commit_id, execution_id,
               input_hash, exact_input_ref, host_coverage, payload_json, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            id,
            receipt.workspaceId,
            receipt.branchName,
            receipt.workspaceCommitId,
            receipt.executionId,
            receipt.inputHash,
            receipt.exactInputRef,
            receipt.hostCoverage,
            JSON.stringify(body),
            receipt.createdAt,
          );
      },

      insertSensitivePayload: (record) => {
        this.db
          .prepare(
            `INSERT INTO sensitive_payloads (
               id, workspace_id, content_sha256, media_type, payload_text, status,
               created_at, erased_at, erasure_reason
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            record.id,
            record.workspaceId,
            record.contentSha256,
            record.mediaType,
            record.payloadText,
            record.status,
            record.createdAt,
            record.erasedAt,
            record.erasureReason,
          );
      },

      eraseSensitivePayloadRow: (workspaceId, payloadId, reason, erasedAt) => {
        const result = this.db
          .prepare(
            `UPDATE sensitive_payloads
             SET status = 'erased', payload_text = NULL, erased_at = ?, erasure_reason = ?
             WHERE workspace_id = ? AND id = ? AND status = 'active'`,
          )
          .run(erasedAt, reason, workspaceId, payloadId);
        if (Number(result.changes) !== 1) {
          throw new InvariantViolationError(
            `Sensitive payload ${payloadId} is missing or no longer active`,
          );
        }
      },

      insertMergeProposal: (proposal) => {
        this.db
          .prepare(
            `INSERT INTO merge_proposals (
               id, workspace_id, source_branch, target_branch, base_commit_id, source_head, target_head,
               proposal_digest, state, payload_json, merge_commit_id, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            proposal.id,
            proposal.workspaceId,
            proposal.sourceBranch,
            proposal.targetBranch,
            proposal.baseCommitId,
            proposal.sourceHead,
            proposal.targetHead,
            proposal.proposalDigest,
            proposal.state,
            JSON.stringify(proposal),
            proposal.mergeCommitId ?? null,
            proposal.createdAt,
            proposal.updatedAt,
          );
      },

      updateMergeProposal: (proposalId, patch: MergeProposalPatch) => {
        const current = this.getMergeProposal(proposalId);
        if (!current) {
          throw new InvariantViolationError(`Merge proposal ${proposalId} not found for update`);
        }
        const next: MergeProposalRecord = {
          ...current,
          state: patch.state ?? current.state,
          proposalDigest: patch.proposalDigest ?? current.proposalDigest,
          conflicts: patch.conflicts ?? current.conflicts,
          reviewReasons: patch.reviewReasons ?? current.reviewReasons,
          requiresReview: patch.requiresReview ?? current.requiresReview,
          mergeCommitId: patch.mergeCommitId ?? current.mergeCommitId,
          updatedAt: patch.updatedAt,
        };
        this.db
          .prepare(
            `UPDATE merge_proposals
             SET proposal_digest = ?, state = ?, payload_json = ?, merge_commit_id = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(
            next.proposalDigest,
            next.state,
            JSON.stringify(next),
            next.mergeCommitId ?? null,
            next.updatedAt,
            proposalId,
          );
      },

      insertMergeReview: (review) => {
        this.db
          .prepare(
            `INSERT INTO merge_reviews (
               id, proposal_id, workspace_id, proposal_digest, base_commit_id, source_head, target_head,
               decision, reviewer_json, comment, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            review.id,
            review.proposalId,
            review.workspaceId,
            review.proposalDigest,
            review.baseCommitId,
            review.sourceHead,
            review.targetHead,
            review.decision,
            JSON.stringify(review.reviewer),
            review.comment ?? null,
            review.createdAt,
          );
      },

      insertCompressionProposal: (proposal) => {
        this.db
          .prepare(
            `INSERT INTO compression_proposals (
               id, workspace_id, branch_name, anchor_commit_id, status, payload_json, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            proposal.id,
            proposal.workspaceId,
            proposal.branchName,
            proposal.anchor.baseCommitId,
            proposal.status,
            JSON.stringify(proposal),
            proposal.createdAt,
            proposal.updatedAt,
          );
      },

      updateCompressionProposal: (
        proposalId: string,
        patch: {
          readonly status: CompressionProposalStatus;
          readonly validationIssues?: readonly string[];
          readonly updatedAt: string;
        },
      ) => {
        const current = this.getCompressionProposal(proposalId);
        if (!current) {
          throw new InvariantViolationError(`Compression proposal ${proposalId} not found for update`);
        }
        const next: CompressionProposalRecord = {
          ...current,
          status: patch.status,
          validationIssues: patch.validationIssues ?? current.validationIssues,
          updatedAt: patch.updatedAt,
        };
        this.db
          .prepare(
            `UPDATE compression_proposals SET status = ?, payload_json = ?, updated_at = ? WHERE id = ?`,
          )
          .run(next.status, JSON.stringify(next), next.updatedAt, proposalId);
      },
    };
  }

  private triggerFault(point: FaultPoint, txLabel?: string): void {
    if (this.onFaultPoint) {
      this.onFaultPoint(point, txLabel);
    }
  }

  private mapSensitivePayload(row: {
    id: string;
    workspace_id: string;
    content_sha256: string;
    media_type: string;
    payload_text: string | null;
    status: SensitivePayloadStatus;
    created_at: string;
    erased_at: string | null;
    erasure_reason: string | null;
  }): SensitivePayloadRecord {
    return {
      id: row.id,
      workspaceId: row.workspace_id,
      contentSha256: row.content_sha256,
      mediaType: row.media_type,
      payloadText: row.payload_text,
      status: row.status,
      createdAt: row.created_at,
      erasedAt: row.erased_at,
      erasureReason: row.erasure_reason,
    };
  }

  private mapExecution(row: {
    id: string;
    workspace_id: string;
    branch_name: string;
    session_id: string;
    start_commit_id: string;
    end_commit_id: string | null;
    status: Execution['status'];
    orphaned_artifact_hash: string | null;
    failure_reason: string | null;
    started_at: string;
    finished_at: string | null;
  }): Execution {
    return {
      id: row.id,
      workspaceId: row.workspace_id,
      branchName: row.branch_name,
      sessionId: row.session_id,
      startCommitId: row.start_commit_id,
      endCommitId: row.end_commit_id,
      status: row.status,
      orphanedArtifactHash: row.orphaned_artifact_hash,
      failureReason: row.failure_reason,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
    };
  }
}
