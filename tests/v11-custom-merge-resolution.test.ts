import { afterEach, describe, expect, it } from 'vitest';
import {
  AGENT,
  HUMAN,
  createTestEnv,
  disposeTestEnv,
  knowledgeInput,
} from './helpers/b1-env.js';
import { AuthorizationError, InvalidStateError, TrustViolationError } from '@vaw/core';

afterEach(disposeTestEnv);

function customDecision(input: {
  logicalId: string;
  statement: string;
  slotKey?: string;
  scopeKey?: string;
  sourceTrust?: 'user_direct' | 'external_untrusted';
}) {
  return knowledgeInput({
    logicalId: input.logicalId,
    statement: input.statement,
    ...(input.slotKey ? { slotKey: input.slotKey } : {}),
    ...(input.scopeKey ? { scopeKey: input.scopeKey } : {}),
    sourceTrust: input.sourceTrust ?? 'user_direct',
  });
}

describe('v1.1 custom merge conflict resolution', () => {
  it('synthesizes an identity_conflict record, binds the digest and exposes it through search/blame', () => {
    const { store, svc } = createTestEnv('vaw-v11-custom-identity');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({
        name: 'v11-custom-identity',
        author: HUMAN,
      });
      const seed = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        idempotencyKey: 'seed',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'D1',
            slotKey: 'decision/runtime',
            scopeKey: 'env:prod',
            statement: 'Use the baseline runtime',
          }),
        ],
      });
      svc.forkBranch({
        workspaceId: workspace.id,
        fromCommitId: seed.commit.id,
        branchName: 'source',
        author: HUMAN,
      });
      const target = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: seed.commit.id,
        idempotencyKey: 'target',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'D1',
            slotKey: 'decision/runtime',
            scopeKey: 'env:prod',
            statement: 'Target side keeps the fast path',
          }),
        ],
      });
      const source = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'source',
        expectedHead: seed.commit.id,
        idempotencyKey: 'source',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'D1',
            slotKey: 'decision/runtime',
            scopeKey: 'env:prod',
            statement: 'Source side keeps the safety gate',
          }),
        ],
      });

      const proposal = svc.prepareMerge({
        workspaceId: workspace.id,
        sourceBranch: 'source',
        targetBranch: 'main',
        expectedSourceHead: source.commit.id,
        expectedTargetHead: target.commit.id,
        idempotencyKey: 'prepare',
        author: HUMAN,
      });
      const conflict = proposal.conflicts.find((entry) => entry.type === 'identity_conflict');
      expect(conflict).toBeDefined();
      expect(proposal.state).toBe('changes_requested');

      expect(() =>
        svc.resolveMergeConflict({
          workspaceId: workspace.id,
          proposalId: proposal.id,
          conflictId: conflict!.id,
          chosen: 'custom',
          idempotencyKey: 'missing-custom',
          author: HUMAN,
        }),
      ).toThrow(InvalidStateError);
      expect(() =>
        svc.resolveMergeConflict({
          workspaceId: workspace.id,
          proposalId: proposal.id,
          conflictId: conflict!.id,
          chosen: 'custom',
          customRevision: customDecision({
            logicalId: 'D-other',
            statement: 'Wrong identity',
            slotKey: 'decision/runtime',
            scopeKey: 'env:prod',
          }),
          idempotencyKey: 'wrong-logical-id',
          author: HUMAN,
        }),
      ).toThrow(InvalidStateError);
      expect(() =>
        svc.resolveMergeConflict({
          workspaceId: workspace.id,
          proposalId: proposal.id,
          conflictId: conflict!.id,
          chosen: 'custom',
          customRevision: customDecision({
            logicalId: 'D1',
            statement: 'Untrusted synthesis',
            slotKey: 'decision/runtime',
            scopeKey: 'env:prod',
            sourceTrust: 'external_untrusted',
          }),
          idempotencyKey: 'untrusted-custom',
          author: HUMAN,
        }),
      ).toThrow(TrustViolationError);
      expect(() =>
        svc.resolveMergeConflict({
          workspaceId: workspace.id,
          proposalId: proposal.id,
          conflictId: conflict!.id,
          chosen: 'custom',
          customRevision: customDecision({
            logicalId: 'D1',
            statement: 'Agent synthesis',
            slotKey: 'decision/runtime',
            scopeKey: 'env:prod',
          }),
          idempotencyKey: 'agent-custom',
          author: AGENT,
        }),
      ).toThrow(AuthorizationError);
      expect(() =>
        svc.resolveMergeConflict({
          workspaceId: workspace.id,
          proposalId: proposal.id,
          conflictId: conflict!.id,
          chosen: 'source',
          customRevision: customDecision({
            logicalId: 'D1',
            statement: 'Source plus illegal custom',
            slotKey: 'decision/runtime',
            scopeKey: 'env:prod',
          }),
          idempotencyKey: 'non-custom-with-revision',
          author: HUMAN,
        }),
      ).toThrow(InvalidStateError);

      const customRevision = customDecision({
        logicalId: 'D1',
        statement: 'Synthesized fast path with a safety gate',
        slotKey: 'decision/runtime',
        scopeKey: 'env:prod',
      });
      const resolved = svc.resolveMergeConflict({
        workspaceId: workspace.id,
        proposalId: proposal.id,
        conflictId: conflict!.id,
        chosen: 'custom',
        customRevision,
        note: 'Combine both branch requirements',
        idempotencyKey: 'resolve',
        author: HUMAN,
      });
      const resolution = resolved.conflicts.find((entry) => entry.id === conflict!.id)!.resolution!;
      expect(resolution.chosen).toBe('custom');
      expect(resolution.customRevisionDigest).toMatch(/^[a-f0-9]{64}$/);
      expect(resolved.proposalDigest).not.toBe(proposal.proposalDigest);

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
      const d1 = records.find((record) => record.identity.logicalId === 'D1');
      expect(d1?.status).toBe('accepted');
      expect(d1?.statement).toBe('Synthesized fast path with a safety gate');
      expect(merged.commit.parents).toEqual([target.commit.id, source.commit.id]);
      expect(svc.getCommit({ workspaceId: workspace.id, commitId: merged.commit.id }).mergeProposalId).toBe(
        proposal.id,
      );
      const hits = svc.searchAt({
        workspaceId: workspace.id,
        ref: 'main',
        query: 'Synthesized',
      });
      expect(hits.hits.some((hit) => hit.logicalId === 'D1')).toBe(true);
      const blame = svc.blame({
        workspaceId: workspace.id,
        ref: 'main',
        logicalId: 'D1',
      });
      const last = blame[blame.length - 1]!;
      expect(last.commitId).toBe(merged.commit.id);
      expect(last.mergeProposalId).toBe(proposal.id);
    } finally {
      store.close();
    }
  });

  it('synthesizes a slot_conflict custom record and deprecates both original slot values', () => {
    const { store, svc } = createTestEnv('vaw-v11-custom-slot');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({
        name: 'v11-custom-slot',
        author: HUMAN,
      });
      svc.forkBranch({
        workspaceId: workspace.id,
        fromCommitId: rootCommit.id,
        branchName: 'source',
        author: HUMAN,
      });
      const target = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        idempotencyKey: 'target-slot',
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
      const source = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'source',
        expectedHead: rootCommit.id,
        idempotencyKey: 'source-slot',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'D3',
            slotKey: 'decision/storage-engine',
            scopeKey: 'env:prod',
            statement: 'Use MySQL',
          }),
        ],
      });
      const proposal = svc.prepareMerge({
        workspaceId: workspace.id,
        sourceBranch: 'source',
        targetBranch: 'main',
        expectedSourceHead: source.commit.id,
        expectedTargetHead: target.commit.id,
        idempotencyKey: 'prepare-slot',
        author: HUMAN,
      });
      const conflict = proposal.conflicts.find((entry) => entry.type === 'slot_conflict');
      expect(conflict).toBeDefined();

      expect(() =>
        svc.resolveMergeConflict({
          workspaceId: workspace.id,
          proposalId: proposal.id,
          conflictId: conflict!.id,
          chosen: 'custom',
          customRevision: customDecision({
            logicalId: 'D4',
            statement: 'Use SQLite with PostgreSQL compatibility',
            slotKey: 'decision/other-slot',
            scopeKey: 'env:prod',
          }),
          idempotencyKey: 'wrong-slot',
          author: HUMAN,
        }),
      ).toThrow(InvalidStateError);

      const resolved = svc.resolveMergeConflict({
        workspaceId: workspace.id,
        proposalId: proposal.id,
        conflictId: conflict!.id,
        chosen: 'custom',
        customRevision: customDecision({
          logicalId: 'D4',
          statement: 'Use SQLite with PostgreSQL compatibility',
          slotKey: 'decision/storage-engine',
          scopeKey: 'env:prod',
        }),
        idempotencyKey: 'resolve-slot',
        author: HUMAN,
      });
      const approved = svc.reviewMergeProposal({
        workspaceId: workspace.id,
        proposalId: resolved.id,
        expectedProposalDigest: resolved.proposalDigest,
        decision: 'approve',
        reviewer: HUMAN,
        idempotencyKey: 'approve-slot',
      });
      const merged = svc.executeMerge({
        workspaceId: workspace.id,
        proposalId: resolved.id,
        expectedTargetHead: target.commit.id,
        expectedProposalDigest: approved.proposal.proposalDigest,
        idempotencyKey: 'merge-slot',
        author: HUMAN,
      });

      const records = svc.listKnowledgeAt({ workspaceId: workspace.id, ref: 'main' }).records;
      const byId = new Map(records.map((record) => [record.identity.logicalId, record]));
      expect(byId.get('D4')?.status).toBe('accepted');
      expect(byId.get('D4')?.statement).toBe('Use SQLite with PostgreSQL compatibility');
      expect(byId.get('D2')?.status).toBe('deprecated');
      expect(byId.get('D3')?.status).toBe('deprecated');
      expect(byId.get('D2')?.statusReason).toContain('custom synthesized slot value');
      expect(byId.get('D3')?.statusReason).toContain('custom synthesized slot value');
      expect(merged.commit.parents).toEqual([target.commit.id, source.commit.id]);
    } finally {
      store.close();
    }
  });

  it('propagates needs_review to pinned downstream dependents after custom synthesis', () => {
    const { store, svc } = createTestEnv('vaw-v11-custom-dependency');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({
        name: 'v11-custom-dependency',
        author: HUMAN,
      });
      const seed = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        idempotencyKey: 'seed',
        author: HUMAN,
        revisions: [
          knowledgeInput({ logicalId: 'U', kind: 'fact', statement: 'Upstream baseline' }),
        ],
      });
      svc.forkBranch({
        workspaceId: workspace.id,
        fromCommitId: seed.commit.id,
        branchName: 'source-dep',
        author: HUMAN,
      });
      const targetUpstream = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: seed.commit.id,
        idempotencyKey: 'target-upstream',
        author: HUMAN,
        revisions: [
          knowledgeInput({ logicalId: 'U', kind: 'fact', statement: 'Target upstream value' }),
        ],
      });
      const targetUpstreamRecord = svc
        .listKnowledgeAt({ workspaceId: workspace.id, ref: 'main' })
        .records.find((record) => record.identity.logicalId === 'U')!;
      const target = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: targetUpstream.commit.id,
        idempotencyKey: 'target-dependent',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'D',
            kind: 'decision',
            statement: 'Depend on the upstream baseline',
            dependsOn: [
              { logicalId: 'U', pinnedRevisionId: targetUpstreamRecord.revisionId },
            ],
          }),
        ],
      });
      const source = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'source-dep',
        expectedHead: seed.commit.id,
        idempotencyKey: 'source-upstream',
        author: HUMAN,
        revisions: [
          knowledgeInput({ logicalId: 'U', kind: 'fact', statement: 'Source upstream value' }),
        ],
      });
      const proposal = svc.prepareMerge({
        workspaceId: workspace.id,
        sourceBranch: 'source-dep',
        targetBranch: 'main',
        expectedSourceHead: source.commit.id,
        expectedTargetHead: target.commit.id,
        idempotencyKey: 'prepare-dep',
        author: HUMAN,
      });
      const conflict = proposal.conflicts.find(
        (entry) => entry.type === 'identity_conflict' && entry.logicalId === 'U',
      );
      expect(conflict).toBeDefined();
      const resolved = svc.resolveMergeConflict({
        workspaceId: workspace.id,
        proposalId: proposal.id,
        conflictId: conflict!.id,
        chosen: 'custom',
        customRevision: knowledgeInput({
          logicalId: 'U',
          kind: 'fact',
          statement: 'Custom upstream synthesis',
        }),
        idempotencyKey: 'resolve-dep',
        author: HUMAN,
      });
      const approved = svc.reviewMergeProposal({
        workspaceId: workspace.id,
        proposalId: resolved.id,
        expectedProposalDigest: resolved.proposalDigest,
        decision: 'approve',
        reviewer: HUMAN,
        idempotencyKey: 'approve-dep',
      });
      svc.executeMerge({
        workspaceId: workspace.id,
        proposalId: resolved.id,
        expectedTargetHead: target.commit.id,
        expectedProposalDigest: approved.proposal.proposalDigest,
        idempotencyKey: 'merge-dep',
        author: HUMAN,
      });

      const records = svc.listKnowledgeAt({ workspaceId: workspace.id, ref: 'main' }).records;
      const dependent = records.find((record) => record.identity.logicalId === 'D');
      expect(dependent?.status).toBe('needs_review');
      expect(dependent?.statusReason).toContain('upstream U');
    } finally {
      store.close();
    }
  });
});
