import { afterEach, describe, expect, it } from 'vitest';
import { InvalidStateError } from '@vaw/core';
import { createTestEnv, disposeTestEnv, HUMAN, knowledgeInput } from './helpers/b1-env.js';

afterEach(disposeTestEnv);

describe('T06: upstream assumption deprecated with explicit dependsOn', () => {
  it('forces downstream into needs_review, rejects re-verify without a valid premise, and re-enters review on premise drift', () => {
    const { store, svc } = createTestEnv('vaw-t06');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 't06', author: HUMAN });
      const seed = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        idempotencyKey: 't06-seed',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'F1',
            kind: 'fact',
            status: 'accepted',
            statement: 'The upstream benchmark ran on 8 vCPU / 32GB RAM',
          }),
          knowledgeInput({
            logicalId: 'D1',
            kind: 'decision',
            status: 'accepted',
            statement: 'Adopt the in-memory cache sized from the upstream benchmark',
            dependsOn: [{ logicalId: 'F1' }],
          }),
        ],
      });

      const deprecatedUpstream = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: seed.commit.id,
        idempotencyKey: 't06-deprecate',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'F1',
            kind: 'fact',
            status: 'deprecated',
            statement: 'The upstream benchmark is withdrawn and must not be used',
          }),
        ],
      });

      const after = svc.listKnowledgeAt({
        workspaceId: workspace.id,
        ref: 'main',
        filter: { logicalId: 'D1' },
      });
      expect(after.records).toHaveLength(1);
      expect(after.records[0]!.status).toBe('needs_review');
      expect(after.records[0]!.statusReason).toContain('upstream F1 is deprecated');

      // Re-verification cannot succeed while the upstream premise is still deprecated.
      expect(() =>
        svc.reverifyRecord({
          workspaceId: workspace.id,
          branch: 'main',
          expectedHead: deprecatedUpstream.commit.id,
          idempotencyKey: 't06-reverify-blocked',
          author: HUMAN,
          logicalId: 'D1',
          basis: 'We rechecked the cache sizing independently',
        }),
      ).toThrow(InvalidStateError);

      // Restore the upstream fact first, then re-verify the downstream decision with basis + pins.
      const restored = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: deprecatedUpstream.commit.id,
        idempotencyKey: 't06-restore-f1',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'F1',
            kind: 'fact',
            status: 'accepted',
            statement: 'The benchmark was re-run on the same host and is valid again',
          }),
        ],
      });
      const revived = svc.reverifyRecord({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: restored.commit.id,
        idempotencyKey: 't06-reverify-d1',
        author: HUMAN,
        logicalId: 'D1',
        basis: 'Cache sizing reconfirmed against the re-validated benchmark',
      });
      const revivedRecord = revived.records.find((record) => record.identity.logicalId === 'D1');
      expect(revivedRecord?.status).toBe('accepted');
      expect(Object.keys(revivedRecord?.lastReverification?.premiseRevisionPins ?? {})).toEqual(['F1']);
      expect(revivedRecord?.lastReverification?.basis).toContain('reconfirmed');

      // Any later upstream revision must invalidate the pin and push D1 back to needs_review.
      svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: revived.commit.id,
        idempotencyKey: 't06-premise-drift',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'F1',
            kind: 'fact',
            status: 'accepted',
            statement: 'The benchmark was re-run again with a different CPU profile',
          }),
        ],
      });
      const drifted = svc.listKnowledgeAt({
        workspaceId: workspace.id,
        ref: 'main',
        filter: { logicalId: 'D1' },
      });
      expect(drifted.records[0]!.status).toBe('needs_review');
      expect(drifted.records[0]!.statusReason).toContain('drifted');

      expect(store.getRef(workspace.id, 'main')?.headCommitId).toBeTruthy();
    } finally {
      store.close();
    }
  });
});
