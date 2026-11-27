export class VawError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'VawError';
    this.code = code;
  }
}

export class CanonicalizationError extends VawError {
  constructor(message: string) {
    super('CANONICALIZATION_ERROR', message);
    this.name = 'CanonicalizationError';
  }
}

export class CasConflictError extends VawError {
  readonly branch: string;
  readonly expectedHead: string;
  readonly actualHead: string;

  constructor(branch: string, expectedHead: string, actualHead: string) {
    super(
      'CAS_CONFLICT',
      `CAS conflict on branch "${branch}": expected head ${expectedHead}, actual head ${actualHead}`,
    );
    this.name = 'CasConflictError';
    this.branch = branch;
    this.expectedHead = expectedHead;
    this.actualHead = actualHead;
  }
}

export class IdempotencyMismatchError extends VawError {
  readonly key: string;

  constructor(key: string) {
    super(
      'IDEMPOTENCY_MISMATCH',
      `Idempotency key "${key}" was already used with a different request payload`,
    );
    this.name = 'IdempotencyMismatchError';
    this.key = key;
  }
}

export class NotFoundError extends VawError {
  constructor(entity: string, id: string) {
    super('NOT_FOUND', `${entity} not found: ${id}`);
    this.name = 'NotFoundError';
  }
}

export class InvalidStateError extends VawError {
  constructor(message: string) {
    super('INVALID_STATE', message);
    this.name = 'InvalidStateError';
  }
}

export class InvariantViolationError extends VawError {
  constructor(message: string) {
    super('INVARIANT_VIOLATION', message);
    this.name = 'InvariantViolationError';
  }
}

export class TrustViolationError extends VawError {
  readonly logicalId: string;

  constructor(logicalId: string, message: string) {
    super('TRUST_VIOLATION', `Trust boundary violation for "${logicalId}": ${message}`);
    this.name = 'TrustViolationError';
    this.logicalId = logicalId;
  }
}

export class AuthorizationError extends VawError {
  constructor(message: string) {
    super('AUTHORIZATION_ERROR', message);
    this.name = 'AuthorizationError';
  }
}

export class MergeConflictError extends VawError {
  readonly proposalId: string;
  readonly conflictTypes: readonly string[];

  constructor(proposalId: string, conflictTypes: readonly string[]) {
    super(
      'MERGE_CONFLICT',
      `Merge proposal ${proposalId} is blocked by unresolved conflicts: ${conflictTypes.join(', ')}`,
    );
    this.name = 'MergeConflictError';
    this.proposalId = proposalId;
    this.conflictTypes = conflictTypes;
  }
}

export class ProposalStaleError extends VawError {
  readonly proposalId: string;

  constructor(proposalId: string, reason: string) {
    super('PROPOSAL_STALE', `Proposal ${proposalId} became stale: ${reason}`);
    this.name = 'ProposalStaleError';
    this.proposalId = proposalId;
  }
}

export class CompressionFidelityError extends VawError {
  readonly proposalId: string;
  readonly violations: readonly string[];

  constructor(proposalId: string, violations: readonly string[]) {
    super(
      'COMPRESSION_FIDELITY_VIOLATION',
      `Compression proposal ${proposalId} failed state-fidelity validation: ${violations.join('; ')}`,
    );
    this.name = 'CompressionFidelityError';
    this.proposalId = proposalId;
    this.violations = violations;
  }
}

export class CompressionStaleError extends VawError {
  readonly proposalId: string;

  constructor(proposalId: string, reason: string) {
    super('COMPRESSION_STALE', `Compression proposal ${proposalId} became stale: ${reason}`);
    this.name = 'CompressionStaleError';
    this.proposalId = proposalId;
  }
}

export class ContextBudgetExceededError extends VawError {
  readonly requiredTokens: number;
  readonly budgetTokens: number;
  readonly protectedConstraintIds: readonly string[];

  constructor(
    requiredTokens: number,
    budgetTokens: number,
    protectedConstraintIds: readonly string[],
  ) {
    super(
      'CONTEXT_BUDGET_EXCEEDED',
      `Context budget ${budgetTokens} tokens cannot fit required host/workspace prefixes (${requiredTokens} tokens); protected constraints: ${protectedConstraintIds.join(', ') || '<none>'}`,
    );
    this.name = 'ContextBudgetExceededError';
    this.requiredTokens = requiredTokens;
    this.budgetTokens = budgetTokens;
    this.protectedConstraintIds = protectedConstraintIds;
  }
}

export class UnsupportedSchemaVersionError extends VawError {
  readonly objectKind: string;
  readonly schemaVersion: number;

  constructor(objectKind: string, schemaVersion: number) {
    super(
      'UNSUPPORTED_SCHEMA_VERSION',
      `Unsupported schema version ${schemaVersion} for object kind "${objectKind}"`,
    );
    this.name = 'UnsupportedSchemaVersionError';
    this.objectKind = objectKind;
    this.schemaVersion = schemaVersion;
  }
}
