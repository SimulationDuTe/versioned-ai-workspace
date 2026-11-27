import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CasConflictError,
  hashCanonicalObject,
  IdempotencyMismatchError,
} from '@vaw/core';
import type { FaultPoint } from '@vaw/sqlite';
import { createTestEnv, disposeTestEnv, HUMAN, knowledgeInput } from './helpers/b1-env.js';

afterEach(disposeTestEnv);

const HOST = { systemInstructions: 'You are a careful engineering assistant.' };
const TASK = 'Plan the storage migration';

describe('B2 T07: InputReceipt, exactInput and blame audit trail', () => {
  it('persists verifiable full/fractional receipts and independent receipt ids on the same commit', () => {
    const { dbPath, store, svc } = createTestEnv('vaw-b2-t07');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 'b2-t07', author: HUMAN });
      const first = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        idempotencyKey: 't07-k1',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'D1',
            slotKey: 'decision/storage-engine',
            statement: 'Use SQLite for the first release',
          }),
        ],
      });

      const managed = svc.compileContext({
        workspaceId: workspace.id,
        ref: 'main',
        task: TASK,
        hostPrefix: HOST,
        budget: { maxInputTokens: 2000 },
        executionId: 'exec-t07',
        idempotencyKey: 't07-managed',
        author: HUMAN,
        createdAt: '2026-11-27T00:00:00.000Z',
      });
      expect(managed.receipt.hostCoverage).toBe('managed_portion_only');
      expect(managed.receipt.workspaceCommitId).toBe(first.commit.id);

      const full = svc.compileContext({
        workspaceId: workspace.id,
        ref: 'main',
        task: TASK,
        hostPrefix: HOST,
        budget: { maxInputTokens: 2000 },
        hostCoverage: 'full',
        idempotencyKey: 't07-full',
        author: HUMAN,
        createdAt: '2026-11-27T00:00:00.000Z',
      });
      expect(full.receipt.hostCoverage).toBe('full');

      const fetched = svc.getInputReceipt({
        workspaceId: workspace.id,
        receiptId: full.receipt.id,
      });
      expect(fetched.exactInput).not.toBeNull();
      const exact = fetched.exactInput!;
      expect(exact.hostCoverage).toBe('full');
      expect(exact.task).toBe(TASK);
      expect(exact.ref).toBe('main');
      expect(exact.workspaceCommitId).toBe(first.commit.id);
      expect(exact.workspacePrefix.map((entry) => entry.logicalId)).toEqual(['D1']);
      expect(exact.dynamicContext.task).toBe(TASK);
      expect(exact.prefixHashes).toEqual(full.context.prefixHashes);
      expect(exact.sourceMap.length).toBeGreaterThan(0);
      expect(exact.excluded).toEqual(full.context.excluded);

      const recomputed = hashCanonicalObject('compiled_context_input', 2, exact).hash;
      expect(full.receipt.inputHash).toBe(recomputed);
      expect(full.receipt.exactInputRef).toBe(recomputed);

      // Same commit + same createdAt + different idempotency keys must not collide the PK.
      const twinA = svc.compileContext({
        workspaceId: workspace.id,
        ref: 'main',
        task: TASK,
        hostPrefix: HOST,
        budget: { maxInputTokens: 2000 },
        idempotencyKey: 't07-twin-a',
        author: HUMAN,
        createdAt: '2026-11-27T00:00:01.000Z',
      });
      const twinB = svc.compileContext({
        workspaceId: workspace.id,
        ref: 'main',
        task: TASK,
        hostPrefix: HOST,
        budget: { maxInputTokens: 2000 },
        idempotencyKey: 't07-twin-b',
        author: HUMAN,
        createdAt: '2026-11-27T00:00:01.000Z',
      });
      expect(twinA.receipt.id).not.toBe(twinB.receipt.id);
      expect(twinA.receipt.exactInputRef).toBe(twinB.receipt.exactInputRef);
      expect(twinA.receipt.inputHash).toBe(twinB.receipt.inputHash);
      const replayA = svc.compileContext({
        workspaceId: workspace.id,
        ref: 'main',
        task: TASK,
        hostPrefix: HOST,
        budget: { maxInputTokens: 2000 },
        idempotencyKey: 't07-twin-a',
        author: HUMAN,
        createdAt: '2026-11-27T00:00:01.000Z',
      });
      expect(replayA.receipt.id).toBe(twinA.receipt.id);

      expect(() =>
        svc.compileContext({
          workspaceId: workspace.id,
          ref: 'main',
          task: 'A different payload',
          hostPrefix: HOST,
          budget: { maxInputTokens: 2000 },
          idempotencyKey: 't07-twin-a',
          author: HUMAN,
        }),
      ).toThrow(IdempotencyMismatchError);

      // A second commit advances main; a stale expectedHead must fail closed.
      const second = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: first.commit.id,
        idempotencyKey: 't07-k2',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'D1',
            slotKey: 'decision/storage-engine',
            statement: 'Move the first release to PostgreSQL',
          }),
        ],
      });
      expect(() =>
        svc.compileContext({
          workspaceId: workspace.id,
          ref: 'main',
          task: TASK,
          hostPrefix: HOST,
          budget: { maxInputTokens: 2000 },
          expectedHead: first.commit.id,
          idempotencyKey: 't07-stale-head',
          author: HUMAN,
        }),
      ).toThrow(CasConflictError);

      const steps = svc.blame({ workspaceId: workspace.id, ref: 'main', logicalId: 'D1' });
      expect(steps.map((step) => step.commitId)).toEqual([first.commit.id, second.commit.id]);
      expect(steps[0]!.inputReceiptIds).toEqual(
        expect.arrayContaining([
          managed.receipt.id,
          full.receipt.id,
          twinA.receipt.id,
          twinB.receipt.id,
        ]),
      );
      expect(steps[0]!.inputReceiptIds).toHaveLength(4);
      expect(steps.at(-1)!.revisionId).toBe(
        svc.getKnowledgeRecord({ workspaceId: workspace.id, ref: 'main', logicalId: 'D1' })!.revisionId,
      );

      const compiledEvents = store
        .listAuditEvents(workspace.id)
        .filter((event) => event.type === 'context_compiled');
      expect(compiledEvents).toHaveLength(4);
      expect(compiledEvents.map((event) => event.details?.receiptId)).toEqual(
        expect.arrayContaining([
          managed.receipt.id,
          full.receipt.id,
          twinA.receipt.id,
          twinB.receipt.id,
        ]),
      );

      const db = new DatabaseSync(dbPath);
      try {
        expect(() =>
          db
            .prepare('UPDATE input_receipts SET execution_id = ? WHERE id = ?')
            .run('exec-other', full.receipt.id),
        ).toThrow(/IMMUTABLE/);
        expect(() =>
          db.prepare('DELETE FROM input_receipts WHERE id = ?').run(full.receipt.id),
        ).toThrow(/IMMUTABLE/);
      } finally {
        db.close();
      }
    } finally {
      store.close();
    }
  });

  it('rolls back compileContext atomically on injected faults and retries with the same key', () => {
    const points: FaultPoint[] = ['after_put_object', 'before_commit'];
    for (const point of points) {
      const { store, svc } = createTestEnv(`vaw-b2-t07-fault-${point}`);
      try {
        const { workspace, rootCommit } = svc.initWorkspace({ name: `b2-t07-${point}`, author: HUMAN });
        svc.applyExplicitRevision({
          workspaceId: workspace.id,
          branch: 'main',
          expectedHead: rootCommit.id,
          idempotencyKey: 'fault-seed',
          author: HUMAN,
          revisions: [
            knowledgeInput({ logicalId: 'D1', statement: 'Use SQLite as the baseline' }),
          ],
        });
        const compile = (key: string) =>
          svc.compileContext({
            workspaceId: workspace.id,
            ref: 'main',
            task: TASK,
            hostPrefix: HOST,
            budget: { maxInputTokens: 2000 },
            idempotencyKey: key,
            author: HUMAN,
            createdAt: '2026-11-27T01:00:00.000Z',
          });

        const before = svc.listInputReceipts({ workspaceId: workspace.id }).length;
        const auditsBefore = store
          .listAuditEvents(workspace.id)
          .filter((event) => event.type === 'context_compiled').length;
        store.setFaultInjector((faultPoint, txLabel) => {
          if (txLabel === 'compileContext' && faultPoint === point) {
            throw new Error(`INJECTED:${faultPoint}`);
          }
        });
        expect(() => compile('fault-key')).toThrow(/INJECTED/);
        expect(svc.listInputReceipts({ workspaceId: workspace.id })).toHaveLength(before);
        expect(
          store.listAuditEvents(workspace.id).filter((event) => event.type === 'context_compiled'),
        ).toHaveLength(auditsBefore);

        store.setFaultInjector(() => {});
        const retried = compile('fault-key');
        expect(svc.listInputReceipts({ workspaceId: workspace.id })).toHaveLength(before + 1);
        expect(retried.receipt.id).toMatch(/^rcpt_/);
      } finally {
        store.close();
      }
    }
  });

  it('records a merge conflict resolution as the last blame step and tracks later deprecation', () => {
    const { store, svc } = createTestEnv('vaw-b2-t07-merge-blame');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 'b2-t07-merge', author: HUMAN });
      const seed = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        idempotencyKey: 'merge-seed',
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
      const target = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: seed.commit.id,
        idempotencyKey: 'merge-target',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'D1',
            slotKey: 'decision/storage-engine',
            statement: 'Keep PostgreSQL on the target branch',
          }),
        ],
      });
      const source = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'experimental',
        expectedHead: seed.commit.id,
        idempotencyKey: 'merge-source',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'D1',
            slotKey: 'decision/storage-engine',
            statement: 'Try MySQL on the exploration branch',
          }),
        ],
      });

      const proposal = svc.prepareMerge({
        workspaceId: workspace.id,
        sourceBranch: 'experimental',
        targetBranch: 'main',
        expectedSourceHead: source.commit.id,
        expectedTargetHead: target.commit.id,
        idempotencyKey: 'merge-prepare',
        author: HUMAN,
      });
      const conflict = proposal.conflicts.find((entry) => entry.type === 'identity_conflict');
      expect(conflict).toBeTruthy();
      const resolved = svc.resolveMergeConflict({
        workspaceId: workspace.id,
        proposalId: proposal.id,
        conflictId: conflict!.id,
        chosen: 'target',
        note: 'Target decision remains authoritative',
        idempotencyKey: 'merge-resolve',
        author: HUMAN,
      });
      svc.reviewMergeProposal({
        workspaceId: workspace.id,
        proposalId: resolved.id,
        expectedProposalDigest: resolved.proposalDigest,
        decision: 'approve',
        reviewer: HUMAN,
        idempotencyKey: 'merge-approve',
      });
      const merged = svc.executeMerge({
        workspaceId: workspace.id,
        proposalId: resolved.id,
        expectedTargetHead: target.commit.id,
        expectedProposalDigest: resolved.proposalDigest,
        idempotencyKey: 'merge-execute',
        author: HUMAN,
      });

      const beforeDeprecate = svc.blame({ workspaceId: workspace.id, ref: 'main', logicalId: 'D1' });
      const effective = svc.getKnowledgeRecord({
        workspaceId: workspace.id,
        ref: 'main',
        logicalId: 'D1',
      })!;
      expect(beforeDeprecate.at(-1)!.commitId).toBe(merged.commit.id);
      expect(beforeDeprecate.at(-1)!.mergeProposalId).toBe(proposal.id);
      expect(beforeDeprecate.at(-1)!.revisionId).toBe(effective.revisionId);

      const deprecated = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: merged.commit.id,
        idempotencyKey: 'merge-deprecate',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'D1',
            slotKey: 'decision/storage-engine',
            statement: 'Retire the storage decision',
            status: 'deprecated',
          }),
        ],
      });
      const afterDeprecate = svc.blame({ workspaceId: workspace.id, ref: 'main', logicalId: 'D1' });
      expect(afterDeprecate.at(-1)!.commitId).toBe(deprecated.commit.id);
      expect(afterDeprecate.at(-1)!.status).toBe('deprecated');
      expect(afterDeprecate.at(-1)!.revisionId).toBe(
        svc.getKnowledgeRecord({ workspaceId: workspace.id, ref: 'main', logicalId: 'D1' })!.revisionId,
      );
    } finally {
      store.close();
    }
  });

  it('records deprecation/re-verification transitions in blame', () => {
    const { store, svc } = createTestEnv('vaw-b2-t07-reverify');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 'b2-t07-reverify', author: HUMAN });
      const seed = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        idempotencyKey: 'reverify-seed',
        author: HUMAN,
        revisions: [
          knowledgeInput({ logicalId: 'F1', kind: 'fact', statement: 'Benchmark is 40ms' }),
          knowledgeInput({
            logicalId: 'D1',
            statement: 'Size the cache from the 40ms benchmark',
            dependsOn: [{ logicalId: 'F1' }],
          }),
        ],
      });
      const deprecated = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: seed.commit.id,
        idempotencyKey: 'reverify-deprecate',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'F1',
            kind: 'fact',
            status: 'deprecated',
            statement: 'Benchmark is no longer valid',
          }),
        ],
      });
      expect(
        svc.getKnowledgeRecord({ workspaceId: workspace.id, ref: 'main', logicalId: 'D1' })?.status,
      ).toBe('needs_review');

      const restored = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: deprecated.commit.id,
        idempotencyKey: 'reverify-restore',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'F1',
            kind: 'fact',
            status: 'accepted',
            statement: 'Benchmark re-run and valid again',
          }),
        ],
      });
      const revived = svc.reverifyRecord({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: restored.commit.id,
        idempotencyKey: 'reverify-d1',
        author: HUMAN,
        logicalId: 'D1',
        basis: 'Cache sizing reconfirmed against the re-validated benchmark',
      });
      expect(
        svc.getKnowledgeRecord({ workspaceId: workspace.id, ref: 'main', logicalId: 'D1' })?.status,
      ).toBe('accepted');
      const steps = svc.blame({ workspaceId: workspace.id, ref: 'main', logicalId: 'D1' });
      expect(steps.at(-1)!.commitId).toBe(revived.commit.id);
      expect(steps.at(-1)!.status).toBe('accepted');
      expect(steps.at(-1)!.revisionId).toBe(
        svc.getKnowledgeRecord({ workspaceId: workspace.id, ref: 'main', logicalId: 'D1' })!.revisionId,
      );
      expect(steps.some((step) => step.status === 'needs_review')).toBe(true);
      expect(steps.some((step) => step.status === 'deprecated')).toBe(false);
    } finally {
      store.close();
    }
  });
});
