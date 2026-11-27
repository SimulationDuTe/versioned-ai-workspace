import { afterEach, describe, expect, it } from 'vitest';
import { createTestEnv, disposeTestEnv, HUMAN, knowledgeInput } from './helpers/b1-env.js';

afterEach(disposeTestEnv);

describe('T13: different logicalIds, same slotKey + scopeKey with mutually exclusive content', () => {
  it('raises a blocking slot_conflict but does not flag non-overlapping valid-time windows', () => {
    const { store, svc } = createTestEnv('vaw-t13');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 't13', author: HUMAN });

      svc.forkBranch({
        workspaceId: workspace.id,
        fromCommitId: rootCommit.id,
        branchName: 'target-a',
        author: HUMAN,
      });
      svc.forkBranch({
        workspaceId: workspace.id,
        fromCommitId: rootCommit.id,
        branchName: 'source-b',
        author: HUMAN,
      });

      const target = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'target-a',
        expectedHead: rootCommit.id,
        idempotencyKey: 't13-target',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'D1',
            slotKey: 'decision/storage-engine',
            scopeKey: 'env:prod',
            statement: 'Use PostgreSQL as the storage engine',
          }),
          knowledgeInput({
            logicalId: 'D4',
            slotKey: 'decision/cache',
            scopeKey: 'env:prod',
            statement: 'Use Redis 7 for the cache tier',
            validFrom: '2026-07-01T00:00:00.000Z',
            validUntil: '2026-12-31T23:59:59.000Z',
          }),
        ],
      });
      const source = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'source-b',
        expectedHead: rootCommit.id,
        idempotencyKey: 't13-source',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'D2',
            slotKey: 'decision/storage-engine',
            scopeKey: 'env:prod',
            statement: 'Use MySQL as the storage engine',
          }),
          knowledgeInput({
            logicalId: 'D3',
            slotKey: 'decision/cache',
            scopeKey: 'env:prod',
            statement: 'Use Memcached for the cache tier',
            validFrom: '2026-01-01T00:00:00.000Z',
            validUntil: '2026-06-30T23:59:59.000Z',
          }),
        ],
      });

      const proposal = svc.prepareMerge({
        workspaceId: workspace.id,
        sourceBranch: 'source-b',
        targetBranch: 'target-a',
        expectedSourceHead: source.commit.id,
        expectedTargetHead: target.commit.id,
        idempotencyKey: 't13-prepare',
        author: HUMAN,
      });

      expect(proposal.state).toBe('changes_requested');
      const slotConflicts = proposal.conflicts.filter((conflict) => conflict.type === 'slot_conflict');
      expect(slotConflicts).toHaveLength(1);
      expect([slotConflicts[0]!.logicalId, slotConflicts[0]!.otherLogicalId].sort()).toEqual([
        'D1',
        'D2',
      ]);
      expect(slotConflicts[0]!.severity).toBe('blocking');
      const timePair = proposal.conflicts.filter(
        (conflict) =>
          [conflict.logicalId, conflict.otherLogicalId].includes('D3') ||
          [conflict.logicalId, conflict.otherLogicalId].includes('D4'),
      );
      expect(timePair).toHaveLength(0);

      const resolved = svc.resolveMergeConflict({
        workspaceId: workspace.id,
        proposalId: proposal.id,
        conflictId: slotConflicts[0]!.id,
        chosen: 'source',
        note: 'Keep MySQL for the storage engine',
        idempotencyKey: 't13-resolve',
        author: HUMAN,
      });
      expect(resolved.state).toBe('ready');
      expect(resolved.proposalDigest).not.toBe(proposal.proposalDigest);

      svc.reviewMergeProposal({
        workspaceId: workspace.id,
        proposalId: resolved.id,
        expectedProposalDigest: resolved.proposalDigest,
        decision: 'approve',
        reviewer: HUMAN,
        idempotencyKey: 't13-approve',
      });
      const merged = svc.executeMerge({
        workspaceId: workspace.id,
        proposalId: resolved.id,
        expectedTargetHead: target.commit.id,
        expectedProposalDigest: resolved.proposalDigest,
        idempotencyKey: 't13-merge',
        author: HUMAN,
      });

      const knowledge = svc.listKnowledgeAt({ workspaceId: workspace.id, ref: 'target-a' });
      const byId = new Map(knowledge.records.map((record) => [record.identity.logicalId, record]));
      expect(byId.get('D2')?.status).toBe('accepted');
      expect(byId.get('D1')?.status).toBe('deprecated');
      expect(byId.get('D3')?.status).toBe('accepted');
      expect(byId.get('D4')?.status).toBe('accepted');
      expect(merged.commit.parents).toEqual([target.commit.id, source.commit.id]);
    } finally {
      store.close();
    }
  });

  it('detects a source-only addition colliding with an untouched target record that predates the fork', () => {
    const { store, svc } = createTestEnv('vaw-t13-pre-existing');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 't13-pre', author: HUMAN });
      const seeded = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        idempotencyKey: 't13-pre-main',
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
      svc.forkBranch({
        workspaceId: workspace.id,
        fromCommitId: seeded.commit.id,
        branchName: 'experimental',
        author: HUMAN,
      });
      const experiment = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'experimental',
        expectedHead: seeded.commit.id,
        idempotencyKey: 't13-pre-exp',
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

      const proposal = svc.prepareMerge({
        workspaceId: workspace.id,
        sourceBranch: 'experimental',
        targetBranch: 'main',
        expectedSourceHead: experiment.commit.id,
        expectedTargetHead: seeded.commit.id,
        idempotencyKey: 't13-pre-prepare',
        author: HUMAN,
      });
      const slotConflicts = proposal.conflicts.filter((conflict) => conflict.type === 'slot_conflict');
      expect(slotConflicts).toHaveLength(1);
      expect(slotConflicts[0]!.severity).toBe('blocking');
      expect([slotConflicts[0]!.logicalId, slotConflicts[0]!.otherLogicalId].sort()).toEqual([
        'D1',
        'D2',
      ]);
      expect(proposal.state).toBe('changes_requested');
    } finally {
      store.close();
    }
  });

  it('keeps source/target orientation when the target side adds a colliding slot value', () => {
    const { store, svc } = createTestEnv('vaw-t13-target-side');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 't13-target-side', author: HUMAN });
      const seeded = svc.applyExplicitRevision({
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
      svc.forkBranch({
        workspaceId: workspace.id,
        fromCommitId: seeded.commit.id,
        branchName: 'experimental',
        author: HUMAN,
      });
      const source = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'experimental',
        expectedHead: seeded.commit.id,
        idempotencyKey: 'source-unrelated',
        author: HUMAN,
        revisions: [knowledgeInput({ logicalId: 'D-unrelated', statement: 'Keep the release notes' })],
      });
      const target = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: seeded.commit.id,
        idempotencyKey: 'target-new-slot',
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

      const proposal = svc.prepareMerge({
        workspaceId: workspace.id,
        sourceBranch: 'experimental',
        targetBranch: 'main',
        expectedSourceHead: source.commit.id,
        expectedTargetHead: target.commit.id,
        idempotencyKey: 'prepare',
        author: HUMAN,
      });
      const slotConflicts = proposal.conflicts.filter((conflict) => conflict.type === 'slot_conflict');
      expect(slotConflicts).toHaveLength(1);
      expect(slotConflicts[0]!.logicalId).toBe('D1');
      expect(slotConflicts[0]!.otherLogicalId).toBe('D2');
      expect(slotConflicts[0]!.severity).toBe('blocking');

      const resolved = svc.resolveMergeConflict({
        workspaceId: workspace.id,
        proposalId: proposal.id,
        conflictId: slotConflicts[0]!.id,
        chosen: 'target',
        note: 'Keep the target-side PostgreSQL decision',
        idempotencyKey: 'resolve',
        author: HUMAN,
      });
      const approved = svc.reviewMergeProposal({
        workspaceId: workspace.id,
        proposalId: resolved.id,
        expectedProposalDigest: resolved.proposalDigest,
        decision: 'approve',
        reviewer: HUMAN,
        idempotencyKey: 'approve',
      });
      const merged = svc.executeMerge({
        workspaceId: workspace.id,
        proposalId: resolved.id,
        expectedTargetHead: target.commit.id,
        expectedProposalDigest: approved.proposal.proposalDigest,
        idempotencyKey: 'merge',
        author: HUMAN,
      });

      const records = svc.listKnowledgeAt({ workspaceId: workspace.id, ref: 'main' }).records;
      const byId = new Map(records.map((record) => [record.identity.logicalId, record]));
      expect(byId.get('D2')?.status).toBe('accepted');
      expect(byId.get('D1')?.status).toBe('deprecated');
      expect(merged.commit.parents).toEqual([target.commit.id, source.commit.id]);
    } finally {
      store.close();
    }
  });

  it('does not report slot_conflict for a one-sided deprecation plus same-slot replacement', () => {
    const run = (prefix: string, reverse: boolean) => {
      const { store, svc } = createTestEnv(prefix);
      try {
        const { workspace, rootCommit } = svc.initWorkspace({ name: prefix, author: HUMAN });
        const seeded = svc.applyExplicitRevision({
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
        svc.forkBranch({
          workspaceId: workspace.id,
          fromCommitId: seeded.commit.id,
          branchName: 'experimental',
          author: HUMAN,
        });

        const replacement = [
          knowledgeInput({
            logicalId: 'D1',
            slotKey: 'decision/storage-engine',
            scopeKey: 'env:prod',
            statement: 'Use SQLite',
            status: 'deprecated',
          }),
          knowledgeInput({
            logicalId: 'D2',
            slotKey: 'decision/storage-engine',
            scopeKey: 'env:prod',
            statement: 'Use PostgreSQL',
          }),
        ];

        let source;
        let target;
        if (reverse) {
          source = svc.applyExplicitRevision({
            workspaceId: workspace.id,
            branch: 'experimental',
            expectedHead: seeded.commit.id,
            idempotencyKey: 'source-unrelated',
            author: HUMAN,
            revisions: [knowledgeInput({ logicalId: 'D-unrelated', statement: 'Keep the release notes' })],
          });
          target = svc.applyExplicitRevision({
            workspaceId: workspace.id,
            branch: 'main',
            expectedHead: seeded.commit.id,
            idempotencyKey: 'target-replace',
            author: HUMAN,
            revisions: replacement,
          });
        } else {
          source = svc.applyExplicitRevision({
            workspaceId: workspace.id,
            branch: 'experimental',
            expectedHead: seeded.commit.id,
            idempotencyKey: 'source-replace',
            author: HUMAN,
            revisions: replacement,
          });
          target = seeded;
        }

        const proposal = svc.prepareMerge({
          workspaceId: workspace.id,
          sourceBranch: 'experimental',
          targetBranch: 'main',
          expectedSourceHead: source.commit.id,
          expectedTargetHead: target.commit.id,
          idempotencyKey: 'prepare',
          author: HUMAN,
        });
        expect(proposal.conflicts.filter((conflict) => conflict.type === 'slot_conflict')).toHaveLength(0);
        expect(proposal.state).toBe('ready');

        const approved = svc.reviewMergeProposal({
          workspaceId: workspace.id,
          proposalId: proposal.id,
          expectedProposalDigest: proposal.proposalDigest,
          decision: 'approve',
          reviewer: HUMAN,
          idempotencyKey: 'approve',
        });
        svc.executeMerge({
          workspaceId: workspace.id,
          proposalId: proposal.id,
          expectedTargetHead: target.commit.id,
          expectedProposalDigest: approved.proposal.proposalDigest,
          idempotencyKey: 'merge',
          author: HUMAN,
        });

        const records = svc.listKnowledgeAt({ workspaceId: workspace.id, ref: 'main' }).records;
        const byId = new Map(records.map((record) => [record.identity.logicalId, record]));
        expect(byId.get('D1')?.status).toBe('deprecated');
        expect(byId.get('D2')?.status).toBe('accepted');
      } finally {
        store.close();
      }
    };

    run('vaw-t13-deprecate-source', false);
    run('vaw-t13-deprecate-target', true);
  });
});
