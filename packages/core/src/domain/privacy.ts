import type { PrincipalRef } from './types.js';

export type SensitivePayloadStatus = 'active' | 'erased';

/**
 * Full stored external sensitive payload. `payloadText` is persisted only while
 * `status === 'active'`; erasure is a one-way active -> erased transition.
 */
export interface SensitivePayloadRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly contentSha256: string;
  readonly mediaType: string;
  readonly payloadText: string | null;
  readonly status: SensitivePayloadStatus;
  readonly createdAt: string;
  readonly erasedAt: string | null;
  readonly erasureReason: string | null;
}

/** Audit-safe payload view: never contains the plaintext payload. */
export interface SensitivePayloadMetadata {
  readonly id: string;
  readonly workspaceId: string;
  readonly contentSha256: string;
  readonly mediaType: string;
  readonly status: SensitivePayloadStatus;
  readonly createdAt: string;
  readonly erasedAt: string | null;
  readonly erasureReason: string | null;
}

export interface PutSensitivePayloadInput {
  workspaceId: string;
  payloadText: string;
  mediaType?: string;
  idempotencyKey: string;
  author: PrincipalRef;
  createdAt?: string;
}

export interface PutSensitivePayloadResult {
  readonly id: string;
  readonly workspaceId: string;
  readonly contentSha256: string;
  readonly mediaType: string;
  readonly status: 'active';
  readonly uri: string;
  readonly createdAt: string;
}

export interface EraseSensitivePayloadInput {
  workspaceId: string;
  payloadId: string;
  reason: string;
  idempotencyKey: string;
  author: PrincipalRef;
  createdAt?: string;
}

export interface EraseSensitivePayloadResult {
  readonly id: string;
  readonly workspaceId: string;
  readonly contentSha256: string;
  readonly status: 'erased';
  readonly erasedAt: string;
  readonly erasureReason: string;
  readonly walTruncated: true;
}
