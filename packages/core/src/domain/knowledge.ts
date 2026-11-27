import { AuthorizationError, InvariantViolationError, TrustViolationError } from './errors.js';
import type { PrincipalRef } from './types.js';

export type KnowledgeKind = 'decision' | 'constraint' | 'fact';

export type KnowledgeStatus =
  | 'proposed'
  | 'accepted'
  | 'disputed'
  | 'needs_review'
  | 'superseded'
  | 'deprecated';

export interface KnowledgeIdentity {
  readonly logicalId: string;
  readonly slotKey?: string;
  readonly scopeKey: string;
}

export type SourceTrust =
  | 'user_direct'
  | 'verified_local_file'
  | 'external_untrusted'
  | 'model_generated';

export type InstructionAuthority = 'informational_only' | 'advisory' | 'governed_rule';

export type SourceFreshness =
  | 'fresh'
  | 'source_unavailable'
  | 'source_changed'
  | 'fact_invalidated';

export interface SourceRef {
  readonly id: string;
  readonly uri?: string;
  readonly contentSha256?: string;
  readonly capturedAt?: string;
}

export interface KnowledgeDependency {
  readonly logicalId: string;
  readonly pinnedRevisionId?: string;
}

export interface ReverificationRecord {
  readonly verifiedAt: string;
  readonly verifiedBy: PrincipalRef;
  /** All transitive upstream logicalId -> revisionId pins observed at verification time. */
  readonly premiseRevisionPins: Readonly<Record<string, string>>;
  readonly basis: string;
}

/** Explicit human authorization supplied by the host for trust-boundary promotion (ADR-004 / T20). */
export interface TrustAuthorization {
  readonly approvedBy: PrincipalRef;
  readonly basis: string;
}

/** Host-facing input description of a knowledge revision (Command API payload). */
export interface KnowledgeRevisionInput {
  readonly identity: KnowledgeIdentity;
  readonly kind: KnowledgeKind;
  readonly status: KnowledgeStatus;
  readonly statement: string;
  readonly tags?: readonly string[];
  readonly branchScope?: 'workspace' | 'branch';
  readonly sourceTrust: SourceTrust;
  readonly instructionAuthority: InstructionAuthority;
  readonly sourceRefs?: readonly SourceRef[];
  readonly sourceFreshness?: SourceFreshness;
  readonly validFrom?: string;
  readonly validUntil?: string;
  readonly dependsOn?: readonly KnowledgeDependency[];
  readonly applicability?: string;
  readonly supersedes?: string;
  readonly critical?: boolean;
  readonly authorization?: TrustAuthorization;
}

/** Canonical, content-addressed body of a KnowledgeRecord (domain "knowledge_record"). */
export interface KnowledgeRecordBody {
  readonly schemaVersion: 2;
  readonly identity: KnowledgeIdentity;
  readonly kind: KnowledgeKind;
  readonly status: KnowledgeStatus;
  readonly critical?: boolean;
  readonly statement: string;
  readonly tags?: readonly string[];
  readonly branchScope: 'workspace' | 'branch';

  readonly sourceTrust: SourceTrust;
  readonly instructionAuthority: InstructionAuthority;
  readonly sourceRefs: readonly SourceRef[];
  readonly sourceFreshness?: SourceFreshness;

  readonly recordedAt: string;
  readonly validFrom?: string;
  readonly validUntil?: string;

  readonly dependsOn: readonly KnowledgeDependency[];
  readonly applicability?: string;
  readonly supersedes?: string;
  readonly proposedBy: PrincipalRef;
  readonly reviewedBy?: PrincipalRef;
  /** Human authorization basis for a trust-boundary promotion, if any. */
  readonly approvalBasis?: string;
  /** Deterministic reason for an auto-derived status (e.g. upstream invalidation). */
  readonly statusReason?: string;
  readonly lastReverification?: ReverificationRecord;
}

export interface KnowledgeRecord extends KnowledgeRecordBody {
  readonly revisionId: string;
}

export interface KnowledgeManifestEntry {
  readonly logicalId: string;
  readonly revisionId: string;
}

/** Immutable authoritative knowledge index (ADR-006: no per-commit full snapshot table). */
export interface KnowledgeManifestBody {
  readonly schemaVersion: 2;
  readonly entries: readonly KnowledgeManifestEntry[];
}

export const KNOWLEDGE_STATUSES: readonly KnowledgeStatus[] = [
  'proposed',
  'accepted',
  'disputed',
  'needs_review',
  'superseded',
  'deprecated',
];

export const TRUSTED_SOURCE_VALUES: readonly SourceTrust[] = [
  'user_direct',
  'verified_local_file',
  'external_untrusted',
  'model_generated',
];

export function isTerminalStatus(status: KnowledgeStatus): boolean {
  return status === 'deprecated' || status === 'superseded';
}

export function isActiveStatus(status: KnowledgeStatus): boolean {
  return status === 'accepted' || status === 'proposed' || status === 'disputed';
}

/**
 * Hard trust boundary (ADR-004 / P0-4 / T20):
 * external_untrusted / verified_local_file / model_generated content may never be
 * promoted to `governed_rule` or `accepted` without an explicit human authorization.
 */
export function assertTrustBoundary(
  record: {
    readonly identity: KnowledgeIdentity;
    readonly status: KnowledgeStatus;
    readonly sourceTrust: SourceTrust;
    readonly instructionAuthority: InstructionAuthority;
  },
  ctx: { readonly author: PrincipalRef; readonly authorization?: TrustAuthorization },
): { readonly reviewedBy?: PrincipalRef; readonly approvalBasis?: string } {
  const isProtectedState =
    record.status === 'accepted' || record.instructionAuthority === 'governed_rule';
  if (!isProtectedState) return {};

  if (record.sourceTrust !== 'user_direct') {
    const auth = ctx.authorization;
    if (!auth) {
      throw new TrustViolationError(
        record.identity.logicalId,
        `trust "${record.sourceTrust}" cannot reach ${record.status === 'accepted' ? 'accepted status' : 'governed_rule authority'} without explicit human authorization`,
      );
    }
    if (auth.approvedBy.kind !== 'human') {
      throw new AuthorizationError(
        `Trust promotion for "${record.identity.logicalId}" requires a human approver, received "${auth.approvedBy.kind}"`,
      );
    }
    if (!auth.basis.trim()) {
      throw new AuthorizationError(
        `Trust promotion for "${record.identity.logicalId}" requires a non-empty authorization basis`,
      );
    }
    return { reviewedBy: auth.approvedBy, approvalBasis: auth.basis };
  }

  // user_direct declarations by a non-human principal still require explicit human authorization.
  if (ctx.author.kind !== 'human') {
    const auth = ctx.authorization;
    if (!auth) {
      throw new AuthorizationError(
        `Non-human principal "${ctx.author.id}" cannot declare user_direct ${record.status === 'accepted' ? 'accepted' : 'governed_rule'} knowledge without explicit human authorization`,
      );
    }
    if (auth.approvedBy.kind !== 'human') {
      throw new AuthorizationError(
        `Trust promotion for "${record.identity.logicalId}" requires a human approver, received "${auth.approvedBy.kind}"`,
      );
    }
    return { reviewedBy: auth.approvedBy, approvalBasis: auth.basis };
  }

  return {};
}

/** Basic structural validation for externally supplied knowledge revisions. */
export function assertKnowledgeIdentity(identity: KnowledgeIdentity): void {
  if (!identity || typeof identity.logicalId !== 'string' || !identity.logicalId.trim()) {
    throw new InvariantViolationError('KnowledgeIdentity requires a non-empty logicalId');
  }
  if (typeof identity.scopeKey !== 'string' || !identity.scopeKey.trim()) {
    throw new InvariantViolationError(
      `KnowledgeIdentity "${identity.logicalId}" requires a non-empty scopeKey`,
    );
  }
}

export function sameIdentity(a: KnowledgeIdentity, b: KnowledgeIdentity): boolean {
  return a.logicalId === b.logicalId && a.slotKey === b.slotKey && a.scopeKey === b.scopeKey;
}

/**
 * Semantic equality used by merge detection: ignores transaction-time fields,
 * status derivation metadata and re-verification audit data.
 */
export function knowledgeSemanticEqual(
  a: KnowledgeRecordBody | KnowledgeRecord,
  b: KnowledgeRecordBody | KnowledgeRecord,
): boolean {
  const { recordedAt: _ra, statusReason: _sr, lastReverification: _lr, ...aRest } =
    a as KnowledgeRecordBody;
  const { recordedAt: _rb, statusReason: _srb, lastReverification: _lrb, ...bRest } =
    b as KnowledgeRecordBody;
  return canonicalizeComparable(aRest) === canonicalizeComparable(bRest);
}

function canonicalizeComparable(value: unknown): string {
  // Reuse deterministic JSON ordering via explicit stable sort without importing hashing helpers.
  const normalize = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(normalize);
    if (v && typeof v === 'object') {
      const src = v as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(src).sort()) {
        if (src[key] !== undefined) out[key] = normalize(src[key]);
      }
      return out;
    }
    return v;
  };
  return JSON.stringify(normalize(value));
}

export function recordsEquivalent(
  a: KnowledgeRecord | undefined,
  b: KnowledgeRecord | undefined,
): boolean {
  if (!a || !b) return a === b;
  return knowledgeSemanticEqual(a, b);
}
