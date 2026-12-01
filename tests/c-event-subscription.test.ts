import { afterEach, describe, expect, it } from 'vitest';
import type { WorkspaceEvent } from '@vaw/core';
import {
  createTestEnv,
  disposeTestEnv,
  HUMAN,
  knowledgeInput,
} from './helpers/b1-env.js';

afterEach(disposeTestEnv);

describe('Gate C post-commit event subscription', () => {
  it('dispatches only after commit, isolates listener failures and unsubscribes idempotently', () => {
    const errors: unknown[] = [];
    const { store, svc } = createTestEnv('vaw-c-events-order', {
      onSubscriberError: (error) => errors.push(error),
    });
    try {
      const seen: WorkspaceEvent[] = [];
      const unsubscribeBad = svc.subscribe(() => {
        throw new Error('bad subscriber');
      });
      const unsubscribeGood = svc.subscribe((event) => seen.push(event));

      const { workspace, rootCommit } = svc.initWorkspace({ name: 'gate-c-events', author: HUMAN });
      expect(seen).toHaveLength(1);
      expect(seen[0]).toMatchObject({
        type: 'branch.head_updated',
        branchName: 'main',
        previousHeadCommitId: null,
        headCommitId: rootCommit.id,
        sequence: 1,
      });
      expect(errors).toHaveLength(1);
      expect(
        store.listAuditEvents(workspace.id).some((audit) => audit.id === seen[0]!.id),
      ).toBe(false);

      // A rolled-back transaction dispatches zero events.
      seen.length = 0;
      const auditsBefore = store.listAuditEvents(workspace.id).length;
      store.setFaultInjector((point, label) => {
        if (label === 'beginTurn' && point === 'before_commit') {
          throw new Error('INJECTED_BEFORE_COMMIT');
        }
      });
      expect(() =>
        svc.beginTurn({
          workspaceId: workspace.id,
          branch: 'main',
          expectedHead: rootCommit.id,
          userMessage: { role: 'user', text: 'rolled back' },
          idempotencyKey: 'events-rollback',
          author: HUMAN,
        }),
      ).toThrow(/INJECTED_BEFORE_COMMIT/);
      expect(seen).toHaveLength(0);
      expect(store.listAuditEvents(workspace.id)).toHaveLength(auditsBefore);
      store.setFaultInjector(undefined);

      // CAS failure also produces no event.
      expect(() =>
        svc.beginTurn({
          workspaceId: workspace.id,
          branch: 'main',
          expectedHead: 'sha-stale',
          userMessage: { role: 'user', text: 'cas failure' },
          idempotencyKey: 'events-cas',
          author: HUMAN,
        }),
      ).toThrow();
      expect(seen).toHaveLength(0);

      const opened = svc.beginTurn({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        userMessage: { role: 'user', text: 'committed once' },
        idempotencyKey: 'events-open',
        author: HUMAN,
      });
      expect(seen.map((event) => event.type)).toEqual(['branch.head_updated']);
      expect(seen[0]!.sequence).toBe(2);
      expect(
        (seen[0] as Extract<WorkspaceEvent, { type: 'branch.head_updated' }>).headCommitId,
      ).toBe(opened.commit.id);

      // Idempotent replay must not duplicate notifications.
      seen.length = 0;
      const replay = svc.beginTurn({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        userMessage: { role: 'user', text: 'committed once' },
        idempotencyKey: 'events-open',
        author: HUMAN,
      });
      expect(replay.commit.id).toBe(opened.commit.id);
      expect(seen).toHaveLength(0);

      unsubscribeBad();
      unsubscribeBad();
      unsubscribeGood();
      unsubscribeGood();
      svc.commitIntegration({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: opened.commit.id,
        reason: 'after unsubscribe',
        author: HUMAN,
        idempotencyKey: 'events-after-unsub',
      });
      expect(seen).toHaveLength(0);
      expect(errors).toHaveLength(2);
    } finally {
      store.close();
    }
  });

  it('emits knowledge and dependency invalidation events for revision commands', () => {
    const { store, svc } = createTestEnv('vaw-c-events-knowledge');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 'gate-c-events-k', author: HUMAN });
      const seen: WorkspaceEvent[] = [];
      svc.subscribe((event) => seen.push(event));

      const seeded = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        idempotencyKey: 'events-seed',
        author: HUMAN,
        revisions: [
          knowledgeInput({ logicalId: 'F1', kind: 'fact', statement: 'Benchmark is 40ms' }),
          knowledgeInput({
            logicalId: 'D1',
            statement: 'Size cache from the benchmark',
            dependsOn: [{ logicalId: 'F1' }],
          }),
        ],
      });
      const seedTypes = seen.map((event) => event.type);
      expect(seedTypes).toEqual(['branch.head_updated', 'knowledge.revision_committed']);
      const knowledgeEvent = seen.find(
        (event) => event.type === 'knowledge.revision_committed',
      ) as Extract<WorkspaceEvent, { type: 'knowledge.revision_committed' }>;
      expect(knowledgeEvent.commitId).toBe(seeded.commit.id);
      expect(knowledgeEvent.logicalIds).toEqual(['D1', 'F1']);

      seen.length = 0;
      svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: seeded.commit.id,
        idempotencyKey: 'events-deprecate',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'F1',
            kind: 'fact',
            status: 'deprecated',
            statement: 'Benchmark invalidated',
          }),
        ],
      });
      const invalidation = seen.find(
        (event) => event.type === 'dependency.invalidation_changed',
      ) as Extract<WorkspaceEvent, { type: 'dependency.invalidation_changed' }>;
      expect(invalidation).toBeTruthy();
      expect(invalidation.changes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ logicalId: 'D1', status: 'needs_review' }),
        ]),
      );
    } finally {
      store.close();
    }
  });

  it('does not emit dependency.invalidation_changed for an ordinary accepted insert', () => {
    const { store, svc } = createTestEnv('vaw-c-events-ordinary');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 'gate-c-ordinary', author: HUMAN });
      const seen: WorkspaceEvent[] = [];
      svc.subscribe((event) => seen.push(event));
      svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        idempotencyKey: 'events-ordinary',
        author: HUMAN,
        revisions: [knowledgeInput({ logicalId: 'D-ordinary', statement: 'No dependencies here' })],
      });
      expect(seen.map((event) => event.type)).toEqual([
        'branch.head_updated',
        'knowledge.revision_committed',
      ]);
    } finally {
      store.close();
    }
  });

  it('emits dependency.invalidation_changed when re-verification clears needs_review', () => {
    const { store, svc } = createTestEnv('vaw-c-events-reverify');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 'gate-c-reverify', author: HUMAN });
      const seen: WorkspaceEvent[] = [];
      const seeded = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        idempotencyKey: 'events-reverify-seed',
        author: HUMAN,
        revisions: [
          knowledgeInput({ logicalId: 'F1', kind: 'fact', statement: 'Benchmark is 40ms' }),
          knowledgeInput({
            logicalId: 'D1',
            statement: 'Size cache from the benchmark',
            dependsOn: [{ logicalId: 'F1' }],
          }),
        ],
      });
      // Establish an explicit premise pin so a later upstream revision makes D1 stale.
      const pinned = svc.reverifyRecord({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: seeded.commit.id,
        logicalId: 'D1',
        basis: 'pin the current benchmark premise',
        idempotencyKey: 'events-reverify-pin',
        author: HUMAN,
      });

      svc.subscribe((event) => seen.push(event));
      const revised = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: pinned.commit.id,
        idempotencyKey: 'events-reverify-upstream',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'F1',
            kind: 'fact',
            statement: 'Benchmark is 35ms after re-measurement',
          }),
        ],
      });
      const entered = seen.find(
        (event) => event.type === 'dependency.invalidation_changed',
      ) as Extract<WorkspaceEvent, { type: 'dependency.invalidation_changed' }>;
      expect(entered).toBeTruthy();
      expect(entered.changes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ logicalId: 'D1', status: 'needs_review' }),
        ]),
      );

      seen.length = 0;
      svc.reverifyRecord({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: revised.commit.id,
        logicalId: 'D1',
        basis: 'reviewed the re-measured benchmark',
        idempotencyKey: 'events-reverify-clear',
        author: HUMAN,
      });
      const cleared = seen.find(
        (event) => event.type === 'dependency.invalidation_changed',
      ) as Extract<WorkspaceEvent, { type: 'dependency.invalidation_changed' }>;
      expect(cleared).toBeTruthy();
      expect(cleared.changes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            logicalId: 'D1',
            previousStatus: 'needs_review',
            status: 'accepted',
          }),
        ]),
      );
    } finally {
      store.close();
    }
  });

  it('emits merge.proposal_created and merge.completed around the approved merge', () => {
    const { store, svc } = createTestEnv('vaw-c-events-merge');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 'gate-c-events-m', author: HUMAN });
      const seed = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        idempotencyKey: 'merge-seed',
        author: HUMAN,
        revisions: [knowledgeInput({ logicalId: 'D0', statement: 'Seed decision' })],
      });
      svc.forkBranch({
        workspaceId: workspace.id,
        fromCommitId: seed.commit.id,
        branchName: 'experimental',
        author: HUMAN,
      });
      const target = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: seed.commit.id,
        idempotencyKey: 'merge-target',
        author: HUMAN,
        revisions: [knowledgeInput({ logicalId: 'D-target', statement: 'Target work' })],
      });
      const source = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'experimental',
        expectedHead: seed.commit.id,
        idempotencyKey: 'merge-source',
        author: HUMAN,
        revisions: [knowledgeInput({ logicalId: 'D-source', statement: 'Source work' })],
      });

      const seen: WorkspaceEvent[] = [];
      svc.subscribe((event) => seen.push(event));
      const proposal = svc.prepareMerge({
        workspaceId: workspace.id,
        sourceBranch: 'experimental',
        targetBranch: 'main',
        expectedSourceHead: source.commit.id,
        expectedTargetHead: target.commit.id,
        idempotencyKey: 'merge-prepare',
        author: HUMAN,
      });
      expect(seen.map((event) => event.type)).toEqual(['merge.proposal_created']);
      expect(
        (seen[0] as Extract<WorkspaceEvent, { type: 'merge.proposal_created' }>).proposalId,
      ).toBe(proposal.id);

      const reviewed = svc.reviewMergeProposal({
        workspaceId: workspace.id,
        proposalId: proposal.id,
        expectedProposalDigest: proposal.proposalDigest,
        decision: 'approve',
        reviewer: HUMAN,
        idempotencyKey: 'merge-approve',
      });
      seen.length = 0;
      const merged = svc.executeMerge({
        workspaceId: workspace.id,
        proposalId: reviewed.proposal.id,
        expectedTargetHead: target.commit.id,
        expectedProposalDigest: reviewed.proposal.proposalDigest,
        idempotencyKey: 'merge-execute',
        author: HUMAN,
      });
      const types = seen.map((event) => event.type);
      expect(types).toContain('branch.head_updated');
      expect(types).toContain('knowledge.revision_committed');
      expect(types).toContain('merge.completed');
      const completed = seen.find(
        (event) => event.type === 'merge.completed',
      ) as Extract<WorkspaceEvent, { type: 'merge.completed' }>;
      expect(completed.mergeCommitId).toBe(merged.commit.id);
      expect(completed.proposalId).toBe(proposal.id);
    } finally {
      store.close();
    }
  });
});
