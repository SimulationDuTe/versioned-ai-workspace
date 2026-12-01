import { afterEach, describe, expect, it } from 'vitest';
import {
  hashCanonicalObject,
  type InputReceipt,
  type ProviderAdapter,
} from '@vaw/core';
import {
  createTestEnv,
  disposeTestEnv,
  HUMAN,
  knowledgeInput,
} from './helpers/b1-env.js';

afterEach(disposeTestEnv);

function auditCoverage(
  svc: ReturnType<typeof createTestEnv>['svc'],
  workspaceId: string,
  receipt: InputReceipt,
): string | undefined {
  return svc
    .listAuditEvents({ workspaceId, type: 'context_compiled' })
    .find((event) => event.details.receiptId === receipt.id)?.details.hostCoverage as
    | string
    | undefined;
}

describe('T12: host coverage is marked honestly at every observable boundary', () => {
  it('keeps default and explicit managed-portion coverage consistent', () => {
    const { store, svc } = createTestEnv('vaw-d-t12-managed');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 'd-t12-managed', author: HUMAN });
      const seeded = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        idempotencyKey: 'd-t12-seed',
        author: HUMAN,
        revisions: [knowledgeInput({ logicalId: 'D1', statement: 'Managed context coverage' })],
      });

      const defaultCompile = svc.compileContext({
        workspaceId: workspace.id,
        ref: 'main',
        task: 'Default host coverage',
        hostPrefix: { systemInstructions: 'host-controlled portion' },
        budget: { maxInputTokens: 2000 },
        idempotencyKey: 'd-t12-default',
        author: HUMAN,
      });
      expect(defaultCompile.receipt.hostCoverage).toBe('managed_portion_only');
      expect(auditCoverage(svc, workspace.id, defaultCompile.receipt)).toBe(
        'managed_portion_only',
      );
      expect(
        svc.getInputReceipt({
          workspaceId: workspace.id,
          receiptId: defaultCompile.receipt.id,
        }).exactInput?.hostCoverage,
      ).toBe('managed_portion_only');

      const explicitCompile = svc.compileContext({
        workspaceId: workspace.id,
        ref: 'main',
        task: 'Explicit managed host coverage',
        hostPrefix: { systemInstructions: 'host-controlled portion' },
        budget: { maxInputTokens: 2000 },
        hostCoverage: 'managed_portion_only',
        idempotencyKey: 'd-t12-explicit-managed',
        author: HUMAN,
      });
      expect(explicitCompile.receipt.hostCoverage).toBe('managed_portion_only');
      expect(auditCoverage(svc, workspace.id, explicitCompile.receipt)).toBe(
        'managed_portion_only',
      );
      expect(
        svc.getInputReceipt({
          workspaceId: workspace.id,
          receiptId: explicitCompile.receipt.id,
        }).exactInput?.hostCoverage,
      ).toBe('managed_portion_only');

      // The seed only affects the selected commit; keep the assertion explicit for reviewers.
      expect(seeded.commit.kind).toBe('knowledge_integration');
    } finally {
      store.close();
    }
  });

  it('marks a fully controlled host as full and supports exact-input hash recomputation', () => {
    const provider: ProviderAdapter = {
      name: 'd-t12-full-host',
      hostCoverage: 'full',
      countTokens: (text) => Math.ceil(text.length / 4),
      formatContext: (compiled) => ({ task: compiled.task }),
    };
    const { store, svc } = createTestEnv('vaw-d-t12-full', { providerAdapter: provider });
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 'd-t12-full', author: HUMAN });
      svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        idempotencyKey: 'd-t12-full-seed',
        author: HUMAN,
        revisions: [knowledgeInput({ logicalId: 'D1', statement: 'Fully controlled context' })],
      });

      // A provider capability alone must not claim full coverage; the host must request it.
      const conservative = svc.compileContext({
        workspaceId: workspace.id,
        ref: 'main',
        task: 'Conservative default with a capable provider',
        hostPrefix: { systemInstructions: 'host-controlled portion' },
        budget: { maxInputTokens: 2000 },
        idempotencyKey: 'd-t12-full-conservative',
        author: HUMAN,
      });
      expect(conservative.receipt.hostCoverage).toBe('managed_portion_only');

      const full = svc.compileContext({
        workspaceId: workspace.id,
        ref: 'main',
        task: 'Fully controlled host',
        hostPrefix: { systemInstructions: 'host-controlled portion' },
        budget: { maxInputTokens: 2000 },
        hostCoverage: 'full',
        idempotencyKey: 'd-t12-full',
        author: HUMAN,
      });
      expect(full.receipt.hostCoverage).toBe('full');
      expect(auditCoverage(svc, workspace.id, full.receipt)).toBe('full');

      const { exactInput } = svc.getInputReceipt({
        workspaceId: workspace.id,
        receiptId: full.receipt.id,
      });
      expect(exactInput).not.toBeNull();
      expect(exactInput!.hostCoverage).toBe('full');
      expect(exactInput!.workspaceId).toBe(workspace.id);
      const recomputed = hashCanonicalObject(
        'compiled_context_input',
        exactInput!.schemaVersion,
        exactInput!,
      ).hash;
      expect(recomputed).toBe(full.receipt.inputHash);
    } finally {
      store.close();
    }
  });
});
