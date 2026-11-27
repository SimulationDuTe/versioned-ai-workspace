import { afterEach, describe, expect, it } from 'vitest';
import type { SemanticMatcher } from '@vaw/core';
import { createTestEnv, disposeTestEnv, HUMAN, knowledgeInput } from './helpers/b1-env.js';

afterEach(disposeTestEnv);

function setup(prefix: string, semanticMatcher?: SemanticMatcher) {
  const env = createTestEnv(prefix, semanticMatcher ? { semanticMatcher } : undefined);
  const { workspace, rootCommit } = env.svc.initWorkspace({ name: prefix, author: HUMAN });
  env.svc.forkBranch({ workspaceId: workspace.id, fromCommitId: rootCommit.id, branchName: 'left', author: HUMAN });
  env.svc.forkBranch({ workspaceId: workspace.id, fromCommitId: rootCommit.id, branchName: 'right', author: HUMAN });
  const left = env.svc.applyExplicitRevision({
    workspaceId: workspace.id,
    branch: 'left',
    expectedHead: rootCommit.id,
    idempotencyKey: 'left',
    author: HUMAN,
    revisions: [knowledgeInput({ logicalId: 'D-alpha', slotKey: 'decision/alpha', statement: 'Prefer alpha' })],
  });
  const right = env.svc.applyExplicitRevision({
    workspaceId: workspace.id,
    branch: 'right',
    expectedHead: rootCommit.id,
    idempotencyKey: 'right',
    author: HUMAN,
    revisions: [knowledgeInput({ logicalId: 'D-beta', slotKey: 'decision/beta', statement: 'Prefer beta' })],
  });
  return { env, workspace, left, right };
}

describe('Optional SemanticMatcher only raises review-required possible_conflict', () => {
  it('adds a review-required conflict but cannot force-merge or bypass human review', () => {
    const matcher: SemanticMatcher = {
      proposePossibleConflicts: (input) => {
        if (input.sourceChanged.some((r) => r.identity.logicalId === 'D-alpha')) {
          return [{ logicalId: 'D-alpha', otherLogicalId: 'D-beta', reason: 'same intent paraphrased' }];
        }
        return [];
      },
    };
    const { env, workspace, left, right } = setup('vaw-semantic-with', matcher);
    try {
      const proposal = env.svc.prepareMerge({
        workspaceId: workspace.id,
        sourceBranch: 'left',
        targetBranch: 'right',
        expectedSourceHead: left.commit.id,
        expectedTargetHead: right.commit.id,
        idempotencyKey: 'prepare',
        author: HUMAN,
      });

      expect(proposal.requiresReview).toBe(true);
      expect(proposal.conflicts).toHaveLength(1);
      expect(proposal.conflicts[0].type).toBe('possible_conflict');
      expect(proposal.conflicts[0].severity).toBe('review_required');
      expect([proposal.conflicts[0].logicalId, proposal.conflicts[0].otherLogicalId].sort()).toEqual([
        'D-alpha',
        'D-beta',
      ]);
      expect(proposal.state).toBe('ready');

      // The matcher cannot approve/merge on its own: a human decision is still required.
      const approved = env.svc.reviewMergeProposal({
        workspaceId: workspace.id,
        proposalId: proposal.id,
        expectedProposalDigest: proposal.proposalDigest,
        decision: 'approve',
        reviewer: HUMAN,
        idempotencyKey: 'approve',
      });
      const merged = env.svc.executeMerge({
        workspaceId: workspace.id,
        proposalId: proposal.id,
        expectedTargetHead: right.commit.id,
        expectedProposalDigest: approved.proposal.proposalDigest,
        idempotencyKey: 'merge',
        author: HUMAN,
      });
      expect(merged.proposal.state).toBe('merged');
      const records = env.svc.listKnowledgeAt({ workspaceId: workspace.id, ref: 'right' }).records;
      expect(records.map((record) => record.identity.logicalId).sort()).toEqual(['D-alpha', 'D-beta']);
    } finally {
      env.store.close();
    }
  });

  it('runs every core flow without any policy injected', () => {
    const { env, workspace, left, right } = setup('vaw-semantic-without');
    try {
      const proposal = env.svc.prepareMerge({
        workspaceId: workspace.id,
        sourceBranch: 'left',
        targetBranch: 'right',
        expectedSourceHead: left.commit.id,
        expectedTargetHead: right.commit.id,
        idempotencyKey: 'prepare',
        author: HUMAN,
      });
      expect(proposal.requiresReview).toBe(false);
      expect(proposal.conflicts).toEqual([]);
      expect(proposal.state).toBe('ready');
      const approved = env.svc.reviewMergeProposal({
        workspaceId: workspace.id,
        proposalId: proposal.id,
        expectedProposalDigest: proposal.proposalDigest,
        decision: 'approve',
        reviewer: HUMAN,
        idempotencyKey: 'approve',
      });
      expect(() =>
        env.svc.executeMerge({
          workspaceId: workspace.id,
          proposalId: proposal.id,
          expectedTargetHead: right.commit.id,
          expectedProposalDigest: 'sha256:bogus',
          idempotencyKey: 'merge-bad-digest',
          author: HUMAN,
        }),
      ).toThrow();
      const merged = env.svc.executeMerge({
        workspaceId: workspace.id,
        proposalId: proposal.id,
        expectedTargetHead: right.commit.id,
        expectedProposalDigest: approved.proposal.proposalDigest,
        idempotencyKey: 'merge',
        author: HUMAN,
      });
      expect(merged.proposal.state).toBe('merged');
    } finally {
      env.store.close();
    }
  });
});
