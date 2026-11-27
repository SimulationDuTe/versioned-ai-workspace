import { afterEach, describe, expect, it } from 'vitest';
import { InvalidStateError, MergeConflictError } from '@vaw/core';
import { createTestEnv, disposeTestEnv, HUMAN, knowledgeInput } from './helpers/b1-env.js';

afterEach(disposeTestEnv);

describe('T03: same logicalId modified to mutually exclusive values on A/B branches', () => {
  it('blocks silent merge with identity_conflict and refuses approval/execute', () => {
    const { store, svc } = createTestEnv('vaw-t03');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 't03', author: HUMAN });
      const seed = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        idempotencyKey: 't03-seed',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'D-storage',
            slotKey: 'decision/storage-engine',
            statement: 'Use SQLite as the storage engine',
          }),
        ],
      });

      svc.forkBranch({
        workspaceId: workspace.id,
        fromCommitId: seed.commit.id,
        branchName: 'branch-a',
        author: HUMAN,
      });
      svc.forkBranch({
        workspaceId: workspace.id,
        fromCommitId: seed.commit.id,
        branchName: 'branch-b',
        author: HUMAN,
      });

      const branchA = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'branch-a',
        expectedHead: seed.commit.id,
        idempotencyKey: 't03-a',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'D-storage',
            slotKey: 'decision/storage-engine',
            statement: 'Use PostgreSQL as the storage engine',
          }),
        ],
      });
      const branchB = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'branch-b',
        expectedHead: seed.commit.id,
        idempotencyKey: 't03-b',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'D-storage',
            slotKey: 'decision/storage-engine',
            statement: 'Use MySQL as the storage engine',
          }),
        ],
      });

      const proposal = svc.prepareMerge({
        workspaceId: workspace.id,
        sourceBranch: 'branch-b',
        targetBranch: 'branch-a',
        expectedSourceHead: branchB.commit.id,
        expectedTargetHead: branchA.commit.id,
        idempotencyKey: 't03-prepare',
        author: HUMAN,
      });

      expect(proposal.state).toBe('changes_requested');
      expect(proposal.baseCommitId).toBe(seed.commit.id);
      expect(proposal.conflicts.map((conflict) => conflict.type)).toContain('identity_conflict');
      const identity = proposal.conflicts.find((conflict) => conflict.type === 'identity_conflict');
      expect(identity?.severity).toBe('blocking');
      expect(identity?.logicalId).toBe('D-storage');

      expect(() =>
        svc.reviewMergeProposal({
          workspaceId: workspace.id,
          proposalId: proposal.id,
          expectedProposalDigest: proposal.proposalDigest,
          decision: 'approve',
          reviewer: HUMAN,
          idempotencyKey: 't03-approve',
        }),
      ).toThrow(MergeConflictError);

      expect(() =>
        svc.executeMerge({
          workspaceId: workspace.id,
          proposalId: proposal.id,
          expectedTargetHead: branchA.commit.id,
          expectedProposalDigest: proposal.proposalDigest,
          idempotencyKey: 't03-execute',
          author: HUMAN,
        }),
      ).toThrow(InvalidStateError);

      expect(store.getRef(workspace.id, 'branch-a')?.headCommitId).toBe(branchA.commit.id);
      expect(store.getRef(workspace.id, 'branch-b')?.headCommitId).toBe(branchB.commit.id);
    } finally {
      store.close();
    }
  });
});
