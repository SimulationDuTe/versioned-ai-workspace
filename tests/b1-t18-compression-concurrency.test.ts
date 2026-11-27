import { afterEach, describe, expect, it } from 'vitest';
import { CompressionStaleError } from '@vaw/core';
import { createTestEnv, disposeTestEnv, HUMAN, knowledgeInput } from './helpers/b1-env.js';

afterEach(disposeTestEnv);

describe('T18: compression concurrency anchored to a pinned commit and message range', () => {
  it('preserves newly appended tail messages but marks the proposal stale when a referenced constraint changes', () => {
    const { store, svc } = createTestEnv('vaw-t18');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 't18', author: HUMAN });

      const turnOpen = svc.beginTurn({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        userMessage: { role: 'user', text: 'Plan the cache strategy for launch' },
        idempotencyKey: 't18-open',
        author: HUMAN,
        createdAt: '2026-11-27T10:00:00.000Z',
      });
      const turnClose = svc.completeTurn({
        workspaceId: workspace.id,
        executionId: turnOpen.execution.id,
        expectedHead: turnOpen.commit.id,
        assistantMessage: { role: 'assistant', text: 'Use Redis with a 10 minute TTL' },
        idempotencyKey: 't18-close',
        author: HUMAN,
        createdAt: '2026-11-27T10:00:05.000Z',
      });
      if (turnClose.outcome !== 'committed') throw new Error('unreachable');

      const seeded = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: turnClose.commit.id,
        idempotencyKey: 't18-constraint',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'C-cache-ttl',
            kind: 'constraint',
            status: 'accepted',
            critical: true,
            instructionAuthority: 'governed_rule',
            statement: 'Cache entries must never outlive 10 minutes',
          }),
        ],
      });
      const anchorBase = seeded.commit.id;

      const proposal = svc.proposeCompression({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: anchorBase,
        idempotencyKey: 't18-propose',
        author: HUMAN,
        anchor: {
          baseCommitId: anchorBase,
          sourceStartEventId: turnOpen.message.id,
          sourceEndEventId: turnClose.message.id,
          policyRevisionId: 'policy:v1',
        },
        proposal: {
          proposedSummary: 'User asked for a launch cache plan; assistant proposed Redis with a 10 minute TTL.',
          extractedRecordIds: ['C-cache-ttl'],
          preservedConstraintIds: ['C-cache-ttl'],
          referencedRecordStatuses: { 'C-cache-ttl': 'accepted' },
          omittedTopics: ['launch deadlines'],
          modelAndPromptHash: 'sha256:model-and-prompt',
        },
      });
      expect(proposal.status).toBe('proposed');
      expect(proposal.validationIssues).toEqual([]);

      // Concurrently append one new user message (#101) without touching knowledge.
      const appended = svc.beginTurn({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: anchorBase,
        userMessage: { role: 'user', text: 'Message #101: also document the eviction policy' },
        idempotencyKey: 't18-append',
        author: HUMAN,
        createdAt: '2026-11-27T10:05:00.000Z',
      });

      const applied = svc.applyCompression({
        workspaceId: workspace.id,
        branch: 'main',
        proposalId: proposal.id,
        expectedHead: appended.commit.id,
        idempotencyKey: 't18-apply',
        author: HUMAN,
        createdAt: '2026-11-27T10:06:00.000Z',
      });
      expect(applied.proposal.status).toBe('accepted');
      expect(applied.commit.parents).toEqual([appended.commit.id]);
      expect(applied.commit.activeConversationHead).toBe(appended.commit.activeConversationHead);

      const messages = svc.checkout({ workspaceId: workspace.id, ref: 'main' }).messages;
      expect(messages.map((message) => message.content.text)).toEqual([
        'Plan the cache strategy for launch',
        'Use Redis with a 10 minute TTL',
        'Message #101: also document the eviction policy',
      ]);

      // Second proposal anchored at the now-current head, then a relevant constraint revision.
      const anchorBase2 = applied.commit.id;
      const proposal2 = svc.proposeCompression({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: anchorBase2,
        idempotencyKey: 't18-propose-2',
        author: HUMAN,
        anchor: {
          baseCommitId: anchorBase2,
          sourceStartEventId: turnOpen.message.id,
          sourceEndEventId: turnClose.message.id,
          policyRevisionId: 'policy:v1',
        },
        proposal: {
          proposedSummary: 'A stale summary that assumed the 10 minute TTL constraint.',
          preservedConstraintIds: ['C-cache-ttl'],
          referencedRecordStatuses: { 'C-cache-ttl': 'accepted' },
          modelAndPromptHash: 'sha256:model-and-prompt-2',
        },
      });

      const revised = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: anchorBase2,
        idempotencyKey: 't18-revise-constraint',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'C-cache-ttl',
            kind: 'constraint',
            status: 'accepted',
            critical: true,
            instructionAuthority: 'governed_rule',
            statement: 'Cache entries must never outlive 60 seconds',
          }),
        ],
      });

      expect(() =>
        svc.applyCompression({
          workspaceId: workspace.id,
          branch: 'main',
          proposalId: proposal2.id,
          expectedHead: revised.commit.id,
          idempotencyKey: 't18-apply-2',
          author: HUMAN,
          createdAt: '2026-11-27T10:10:00.000Z',
        }),
      ).toThrow(CompressionStaleError);

      expect(
        svc.getCompressionProposal({ workspaceId: workspace.id, proposalId: proposal2.id }).status,
      ).toBe('stale');
      expect(store.getRef(workspace.id, 'main')?.headCommitId).toBe(revised.commit.id);
    } finally {
      store.close();
    }
  });

  it('marks the proposal stale when a new unreferenced constraint lands concurrently', () => {
    const { store, svc } = createTestEnv('vaw-t18-unreferenced');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 't18-unref', author: HUMAN });
      const open = svc.beginTurn({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        userMessage: { role: 'user', text: 'Explain the retention policy' },
        idempotencyKey: 't18-u-open',
        author: HUMAN,
      });
      const close = svc.completeTurn({
        workspaceId: workspace.id,
        executionId: open.execution.id,
        expectedHead: open.commit.id,
        assistantMessage: { role: 'assistant', text: 'Audit records stay for 90 days' },
        idempotencyKey: 't18-u-close',
        author: HUMAN,
      });
      if (close.outcome !== 'committed') throw new Error('unreachable');
      const seeded = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: close.commit.id,
        idempotencyKey: 't18-u-seed',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'C-retention',
            kind: 'constraint',
            critical: true,
            instructionAuthority: 'governed_rule',
            statement: 'Audit records stay for 90 days',
          }),
        ],
      });
      const proposal = svc.proposeCompression({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: seeded.commit.id,
        idempotencyKey: 't18-u-propose',
        author: HUMAN,
        anchor: {
          baseCommitId: seeded.commit.id,
          sourceStartEventId: open.message.id,
          sourceEndEventId: close.message.id,
          policyRevisionId: 'policy:v1',
        },
        proposal: {
          proposedSummary: 'The assistant described the 90 day retention rule.',
          preservedConstraintIds: ['C-retention'],
          referencedRecordStatuses: { 'C-retention': 'accepted' },
          modelAndPromptHash: 'sha256:t18-unreferenced',
        },
      });
      expect(proposal.validationIssues).toEqual([]);

      const concurrent = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: seeded.commit.id,
        idempotencyKey: 't18-u-constraint',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'C-encryption',
            kind: 'constraint',
            critical: true,
            instructionAuthority: 'governed_rule',
            statement: 'Audit records must be encrypted at rest',
          }),
        ],
      });

      expect(() =>
        svc.applyCompression({
          workspaceId: workspace.id,
          branch: 'main',
          proposalId: proposal.id,
          expectedHead: concurrent.commit.id,
          idempotencyKey: 't18-u-apply',
          author: HUMAN,
        }),
      ).toThrow(CompressionStaleError);
      expect(
        svc.getCompressionProposal({ workspaceId: workspace.id, proposalId: proposal.id }).status,
      ).toBe('stale');
      expect(store.getRef(workspace.id, 'main')?.headCommitId).toBe(concurrent.commit.id);
    } finally {
      store.close();
    }
  });
});
