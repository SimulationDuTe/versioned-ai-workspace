import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestEnv, disposeTestEnv, HUMAN, knowledgeInput } from './helpers/b1-env.js';

afterEach(disposeTestEnv);

describe('B2 T21: FTS5 versioned search safety and visibility', () => {
  it('safely matches C++, env:prod, foo-bar and malformed quotes, and never leaks invisible branch records', () => {
    const { store, svc } = createTestEnv('vaw-b2-t21');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 'b2-t21', author: HUMAN });
      const seed = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        idempotencyKey: 't21-seed',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'D-cpp',
            statement: 'Adopt C++20 coroutines for the runtime scheduler',
          }),
          knowledgeInput({
            logicalId: 'D-env',
            statement: 'Deploy env:prod with foo-bar flags enabled',
            tags: ['ops'],
          }),
        ],
      });

      svc.forkBranch({
        workspaceId: workspace.id,
        fromCommitId: seed.commit.id,
        branchName: 'experimental',
        author: HUMAN,
      });
      const experimental = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'experimental',
        expectedHead: seed.commit.id,
        idempotencyKey: 't21-exp',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'D-hidden',
            statement: 'Experimental-only-cache-marker must stay invisible',
          }),
        ],
      });

      const cpp = svc.searchAt({
        workspaceId: workspace.id,
        ref: 'main',
        query: 'C++',
      });
      expect(cpp.hits.map((hit) => hit.logicalId)).toContain('D-cpp');

      const env = svc.searchAt({
        workspaceId: workspace.id,
        ref: 'main',
        query: 'env:prod',
      });
      expect(env.hits.map((hit) => hit.logicalId)).toContain('D-env');

      const dash = svc.searchAt({
        workspaceId: workspace.id,
        ref: 'main',
        query: 'foo-bar',
      });
      expect(dash.hits.map((hit) => hit.logicalId)).toContain('D-env');

      expect(() =>
        svc.searchAt({
          workspaceId: workspace.id,
          ref: 'main',
          query: '"unbalanced (quote: ) AND NOT',
        }),
      ).not.toThrow();
      expect(
        svc.searchAt({ workspaceId: workspace.id, ref: 'main', query: '   ' }).hits,
      ).toHaveLength(0);

      expect(
        svc.searchAt({ workspaceId: workspace.id, ref: 'main', query: 'Experimental-only-cache-marker' })
          .hits,
      ).toHaveLength(0);
      expect(
        svc.searchAt({
          workspaceId: workspace.id,
          ref: experimental.commit.id,
          query: 'Experimental-only-cache-marker',
        }).hits.map((hit) => hit.logicalId),
      ).toEqual(['D-hidden']);

      // Status and kind filters apply after visibility resolution.
      expect(
        svc.searchAt({
          workspaceId: workspace.id,
          ref: 'main',
          query: 'C++',
          kinds: ['fact'],
        }).hits,
      ).toHaveLength(0);
      expect(
        svc.searchAt({
          workspaceId: workspace.id,
          ref: 'main',
          query: 'C++',
          statuses: ['deprecated'],
        }).hits,
      ).toHaveLength(0);
      expect(
        svc.searchAt({ workspaceId: workspace.id, ref: 'main', query: 'C++', limit: 1 }).hits,
      ).toHaveLength(1);

      // After integrating the exploration branch the record becomes visible at main.
      const proposal = svc.prepareMerge({
        workspaceId: workspace.id,
        sourceBranch: 'experimental',
        targetBranch: 'main',
        expectedSourceHead: experimental.commit.id,
        expectedTargetHead: seed.commit.id,
        idempotencyKey: 't21-prepare',
        author: HUMAN,
      });
      svc.reviewMergeProposal({
        workspaceId: workspace.id,
        proposalId: proposal.id,
        expectedProposalDigest: proposal.proposalDigest,
        decision: 'approve',
        reviewer: HUMAN,
        idempotencyKey: 't21-approve',
      });
      svc.executeMerge({
        workspaceId: workspace.id,
        proposalId: proposal.id,
        expectedTargetHead: seed.commit.id,
        expectedProposalDigest: proposal.proposalDigest,
        idempotencyKey: 't21-merge',
        author: HUMAN,
      });
      expect(
        svc.searchAt({
          workspaceId: workspace.id,
          ref: 'main',
          query: 'Experimental-only-cache-marker',
        }).hits.map((hit) => hit.logicalId),
      ).toEqual(['D-hidden']);

      expect(store.rebuildSearchIndex()).toBeGreaterThan(0);
      expect(
        svc.searchAt({ workspaceId: workspace.id, ref: 'main', query: 'C++' }).hits.map(
          (hit) => hit.logicalId,
        ),
      ).toContain('D-cpp');
    } finally {
      store.close();
    }
  });

  it('keeps historical commits isolated, preserves old top-K under future pressure and indexes revisions once', () => {
    const { dbPath, store, svc } = createTestEnv('vaw-b2-t21-history');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 'b2-t21-history', author: HUMAN });
      const old = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        idempotencyKey: 'history-old',
        author: HUMAN,
        revisions: [
          knowledgeInput({ logicalId: 'OLD-A', statement: 'historical-marker alpha from the old commit' }),
          knowledgeInput({ logicalId: 'OLD-B', statement: 'historical-marker beta from the old commit' }),
        ],
      });
      const oldRevisionIds = svc
        .listKnowledgeAt({ workspaceId: workspace.id, ref: old.commit.id })
        .records.map((record) => record.revisionId);

      svc.forkBranch({
        workspaceId: workspace.id,
        fromCommitId: old.commit.id,
        branchName: 'future',
        author: HUMAN,
      });
      svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'future',
        expectedHead: old.commit.id,
        idempotencyKey: 'history-future',
        author: HUMAN,
        revisions: Array.from({ length: 10 }, (_, index) =>
          knowledgeInput({
            logicalId: `FUT-${String(index).padStart(2, '0')}`,
            statement: `historical-marker future sibling result ${index}`,
          }),
        ),
      });
      let head = old.commit.id;
      for (let batch = 0; batch < 2; batch += 1) {
        const applied = svc.applyExplicitRevision({
          workspaceId: workspace.id,
          branch: 'main',
          expectedHead: head,
          idempotencyKey: `history-main-${batch}`,
          author: HUMAN,
          revisions: Array.from({ length: 6 }, (_, index) =>
            knowledgeInput({
              logicalId: `FUT-M${batch}-${String(index).padStart(2, '0')}`,
              statement: `historical-marker future main result ${batch}-${index}`,
            }),
          ),
        });
        head = applied.commit.id;
      }

      const atOld = svc.searchAt({
        workspaceId: workspace.id,
        ref: old.commit.id,
        query: 'historical-marker',
        limit: 20,
      });
      expect(atOld.hits.map((hit) => hit.logicalId).sort()).toEqual(['OLD-A', 'OLD-B']);
      expect(atOld.hits.every((hit) => oldRevisionIds.includes(hit.revisionId))).toBe(true);

      const oldTop2 = svc.searchAt({
        workspaceId: workspace.id,
        ref: old.commit.id,
        query: 'historical-marker',
        limit: 2,
      });
      expect(oldTop2.hits).toHaveLength(2);
      expect(oldTop2.hits.map((hit) => hit.logicalId).sort()).toEqual(['OLD-A', 'OLD-B']);

      expect(
        svc
          .searchAt({ workspaceId: workspace.id, ref: 'main', query: 'historical-marker', limit: 20 })
          .hits.length,
      ).toBeGreaterThan(2);

      const db = new DatabaseSync(dbPath);
      try {
        const rows = db
          .prepare('SELECT COUNT(*) AS count FROM knowledge_revision_fts WHERE revision_id = ?')
          .all(oldRevisionIds[0]!) as Array<{ count: number }>;
        expect(rows[0]!.count).toBe(1);
      } finally {
        db.close();
      }
    } finally {
      store.close();
    }
  });
});
