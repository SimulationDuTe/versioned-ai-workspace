export const GATE_B0_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- External sensitive payloads are stored outside immutable objects/audit/FTS data.
-- Only an active row may transition once to erased; the payload bytes are then NULLed.
CREATE TABLE IF NOT EXISTS sensitive_payloads (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  content_sha256 TEXT NOT NULL,
  media_type TEXT NOT NULL,
  payload_text TEXT,
  status TEXT NOT NULL CHECK (status IN ('active', 'erased')),
  created_at TEXT NOT NULL,
  erased_at TEXT,
  erasure_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_sensitive_payloads_ws_status
  ON sensitive_payloads(workspace_id, status);

CREATE TABLE IF NOT EXISTS objects (
  hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  schema_version INTEGER NOT NULL,
  payload_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS work_commits (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  kind TEXT NOT NULL CHECK (kind IN ('turn_checkpoint', 'knowledge_integration')),
  body_hash TEXT NOT NULL REFERENCES objects(hash),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_work_commits_ws ON work_commits(workspace_id, created_at);

CREATE TABLE IF NOT EXISTS commit_parents (
  commit_id TEXT NOT NULL REFERENCES work_commits(id),
  parent_id TEXT NOT NULL REFERENCES work_commits(id),
  ordinal INTEGER NOT NULL,
  PRIMARY KEY (commit_id, ordinal)
);
CREATE INDEX IF NOT EXISTS idx_commit_parents_parent ON commit_parents(parent_id);

CREATE TABLE IF NOT EXISTS refs (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  name TEXT NOT NULL,
  head_commit_id TEXT NOT NULL REFERENCES work_commits(id),
  protected INTEGER NOT NULL DEFAULT 0 CHECK (protected IN (0, 1)),
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, name)
);

CREATE TABLE IF NOT EXISTS message_events (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  session_id TEXT NOT NULL,
  parent_message_id TEXT REFERENCES message_events(id),
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system', 'tool')),
  content_hash TEXT NOT NULL REFERENCES objects(hash),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_session ON message_events(workspace_id, session_id, created_at);

CREATE TABLE IF NOT EXISTS executions (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  branch_name TEXT NOT NULL,
  session_id TEXT NOT NULL,
  start_commit_id TEXT NOT NULL REFERENCES work_commits(id),
  end_commit_id TEXT REFERENCES work_commits(id),
  status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'interrupted', 'orphaned')),
  orphaned_artifact_hash TEXT REFERENCES objects(hash),
  failure_reason TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_executions_ws_status ON executions(workspace_id, status);

CREATE TABLE IF NOT EXISTS execution_chunks (
  execution_id TEXT NOT NULL REFERENCES executions(id),
  seq INTEGER NOT NULL,
  delta TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (execution_id, seq)
);

CREATE TABLE IF NOT EXISTS audit_events (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  branch_name TEXT,
  commit_id TEXT REFERENCES work_commits(id),
  execution_id TEXT REFERENCES executions(id),
  type TEXT NOT NULL,
  event_hash TEXT NOT NULL REFERENCES objects(hash),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_ws ON audit_events(workspace_id, created_at);

CREATE TABLE IF NOT EXISTS idempotency (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  key TEXT NOT NULL,
  request_digest TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, key)
);

-- ============================================================================
-- Gate B1: durable merge proposals/reviews and compression proposals
-- ============================================================================

CREATE TABLE IF NOT EXISTS merge_proposals (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  source_branch TEXT NOT NULL,
  target_branch TEXT NOT NULL,
  base_commit_id TEXT NOT NULL REFERENCES work_commits(id),
  source_head TEXT NOT NULL REFERENCES work_commits(id),
  target_head TEXT NOT NULL REFERENCES work_commits(id),
  proposal_digest TEXT NOT NULL,
  state TEXT NOT NULL CHECK (
    state IN ('draft', 'ready', 'approved', 'changes_requested', 'merged', 'stale', 'closed')
  ),
  payload_json TEXT NOT NULL,
  merge_commit_id TEXT REFERENCES work_commits(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_merge_proposals_ws_state ON merge_proposals(workspace_id, state);

CREATE TABLE IF NOT EXISTS merge_reviews (
  id TEXT PRIMARY KEY,
  proposal_id TEXT NOT NULL REFERENCES merge_proposals(id),
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  proposal_digest TEXT NOT NULL,
  base_commit_id TEXT NOT NULL,
  source_head TEXT NOT NULL,
  target_head TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('approve', 'request_changes')),
  reviewer_json TEXT NOT NULL,
  comment TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_merge_reviews_proposal ON merge_reviews(proposal_id, created_at);

CREATE TABLE IF NOT EXISTS compression_proposals (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  branch_name TEXT NOT NULL,
  anchor_commit_id TEXT NOT NULL REFERENCES work_commits(id),
  status TEXT NOT NULL CHECK (status IN ('proposed', 'accepted', 'rejected', 'stale')),
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_compression_proposals_ws ON compression_proposals(workspace_id, branch_name, status);

-- ============================================================================
-- Gate B2: derived version-safe FTS5 index (rebuildable, not authoritative)
-- ============================================================================

CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_revision_fts USING fts5(
  revision_id UNINDEXED,
  logical_id,
  slot_key,
  scope_key,
  kind,
  statement,
  tags_text,
  status UNINDEXED,
  tokenize = 'unicode61'
);

CREATE TABLE IF NOT EXISTS knowledge_revision_indexed (
  revision_id TEXT PRIMARY KEY
);

-- Authoritative Context Receipt rows are append-only.
CREATE TABLE IF NOT EXISTS input_receipts (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  branch_name TEXT,
  workspace_commit_id TEXT NOT NULL REFERENCES work_commits(id),
  execution_id TEXT,
  input_hash TEXT NOT NULL,
  exact_input_ref TEXT NOT NULL,
  host_coverage TEXT NOT NULL CHECK (host_coverage IN ('full', 'managed_portion_only')),
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_input_receipts_ws_commit
  ON input_receipts(workspace_id, workspace_commit_id, created_at);
CREATE INDEX IF NOT EXISTS idx_input_receipts_ws_branch
  ON input_receipts(workspace_id, branch_name, created_at);
CREATE INDEX IF NOT EXISTS idx_input_receipts_ws_execution
  ON input_receipts(workspace_id, execution_id, created_at);


-- ============================================================================
-- Gate B1 database-level immutability: recorded reviews are append-only
-- ============================================================================

CREATE TRIGGER IF NOT EXISTS trg_merge_reviews_no_update
BEFORE UPDATE ON merge_reviews
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE: merge_reviews cannot be updated');
END;

CREATE TRIGGER IF NOT EXISTS trg_merge_reviews_no_delete
BEFORE DELETE ON merge_reviews
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE: merge_reviews cannot be deleted');
END;

CREATE TRIGGER IF NOT EXISTS trg_input_receipts_no_update
BEFORE UPDATE ON input_receipts
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE: input_receipts cannot be updated');
END;

CREATE TRIGGER IF NOT EXISTS trg_input_receipts_no_delete
BEFORE DELETE ON input_receipts
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE: input_receipts cannot be deleted');
END;

-- ============================================================================
-- Database-level immutability enforcement triggers (ADR-001 / Gate B0)
-- ============================================================================

CREATE TRIGGER IF NOT EXISTS trg_objects_no_update
BEFORE UPDATE ON objects
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE: objects cannot be updated');
END;

CREATE TRIGGER IF NOT EXISTS trg_objects_no_delete
BEFORE DELETE ON objects
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE: objects cannot be deleted');
END;

CREATE TRIGGER IF NOT EXISTS trg_work_commits_no_update
BEFORE UPDATE ON work_commits
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE: work_commits cannot be updated');
END;

CREATE TRIGGER IF NOT EXISTS trg_work_commits_no_delete
BEFORE DELETE ON work_commits
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE: work_commits cannot be deleted');
END;

CREATE TRIGGER IF NOT EXISTS trg_commit_parents_no_update
BEFORE UPDATE ON commit_parents
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE: commit_parents cannot be updated');
END;

CREATE TRIGGER IF NOT EXISTS trg_commit_parents_no_delete
BEFORE DELETE ON commit_parents
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE: commit_parents cannot be deleted');
END;

CREATE TRIGGER IF NOT EXISTS trg_message_events_no_update
BEFORE UPDATE ON message_events
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE: message_events cannot be updated');
END;

CREATE TRIGGER IF NOT EXISTS trg_message_events_no_delete
BEFORE DELETE ON message_events
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE: message_events cannot be deleted');
END;

CREATE TRIGGER IF NOT EXISTS trg_audit_events_no_update
BEFORE UPDATE ON audit_events
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE: audit_events cannot be updated');
END;

CREATE TRIGGER IF NOT EXISTS trg_audit_events_no_delete
BEFORE DELETE ON audit_events
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE: audit_events cannot be deleted');
END;

CREATE TRIGGER IF NOT EXISTS trg_execution_chunks_no_update
BEFORE UPDATE ON execution_chunks
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE: execution_chunks cannot be updated');
END;

CREATE TRIGGER IF NOT EXISTS trg_execution_chunks_no_delete
BEFORE DELETE ON execution_chunks
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE: execution_chunks cannot be deleted');
END;

CREATE TRIGGER IF NOT EXISTS trg_idempotency_no_update
BEFORE UPDATE ON idempotency
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE: idempotency records cannot be updated');
END;

CREATE TRIGGER IF NOT EXISTS trg_idempotency_no_delete
BEFORE DELETE ON idempotency
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE: idempotency records cannot be deleted');
END;

CREATE TRIGGER IF NOT EXISTS trg_executions_terminal_immutable
BEFORE UPDATE ON executions
WHEN OLD.status != 'running'
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE: terminal execution state cannot be mutated');
END;

CREATE TRIGGER IF NOT EXISTS trg_executions_no_delete
BEFORE DELETE ON executions
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE: executions cannot be deleted');
END;

-- ============================================================================
-- v1.1: one-way sensitive payload erasure, tombstone rows are never deleted
-- ============================================================================

CREATE TRIGGER IF NOT EXISTS trg_sensitive_payloads_erasure_only
BEFORE UPDATE ON sensitive_payloads
WHEN NOT (
  OLD.status = 'active'
  AND NEW.status = 'erased'
  AND NEW.payload_text IS NULL
  AND NEW.workspace_id = OLD.workspace_id
  AND NEW.content_sha256 = OLD.content_sha256
  AND NEW.media_type = OLD.media_type
  AND NEW.created_at = OLD.created_at
  AND NEW.id = OLD.id
)
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE: sensitive_payloads only allows one-way active->erased transition');
END;

CREATE TRIGGER IF NOT EXISTS trg_sensitive_payloads_no_delete
BEFORE DELETE ON sensitive_payloads
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE: sensitive_payloads cannot be deleted');
END;
`;
