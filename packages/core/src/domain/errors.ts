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
