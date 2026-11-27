import { afterEach, describe, expect, it } from 'vitest';
import { createTestEnv, disposeTestEnv, HUMAN, knowledgeInput } from './helpers/b1-env.js';

afterEach(disposeTestEnv);

describe('T14: same slotKey but different scopeKey (env:prod vs env:mobile)', () => {
  it('does not report a conflict and keeps both scoped records independently after merge', () => {
    const { store, svc } = createTestEnv('vaw-t14');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 't14', author: HUMAN });
      svc.forkBranch({
        workspaceId: workspace.id,
        fromCommitId: rootCommit.id,
        branchName: 'branch-prod',
        author: HUMAN,
      });
      svc.forkBranch({
        workspaceId: workspace.id,
        fromCommitId: rootCommit.id,
        branchName: 'branch-mobile',
        author: HUMAN,
      });

      const prod = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'branch-prod',
        expectedHead: rootCommit.id,
        idempotencyKey: 't14-prod',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'D-cache-prod',
            slotKey: 'decision/cache',
            scopeKey: 'env:prod',
            statement: 'Use Redis Cluster for production caching',
          }),
        ],
      });
      const mobile = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'branch-mobile',
        expectedHead: rootCommit.id,
        idempotencyKey: 't14-mobile',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'D-cache-mobile',
            slotKey: 'decision/cache',
            scopeKey: 'env:mobile',
            statement: 'Use an in-process LRU cache for mobile clients',
          }),
        ],
      });

      const proposal = svc.prepareMerge({
        workspaceId: workspace.id,
        sourceBranch: 'branch-mobile',
        targetBranch: 'branch-prod',
        expectedSourceHead: mobile.commit.id,
        expectedTargetHead: prod.commit.id,
        idempotencyKey: 't14-prepare',
        author: HUMAN,
      });
      expect(proposal.state).toBe('ready');
      expect(proposal.conflicts).toEqual([]);

      svc.reviewMergeProposal({
        workspaceId: workspace.id,
        proposalId: proposal.id,
        expectedProposalDigest: proposal.proposalDigest,
        decision: 'approve',
        reviewer: HUMAN,
        idempotencyKey: 't14-approve',
      });
      svc.executeMerge({
        workspaceId: workspace.id,
        proposalId: proposal.id,
        expectedTargetHead: prod.commit.id,
        expectedProposalDigest: proposal.proposalDigest,
        idempotencyKey: 't14-merge',
        author: HUMAN,
      });

      const records = svc.listKnowledgeAt({
        workspaceId: workspace.id,
        ref: 'branch-prod',
        filter: { slotKey: 'decision/cache' },
      }).records;
      expect(records).toHaveLength(2);
      const byScope = new Map(records.map((record) => [record.identity.scopeKey, record]));
      expect(byScope.get('env:prod')?.identity.logicalId).toBe('D-cache-prod');
      expect(byScope.get('env:mobile')?.identity.logicalId).toBe('D-cache-mobile');
      expect(byScope.get('env:prod')?.statement).not.toBe(byScope.get('env:mobile')?.statement);
      expect(byScope.get('env:prod')?.status).toBe('accepted');
      expect(byScope.get('env:mobile')?.status).toBe('accepted');
    } finally {
      store.close();
    }
  });
});
