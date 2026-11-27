export type SchemaVersion = 1 | 2;
export const CURRENT_SCHEMA_VERSION: SchemaVersion = 2;

export type PrincipalKind = 'human' | 'system' | 'agent';

export interface PrincipalRef {
  readonly id: string;
  readonly kind: PrincipalKind;
  readonly displayName?: string;
}

export interface WorkspaceRef {
  readonly id: string;
  readonly name: string;
  readonly createdAt: string;
}

export interface BranchRef {
  readonly workspaceId: string;
  readonly name: string;
  readonly headCommitId: string;
  readonly protected: boolean;
  readonly version: number;
  readonly updatedAt: string;
}

export type CommitKind = 'turn_checkpoint' | 'knowledge_integration';

/** Canonical body of a WorkCommit (hashed under domain "work_commit"). */
export interface WorkCommitBody {
  readonly schemaVersion: SchemaVersion;
  readonly kind: CommitKind;
  readonly parents: readonly string[];
  readonly workspaceId: string;
  readonly author: PrincipalRef;
  readonly createdAt: string;
  readonly reason: string;

  readonly activeSessionId: string;
  readonly activeConversationHead?: string;
  readonly archivedSessionHeads?: Readonly<Record<string, string>>;

  readonly knowledgeRoot: string;
  readonly contextPolicyRoot: string;
  readonly compressionRoot: string;
  readonly evidenceRoot: string;

  readonly auditEventIds: readonly string[];
  readonly mergeProposalId?: string;
}

export interface WorkCommit extends WorkCommitBody {
  readonly id: string;
}

export type MessageRole = 'user' | 'assistant' | 'system' | 'tool';

export interface MessageContent {
  readonly schemaVersion: SchemaVersion;
  readonly role: MessageRole;
  readonly text: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface MessageEventBody {
  readonly schemaVersion: SchemaVersion;
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly parentMessageId: string | null;
  readonly role: MessageRole;
  readonly contentHash: string;
  readonly createdAt: string;
}

export interface MessageEvent extends MessageEventBody {
  readonly id: string;
}

export interface HydratedMessage {
  readonly event: MessageEvent;
  readonly content: MessageContent;
}

export type ExecutionStatus = 'running' | 'completed' | 'interrupted' | 'orphaned';

export interface Execution {
  readonly id: string;
  readonly workspaceId: string;
  readonly branchName: string;
  readonly sessionId: string;
  readonly startCommitId: string;
  readonly endCommitId: string | null;
  readonly status: ExecutionStatus;
  readonly orphanedArtifactHash: string | null;
  readonly failureReason: string | null;
  readonly startedAt: string;
  readonly finishedAt: string | null;
}

export interface ExecutionChunk {
  readonly executionId: string;
  readonly seq: number;
  readonly delta: string;
  readonly createdAt: string;
}

export interface AuditEventBody {
  readonly schemaVersion: SchemaVersion;
  readonly workspaceId: string;
  readonly branchName: string | null;
  readonly commitId: string | null;
  readonly executionId: string | null;
  readonly type: string;
  readonly actor: PrincipalRef;
  readonly details: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
}

export interface AuditEvent extends AuditEventBody {
  readonly id: string;
}

export interface StoredObject {
  readonly hash: string;
  readonly kind: string;
  readonly schemaVersion: number;
  readonly payloadJson: string;
}

export interface IdempotencyRecord {
  readonly workspaceId: string;
  readonly key: string;
  readonly requestDigest: string;
  readonly resultJson: string;
  readonly createdAt: string;
}

export interface ReadOnlyWorkspaceView {
  readonly workspace: WorkspaceRef;
  readonly ref: string;
  readonly branch: BranchRef | null;
  readonly commit: WorkCommit;
  readonly messages: readonly HydratedMessage[];
}

export interface HistoryReconstruction {
  readonly headCommit: WorkCommit;
  /** Topologically ordered commits from root(s) to headCommit. */
  readonly commits: readonly WorkCommit[];
  /** Ordered conversation messages along activeConversationHead lineage. */
  readonly messages: readonly HydratedMessage[];
}

export interface StorageIntegrityReport {
  readonly ok: boolean;
  readonly quickCheck: string;
  readonly foreignKeyViolations: number;
  readonly details: readonly string[];
}

export interface IntegrityIssue {
  readonly scope: 'storage' | 'ref' | 'commit' | 'message_chain' | 'execution' | 'knowledge' | 'compression';
  readonly targetId: string;
  readonly message: string;
}

export interface RecoveryReport {
  readonly ok: boolean;
  readonly workspaceId: string;
  readonly interruptedExecutionIds: readonly string[];
  readonly verifiedBranches: readonly string[];
  readonly verifiedCommitCount: number;
  readonly storageIntegrity: StorageIntegrityReport;
  readonly issues: readonly IntegrityIssue[];
}

export interface ClockPort {
  nowIso(): string;
}

export interface IdGeneratorPort {
  nextId(prefix: string): string;
}
