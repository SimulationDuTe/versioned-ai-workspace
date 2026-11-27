import { afterEach, describe, expect, it } from 'vitest';
import {
  ContextBudgetExceededError,
  TrustViolationError,
  type ContextSelectionPolicy,
} from '@vaw/core';
import { createTestEnv, disposeTestEnv, HUMAN, knowledgeInput } from './helpers/b1-env.js';

afterEach(disposeTestEnv);

const HOST = { systemInstructions: 'Follow the workspace contract.' };
const tokenCount = (text: string) => Math.ceil(text.length / 4);

describe('B2 T11: critical constraint protection, trust boundary and budget trimming', () => {
  it('blocks invisible selections and retains critical dynamic constraints without marking them excluded', () => {
    const hostilePolicy: ContextSelectionPolicy = {
      select: ({ candidates }) => [
        'deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
        ...candidates.filter((candidate) => candidate.logicalId === 'D-review').map((c) => c.revisionId),
        ...candidates.filter((candidate) => candidate.logicalId === 'D-old').map((c) => c.revisionId),
        // Deliberately drops every critical candidate.
      ],
    };
    const { store, svc } = createTestEnv('vaw-b2-t11', { contextSelectionPolicy: hostilePolicy });
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 'b2-t11', author: HUMAN });
      const seed = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        idempotencyKey: 't11-seed',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'C-critical',
            kind: 'constraint',
            slotKey: 'constraint/security',
            statement: 'Never log customer secrets',
            critical: true,
          }),
          knowledgeInput({
            logicalId: 'D-review',
            statement: 'This record is still under review',
            status: 'needs_review',
            statusReason: 'source changed',
          }),
          knowledgeInput({
            logicalId: 'D-old',
            statement: 'This record was deprecated',
            status: 'deprecated',
          }),
          knowledgeInput({
            logicalId: 'D-proposed-critical',
            kind: 'constraint',
            statement: 'Proposed but critical safety rule',
            status: 'proposed',
            critical: true,
          }),
        ],
      });

      const context = svc.previewContext({
        workspaceId: workspace.id,
        ref: 'main',
        task: 'Review the deployment plan',
        hostPrefix: HOST,
        budget: { maxInputTokens: 2000 },
      });

      expect(context.workspacePrefix.map((entry) => entry.logicalId)).toEqual(['C-critical']);
      expect(context.workspacePrefix[0]!.critical).toBe(true);
      expect(context.dynamicContext.knowledge.map((entry) => entry.logicalId)).toContain(
        'D-proposed-critical',
      );
      expect(context.dynamicContext.knowledge.map((entry) => entry.logicalId)).not.toContain('D-review');
      expect(context.dynamicContext.knowledge.map((entry) => entry.logicalId)).not.toContain('D-old');

      const reasons = new Set(context.excluded.map((entry) => entry.reason));
      expect(reasons).toContain('needs_review');
      expect(reasons).toContain('deprecated_or_superseded');
      expect(reasons).toContain('policy_visibility_blocked');
      expect(context.excluded.some((entry) => entry.logicalId === 'D-proposed-critical')).toBe(false);
      expect(
        context.sourceMap.some(
          (entry) => entry.logicalId === 'D-proposed-critical' && entry.note === 'critical retained despite selection policy',
        ),
      ).toBe(true);

      // host + workspace alone exceed the budget: compile fails before any receipt is written.
      expect(() =>
        svc.compileContext({
          workspaceId: workspace.id,
          ref: 'main',
          task: 'Tiny budget',
          hostPrefix: HOST,
          budget: { maxInputTokens: 1 },
          idempotencyKey: 't11-tiny',
          author: HUMAN,
        }),
      ).toThrow(ContextBudgetExceededError);
      expect(svc.listInputReceipts({ workspaceId: workspace.id })).toHaveLength(0);

      const compiled = svc.compileContext({
        workspaceId: workspace.id,
        ref: 'main',
        task: 'Review the deployment plan',
        hostPrefix: HOST,
        budget: { maxInputTokens: 2000 },
        idempotencyKey: 't11-compile',
        author: HUMAN,
      });
      expect(compiled.context.workspacePrefix.map((entry) => entry.logicalId)).toEqual(['C-critical']);
      expect(compiled.receipt.workspaceCommitId).toBe(seed.commit.id);
    } finally {
      store.close();
    }
  });

  it('keeps every accepted critical constraint and the newest message under a tight budget', () => {
    const { store, svc } = createTestEnv('vaw-b2-t11-tight', { tokenCounter: tokenCount });
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 'b2-t11-tight', author: HUMAN });
      let head = rootCommit.id;
      const seed = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: head,
        idempotencyKey: 'tight-seed',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'C1',
            kind: 'constraint',
            statement: 'Never expose secrets in logs',
            critical: true,
          }),
          knowledgeInput({
            logicalId: 'C2',
            kind: 'constraint',
            statement: 'Always verify signatures before merging',
            critical: true,
          }),
          knowledgeInput({
            logicalId: 'D-cache',
            statement: 'Cache warmup uses the shared-cache-marker',
            status: 'proposed',
          }),
        ],
      });
      head = seed.commit.id;
      for (let index = 1; index <= 4; index += 1) {
        const opened = svc.beginTurn({
          workspaceId: workspace.id,
          branch: 'main',
          expectedHead: head,
          userMessage: { role: 'user', text: `Earlier conversation message ${index}` },
          idempotencyKey: `tight-turn-${index}`,
          author: HUMAN,
        });
        head = opened.commit.id;
      }
      const task = 'Continue the security review';
      const enormous = svc.previewContext({
        workspaceId: workspace.id,
        ref: 'main',
        task,
        hostPrefix: HOST,
        budget: { maxInputTokens: 10_000 },
        query: 'shared-cache-marker',
        limit: 8,
      });
      expect(enormous.dynamicContext.messages).toHaveLength(4);

      const hostTokens = tokenCount(JSON.stringify(HOST));
      const workspaceTokens = enormous.workspacePrefix.reduce(
        (sum, entry) => sum + tokenCount(JSON.stringify(entry)),
        0,
      );
      const taskTokens = tokenCount(task);
      const newest = enormous.dynamicContext.messages.at(-1)!;
      const newestTokens = tokenCount(JSON.stringify(newest));
      const budget = hostTokens + workspaceTokens + taskTokens + newestTokens;

      const tight = svc.previewContext({
        workspaceId: workspace.id,
        ref: 'main',
        task,
        hostPrefix: HOST,
        budget: { maxInputTokens: budget },
        query: 'shared-cache-marker',
        limit: 8,
      });

      expect(tight.workspacePrefix.map((entry) => entry.logicalId)).toEqual(['C1', 'C2']);
      expect(tight.workspacePrefix.every((entry) => entry.critical)).toBe(true);
      expect(tight.dynamicContext.messages).toHaveLength(1);
      expect(tight.dynamicContext.messages[0]!.messageId).toBe(newest.messageId);
      expect(tight.dynamicContext.evidence).toHaveLength(0);
      expect(tight.usage.inputTokens).toBeLessThanOrEqual(budget);

      const dropped = tight.excluded.filter(
        (entry) => entry.reason === 'over_budget' && entry.messageId !== undefined,
      );
      expect(dropped.map((entry) => entry.messageId).sort()).toEqual(
        enormous.dynamicContext.messages.slice(0, -1).map((entry) => entry.messageId).sort(),
      );
    } finally {
      store.close();
    }
  });

  it('keeps T15-derived needs_review decisions out of the workspace prefix', () => {
    const { store, svc } = createTestEnv('vaw-b2-t11-t15');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 'b2-t11-t15', author: HUMAN });
      const seed = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        idempotencyKey: 't11-t15-seed',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'F1',
            kind: 'fact',
            statement: 'Baseline latency is 40ms',
          }),
          knowledgeInput({
            logicalId: 'D1',
            statement: 'Keep the 3-node topology derived from the baseline',
            dependsOn: [{ logicalId: 'F1' }],
          }),
        ],
      });
      svc.markSourceFreshness({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: seed.commit.id,
        idempotencyKey: 't11-t15-invalidate',
        author: HUMAN,
        logicalId: 'F1',
        freshness: 'fact_invalidated',
        note: 'source retracted',
      });

      const context = svc.previewContext({
        workspaceId: workspace.id,
        ref: 'main',
        task: 'Re-plan capacity',
        hostPrefix: HOST,
        budget: { maxInputTokens: 2000 },
      });
      expect(context.workspacePrefix.map((entry) => entry.logicalId)).not.toContain('D1');
      expect(context.excluded.find((entry) => entry.logicalId === 'D1')?.reason).toBe('needs_review');
    } finally {
      store.close();
    }
  });

  it('does not auto-inject unauthorized non-user_direct proposals and never duplicates workspace records as evidence', () => {
    const { store, svc } = createTestEnv('vaw-b2-t11-trust');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 'b2-t11-trust', author: HUMAN });
      const seed = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        idempotencyKey: 't11-trust-seed',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'C-visible',
            kind: 'constraint',
            statement: 'The shared-cache-marker must be audited',
            critical: true,
          }),
          knowledgeInput({
            logicalId: 'D-external',
            statement: 'An external model proposed shared-cache-marker tuning',
            status: 'proposed',
            sourceTrust: 'model_generated',
          }),
        ],
      });

      const context = svc.previewContext({
        workspaceId: workspace.id,
        ref: 'main',
        task: 'Audit the cache',
        hostPrefix: HOST,
        budget: { maxInputTokens: 4000 },
        query: 'shared-cache-marker',
      });
      expect(context.dynamicContext.knowledge.map((entry) => entry.logicalId)).not.toContain('D-external');
      expect(context.dynamicContext.evidence.some((entry) => entry.logicalId === 'C-visible')).toBe(false);
      expect(context.dynamicContext.evidence.some((entry) => entry.logicalId === 'D-external')).toBe(false);

      // B1 must reject an untrusted governed rule before it can ever be injected.
      expect(() =>
        svc.applyExplicitRevision({
          workspaceId: workspace.id,
          branch: 'main',
          expectedHead: seed.commit.id,
          idempotencyKey: 't11-trust-blocked',
          author: HUMAN,
          revisions: [
            knowledgeInput({
              logicalId: 'C-blocked',
              kind: 'constraint',
              statement: 'Untrusted governed rule',
              sourceTrust: 'external_untrusted',
              instructionAuthority: 'governed_rule',
            }),
          ],
        }),
      ).toThrow(TrustViolationError);
    } finally {
      store.close();
    }
  });
});
