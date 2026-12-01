import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AuthorizationError,
  IdempotencyMismatchError,
  InvalidStateError,
} from '@vaw/core';
import { AGENT, HUMAN, createTestEnv, disposeTestEnv, knowledgeInput } from './helpers/b1-env.js';

afterEach(disposeTestEnv);

const SENTINEL = 'PII-SENTINEL-987654321-DO-NOT-PERSIST';

function fileContains(filePath: string, text: string): boolean {
  if (!fs.existsSync(filePath)) return false;
  return fs.readFileSync(filePath).includes(Buffer.from(text, 'utf8'));
}

describe('v1.1 external sensitive payload erasure', () => {
  it('stores opaque references, enforces human erasure and physically removes every plaintext copy', () => {
    const { store, svc, dbPath } = createTestEnv('vaw-v11-sensitive');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({
        name: 'v11-sensitive',
        author: HUMAN,
      });
      expect(store.getRuntimePragmas().secureDelete).toBe(1);

      const stored = svc.putSensitivePayload({
        workspaceId: workspace.id,
        payloadText: SENTINEL,
        mediaType: 'text/plain',
        idempotencyKey: 'store-payload',
        author: HUMAN,
      });
      expect(stored.id).toMatch(/^sp_/);
      expect(stored.contentSha256).toMatch(/^[a-f0-9]{64}$/);
      expect(stored.uri).toBe(`sensitive://${stored.id}`);
      expect(stored.status).toBe('active');
      expect(Object.keys(stored).sort()).toEqual([
        'contentSha256',
        'createdAt',
        'id',
        'mediaType',
        'status',
        'uri',
        'workspaceId',
      ]);
      expect(JSON.stringify(stored)).not.toContain(SENTINEL);

      const replayedStore = svc.putSensitivePayload({
        workspaceId: workspace.id,
        payloadText: SENTINEL,
        mediaType: 'text/plain',
        idempotencyKey: 'store-payload',
        author: HUMAN,
      });
      expect(replayedStore.id).toBe(stored.id);
      expect(() =>
        svc.putSensitivePayload({
          workspaceId: workspace.id,
          payloadText: `${SENTINEL}-other`,
          mediaType: 'text/plain',
          idempotencyKey: 'store-payload',
          author: HUMAN,
        }),
      ).toThrow(IdempotencyMismatchError);

      const applied = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        idempotencyKey: 'reference-payload',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'P1',
            statement: 'Use the externally stored release evidence',
            sourceRefs: [
              {
                id: `sensitive:${stored.id}`,
                uri: stored.uri,
                contentSha256: stored.contentSha256,
              },
            ],
          }),
        ],
      });
      expect(applied.commit.id).toMatch(/^[a-f0-9]{64}$/);

      const active = svc.getSensitivePayload({
        workspaceId: workspace.id,
        payloadId: stored.id,
      });
      expect(active.payloadText).toBe(SENTINEL);
      expect(active.status).toBe('active');
      const metadata = svc.listSensitivePayloads({ workspaceId: workspace.id });
      expect(metadata).toHaveLength(1);
      expect('payloadText' in metadata[0]!).toBe(false);
      expect(JSON.stringify(metadata)).not.toContain(SENTINEL);

      expect(() =>
        svc.eraseSensitivePayload({
          workspaceId: workspace.id,
          payloadId: stored.id,
          reason: 'retention window elapsed',
          idempotencyKey: 'agent-erase',
          author: AGENT,
        }),
      ).toThrow(AuthorizationError);
      expect(
        svc.getSensitivePayload({ workspaceId: workspace.id, payloadId: stored.id }).payloadText,
      ).toBe(SENTINEL);

      const erased = svc.eraseSensitivePayload({
        workspaceId: workspace.id,
        payloadId: stored.id,
        reason: 'retention window elapsed',
        idempotencyKey: 'human-erase',
        author: HUMAN,
      });
      expect(erased).toMatchObject({
        id: stored.id,
        workspaceId: workspace.id,
        contentSha256: stored.contentSha256,
        status: 'erased',
        erasureReason: 'retention window elapsed',
        walTruncated: true,
      });
      expect(JSON.stringify(erased)).not.toContain(SENTINEL);

      const erasedRecord = svc.getSensitivePayload({
        workspaceId: workspace.id,
        payloadId: stored.id,
      });
      expect(erasedRecord.status).toBe('erased');
      expect(erasedRecord.payloadText).toBeNull();
      expect(erasedRecord.erasedAt).toBe(erased.erasedAt);
      expect(svc.listSensitivePayloads({ workspaceId: workspace.id, status: 'active' })).toEqual([]);

      const replayedErase = svc.eraseSensitivePayload({
        workspaceId: workspace.id,
        payloadId: stored.id,
        reason: 'retention window elapsed',
        idempotencyKey: 'human-erase',
        author: HUMAN,
      });
      expect(replayedErase).toMatchObject({ status: 'erased', walTruncated: true });
      expect(() =>
        svc.eraseSensitivePayload({
          workspaceId: workspace.id,
          payloadId: stored.id,
          reason: 'different reason',
          idempotencyKey: 'human-erase',
          author: HUMAN,
        }),
      ).toThrow(IdempotencyMismatchError);
      expect(() =>
        svc.eraseSensitivePayload({
          workspaceId: workspace.id,
          payloadId: stored.id,
          reason: 'retention window elapsed',
          idempotencyKey: 'erase-again',
          author: HUMAN,
        }),
      ).toThrow(InvalidStateError);

      expect(JSON.stringify(svc.listAuditEvents({ workspaceId: workspace.id }))).not.toContain(
        SENTINEL,
      );
      expect(svc.recoverWorkspace({ workspaceId: workspace.id }).ok).toBe(true);

      const raw = new DatabaseSync(dbPath);
      try {
        const payloadRow = raw
          .prepare('SELECT payload_text, status FROM sensitive_payloads WHERE id = ?')
          .get(stored.id) as { payload_text: string | null; status: string };
        expect(payloadRow).toEqual({ payload_text: null, status: 'erased' });
        const idempotencyJson = raw
          .prepare('SELECT result_json FROM idempotency WHERE workspace_id = ?')
          .all(workspace.id);
        expect(JSON.stringify(idempotencyJson)).not.toContain(SENTINEL);
        const objectJson = raw.prepare('SELECT payload_json FROM objects').all();
        expect(JSON.stringify(objectJson)).not.toContain(SENTINEL);

        expect(() =>
          raw
            .prepare(
              "UPDATE sensitive_payloads SET status = 'active', payload_text = ? WHERE id = ?",
            )
            .run(SENTINEL, stored.id),
        ).toThrow(/IMMUTABLE/);
        expect(() =>
          raw
            .prepare("UPDATE sensitive_payloads SET content_sha256 = 'deadbeef' WHERE id = ?")
            .run(stored.id),
        ).toThrow(/IMMUTABLE/);
        expect(() =>
          raw.prepare('DELETE FROM sensitive_payloads WHERE id = ?').run(stored.id),
        ).toThrow(/IMMUTABLE/);
      } finally {
        raw.close();
      }

      store.checkpointTruncate();
      expect(fileContains(dbPath, SENTINEL)).toBe(false);
      expect(fileContains(`${dbPath}-wal`, SENTINEL)).toBe(false);
    } finally {
      store.close();
    }
  });
});
