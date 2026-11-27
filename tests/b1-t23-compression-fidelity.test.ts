import { afterEach, describe, expect, it } from 'vitest';
import { CompressionFidelityError, type KnowledgeRevisionInput } from '@vaw/core';
import { createTestEnv, disposeTestEnv, HUMAN, knowledgeInput } from './helpers/b1-env.js';

afterEach(disposeTestEnv);

describe('T23: compression proposals that distort knowledge state', () => {
  it('deterministically rejects dropped critical constraints, proposed->accepted upgrades and deprecated resurrection', () => {
    const { store, svc } = createTestEnv('vaw-t23');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 't23', author: HUMAN });
      const turnOpen = svc.beginTurn({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        userMessage: { role: 'user', text: 'Explain the cache decision' },
        idempotencyKey: 't23-open',
        author: HUMAN,
      });
      const turnClose = svc.completeTurn({
        workspaceId: workspace.id,
        executionId: turnOpen.execution.id,
        expectedHead: turnOpen.commit.id,
        assistantMessage: { role: 'assistant', text: 'The cache decision is provisional' },
        idempotencyKey: 't23-close',
        author: HUMAN,
      });
      if (turnClose.outcome !== 'committed') throw new Error('unreachable');

      const revisions: KnowledgeRevisionInput[] = [
        knowledgeInput({
          logicalId: 'C-critical',
          kind: 'constraint',
          status: 'accepted',
          critical: true,
          instructionAuthority: 'governed_rule',
          statement: 'Never delete audit records before 90 days',
        }),
        knowledgeInput({
          logicalId: 'P-proposed',
          kind: 'decision',
          status: 'proposed',
          statement: 'Maybe move the cache to an external service',
        }),
        knowledgeInput({
          logicalId: 'D-deprecated',
          kind: 'decision',
          status: 'deprecated',
          statement: 'The old single-node cache layout was rejected',
        }),
      ];
      const seeded = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: turnClose.commit.id,
        idempotencyKey: 't23-seed',
        author: HUMAN,
        revisions,
      });
      const head = seeded.commit.id;

      const propose = (
        suffix: string,
        preservedConstraintIds: string[],
        referencedRecordStatuses: Record<string, 'accepted' | 'proposed' | 'deprecated'>,
      ) =>
        svc.proposeCompression({
          workspaceId: workspace.id,
          branch: 'main',
          expectedHead: head,
          idempotencyKey: `t23-propose-${suffix}`,
          author: HUMAN,
          anchor: {
            baseCommitId: head,
            sourceStartEventId: turnOpen.message.id,
            sourceEndEventId: turnClose.message.id,
            policyRevisionId: 'policy:v1',
          },
          proposal: {
            proposedSummary: `compression candidate ${suffix}`,
            preservedConstraintIds,
            referencedRecordStatuses,
            modelAndPromptHash: `sha256:${suffix}`,
          },
        });

      const expectBlocked = (proposalId: string) => {
        expect(() =>
          svc.applyCompression({
            workspaceId: workspace.id,
            branch: 'main',
            proposalId,
            expectedHead: head,
            idempotencyKey: `apply-${proposalId}`,
            author: HUMAN,
          }),
        ).toThrow(CompressionFidelityError);
        expect(
          svc.getCompressionProposal({ workspaceId: workspace.id, proposalId }).status,
        ).toBe('proposed');
        expect(store.getRef(workspace.id, 'main')?.headCommitId).toBe(head);
      };

      const missingCritical = propose('missing-critical', [], {
        'C-critical': 'accepted',
        'P-proposed': 'proposed',
        'D-deprecated': 'deprecated',
      });
      expect(missingCritical.validationIssues.join(';')).toContain('critical constraint');
      expectBlocked(missingCritical.id);

      const upgraded = propose('upgraded', ['C-critical'], {
        'C-critical': 'accepted',
        'P-proposed': 'accepted',
        'D-deprecated': 'deprecated',
      });
      expect(upgraded.validationIssues.join(';')).toContain('unauthorized status upgrade');
      expectBlocked(upgraded.id);

      const resurrected = propose('resurrected', ['C-critical'], {
        'C-critical': 'accepted',
        'P-proposed': 'proposed',
        'D-deprecated': 'accepted',
      });
      expect(resurrected.validationIssues.join(';')).toContain('resurrects');
      expectBlocked(resurrected.id);

      const valid = propose('valid', ['C-critical'], {
        'C-critical': 'accepted',
        'P-proposed': 'proposed',
        'D-deprecated': 'deprecated',
      });
      const applied = svc.applyCompression({
        workspaceId: workspace.id,
        branch: 'main',
        proposalId: valid.id,
        expectedHead: head,
        idempotencyKey: 't23-apply-valid',
        author: HUMAN,
      });
      expect(applied.proposal.status).toBe('accepted');
      expect(applied.compressionRoot).not.toBe(turnClose.commit.compressionRoot);
      expect(store.getRef(workspace.id, 'main')?.headCommitId).toBe(applied.commit.id);
    } finally {
      store.close();
    }
  });
});
