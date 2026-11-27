import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestEnv, disposeTestEnv, HUMAN, knowledgeInput } from './helpers/b1-env.js';

afterEach(disposeTestEnv);

describe('merge_reviews is append-only at the SQLite level', () => {
  it('rejects raw UPDATE and DELETE through IMMUTABLE triggers', () => {
    const env = createTestEnv('vaw-reviews-immutable');
    try {
      const { workspace, rootCommit } = env.svc.initWorkspace({ name: 'reviews', author: HUMAN });
      env.svc.forkBranch({
        workspaceId: workspace.id,
        fromCommitId: rootCommit.id,
        branchName: 'feature',
        author: HUMAN,
      });
      const feature = env.svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'feature',
        expectedHead: rootCommit.id,
        idempotencyKey: 'feature',
        author: HUMAN,
        revisions: [knowledgeInput({ logicalId: 'D-feature', statement: 'Ship the feature' })],
      });
      const proposal = env.svc.prepareMerge({
        workspaceId: workspace.id,
        sourceBranch: 'feature',
        targetBranch: 'main',
        expectedSourceHead: feature.commit.id,
        expectedTargetHead: rootCommit.id,
        idempotencyKey: 'prepare',
        author: HUMAN,
      });
      const review = env.svc.reviewMergeProposal({
        workspaceId: workspace.id,
        proposalId: proposal.id,
        expectedProposalDigest: proposal.proposalDigest,
        decision: 'approve',
        reviewer: HUMAN,
        idempotencyKey: 'approve',
      });

      const db = new DatabaseSync(env.dbPath);
      try {
        expect(() =>
          db.prepare("UPDATE merge_reviews SET decision = 'request_changes' WHERE id = ?").run(review.review.id),
        ).toThrow(/IMMUTABLE:/);
        expect(() => db.prepare('DELETE FROM merge_reviews WHERE id = ?').run(review.review.id)).toThrow(
          /IMMUTABLE:/,
        );
        const row = db
          .prepare('SELECT decision, reviewer_json FROM merge_reviews WHERE id = ?')
          .get(review.review.id) as { decision: string; reviewer_json: string } | undefined;
        expect(row?.decision).toBe('approve');
        expect(JSON.parse(row!.reviewer_json).kind).toBe('human');
      } finally {
        db.close();
      }
    } finally {
      env.store.close();
    }
  });
});
