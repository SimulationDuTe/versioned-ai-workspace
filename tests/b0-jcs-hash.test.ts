import { createHash } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import {
  canonicalizeJcs,
  CanonicalizationError,
  createDefaultSchemaRegistry,
  hashCanonicalObject,
  InvariantViolationError,
  sha256Hex,
  UnsupportedSchemaVersionError,
  type StoredObject,
  type WorkCommitBody,
} from '@vaw/core';

describe('T22: RFC 8785 JCS Canonical Serialization, SHA-256 & Schema Evolution', () => {
  it('pure-TS sha256Hex matches Node crypto SHA-256 byte-for-byte across ASCII, CJK, emoji, and multi-block inputs', () => {
    const samples = [
      '',
      'abc',
      'vaw:work_commit:v2\n{"a":1}',
      '中文版本化工作空间 🚀✨',
      'x'.repeat(10_000),
      '😀'.repeat(500),
    ];
    for (const s of samples) {
      const expected = createHash('sha256').update(s, 'utf8').digest('hex');
      expect(sha256Hex(s)).toBe(expected);
    }
  });

  it('T22: identical structured objects with different key orders produce identical JCS and identical hashes', () => {
    const objA = {
      kind: 'fact',
      statement: 'SQLite WAL with synchronous=FULL',
      nested: { z: 1, a: true, m: [3, 2, 1], negZero: -0 },
      optionalMissing: undefined,
    };
    const objB = {
      nested: { m: [3, 2, 1], negZero: 0, a: true, z: 1 },
      statement: 'SQLite WAL with synchronous=FULL',
      kind: 'fact',
    };

    const jcsA = canonicalizeJcs(objA);
    const jcsB = canonicalizeJcs(objB);
    expect(jcsA).toBe(jcsB);
    expect(jcsA).toBe(
      '{"kind":"fact","nested":{"a":true,"m":[3,2,1],"negZero":0,"z":1},"statement":"SQLite WAL with synchronous=FULL"}',
    );

    const hashA = hashCanonicalObject('work_commit', 2, objA);
    const hashB = hashCanonicalObject('work_commit', 2, objB);
    expect(hashA.hash).toBe(hashB.hash);
    expect(hashA.domainPrefix).toBe('vaw:work_commit:v2');
  });

  it('sorts keys strictly by UTF-16 code units per RFC 8785 Section 3.2.3', () => {
    // RFC 8785 §3.2.3 ordering: "\r" < "1" < "€" (U+20AC) < "😀" (D83D DE00) < "\uFB33" (FB33)
    const input = {
      '\ufb33': 'hebrew',
      '😀': 'surrogate',
      '€': 'euro',
      '1': 'one',
      '\r': 'cr',
    };
    expect(canonicalizeJcs(input)).toBe(
      '{"\\r":"cr","1":"one","€":"euro","😀":"surrogate","דּ":"hebrew"}',
    );
  });

  it('enforces domain separation across objectKind and schemaVersion', () => {
    const payload = { statement: 'same payload' };
    const hCommitV2 = hashCanonicalObject('work_commit', 2, payload).hash;
    const hCommitV1 = hashCanonicalObject('work_commit', 1, payload).hash;
    const hEventV2 = hashCanonicalObject('message_event', 2, payload).hash;

    expect(hCommitV2).not.toBe(hCommitV1);
    expect(hCommitV2).not.toBe(hEventV2);
    expect(hCommitV1).not.toBe(hEventV2);
  });

  it('rejects non-finite numbers and unsupported types cleanly', () => {
    expect(() => canonicalizeJcs({ x: Number.NaN })).toThrow(CanonicalizationError);
    expect(() => canonicalizeJcs({ x: Number.POSITIVE_INFINITY })).toThrow(CanonicalizationError);
    expect(() => canonicalizeJcs([1, undefined, 2])).toThrow(CanonicalizationError);
    expect(() => canonicalizeJcs({ d: new Date() })).toThrow(CanonicalizationError);
  });

  it('decodes historical v1 objects using v1 decoder without re-hashing and detects tampering', () => {
    const registry = createDefaultSchemaRegistry();
    const legacyV1Payload = {
      schemaVersion: 1,
      parents: [],
      workspaceId: 'ws_legacy',
      author: { id: 'u1', kind: 'human' },
      createdAt: '2026-11-23T00:00:00.000Z',
      reason: 'legacy root',
      conversationHeads: { sess_a: 'msg_1' },
      knowledgeRoot: 'kr',
      contextPolicyRoot: 'pr',
      compressionRoot: 'cr',
      evidenceRoot: 'er',
      auditEventIds: [],
    };
    const hashed = hashCanonicalObject('work_commit', 1, legacyV1Payload);
    const stored: StoredObject = {
      hash: hashed.hash,
      kind: 'work_commit',
      schemaVersion: 1,
      payloadJson: hashed.canonicalJson,
    };

    const decoded = registry.decode<WorkCommitBody>(stored, true);
    expect(decoded.schemaVersion).toBe(1);
    expect(decoded.activeSessionId).toBe('sess_a');
    expect(decoded.activeConversationHead).toBe('msg_1');

    // Tampering with 1 byte fails hash verification
    const tampered: StoredObject = {
      ...stored,
      payloadJson: stored.payloadJson.replace('legacy root', 'tampered!!!'),
    };
    expect(() => registry.decode(tampered, true)).toThrow(InvariantViolationError);

    // Unknown schemaVersion fails closed
    expect(() =>
      registry.decode({ ...stored, schemaVersion: 99 }, false),
    ).toThrow(UnsupportedSchemaVersionError);
  });
});
