import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, it, expect } from 'vitest';
import {
  InvalidStateError,
  VersionedWorkspaceService,
  type PrincipalRef,
} from '@vaw/core';
import { SqliteWorkspaceStore, type FaultPoint } from '@vaw/sqlite';

const HUMAN: PrincipalRef = { id: 'user:alice', kind: 'human', displayName: 'Alice' };
const MODEL: PrincipalRef = { id: 'model:assistant', kind: 'agent', displayName: 'Assistant' };

const tempDirs: string[] = [];

function makeTempDb(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vaw-b0-fault-'));
  tempDirs.push(dir);
  return path.join(dir, 'workspace.db');
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('T05: Mid-Commit Transaction Failure Injection & Atomic Rollback', () => {
  const faultPoints: FaultPoint[] = [
    'after_put_object',
    'after_insert_commit',
    'before_cas_ref',
    'after_cas_ref',
    'before_commit',
  ];

  for (const fp of faultPoints) {
    it(`rolls back commitIntegration atomically when fault occurs at "${fp}" and allows clean retry`, () => {
      const dbPath = makeTempDb();
      const store = new SqliteWorkspaceStore({ dbPath });
      const svc = new VersionedWorkspaceService({ store });
      try {
        const { workspace, rootCommit } = svc.initWorkspace({ name: `t05-${fp}`, author: HUMAN });

        store.setFaultInjector((point, txLabel) => {
          if (txLabel === 'commitIntegration' && point === fp) {
            throw new Error(`INJECTED_FAULT:${fp}`);
          }
        });

        expect(() =>
          svc.commitIntegration({
            workspaceId: workspace.id,
            branch: 'main',
            expectedHead: rootCommit.id,
            reason: `fail-at-${fp}`,
            author: HUMAN,
            idempotencyKey: `idem-${fp}`,
          }),
        ).toThrow(`INJECTED_FAULT:${fp}`);

        // Clear fault injector & verify zero partial state
        store.setFaultInjector(undefined);
        expect(store.getRef(workspace.id, 'main')?.headCommitId).toBe(rootCommit.id);
        expect(store.getRef(workspace.id, 'main')?.version).toBe(1);
        expect(store.getIdempotency(workspace.id, `idem-${fp}`)).toBeNull();

        const report = svc.recoverWorkspace({ workspaceId: workspace.id });
        expect(report.ok).toBe(true);
        expect(report.storageIntegrity.ok).toBe(true);
        expect(report.issues).toEqual([]);

        // Retry with the exact same idempotencyKey MUST succeed cleanly
        const retried = svc.commitIntegration({
          workspaceId: workspace.id,
          branch: 'main',
          expectedHead: rootCommit.id,
          reason: `fail-at-${fp}`,
          author: HUMAN,
          idempotencyKey: `idem-${fp}`,
        });
        expect(store.getRef(workspace.id, 'main')?.headCommitId).toBe(retried.commit.id);
      } finally {
        store.close();
      }
    });
  }
});

describe('T17: Turn Checkpoint Crash Recovery Across All 4 Lifecycle Nodes', () => {
  it('Node 1: crash mid-beginTurn leaves branch head untouched with zero ghost messages or executions', () => {
    const beginPoints: FaultPoint[] = [
      'after_put_object',
      'after_insert_message',
      'after_insert_commit',
      'before_cas_ref',
      'after_cas_ref',
      'before_commit',
    ];
    for (const fp of beginPoints) {
      const dbPath = makeTempDb();
      let store = new SqliteWorkspaceStore({ dbPath });
      let svc = new VersionedWorkspaceService({ store });
      const { workspace, rootCommit } = svc.initWorkspace({ name: `t17-n1-${fp}`, author: HUMAN });

      store.setFaultInjector((point, txLabel) => {
        if (txLabel === 'beginTurn' && point === fp) {
          throw new Error(`CRASH_BEGIN_TURN:${fp}`);
        }
      });

      expect(() =>
        svc.beginTurn({
          workspaceId: workspace.id,
          branch: 'main',
          expectedHead: rootCommit.id,
          userMessage: { role: 'user', text: 'Should be rolled back' },
          idempotencyKey: `begin-${fp}`,
          author: HUMAN,
        }),
      ).toThrow(`CRASH_BEGIN_TURN:${fp}`);
      store.close();

      // Reopen DB fresh and recover
      store = new SqliteWorkspaceStore({ dbPath });
      svc = new VersionedWorkspaceService({ store });
      try {
        const rec = svc.recoverWorkspace({ workspaceId: workspace.id });
        expect(rec.ok).toBe(true);
        expect(rec.interruptedExecutionIds).toEqual([]);
        expect(store.listExecutions(workspace.id)).toEqual([]);
        const view = svc.checkout({ workspaceId: workspace.id, ref: 'main' });
        expect(view.commit.id).toBe(rootCommit.id);
        expect(view.messages).toEqual([]);
      } finally {
        store.close();
      }
    }
  });

  it('Node 2: crash during streaming after beginTurn recovers execution as interrupted and keeps committed user turn intact', () => {
    const dbPath = makeTempDb();
    let store = new SqliteWorkspaceStore({ dbPath });
    let svc = new VersionedWorkspaceService({ store });
    const { workspace, rootCommit } = svc.initWorkspace({ name: 't17-n2', author: HUMAN });

    const opened = svc.beginTurn({
      workspaceId: workspace.id,
      branch: 'main',
      expectedHead: rootCommit.id,
      userMessage: { role: 'user', text: 'Committed user prompt' },
      idempotencyKey: 't17-n2-open',
      author: HUMAN,
    });
    svc.appendExecutionChunk({
      workspaceId: workspace.id,
      executionId: opened.execution.id,
      seq: 0,
      delta: 'Half-streamed ',
    });
    svc.appendExecutionChunk({
      workspaceId: workspace.id,
      executionId: opened.execution.id,
      seq: 1,
      delta: 'answer...',
    });
    // Streaming chunks MUST NOT advance branch head
    expect(store.getRef(workspace.id, 'main')?.headCommitId).toBe(opened.commit.id);
    // Simulate sudden restart without calling completeTurn
    store.close();

    store = new SqliteWorkspaceStore({ dbPath });
    svc = new VersionedWorkspaceService({ store });
    try {
      const rec = svc.recoverWorkspace({ workspaceId: workspace.id });
      expect(rec.ok).toBe(true);
      expect(rec.interruptedExecutionIds).toEqual([opened.execution.id]);
      expect(store.getExecution(opened.execution.id)?.status).toBe('interrupted');
      expect(store.listExecutionChunks(opened.execution.id).length).toBe(2);

      // Branch head cleanly reconstructs committed user prompt, zero uncommitted assistant message
      const view = svc.checkout({ workspaceId: workspace.id, ref: 'main' });
      expect(view.commit.id).toBe(opened.commit.id);
      expect(view.messages.map((m) => m.content.text)).toEqual(['Committed user prompt']);

      // Stale completeTurn on recovered interrupted execution MUST be rejected
      expect(() =>
        svc.completeTurn({
          workspaceId: workspace.id,
          executionId: opened.execution.id,
          expectedHead: opened.commit.id,
          assistantMessage: { role: 'assistant', text: 'Late ghost reply' },
          idempotencyKey: 't17-n2-late',
          author: MODEL,
        }),
      ).toThrow(InvalidStateError);

      // User can seamlessly continue with a new turn from the consistent Turn Open head
      const nextOpen = svc.beginTurn({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: opened.commit.id,
        userMessage: { role: 'user', text: 'Retry after recovery' },
        idempotencyKey: 't17-n2-retry-open',
        author: HUMAN,
      });
      const nextClose = svc.completeTurn({
        workspaceId: workspace.id,
        executionId: nextOpen.execution.id,
        expectedHead: nextOpen.commit.id,
        assistantMessage: { role: 'assistant', text: 'Clean recovered reply' },
        idempotencyKey: 't17-n2-retry-close',
        author: MODEL,
      });
      expect(nextClose.outcome).toBe('committed');
    } finally {
      store.close();
    }
  });

  it('Node 3: crash mid-completeTurn at every fault point rolls back completely and never leaves inconsistent completed head', () => {
    const completePoints: FaultPoint[] = [
      'after_put_object',
      'after_insert_message',
      'after_insert_commit',
      'before_cas_ref',
      'after_cas_ref',
      'after_update_execution',
      'before_commit',
    ];
    for (const fp of completePoints) {
      const dbPath = makeTempDb();
      let store = new SqliteWorkspaceStore({ dbPath });
      let svc = new VersionedWorkspaceService({ store });
      const { workspace, rootCommit } = svc.initWorkspace({ name: `t17-n3-${fp}`, author: HUMAN });

      const opened = svc.beginTurn({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        userMessage: { role: 'user', text: 'Question before close crash' },
        idempotencyKey: `n3-open-${fp}`,
        author: HUMAN,
      });

      store.setFaultInjector((point, txLabel) => {
        if (txLabel === 'completeTurn' && point === fp) {
          throw new Error(`CRASH_COMPLETE_TURN:${fp}`);
        }
      });

      expect(() =>
        svc.completeTurn({
          workspaceId: workspace.id,
          executionId: opened.execution.id,
          expectedHead: opened.commit.id,
          assistantMessage: { role: 'assistant', text: 'UNCOMMITTED_ASSISTANT' },
          idempotencyKey: `n3-close-${fp}`,
          author: MODEL,
        }),
      ).toThrow(`CRASH_COMPLETE_TURN:${fp}`);
      store.close();

      // Reopen & recover
      store = new SqliteWorkspaceStore({ dbPath });
      svc = new VersionedWorkspaceService({ store });
      try {
        const rec = svc.recoverWorkspace({ workspaceId: workspace.id });
        expect(rec.ok).toBe(true);
        expect(rec.interruptedExecutionIds).toEqual([opened.execution.id]);
        expect(store.getExecution(opened.execution.id)?.status).toBe('interrupted');
        expect(store.getRef(workspace.id, 'main')?.headCommitId).toBe(opened.commit.id);

        const view = svc.checkout({ workspaceId: workspace.id, ref: 'main' });
        expect(view.messages.map((m) => m.content.text)).toEqual(['Question before close crash']);
      } finally {
        store.close();
      }
    }
  });

  it('Node 4: REAL child-process hard crash (process.exit) during streaming AND right before COMMIT in completeTurn recovers cleanly from WAL', () => {
    const dbPath = makeTempDb();
    const workerScript = path.resolve('tests/helpers/crash-worker.mjs');

    // Initialize workspace in parent
    let store = new SqliteWorkspaceStore({ dbPath });
    let svc = new VersionedWorkspaceService({ store });
    const { workspace, rootCommit } = svc.initWorkspace({ name: 't17-hard-crash', author: HUMAN });
    store.close();

    // 4A: Child process commits beginTurn, writes streaming chunks, then exits hard with code 1 (no close!)
    const runA = spawnSync(
      process.execPath,
      [workerScript, 'crash_during_streaming', dbPath, workspace.id, rootCommit.id, 'exec_hard_1'],
      { encoding: 'utf8' },
    );
    expect(runA.status).toBe(1);
    const { openCommitId } = JSON.parse(runA.stdout) as { openCommitId: string };

    // Parent reopens disk DB -> verifies WAL durability + recovery marks exec_hard_1 interrupted
    store = new SqliteWorkspaceStore({ dbPath });
    svc = new VersionedWorkspaceService({ store });
    const recA = svc.recoverWorkspace({ workspaceId: workspace.id });
    expect(recA.ok).toBe(true);
    expect(recA.storageIntegrity.ok).toBe(true);
    expect(recA.interruptedExecutionIds).toEqual(['exec_hard_1']);
    expect(store.getRef(workspace.id, 'main')?.headCommitId).toBe(openCommitId);
    expect(svc.checkout({ workspaceId: workspace.id, ref: 'main' }).messages.map((m) => m.content.text)).toEqual([
      'Prompt before hard streaming crash',
    ]);

    // 4B: Open a second turn in parent, then spawn child that crashes with process.exit(42) RIGHT AT before_commit inside completeTurn!
    const turn2 = svc.beginTurn({
      workspaceId: workspace.id,
      branch: 'main',
      expectedHead: openCommitId,
      userMessage: { role: 'user', text: 'Prompt before hard completeTurn crash' },
      idempotencyKey: 'hard-turn2-open',
      author: HUMAN,
      executionId: 'exec_hard_2',
    });
    store.close();

    const runB = spawnSync(
      process.execPath,
      [workerScript, 'crash_before_complete_commit', dbPath, workspace.id, turn2.commit.id, 'exec_hard_2'],
      { encoding: 'utf8' },
    );
    expect(runB.status).toBe(42);

    // Parent reopens disk DB after hard OS crash WITHOUT JS rollback -> SQLite WAL + recoverWorkspace MUST hold all invariants!
    store = new SqliteWorkspaceStore({ dbPath });
    svc = new VersionedWorkspaceService({ store });
    try {
      const recB = svc.recoverWorkspace({ workspaceId: workspace.id });
      expect(recB.ok).toBe(true);
      expect(recB.storageIntegrity.ok).toBe(true);
      expect(recB.issues).toEqual([]);
      expect(recB.interruptedExecutionIds).toEqual(['exec_hard_2']);
      expect(store.getExecution('exec_hard_2')?.status).toBe('interrupted');
      expect(store.getRef(workspace.id, 'main')?.headCommitId).toBe(turn2.commit.id);

      const finalView = svc.checkout({ workspaceId: workspace.id, ref: 'main' });
      expect(finalView.messages.map((m) => m.content.text)).toEqual([
        'Prompt before hard streaming crash',
        'Prompt before hard completeTurn crash',
      ]);
      expect(finalView.messages.some((m) => m.content.text.includes('UNCOMMITTED_GHOST'))).toBe(false);
    } finally {
      store.close();
    }
  });

  it('handles real two-connection SQLITE_BUSY write lock cleanly without corrupting state', () => {
    const dbPath = makeTempDb();
    const store = new SqliteWorkspaceStore({ dbPath, busyTimeoutMs: 20, maxBusyRetries: 2 });
    const svc = new VersionedWorkspaceService({ store });
    const blocker = new DatabaseSync(dbPath);
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 'busy-ws', author: HUMAN });

      // Second connection holds exclusive write lock via BEGIN IMMEDIATE
      blocker.exec('BEGIN IMMEDIATE;');
      expect(() =>
        svc.commitIntegration({
          workspaceId: workspace.id,
          branch: 'main',
          expectedHead: rootCommit.id,
          reason: 'blocked by busy lock',
          author: HUMAN,
          idempotencyKey: 'busy-1',
        }),
      ).toThrow(/locked|busy/i);
      blocker.exec('ROLLBACK;');

      // Once lock is released, exact same request succeeds cleanly
      const ok = svc.commitIntegration({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        reason: 'blocked by busy lock',
        author: HUMAN,
        idempotencyKey: 'busy-1',
      });
      expect(store.getRef(workspace.id, 'main')?.headCommitId).toBe(ok.commit.id);
      expect(svc.recoverWorkspace({ workspaceId: workspace.id }).ok).toBe(true);
    } finally {
      blocker.close();
      store.close();
    }
  });
});
