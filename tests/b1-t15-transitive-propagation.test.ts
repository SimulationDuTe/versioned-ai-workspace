import { afterEach, describe, expect, it } from 'vitest';
import { createTestEnv, disposeTestEnv, HUMAN, knowledgeInput } from './helpers/b1-env.js';

afterEach(disposeTestEnv);

describe('T15: upstream fact invalidation with 3+ levels of transitive dependencies', () => {
  it('propagates needs_review to the deepest dependent and reports exact impact depth', () => {
    const { store, svc } = createTestEnv('vaw-t15');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 't15', author: HUMAN });
      const seed = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        idempotencyKey: 't15-seed',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'F1',
            kind: 'fact',
            statement: 'Baseline latency is 40ms on the shared cluster',
          }),
          knowledgeInput({
            logicalId: 'F2',
            kind: 'fact',
            statement: 'The SLO budget assumes 40ms baseline latency',
            dependsOn: [{ logicalId: 'F1' }],
          }),
          knowledgeInput({
            logicalId: 'D1',
            kind: 'decision',
            statement: 'Choose the 3-node topology based on the derived SLO budget',
            dependsOn: [{ logicalId: 'F2' }],
          }),
          knowledgeInput({
            logicalId: 'D2',
            kind: 'decision',
            statement: 'Enable aggressive autoscaling sized from the 3-node topology',
            dependsOn: [{ logicalId: 'D1' }],
          }),
        ],
      });

      svc.markSourceFreshness({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: seed.commit.id,
        idempotencyKey: 't15-invalidate',
        author: HUMAN,
        logicalId: 'F1',
        freshness: 'fact_invalidated',
        note: 'the benchmark source was retracted',
      });

      const records = svc.listKnowledgeAt({ workspaceId: workspace.id, ref: 'main' }).records;
      const byId = new Map(records.map((record) => [record.identity.logicalId, record]));
      expect(byId.get('F1')?.sourceFreshness).toBe('fact_invalidated');
      expect(byId.get('F2')?.status).toBe('needs_review');
      expect(byId.get('D1')?.status).toBe('needs_review');
      expect(byId.get('D2')?.status).toBe('needs_review');
      expect(byId.get('D2')?.statusReason).toContain('upstream D1 is needs_review');

      const impact = svc.getDependencyImpact({
        workspaceId: workspace.id,
        ref: 'main',
        logicalId: 'F1',
      });
      expect(impact.impacted.map((entry) => [entry.logicalId, entry.depth])).toEqual([
        ['F2', 1],
        ['D1', 2],
        ['D2', 3],
      ]);
      expect(impact.impacted.every((entry) => entry.status === 'needs_review')).toBe(true);
    } finally {
      store.close();
    }
  });

  it('keeps source_unavailable distinct from fact_invalidated and does not invalidate downstream', () => {
    const { store, svc } = createTestEnv('vaw-t15b');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 't15b', author: HUMAN });
      const seed = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        idempotencyKey: 't15b-seed',
        author: HUMAN,
        revisions: [
          knowledgeInput({ logicalId: 'F1', kind: 'fact', statement: 'Upstream document A says X' }),
          knowledgeInput({
            logicalId: 'D1',
            kind: 'decision',
            statement: 'Follow X because document A says so',
            dependsOn: [{ logicalId: 'F1' }],
          }),
        ],
      });

      svc.markSourceFreshness({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: seed.commit.id,
        idempotencyKey: 't15b-unavailable',
        author: HUMAN,
        logicalId: 'F1',
        freshness: 'source_unavailable',
        note: 'external link temporarily unreachable',
      });

      const byId = new Map(
        svc.listKnowledgeAt({ workspaceId: workspace.id, ref: 'main' }).records.map((record) => [
          record.identity.logicalId,
          record,
        ]),
      );
      expect(byId.get('F1')?.sourceFreshness).toBe('source_unavailable');
      expect(byId.get('F1')?.status).toBe('accepted');
      expect(byId.get('D1')?.status).toBe('accepted');
    } finally {
      store.close();
    }
  });

  it('detects dependency cycles and terminates without hanging', () => {
    const { store, svc } = createTestEnv('vaw-t15c');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 't15c', author: HUMAN });
      svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        idempotencyKey: 't15c-seed',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'A',
            statement: 'A depends on B',
            dependsOn: [{ logicalId: 'B' }],
          }),
          knowledgeInput({
            logicalId: 'B',
            statement: 'B depends on A',
            dependsOn: [{ logicalId: 'A' }],
          }),
        ],
      });
      const records = svc.listKnowledgeAt({ workspaceId: workspace.id, ref: 'main' }).records;
      expect(records.map((record) => record.status)).toEqual(['needs_review', 'needs_review']);
      const impact = svc.getDependencyImpact({
        workspaceId: workspace.id,
        ref: 'main',
        logicalId: 'A',
      });
      expect(impact.impacted.map((entry) => entry.logicalId)).toEqual(['B']);
    } finally {
      store.close();
    }
  });
});
