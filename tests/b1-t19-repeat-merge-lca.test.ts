import { afterEach, describe, expect, it } from 'vitest';
import { createTestEnv, disposeTestEnv, HUMAN, knowledgeInput } from './helpers/b1-env.js';

afterEach(disposeTestEnv);

describe('T19: repeated Context Squash Merge of the same exploration branch', () => {
  it('advances the merge-base to the last merged source head and never re-introduces integrated changes', () => {
    const { store, svc } = createTestEnv('vaw-t19');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 't19', author: HUMAN });
      const seed = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        idempotencyKey: 't19-seed',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'D-storage',
            slotKey: 'decision/storage-engine',
            statement: 'Start with SQLite as the default storage engine',
          }),
        ],
      });

      svc.forkBranch({
        workspaceId: workspace.id,
        fromCommitId: seed.commit.id,
        branchName: 'explore',
        author: HUMAN,
      });

      const firstChange = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'explore',
        expectedHead: seed.commit.id,
        idempotencyKey: 't19-first',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'D-storage',
            slotKey: 'decision/storage-engine',
            statement: 'Switch to PostgreSQL after the benchmark',
          }),
        ],
      });
      const firstSourceHead = firstChange.commit.id;

      const firstProposal = svc.prepareMerge({
        workspaceId: workspace.id,
        sourceBranch: 'explore',
        targetBranch: 'main',
        expectedSourceHead: firstSourceHead,
        expectedTargetHead: seed.commit.id,
        idempotencyKey: 't19-prepare-1',
        author: HUMAN,
      });
      expect(firstProposal.baseCommitId).toBe(seed.commit.id);
      svc.reviewMergeProposal({
        workspaceId: workspace.id,
        proposalId: firstProposal.id,
        expectedProposalDigest: firstProposal.proposalDigest,
        decision: 'approve',
        reviewer: HUMAN,
        idempotencyKey: 't19-approve-1',
      });
      const firstMerge = svc.executeMerge({
        workspaceId: workspace.id,
        proposalId: firstProposal.id,
        expectedTargetHead: seed.commit.id,
        expectedProposalDigest: firstProposal.proposalDigest,
        idempotencyKey: 't19-merge-1',
        author: HUMAN,
      });
      expect(firstMerge.commit.parents).toEqual([seed.commit.id, firstSourceHead]);
      const firstMergedRecord = svc.getKnowledgeRecord({
        workspaceId: workspace.id,
        ref: 'main',
        logicalId: 'D-storage',
      });
      expect(firstMergedRecord?.statement).toContain('PostgreSQL');

      // Explore continues from the same branch with a new, disjoint decision.
      const secondChange = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'explore',
        expectedHead: firstSourceHead,
        idempotencyKey: 't19-second',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'D-cache',
            slotKey: 'decision/cache',
            statement: 'Use Redis for the cache tier',
          }),
        ],
      });

      const secondProposal = svc.prepareMerge({
        workspaceId: workspace.id,
        sourceBranch: 'explore',
        targetBranch: 'main',
        expectedSourceHead: secondChange.commit.id,
        expectedTargetHead: firstMerge.commit.id,
        idempotencyKey: 't19-prepare-2',
        author: HUMAN,
      });
      expect(secondProposal.baseCommitId).toBe(firstSourceHead);
      expect(secondProposal.conflicts).toEqual([]);

      svc.reviewMergeProposal({
        workspaceId: workspace.id,
        proposalId: secondProposal.id,
        expectedProposalDigest: secondProposal.proposalDigest,
        decision: 'approve',
        reviewer: HUMAN,
        idempotencyKey: 't19-approve-2',
      });
      const secondMerge = svc.executeMerge({
        workspaceId: workspace.id,
        proposalId: secondProposal.id,
        expectedTargetHead: firstMerge.commit.id,
        expectedProposalDigest: secondProposal.proposalDigest,
        idempotencyKey: 't19-merge-2',
        author: HUMAN,
      });
      expect(secondMerge.commit.parents).toEqual([firstMerge.commit.id, secondChange.commit.id]);

      const diff = svc.diff({
        from: { workspaceId: workspace.id, ref: firstMerge.commit.id },
        to: { workspaceId: workspace.id, ref: secondMerge.commit.id },
      });
      expect(diff.changes.map((change) => [change.logicalId, change.changeType])).toEqual([
        ['D-cache', 'added'],
      ]);

      const records = svc.listKnowledgeAt({ workspaceId: workspace.id, ref: 'main' }).records;
      expect(records.filter((record) => record.identity.logicalId === 'D-storage')).toHaveLength(1);
      expect(
        records.find((record) => record.identity.logicalId === 'D-storage')?.revisionId,
      ).toBe(firstMergedRecord?.revisionId);
      expect(
        records.find((record) => record.identity.logicalId === 'D-cache')?.statement,
      ).toContain('Redis');
    } finally {
      store.close();
    }
  });
});
