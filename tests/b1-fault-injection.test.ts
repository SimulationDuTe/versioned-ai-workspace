import { afterEach, describe, expect, it } from 'vitest';
import { type ExecuteMergeResult } from '@vaw/core';
import type { FaultPoint } from '@vaw/sqlite';
import { createTestEnv, disposeTestEnv, HUMAN, knowledgeInput } from './helpers/b1-env.js';

afterEach(disposeTestEnv);

const POINTS: FaultPoint[] = ['after_put_object', 'after_insert_commit', 'before_cas_ref', 'before_commit'];

describe('ExecuteMerge fault injection: atomic rollback and idempotent replay', () => {
  for (const point of POINTS) {
    it(`rolls back atomically at "${point}" and succeeds on retry with the same idempotency key`, () => {
      const { store, svc } = createTestEnv(`vaw-fault-merge-${point}`);
      try {
        const { workspace, rootCommit } = svc.initWorkspace({ name: `fault-merge-${point}`, author: HUMAN });
        const seed = svc.applyExplicitRevision({
          workspaceId: workspace.id,
          branch: 'main',
          expectedHead: rootCommit.id,
          idempotencyKey: 'seed',
          author: HUMAN,
          revisions: [knowledgeInput({ logicalId: 'C-base', kind: 'constraint', statement: 'Keep audit logs' })],
        });
        svc.forkBranch({
          workspaceId: workspace.id,
          fromCommitId: seed.commit.id,
          branchName: 'feature',
          author: HUMAN,
        });
        const feature = svc.applyExplicitRevision({
          workspaceId: workspace.id,
          branch: 'feature',
          expectedHead: seed.commit.id,
          idempotencyKey: 'feature-rev',
          author: HUMAN,
          revisions: [knowledgeInput({ logicalId: 'D-feature', statement: 'Add a feature flag' })],
        });
        const proposal = svc.prepareMerge({
          workspaceId: workspace.id,
          sourceBranch: 'feature',
          targetBranch: 'main',
          expectedSourceHead: feature.commit.id,
          expectedTargetHead: seed.commit.id,
          idempotencyKey: 'prepare',
          author: HUMAN,
        });
        expect(proposal.state).toBe('ready');
        const approved = svc.reviewMergeProposal({
          workspaceId: workspace.id,
          proposalId: proposal.id,
          expectedProposalDigest: proposal.proposalDigest,
          decision: 'approve',
          reviewer: HUMAN,
          idempotencyKey: 'approve',
        });
        expect(approved.proposal.state).toBe('approved');

        store.setFaultInjector((fp, txLabel) => {
          if (txLabel === 'executeMerge' && fp === point) throw new Error(`INJECTED:${fp}`);
        });

        const execute = (key: string) =>
          svc.executeMerge({
            workspaceId: workspace.id,
            proposalId: proposal.id,
            expectedTargetHead: seed.commit.id,
            expectedProposalDigest: approved.proposal.proposalDigest,
            idempotencyKey: key,
            author: HUMAN,
          });

        expect(() => execute('merge')).toThrow(`INJECTED:${point}`);
        store.setFaultInjector(undefined);

        expect(store.getRef(workspace.id, 'main')?.headCommitId).toBe(seed.commit.id);
        expect(store.getRef(workspace.id, 'feature')?.headCommitId).toBe(feature.commit.id);
        expect(store.getMergeProposal(proposal.id)?.state).toBe('approved');
        expect(store.getMergeProposal(proposal.id)?.mergeCommitId).toBeUndefined();
        expect(store.getIdempotency(workspace.id, 'merge')).toBeNull();
        expect(svc.recoverWorkspace({ workspaceId: workspace.id }).ok).toBe(true);

        const retried: ExecuteMergeResult = execute('merge');
        expect(retried.commit.parents).toEqual([seed.commit.id, feature.commit.id]);
        expect(retried.commit.mergeProposalId).toBe(proposal.id);
        expect(retried.proposal.state).toBe('merged');
        expect(store.getRef(workspace.id, 'main')?.headCommitId).toBe(retried.commit.id);
        expect(store.getRef(workspace.id, 'feature')?.headCommitId).toBe(feature.commit.id);

        const replay = execute('merge');
        expect(replay.commit.id).toBe(retried.commit.id);
        expect(store.getRef(workspace.id, 'main')?.headCommitId).toBe(retried.commit.id);
      } finally {
        store.close();
      }
    });
  }
});

describe('applyCompression fault injection: atomic rollback and idempotent replay', () => {
  for (const point of POINTS) {
    it(`rolls back atomically at "${point}" and succeeds on retry with the same idempotency key`, () => {
      const { store, svc } = createTestEnv(`vaw-fault-compression-${point}`);
      try {
        const { workspace, rootCommit } = svc.initWorkspace({ name: `fault-compression-${point}`, author: HUMAN });
        const open = svc.beginTurn({
          workspaceId: workspace.id,
          branch: 'main',
          expectedHead: rootCommit.id,
          userMessage: { role: 'user', text: 'Cache plan?' },
          idempotencyKey: 'open',
          author: HUMAN,
        });
        const close = svc.completeTurn({
          workspaceId: workspace.id,
          executionId: open.execution.id,
          expectedHead: open.commit.id,
          assistantMessage: { role: 'assistant', text: 'Redis, 10 minute TTL' },
          idempotencyKey: 'close',
          author: HUMAN,
        });
        if (close.outcome !== 'committed') throw new Error('unreachable');
        const seeded = svc.applyExplicitRevision({
          workspaceId: workspace.id,
          branch: 'main',
          expectedHead: close.commit.id,
          idempotencyKey: 'constraint',
          author: HUMAN,
          revisions: [
            knowledgeInput({
              logicalId: 'C-ttl',
              kind: 'constraint',
              critical: true,
              instructionAuthority: 'governed_rule',
              statement: 'TTL must stay at 10 minutes',
            }),
          ],
        });
        const proposal = svc.proposeCompression({
          workspaceId: workspace.id,
          branch: 'main',
          expectedHead: seeded.commit.id,
          idempotencyKey: 'propose',
          author: HUMAN,
          anchor: {
            baseCommitId: seeded.commit.id,
            sourceStartEventId: open.message.id,
            sourceEndEventId: close.message.id,
            policyRevisionId: 'policy:v1',
          },
          proposal: {
            proposedSummary: 'User asked about caching; Redis with 10 minute TTL.',
            preservedConstraintIds: ['C-ttl'],
            referencedRecordStatuses: { 'C-ttl': 'accepted' },
            modelAndPromptHash: 'sha256:test',
          },
        });
        expect(proposal.validationIssues).toEqual([]);

        store.setFaultInjector((fp, txLabel) => {
          if (txLabel === 'applyCompression' && fp === point) throw new Error(`INJECTED:${fp}`);
        });

        const apply = (key: string) =>
          svc.applyCompression({
            workspaceId: workspace.id,
            branch: 'main',
            proposalId: proposal.id,
            expectedHead: seeded.commit.id,
            idempotencyKey: key,
            author: HUMAN,
          });

        expect(() => apply('compress')).toThrow(`INJECTED:${point}`);
        store.setFaultInjector(undefined);

        expect(store.getRef(workspace.id, 'main')?.headCommitId).toBe(seeded.commit.id);
        expect(store.getCompressionProposal(proposal.id)?.status).toBe('proposed');
        expect(store.getIdempotency(workspace.id, 'compress')).toBeNull();
        expect(svc.recoverWorkspace({ workspaceId: workspace.id }).ok).toBe(true);

        const retried = apply('compress');
        expect(retried.proposal.status).toBe('accepted');
        expect(retried.commit.parents).toEqual([seeded.commit.id]);
        expect(store.getRef(workspace.id, 'main')?.headCommitId).toBe(retried.commit.id);

        const replay = apply('compress');
        expect(replay.commit.id).toBe(retried.commit.id);
        expect(store.getRef(workspace.id, 'main')?.headCommitId).toBe(retried.commit.id);
      } finally {
        store.close();
      }
    });
  }
});
