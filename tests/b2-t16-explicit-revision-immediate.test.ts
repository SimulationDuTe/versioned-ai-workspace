import { afterEach, describe, expect, it } from 'vitest';
import { createTestEnv, disposeTestEnv, HUMAN, knowledgeInput } from './helpers/b1-env.js';

afterEach(disposeTestEnv);

describe('B2 T16: explicit revision is immediately visible and survives merge', () => {
  it('reflects an explicit revision at the next compile without review and keeps it under target-chosen merge', () => {
    const { store, svc } = createTestEnv('vaw-b2-t16');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 'b2-t16', author: HUMAN });
      const seed = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        idempotencyKey: 't16-seed',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'D1',
            slotKey: 'decision/storage-engine',
            statement: 'Use SQLite for the first release',
          }),
        ],
      });

      svc.forkBranch({
        workspaceId: workspace.id,
        fromCommitId: seed.commit.id,
        branchName: 'experimental',
        author: HUMAN,
      });

      const explicit = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: seed.commit.id,
        idempotencyKey: 't16-explicit',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'D1',
            slotKey: 'decision/storage-engine',
            statement: 'Switch immediately to PostgreSQL after the explicit decision',
          }),
        ],
      });

      // No merge, no review: the new revision is effective at the very next read.
      const immediate = svc.getKnowledgeRecord({
        workspaceId: workspace.id,
        ref: 'main',
        logicalId: 'D1',
      });
      expect(immediate?.revisionId).not.toBe(seed.commit.id);
      expect(immediate?.statement).toContain('PostgreSQL');
      const context = svc.previewContext({
        workspaceId: workspace.id,
        ref: 'main',
        task: 'Continue the migration',
        hostPrefix: {},
        budget: { maxInputTokens: 500 },
      });
      expect(context.workspacePrefix.find((entry) => entry.logicalId === 'D1')?.statement).toContain(
        'PostgreSQL',
      );

      // The same logical id diverges on the exploration branch; target choice must win.
      const source = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'experimental',
        expectedHead: seed.commit.id,
        idempotencyKey: 't16-source',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'D1',
            slotKey: 'decision/storage-engine',
            statement: 'Try MySQL from the exploration branch',
          }),
        ],
      });

      const proposal = svc.prepareMerge({
        workspaceId: workspace.id,
        sourceBranch: 'experimental',
        targetBranch: 'main',
        expectedSourceHead: source.commit.id,
        expectedTargetHead: explicit.commit.id,
        idempotencyKey: 't16-prepare',
        author: HUMAN,
      });
      const conflict = proposal.conflicts.find((entry) => entry.type !== 'slot_conflict');
      expect(conflict).toBeTruthy();
      const resolved = svc.resolveMergeConflict({
        workspaceId: workspace.id,
        proposalId: proposal.id,
        conflictId: conflict!.id,
        chosen: 'target',
        note: 'The explicit decision on main remains authoritative',
        idempotencyKey: 't16-resolve',
        author: HUMAN,
      });
      svc.reviewMergeProposal({
        workspaceId: workspace.id,
        proposalId: resolved.id,
        expectedProposalDigest: resolved.proposalDigest,
        decision: 'approve',
        reviewer: HUMAN,
        idempotencyKey: 't16-approve',
      });
      const merged = svc.executeMerge({
        workspaceId: workspace.id,
        proposalId: resolved.id,
        expectedTargetHead: explicit.commit.id,
        expectedProposalDigest: resolved.proposalDigest,
        idempotencyKey: 't16-merge',
        author: HUMAN,
      });
      expect(merged.commit.kind).toBe('knowledge_integration');

      const after = svc.getKnowledgeRecord({
        workspaceId: workspace.id,
        ref: 'main',
        logicalId: 'D1',
      });
      expect(after?.statement).toContain('PostgreSQL');
      expect(after?.statement).not.toContain('MySQL');
    } finally {
      store.close();
    }
  });

  it('applies beginTurn explicit revisions immediately and keeps host/workspace prefix hashes stable across turns', () => {
    const { store, svc } = createTestEnv('vaw-b2-t16-prefix');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 'b2-t16-prefix', author: HUMAN });
      const seed = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        idempotencyKey: 'prefix-seed',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'D1',
            slotKey: 'decision/storage-engine',
            statement: 'Use SQLite before the explicit revision',
          }),
        ],
      });
      const preview = (task: string) =>
        svc.previewContext({
          workspaceId: workspace.id,
          ref: 'main',
          task,
          hostPrefix: { systemInstructions: 'Stable host prefix' },
          budget: { maxInputTokens: 2000 },
        });

      const first = preview('Task A');
      const otherTask = preview('Task B with different wording');
      expect(otherTask.prefixHashes.hostPrefixHash).toBe(first.prefixHashes.hostPrefixHash);
      expect(otherTask.prefixHashes.workspacePrefixHash).toBe(first.prefixHashes.workspacePrefixHash);
      expect(otherTask.prefixHashes.dynamicContextHash).not.toBe(first.prefixHashes.dynamicContextHash);

      const opened = svc.beginTurn({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: seed.commit.id,
        userMessage: { role: 'user', text: 'A normal turn without state changes' },
        idempotencyKey: 'prefix-turn',
        author: HUMAN,
      });
      const afterTurn = preview('Task A');
      expect(afterTurn.prefixHashes.hostPrefixHash).toBe(first.prefixHashes.hostPrefixHash);
      expect(afterTurn.prefixHashes.workspacePrefixHash).toBe(first.prefixHashes.workspacePrefixHash);
      expect(afterTurn.prefixHashes.dynamicContextHash).not.toBe(first.prefixHashes.dynamicContextHash);

      const explicit = svc.beginTurn({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: opened.commit.id,
        userMessage: { role: 'user', text: 'Actually, switch storage now' },
        idempotencyKey: 'prefix-explicit-turn',
        author: HUMAN,
        explicitRevisions: [
          knowledgeInput({
            logicalId: 'D1',
            slotKey: 'decision/storage-engine',
            statement: 'Use PostgreSQL immediately after the explicit user correction',
          }),
        ],
      });
      const afterExplicit = preview('Task A');
      expect(afterExplicit.prefixHashes.hostPrefixHash).toBe(first.prefixHashes.hostPrefixHash);
      expect(afterExplicit.prefixHashes.workspacePrefixHash).not.toBe(
        first.prefixHashes.workspacePrefixHash,
      );
      expect(afterExplicit.workspacePrefix.map((entry) => entry.revisionId)).not.toContain(
        first.workspacePrefix[0]!.revisionId,
      );
      expect(afterExplicit.workspacePrefix[0]!.statement).toContain('PostgreSQL');
      expect(
        svc.getKnowledgeRecord({ workspaceId: workspace.id, ref: 'main', logicalId: 'D1' })?.revisionId,
      ).toBe(afterExplicit.workspacePrefix[0]!.revisionId);
      expect(explicit.commit.id).toBe(afterExplicit.workspaceCommitId);
    } finally {
      store.close();
    }
  });
});
