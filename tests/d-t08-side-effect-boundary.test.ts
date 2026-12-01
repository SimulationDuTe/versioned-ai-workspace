import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createTestEnv,
  disposeTestEnv,
  HUMAN,
  knowledgeInput,
} from './helpers/b1-env.js';

afterEach(disposeTestEnv);

describe('T08: external side effects are outside VAW rollback', () => {
  it('never replays or pretends to undo host side effects across fork, checkout, revert and rollback', () => {
    const sideEffectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vaw-d-t08-side-effect-'));
    const { store, svc } = createTestEnv('vaw-d-t08');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 'd-t08', author: HUMAN });
      const effectPath = path.join(sideEffectDir, 'external-effect.txt');
      const effectBody = 'host-side-effect: exactly-once external write\n';
      let externalEffectCount = 0;

      const open = svc.beginTurn({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        userMessage: { role: 'user', text: 'Perform one external side effect during the turn' },
        idempotencyKey: 'd-t08-open',
        author: HUMAN,
      });
      // The host, not VAW, owns this write. VAW can only version its managed context.
      fs.writeFileSync(effectPath, effectBody, 'utf8');
      externalEffectCount += 1;
      const close = svc.completeTurn({
        workspaceId: workspace.id,
        executionId: open.execution.id,
        expectedHead: open.commit.id,
        assistantMessage: { role: 'assistant', text: 'The external write was performed by the host' },
        idempotencyKey: 'd-t08-close',
        author: HUMAN,
      });
      if (close.outcome !== 'committed') throw new Error('expected committed turn');

      const revision = svc.applyExplicitRevision({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: close.commit.id,
        idempotencyKey: 'd-t08-revision',
        author: HUMAN,
        revisions: [
          knowledgeInput({
            logicalId: 'D-side-effect',
            statement: 'External effects are host-owned and are never replayed by VAW',
          }),
        ],
      });

      svc.forkBranch({
        workspaceId: workspace.id,
        fromCommitId: revision.commit.id,
        branchName: 'side-effect-inspection',
        author: HUMAN,
      });
      svc.checkout({ workspaceId: workspace.id, ref: close.commit.id });
      expect(fs.readFileSync(effectPath, 'utf8')).toBe(effectBody);
      expect(externalEffectCount).toBe(1);

      const reverted = svc.revertCommit({
        workspaceId: workspace.id,
        branch: 'main',
        targetCommitId: revision.commit.id,
        expectedHead: revision.commit.id,
        idempotencyKey: 'd-t08-revert',
        author: HUMAN,
        reason: 'remove managed decision only',
      });
      expect(reverted.commit.kind).toBe('knowledge_integration');
      expect(fs.readFileSync(effectPath, 'utf8')).toBe(effectBody);
      expect(externalEffectCount).toBe(1);

      // A failed managed transaction must not erase, replay or compensate the host effect.
      const failureEffectPath = path.join(sideEffectDir, 'external-effect-before-failure.txt');
      fs.writeFileSync(failureEffectPath, 'written before a rolled-back VAW command\n', 'utf8');
      externalEffectCount += 1;
      const auditsBeforeFailure = svc.listAuditEvents({ workspaceId: workspace.id });
      store.setFaultInjector((point, label) => {
        if (label === 'beginTurn' && point === 'before_commit') {
          throw new Error('INJECTED_D08_BEFORE_COMMIT');
        }
      });
      expect(() =>
        svc.beginTurn({
          workspaceId: workspace.id,
          branch: 'main',
          expectedHead: reverted.commit.id,
          userMessage: { role: 'user', text: 'This managed transaction will roll back' },
          idempotencyKey: 'd-t08-failed-turn',
          author: HUMAN,
        }),
      ).toThrow(/INJECTED_D08_BEFORE_COMMIT/);
      store.setFaultInjector(undefined);

      expect(fs.readFileSync(failureEffectPath, 'utf8')).toBe(
        'written before a rolled-back VAW command\n',
      );
      expect(externalEffectCount).toBe(2);
      expect(svc.listAuditEvents({ workspaceId: workspace.id })).toHaveLength(
        auditsBeforeFailure.length,
      );

      const auditTypes = svc
        .listAuditEvents({ workspaceId: workspace.id })
        .map((event) => event.type);
      expect(auditTypes).toEqual(
        expect.arrayContaining([
          'turn_opened',
          'turn_completed',
          'knowledge_revision_committed',
          'branch_forked',
          'commit_reverted',
        ]),
      );
      expect(
        svc.listAuditEvents({ workspaceId: workspace.id, type: 'commit_reverted' }),
      ).toHaveLength(1);
    } finally {
      store.close();
      fs.rmSync(sideEffectDir, { recursive: true, force: true });
    }
  });
});
