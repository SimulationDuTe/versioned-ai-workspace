import { afterEach, describe, expect, it } from 'vitest';
import {
  createTestEnv,
  disposeTestEnv,
  HUMAN,
  knowledgeInput,
} from './helpers/b1-env.js';

afterEach(disposeTestEnv);

describe('T02: lossless original messages survive compression', () => {
  it('keeps historical messages byte-identical while injecting the accepted summary and tail', () => {
    const { store, svc } = createTestEnv('vaw-d-t02');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 'd-t02', author: HUMAN });
      const turns: Array<{
        readonly open: ReturnType<typeof svc.beginTurn>;
        readonly close: ReturnType<typeof svc.completeTurn>;
      }> = [];
      let head = rootCommit.id;
      const userTexts = [
        'User turn one: retain the complete cache-design discussion exactly, including punctuation, "quotes", and line breaks.',
        'User turn two: the migration checklist must keep every original sentence even after summarization.\nSecond line stays byte-identical.',
      ];
      const assistantTexts = [
        'Assistant turn one: a long answer about cache topology, invalidation, and rollout sequencing that should be summarized but never destroyed.',
        'Assistant turn two: another long answer with rollback details, acceptance criteria, and audit notes that must remain readable in history.',
      ];
      for (let index = 0; index < 2; index += 1) {
        const open = svc.beginTurn({
          workspaceId: workspace.id,
          branch: 'main',
          expectedHead: head,
          userMessage: { role: 'user', text: userTexts[index]! },
          idempotencyKey: `d-t02-open-${index}`,
          author: HUMAN,
        });
        const close = svc.completeTurn({
          workspaceId: workspace.id,
          executionId: open.execution.id,
          expectedHead: open.commit.id,
          assistantMessage: { role: 'assistant', text: assistantTexts[index]! },
          idempotencyKey: `d-t02-close-${index}`,
          author: HUMAN,
        });
        if (close.outcome !== 'committed') throw new Error('expected committed turn');
        turns.push({ open, close });
        head = close.commit.id;
      }

      const historicalCommitId = head;
      const originalCheckout = svc.checkout({ workspaceId: workspace.id, ref: historicalCommitId });
      const originalJson = JSON.stringify(originalCheckout.messages);
      expect(originalCheckout.messages).toHaveLength(4);
      expect(originalCheckout.messages.map((message) => message.content.text)).toEqual([
        userTexts[0]!,
        assistantTexts[0]!,
        userTexts[1]!,
        assistantTexts[1]!,
      ]);

      const seeded = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: historicalCommitId,
        idempotencyKey: 'd-t02-seed',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'C-cache-t02',
            kind: 'constraint',
            critical: true,
            instructionAuthority: 'governed_rule',
            statement: 'Cache entries must never outlive 10 minutes',
          }),
        ],
      });
      const beforeCompile = svc.compileContext({
        workspaceId: workspace.id,
        ref: 'main',
        task: 'Summarize the cache-design discussion',
        hostPrefix: { systemInstructions: 'D-T02 deterministic host' },
        budget: { maxInputTokens: 900 },
        limit: 10,
        idempotencyKey: 'd-t02-compile-before',
        author: HUMAN,
      });

      const proposal = svc.proposeCompression({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: seeded.commit.id,
        idempotencyKey: 'd-t02-propose',
        author: HUMAN,
        anchor: {
          baseCommitId: seeded.commit.id,
          sourceStartEventId: turns[0]!.open.message.id,
          sourceEndEventId: turns[1]!.close.message.id,
          policyRevisionId: 'policy:v1',
        },
        proposal: {
          proposedSummary: 'The user and assistant reviewed cache topology and accepted a 10 minute TTL.',
          extractedRecordIds: ['C-cache-t02'],
          preservedConstraintIds: ['C-cache-t02'],
          referencedRecordStatuses: { 'C-cache-t02': 'accepted' },
          omittedTopics: ['rollout details'],
          modelAndPromptHash: 'offline-d-t02:v1',
        },
      });

      // Append a tail after the anchor, then apply the proposal to the new head.
      const tail = svc.beginTurn({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: seeded.commit.id,
        userMessage: { role: 'user', text: 'Tail after compression: keep this message visible.' },
        idempotencyKey: 'd-t02-tail',
        author: HUMAN,
      });
      const applied = svc.applyCompression({
        workspaceId: workspace.id,
        branch: 'main',
        proposalId: proposal.id,
        expectedHead: tail.commit.id,
        idempotencyKey: 'd-t02-apply',
        author: HUMAN,
      });
      const compressedHead = applied.commit.id;

      // Checkout is still lossless, including the appended tail.
      const compressedCheckout = svc.checkout({ workspaceId: workspace.id, ref: 'main' });
      expect(compressedCheckout.messages).toHaveLength(5);
      expect(JSON.stringify(compressedCheckout.messages.slice(0, 4))).toBe(originalJson);
      expect(compressedCheckout.messages[4]!.content.text).toBe(
        'Tail after compression: keep this message visible.',
      );

      // Full history reconstruction and historical checkout also retain every original byte.
      const history = svc.reconstructHistory({
        workspaceId: workspace.id,
        commitId: compressedHead,
      });
      expect(JSON.stringify(history.messages.slice(0, 4))).toBe(originalJson);
      const oldCheckout = svc.checkout({
        workspaceId: workspace.id,
        ref: historicalCommitId,
      });
      expect(JSON.stringify(oldCheckout.messages)).toBe(originalJson);

      // The compressed projection uses one summary and only the uncovered tail.
      const afterCompile = svc.compileContext({
        workspaceId: workspace.id,
        ref: 'main',
        task: 'Summarize the cache-design discussion',
        hostPrefix: { systemInstructions: 'D-T02 deterministic host' },
        budget: { maxInputTokens: 900 },
        limit: 10,
        idempotencyKey: 'd-t02-compile-after',
        author: HUMAN,
      });
      expect(afterCompile.context.dynamicContext.summaries).toHaveLength(1);
      expect(afterCompile.context.dynamicContext.summaries[0]!.proposalId).toBe(proposal.id);
      expect(afterCompile.context.dynamicContext.messages.map((message) => message.messageId)).toEqual(
        [tail.message.id],
      );
      expect(
        afterCompile.context.dynamicContext.messages.some((message) =>
          [turns[0]!.open.message.id, turns[1]!.close.message.id].includes(message.messageId),
        ),
      ).toBe(false);
      expect(afterCompile.context.usage.inputTokens).toBeLessThan(
        beforeCompile.context.usage.inputTokens,
      );

      // Previewing the pre-compression commit restores the original sequence without a summary.
      const oldPreview = svc.previewContext({
        workspaceId: workspace.id,
        ref: historicalCommitId,
        task: 'Preview the historical cache-design discussion',
        hostPrefix: { systemInstructions: 'D-T02 deterministic host' },
        budget: { maxInputTokens: 900 },
        limit: 10,
      });
      expect(oldPreview.dynamicContext.summaries).toEqual([]);
      expect(oldPreview.dynamicContext.messages.map((message) => message.messageId)).toEqual([
        turns[0]!.open.message.id,
        turns[0]!.close.message.id,
        turns[1]!.open.message.id,
        turns[1]!.close.message.id,
      ]);
    } finally {
      store.close();
    }
  });
});
