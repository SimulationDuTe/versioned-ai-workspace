import { afterEach, describe, expect, it } from 'vitest';
import { createTestEnv, disposeTestEnv, HUMAN, knowledgeInput } from './helpers/b1-env.js';

afterEach(disposeTestEnv);

describe('Explicit revisions inside Turn Open + B1 query surface', () => {
  it('exposes list/get/diff without hidden state and replays beginTurn idempotently', () => {
    const { store, svc } = createTestEnv('vaw-b1-query');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 'query', author: HUMAN });
      const open = svc.beginTurn({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        userMessage: { role: 'user', text: 'Record the launch decision' },
        idempotencyKey: 'open',
        author: HUMAN,
        explicitRevisions: [
          knowledgeInput({
            logicalId: 'D-launch',
            slotKey: 'decision/launch-window',
            statement: 'Launch on the first Tuesday of December',
          }),
        ],
      });
      expect(open.commit.parents).toEqual([rootCommit.id]);
      expect(open.commit.knowledgeRoot).not.toBe(rootCommit.knowledgeRoot);

      const record = svc.getKnowledgeRecord({ workspaceId: workspace.id, ref: 'main', logicalId: 'D-launch' });
      expect(record?.statement).toBe('Launch on the first Tuesday of December');
      expect(record?.status).toBe('accepted');
      expect(record?.revisionId).toBeTruthy();

      const listed = svc.listKnowledgeAt({
        workspaceId: workspace.id,
        ref: 'main',
        filter: { logicalId: 'D-launch' },
      });
      expect(listed.records).toHaveLength(1);
      expect(listed.commitId).toBe(open.commit.id);

      const diff = svc.diff({
        from: { workspaceId: workspace.id, ref: rootCommit.id },
        to: { workspaceId: workspace.id, ref: 'main' },
      });
      expect(diff.changes).toEqual([
        expect.objectContaining({ logicalId: 'D-launch', changeType: 'added' }),
      ]);

      const replay = svc.beginTurn({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        userMessage: { role: 'user', text: 'Record the launch decision' },
        idempotencyKey: 'open',
        author: HUMAN,
        explicitRevisions: [
          knowledgeInput({
            logicalId: 'D-launch',
            slotKey: 'decision/launch-window',
            statement: 'Launch on the first Tuesday of December',
          }),
        ],
      });
      expect(replay.commit.id).toBe(open.commit.id);
      expect(replay.execution.id).toBe(open.execution.id);
      expect(store.getRef(workspace.id, 'main')?.headCommitId).toBe(open.commit.id);
      expect(svc.checkout({ workspaceId: workspace.id, ref: 'main' }).messages).toHaveLength(1);
    } finally {
      store.close();
    }
  });

  it('keeps the explicit revision atomic with the turn when the transaction fails', () => {
    const { store, svc } = createTestEnv('vaw-b1-query-fault');
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 'query-fault', author: HUMAN });
      store.setFaultInjector((point, label) => {
        if (label === 'beginTurn' && point === 'before_commit') throw new Error('INJECTED');
      });
      expect(() =>
        svc.beginTurn({
          workspaceId: workspace.id,
          branch: 'main',
          expectedHead: rootCommit.id,
          userMessage: { role: 'user', text: 'Record the launch decision' },
          idempotencyKey: 'open',
          author: HUMAN,
          explicitRevisions: [
            knowledgeInput({ logicalId: 'D-launch', statement: 'Launch in December' }),
          ],
        }),
      ).toThrow('INJECTED');
      store.setFaultInjector(undefined);

      expect(store.getRef(workspace.id, 'main')?.headCommitId).toBe(rootCommit.id);
      expect(store.getIdempotency(workspace.id, 'open')).toBeNull();
      expect(svc.getKnowledgeRecord({ workspaceId: workspace.id, ref: 'main', logicalId: 'D-launch' })).toBeNull();
      expect(svc.checkout({ workspaceId: workspace.id, ref: 'main' }).messages).toHaveLength(0);

      const retried = svc.beginTurn({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        userMessage: { role: 'user', text: 'Record the launch decision' },
        idempotencyKey: 'open',
        author: HUMAN,
        explicitRevisions: [
          knowledgeInput({ logicalId: 'D-launch', statement: 'Launch in December' }),
        ],
      });
      expect(store.getRef(workspace.id, 'main')?.headCommitId).toBe(retried.commit.id);
      expect(svc.getKnowledgeRecord({ workspaceId: workspace.id, ref: 'main', logicalId: 'D-launch' })?.statement).toBe(
        'Launch in December',
      );
    } finally {
      store.close();
    }
  });
});
