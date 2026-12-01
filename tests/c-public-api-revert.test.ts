import { afterEach, describe, expect, it } from 'vitest';
import {
  AuthorizationError,
  CasConflictError,
  IdempotencyMismatchError,
  InvalidStateError,
  NotFoundError,
} from '@vaw/core';
import {
  createTestEnv,
  disposeTestEnv,
  HUMAN,
  knowledgeInput,
} from './helpers/b1-env.js';

afterEach(disposeTestEnv);

describe('Gate C public query API and immutable revertCommit', () => {
  it('serves workspace, branch and verified commit queries with fail-closed not-found handling', () => {
    const { store, svc } = createTestEnv('vaw-c-query');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 'gate-c-query', author: HUMAN });
      expect(svc.getWorkspace({ workspaceId: workspace.id })).toMatchObject({
        id: workspace.id,
        name: 'gate-c-query',
      });
      expect(() => svc.getWorkspace({ workspaceId: 'ws-missing' })).toThrow(NotFoundError);

      const branches = svc.listBranches({ workspaceId: workspace.id });
      expect(branches).toHaveLength(1);
      expect(branches[0]).toMatchObject({ name: 'main', protected: true });
      expect(() => svc.listBranches({ workspaceId: 'ws-missing' })).toThrow(NotFoundError);

      expect(svc.getCommit({ workspaceId: workspace.id, commitId: rootCommit.id }).id).toBe(
        rootCommit.id,
      );
      expect(() => svc.getCommit({ workspaceId: workspace.id, commitId: 'sha-missing' })).toThrow(
        NotFoundError,
      );

      const all = svc.listAuditEvents({ workspaceId: workspace.id });
      expect(all.map((event) => event.type)).toContain('workspace_initialized');
      expect(
        svc.listAuditEvents({ workspaceId: workspace.id, type: 'workspace_initialized' }),
      ).toHaveLength(1);
      expect(
        svc.listAuditEvents({ workspaceId: workspace.id, commitId: rootCommit.id }),
      ).toHaveLength(1);
      expect(
        svc.listAuditEvents({ workspaceId: workspace.id, branchName: 'main' }),
      ).toHaveLength(1);
      expect(
        svc.listAuditEvents({ workspaceId: workspace.id, type: 'does_not_exist' }),
      ).toHaveLength(0);
    } finally {
      store.close();
    }
  });

  it('reverts by appending a knowledge_integration commit, preserving unrelated head work', () => {
    const { store, svc } = createTestEnv('vaw-c-revert');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 'gate-c-revert', author: HUMAN });
      const seed = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        idempotencyKey: 'revert-seed',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'F1',
            kind: 'fact',
            statement: 'The benchmark is 40ms',
            sourceFreshness: 'fact_invalidated',
          }),
          knowledgeInput({
            logicalId: 'D1',
            slotKey: 'decision/storage',
            statement: 'Size the cache from the benchmark',
            dependsOn: [{ logicalId: 'F1' }],
          }),
        ],
      });
      const target = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: seed.commit.id,
        idempotencyKey: 'revert-target',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'F1',
            kind: 'fact',
            statement: 'The benchmark is 40ms',
            sourceFreshness: 'fresh',
          }),
          knowledgeInput({
            logicalId: 'D1',
            slotKey: 'decision/storage',
            statement: 'Size the cache from the benchmark',
            dependsOn: [{ logicalId: 'F1' }],
          }),
          knowledgeInput({
            logicalId: 'N1',
            kind: 'fact',
            statement: 'Newly added rollout fact',
          }),
        ],
      });
      expect(
        svc.getKnowledgeRecord({ workspaceId: workspace.id, ref: 'main', logicalId: 'D1' })
          ?.status,
      ).toBe('accepted');
      const later = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: target.commit.id,
        idempotencyKey: 'revert-later',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'F2',
            kind: 'fact',
            statement: 'Unrelated later fact survives',
          }),
        ],
      });

      const reverted = svc.revertCommit({
        workspaceId: workspace.id,
        branch: 'main',
        targetCommitId: target.commit.id,
        expectedHead: later.commit.id,
        idempotencyKey: 'revert-1',
        author: HUMAN,
        reason: 'restore storage decision',
      });

      expect(reverted.commit.id).not.toBe(later.commit.id);
      expect(reverted.commit.id).not.toBe(target.commit.id);
      expect(reverted.commit.kind).toBe('knowledge_integration');
      expect(reverted.commit.parents).toEqual([later.commit.id]);
      expect(reverted.commit.activeConversationHead).toBe(later.commit.activeConversationHead);
      expect(reverted.commit.compressionRoot).toBe(later.commit.compressionRoot);
      expect(reverted.changedLogicalIds).toEqual(['D1', 'F1', 'N1']);
      expect(reverted.revertedToCommitId).toBe(target.commit.id);
      expect(
        svc.getKnowledgeRecord({ workspaceId: workspace.id, ref: 'main', logicalId: 'D1' })
          ?.status,
      ).toBe('needs_review');
      expect(
        svc.getKnowledgeRecord({ workspaceId: workspace.id, ref: 'main', logicalId: 'N1' }),
      ).toBeNull();
      // Unrelated work committed after the target is not silently discarded.
      expect(
        svc.getKnowledgeRecord({ workspaceId: workspace.id, ref: 'main', logicalId: 'F2' })
          ?.statement,
      ).toBe('Unrelated later fact survives');
      expect(
        svc.getKnowledgeRecord({ workspaceId: workspace.id, ref: 'main', logicalId: 'F1' })
          ?.sourceFreshness,
      ).toBe('fact_invalidated');
      expect(store.getRef(workspace.id, 'main')?.headCommitId).toBe(reverted.commit.id);

      const audits = svc.listAuditEvents({
        workspaceId: workspace.id,
        type: 'commit_reverted',
      });
      expect(audits).toHaveLength(1);
      expect(audits[0]!.commitId).toBe(reverted.commit.id);
      expect(audits[0]!.details.targetCommitId).toBe(target.commit.id);
      expect(audits[0]!.details.changedLogicalIds).toEqual(['D1', 'F1', 'N1']);

      // Idempotent replay returns the identical append-only commit and audit row.
      const replay = svc.revertCommit({
        workspaceId: workspace.id,
        branch: 'main',
        targetCommitId: target.commit.id,
        expectedHead: later.commit.id,
        idempotencyKey: 'revert-1',
        author: HUMAN,
        reason: 'restore storage decision',
      });
      expect(replay.commit.id).toBe(reverted.commit.id);
      expect(
        svc.listAuditEvents({ workspaceId: workspace.id, type: 'commit_reverted' }),
      ).toHaveLength(1);

      expect(() =>
        svc.revertCommit({
          workspaceId: workspace.id,
          branch: 'main',
          targetCommitId: target.commit.id,
          expectedHead: later.commit.id,
          idempotencyKey: 'revert-1',
          author: HUMAN,
          reason: 'different payload',
        }),
      ).toThrow(IdempotencyMismatchError);
      expect(() =>
        svc.revertCommit({
          workspaceId: workspace.id,
          branch: 'main',
          targetCommitId: target.commit.id,
          expectedHead: later.commit.id,
          idempotencyKey: 'revert-stale',
          author: HUMAN,
        }),
      ).toThrow(CasConflictError);
    } finally {
      store.close();
    }
  });

  it('fails closed on non-ancestors, roots, divergent target revisions and protected-branch agent reverts', () => {
    const { store, svc } = createTestEnv('vaw-c-revert-guards');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 'gate-c-guards', author: HUMAN });
      const target = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        idempotencyKey: 'guard-target',
        author: HUMAN,
        revisions: [
          knowledgeInput({ logicalId: 'D1', statement: 'Use SQLite' }),
          knowledgeInput({
            logicalId: 'C1',
            kind: 'constraint',
            statement: 'Never drop audit rows',
          }),
        ],
      });
      const divergent = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: target.commit.id,
        idempotencyKey: 'guard-divergent',
        author: HUMAN,
        revisions: [knowledgeInput({ logicalId: 'D1', statement: 'Use PostgreSQL' })],
      });

      expect(() =>
        svc.revertCommit({
          workspaceId: workspace.id,
          branch: 'main',
          targetCommitId: rootCommit.id,
          expectedHead: divergent.commit.id,
          idempotencyKey: 'guard-root',
          author: HUMAN,
        }),
      ).toThrow(InvalidStateError);

      // target's D1 revision is no longer the head revision -> fail closed.
      expect(() =>
        svc.revertCommit({
          workspaceId: workspace.id,
          branch: 'main',
          targetCommitId: target.commit.id,
          expectedHead: divergent.commit.id,
          idempotencyKey: 'guard-diverged',
          author: HUMAN,
        }),
      ).toThrow(InvalidStateError);

      // A commit on a sibling branch is not an ancestor of main HEAD.
      const sibling = svc.forkBranch({
        workspaceId: workspace.id,
        fromCommitId: rootCommit.id,
        branchName: 'sibling',
        author: HUMAN,
      });
      const siblingCommit = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: sibling.name,
        expectedHead: sibling.headCommitId,
        idempotencyKey: 'guard-sibling',
        author: HUMAN,
        revisions: [knowledgeInput({ logicalId: 'S1', statement: 'Sibling only' })],
      });
      expect(() =>
        svc.revertCommit({
          workspaceId: workspace.id,
          branch: 'main',
          targetCommitId: siblingCommit.commit.id,
          expectedHead: divergent.commit.id,
          idempotencyKey: 'guard-nonancestor',
          author: HUMAN,
        }),
      ).toThrow(InvalidStateError);

      // main is protected; reverting a decision/constraint requires a human author.
      const agentTarget = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: divergent.commit.id,
        idempotencyKey: 'guard-agent-target',
        author: HUMAN,
        revisions: [
          knowledgeInput({ logicalId: 'F2', kind: 'fact', statement: 'Fact for revert' }),
          knowledgeInput({
            logicalId: 'C2',
            kind: 'constraint',
            statement: 'Agent must not revert this constraint',
          }),
        ],
      });
      const agentHead = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: agentTarget.commit.id,
        idempotencyKey: 'guard-agent-head',
        author: HUMAN,
        revisions: [knowledgeInput({ logicalId: 'F3', kind: 'fact', statement: 'Another fact' })],
      });
      expect(() =>
        svc.revertCommit({
          workspaceId: workspace.id,
          branch: 'main',
          targetCommitId: agentTarget.commit.id,
          expectedHead: agentHead.commit.id,
          idempotencyKey: 'guard-agent',
          author: { id: 'agent:test', kind: 'agent' },
        }),
      ).toThrow(AuthorizationError);
      expect(store.getRef(workspace.id, 'main')?.headCommitId).toBe(agentHead.commit.id);

      // A human may perform the same protected-branch revert.
      const humanRevert = svc.revertCommit({
        workspaceId: workspace.id,
        branch: 'main',
        targetCommitId: agentTarget.commit.id,
        expectedHead: agentHead.commit.id,
        idempotencyKey: 'guard-human',
        author: HUMAN,
      });
      expect(store.getRef(workspace.id, 'main')?.headCommitId).toBe(humanRevert.commit.id);
      expect(
        svc.getKnowledgeRecord({ workspaceId: workspace.id, ref: 'main', logicalId: 'C2' }),
      ).toBeNull();
    } finally {
      store.close();
    }
  });

  it('removes records newly added by the target and invalidates dependents that still reference them', () => {
    const { store, svc } = createTestEnv('vaw-c-revert-addition');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 'gate-c-addition', author: HUMAN });
      const target = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        idempotencyKey: 'addition-target',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'F-added',
            kind: 'fact',
            statement: 'Rollout window is Tuesday',
          }),
        ],
      });
      const later = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: target.commit.id,
        idempotencyKey: 'addition-later',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'D-dependent',
            statement: 'Schedule rollout from the Tuesday window',
            dependsOn: [{ logicalId: 'F-added' }],
          }),
        ],
      });

      const reverted = svc.revertCommit({
        workspaceId: workspace.id,
        branch: 'main',
        targetCommitId: target.commit.id,
        expectedHead: later.commit.id,
        idempotencyKey: 'addition-revert',
        author: HUMAN,
      });
      expect(reverted.changedLogicalIds).toEqual(['F-added']);
      expect(
        svc.getKnowledgeRecord({ workspaceId: workspace.id, ref: 'main', logicalId: 'F-added' }),
      ).toBeNull();
      expect(
        svc.getKnowledgeRecord({
          workspaceId: workspace.id,
          ref: 'main',
          logicalId: 'D-dependent',
        })?.status,
      ).toBe('needs_review');
    } finally {
      store.close();
    }
  });

  it('rolls back revert atomically on injected faults, retries, and never mutates prior commits or audits', () => {
    const { store, svc } = createTestEnv('vaw-c-revert-fault');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 'gate-c-fault', author: HUMAN });
      const seed = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        idempotencyKey: 'fault-seed',
        author: HUMAN,
        revisions: [knowledgeInput({ logicalId: 'D1', statement: 'Use SQLite' })],
      });
      const target = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: seed.commit.id,
        idempotencyKey: 'fault-target',
        author: HUMAN,
        revisions: [knowledgeInput({ logicalId: 'D1', statement: 'Use PostgreSQL' })],
      });
      const later = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: target.commit.id,
        idempotencyKey: 'fault-later',
        author: HUMAN,
        revisions: [knowledgeInput({ logicalId: 'F1', kind: 'fact', statement: 'Later fact' })],
      });

      const targetSnapshot = svc.getCommit({
        workspaceId: workspace.id,
        commitId: target.commit.id,
      });
      const auditSnapshot = svc.listAuditEvents({ workspaceId: workspace.id });

      store.setFaultInjector((point, label) => {
        if (label === 'revertCommit' && point === 'before_commit') {
          throw new Error('INJECTED_REVERT');
        }
      });
      expect(() =>
        svc.revertCommit({
          workspaceId: workspace.id,
          branch: 'main',
          targetCommitId: target.commit.id,
          expectedHead: later.commit.id,
          idempotencyKey: 'fault-revert',
          author: HUMAN,
        }),
      ).toThrow(/INJECTED_REVERT/);
      expect(store.getRef(workspace.id, 'main')?.headCommitId).toBe(later.commit.id);
      expect(
        svc.listAuditEvents({ workspaceId: workspace.id, type: 'commit_reverted' }),
      ).toHaveLength(0);
      expect(store.getIdempotency(workspace.id, 'fault-revert')).toBeNull();
      expect(
        svc.getKnowledgeRecord({ workspaceId: workspace.id, ref: 'main', logicalId: 'D1' })
          ?.statement,
      ).toBe('Use PostgreSQL');

      store.setFaultInjector(undefined);
      const retried = svc.revertCommit({
        workspaceId: workspace.id,
        branch: 'main',
        targetCommitId: target.commit.id,
        expectedHead: later.commit.id,
        idempotencyKey: 'fault-revert',
        author: HUMAN,
      });
      expect(
        svc.getKnowledgeRecord({ workspaceId: workspace.id, ref: 'main', logicalId: 'D1' })
          ?.statement,
      ).toBe('Use SQLite');
      expect(
        svc.getCommit({ workspaceId: workspace.id, commitId: target.commit.id }),
      ).toEqual(targetSnapshot);

      // Prior authoritative audit events remain byte-for-byte present; exactly one is appended.
      const afterAudits = svc.listAuditEvents({ workspaceId: workspace.id });
      expect(afterAudits.slice(0, auditSnapshot.length)).toEqual(auditSnapshot);
      expect(afterAudits).toHaveLength(auditSnapshot.length + 1);
      expect(afterAudits.at(-1)!.commitId).toBe(retried.commit.id);
      expect(afterAudits.at(-1)!.type).toBe('commit_reverted');
    } finally {
      store.close();
    }
  });
});
