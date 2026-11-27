import { afterEach, describe, expect, it } from 'vitest';
import { AuthorizationError, ProposalStaleError } from '@vaw/core';
import { AGENT, createTestEnv, disposeTestEnv, HUMAN, knowledgeInput } from './helpers/b1-env.js';

afterEach(disposeTestEnv);

function setupProtectedConflict(prefix: string) {
  const env = createTestEnv(prefix);
  const { workspace, rootCommit } = env.svc.initWorkspace({ name: prefix, author: HUMAN });
  const seeded = env.svc.applyExplicitRevision({
    workspaceId: workspace.id,
    branch: 'main',
    expectedHead: rootCommit.id,
    idempotencyKey: 'seed',
    author: HUMAN,
    revisions: [
      knowledgeInput({
        logicalId: 'D1',
        slotKey: 'decision/storage-engine',
        scopeKey: 'env:prod',
        statement: 'Use SQLite',
      }),
    ],
  });
  env.svc.forkBranch({
    workspaceId: workspace.id,
    fromCommitId: seeded.commit.id,
    branchName: 'feature',
    author: HUMAN,
  });
  const feature = env.svc.applyExplicitRevision({
    workspaceId: workspace.id,
    branch: 'feature',
    expectedHead: seeded.commit.id,
    idempotencyKey: 'feature',
    author: HUMAN,
    revisions: [
      knowledgeInput({
        logicalId: 'D2',
        slotKey: 'decision/storage-engine',
        scopeKey: 'env:prod',
        statement: 'Use PostgreSQL',
      }),
    ],
  });
  const proposal = env.svc.prepareMerge({
    workspaceId: workspace.id,
    sourceBranch: 'feature',
    targetBranch: 'main',
    expectedSourceHead: feature.commit.id,
    expectedTargetHead: seeded.commit.id,
    idempotencyKey: 'prepare',
    author: HUMAN,
  });
  const conflict = proposal.conflicts.find((entry) => entry.type === 'slot_conflict');
  if (!conflict) throw new Error('expected a slot conflict');
  return { ...env, workspace, seeded, feature, proposal, conflict };
}

describe('Protected merge review and conflict resolution require a human principal', () => {
  it('rejects agent approval and agent conflict resolution on a protected target', () => {
    const env = setupProtectedConflict('vaw-auth-human');
    try {
      expect(env.proposal.state).toBe('changes_requested');

      expect(() =>
        env.svc.reviewMergeProposal({
          workspaceId: env.workspace.id,
          proposalId: env.proposal.id,
          expectedProposalDigest: env.proposal.proposalDigest,
          decision: 'approve',
          reviewer: AGENT,
          idempotencyKey: 'agent-approve',
        }),
      ).toThrow(AuthorizationError);

      expect(() =>
        env.svc.resolveMergeConflict({
          workspaceId: env.workspace.id,
          proposalId: env.proposal.id,
          conflictId: env.conflict.id,
          chosen: 'both',
          idempotencyKey: 'agent-resolve',
          author: AGENT,
        }),
      ).toThrow(AuthorizationError);

      const resolved = env.svc.resolveMergeConflict({
        workspaceId: env.workspace.id,
        proposalId: env.proposal.id,
        conflictId: env.conflict.id,
        chosen: 'both',
        idempotencyKey: 'human-resolve',
        author: HUMAN,
      });
      expect(resolved.state).toBe('ready');
      expect(resolved.conflicts[0]?.resolution?.resolvedBy.kind).toBe('human');
    } finally {
      env.store.close();
    }
  });

  it('refuses conflict resolution after the target head moved and marks the proposal stale', () => {
    const env = setupProtectedConflict('vaw-auth-stale');
    try {
      const moved = env.svc.applyExplicitRevision({
        workspaceId: env.workspace.id,
        branch: 'main',
        expectedHead: env.seeded.commit.id,
        idempotencyKey: 'move-main',
        author: HUMAN,
        revisions: [knowledgeInput({ logicalId: 'D-main-later', statement: 'Add a later note' })],
      });

      expect(() =>
        env.svc.resolveMergeConflict({
          workspaceId: env.workspace.id,
          proposalId: env.proposal.id,
          conflictId: env.conflict.id,
          chosen: 'both',
          idempotencyKey: 'resolve-after-move',
          author: HUMAN,
        }),
      ).toThrow(ProposalStaleError);

      expect(env.store.getMergeProposal(env.proposal.id)?.state).toBe('stale');
      expect(env.store.getRef(env.workspace.id, 'main')?.headCommitId).toBe(moved.commit.id);
    } finally {
      env.store.close();
    }
  });
});
