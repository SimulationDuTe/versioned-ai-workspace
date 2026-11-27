import type {
  AuditEvent,
  PrincipalRef,
  SchemaVersion,
} from './types.js';
import type {
  InstructionAuthority,
  KnowledgeKind,
  KnowledgeStatus,
  SourceTrust,
} from './knowledge.js';

export type HostCoverage = 'full' | 'managed_portion_only';

export interface HostPrefix {
  readonly systemInstructions?: string;
  readonly toolDefinitions?: readonly unknown[];
}

export interface ContextBudget {
  readonly maxInputTokens: number;
}

export type ContextSection = 'hostPrefix' | 'workspacePrefix' | 'dynamicContext';

export type ContextExclusionReason =
  | 'needs_review'
  | 'untrusted_rule_blocked'
  | 'unaccepted_status'
  | 'deprecated_or_superseded'
  | 'over_budget'
  | 'policy_visibility_blocked';

export interface ContextExclusion {
  readonly section: ContextSection;
  readonly reason: ContextExclusionReason;
  readonly logicalId?: string;
  readonly revisionId?: string;
  readonly messageId?: string;
  readonly proposalId?: string;
  readonly detail?: string;
}

export interface ContextSourceMapEntry {
  readonly sourceId: string;
  readonly section: ContextSection;
  readonly logicalId?: string;
  readonly revisionId?: string;
  readonly messageId?: string;
  readonly proposalId?: string;
  readonly note?: string;
}

export interface WorkspacePrefixEntry {
  readonly logicalId: string;
  readonly revisionId: string;
  readonly kind: KnowledgeKind;
  readonly statement: string;
  readonly instructionAuthority: InstructionAuthority;
  readonly sourceTrust: SourceTrust;
  readonly critical: boolean;
}

export interface DynamicKnowledgeEntry {
  readonly logicalId: string;
  readonly revisionId: string;
  readonly kind: KnowledgeKind;
  readonly status: KnowledgeStatus;
  readonly statement: string;
  readonly sourceTrust: SourceTrust;
  readonly instructionAuthority: InstructionAuthority;
  readonly critical: boolean;
}

export interface DynamicEvidenceEntry extends DynamicKnowledgeEntry {
  readonly score: number;
}

export interface DynamicSummaryEntry {
  readonly proposalId: string;
  readonly summary: string;
  readonly sourceStartEventId: string;
  readonly sourceEndEventId: string;
}

export interface DynamicMessageEntry {
  readonly messageId: string;
  readonly role: string;
  readonly text: string;
}

export interface DynamicContext {
  readonly task: string | null;
  readonly summaries: readonly DynamicSummaryEntry[];
  readonly knowledge: readonly DynamicKnowledgeEntry[];
  readonly evidence: readonly DynamicEvidenceEntry[];
  readonly messages: readonly DynamicMessageEntry[];
}

export interface ContextPrefixHashes {
  readonly hostPrefixHash: string;
  readonly workspacePrefixHash: string;
  readonly dynamicContextHash: string;
}

export interface ContextUsage {
  readonly inputTokens: number;
  readonly budgetTokens: number;
  readonly cachedInputTokens: number;
  readonly compileLatencyMs: number;
}

export interface CompiledContext {
  readonly schemaVersion: SchemaVersion;
  readonly workspaceId: string;
  readonly branchName: string | null;
  readonly workspaceCommitId: string;
  readonly task: string | null;
  readonly hostPrefix: HostPrefix;
  readonly workspacePrefix: readonly WorkspacePrefixEntry[];
  readonly dynamicContext: DynamicContext;
  readonly prefixHashes: ContextPrefixHashes;
  readonly excluded: readonly ContextExclusion[];
  readonly sourceMap: readonly ContextSourceMapEntry[];
  readonly usage: ContextUsage;
}

export interface CompiledContextInputBody {
  readonly schemaVersion: SchemaVersion;
  readonly workspaceId: string;
  readonly ref: string;
  readonly branchName: string | null;
  readonly workspaceCommitId: string;
  readonly executionId: string | null;
  readonly task: string;
  readonly hostPrefix: HostPrefix;
  readonly budget: ContextBudget;
  readonly hostCoverage: HostCoverage;
  readonly limit: number;
  readonly query?: string;
  readonly kinds?: readonly KnowledgeKind[];
  readonly statuses?: readonly KnowledgeStatus[];
  /** Full compiled three-zone projection, persisted so inputHash is independently verifiable. */
  readonly workspacePrefix: readonly WorkspacePrefixEntry[];
  readonly dynamicContext: DynamicContext;
  readonly prefixHashes: ContextPrefixHashes;
  readonly sourceMap: readonly ContextSourceMapEntry[];
  readonly excluded: readonly ContextExclusion[];
}

export interface InputReceiptBody {
  readonly schemaVersion: SchemaVersion;
  readonly workspaceId: string;
  readonly branchName: string | null;
  readonly workspaceCommitId: string;
  readonly executionId: string | null;
  readonly prefixHashes: ContextPrefixHashes;
  readonly inputHash: string;
  readonly exactInputRef: string;
  readonly sourceMap: readonly ContextSourceMapEntry[];
  readonly excluded: readonly ContextExclusion[];
  readonly hostCoverage: HostCoverage;
  readonly usage: ContextUsage;
  readonly author: PrincipalRef;
  readonly createdAt: string;
}

export interface InputReceipt extends InputReceiptBody {
  readonly id: string;
}

export interface InputReceiptFilter {
  readonly commitId?: string;
  readonly branchName?: string;
  readonly executionId?: string;
}

export interface KnowledgeSearchHit {
  readonly logicalId: string;
  readonly revisionId: string;
  readonly kind: KnowledgeKind;
  readonly status: KnowledgeStatus;
  readonly statement: string;
  readonly score: number;
}

export interface SearchAtResult {
  readonly workspaceId: string;
  readonly commitId: string;
  readonly query: string;
  readonly hits: readonly KnowledgeSearchHit[];
}

export interface BlameStep {
  readonly commitId: string;
  readonly commitKind: 'turn_checkpoint' | 'knowledge_integration';
  readonly author: PrincipalRef;
  readonly createdAt: string;
  readonly revisionId: string;
  readonly status: KnowledgeStatus;
  readonly statusReason?: string;
  readonly reviewedBy?: PrincipalRef;
  readonly approvalBasis?: string;
  readonly mergeProposalId?: string;
  readonly auditEventIds: readonly string[];
  readonly inputReceiptIds: readonly string[];
}

export interface ContextCompileRequest {
  readonly workspaceId: string;
  readonly ref: string;
  readonly task: string;
  readonly hostPrefix: HostPrefix;
  readonly budget: ContextBudget;
  readonly executionId?: string;
  readonly query?: string;
  readonly kinds?: readonly KnowledgeKind[];
  readonly statuses?: readonly KnowledgeStatus[];
  /** Maximum number of recent uncompressed messages to include in dynamic context. */
  readonly limit?: number;
}

export interface PreviewContextInput extends ContextCompileRequest {}

export interface CompileContextInput extends ContextCompileRequest {
  readonly expectedHead?: string;
  readonly idempotencyKey: string;
  readonly author: PrincipalRef;
  readonly hostCoverage?: HostCoverage;
  readonly createdAt?: string;
}

export interface CompileContextResult {
  readonly context: CompiledContext;
  readonly receipt: InputReceipt;
}

export interface InputReceiptWithExactInput {
  readonly receipt: InputReceipt;
  readonly exactInput: CompiledContextInputBody | null;
}

export type ContextAuditEvent = AuditEvent;
