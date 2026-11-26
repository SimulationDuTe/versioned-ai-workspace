import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, it, expect } from 'vitest';
import {
  CasConflictError,
  IdempotencyMismatchError,
  VersionedWorkspaceService,
  type PrincipalRef,
} from '@vaw/core';
import { SqliteWorkspaceStore } from '@vaw/sqlite';

const HUMAN: PrincipalRef = { id: 'user:alice', kind: 'human', displayName: 'Alice' };
const MODEL: PrincipalRef = { id: 'model:assistant', kind: 'agent', displayName: 'Assistant' };

const tempDirs: string[] = [];

function createTestEnv(): {
  dbPath: string;
  store: SqliteWorkspaceStore;
  svc: VersionedWorkspaceService;
} {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vaw-b0-'));
  tempDirs.push(dir);
  const dbPath = path.join(dir, 'workspace.db');
  const store = new SqliteWorkspaceStore({ dbPath });
  const svc = new VersionedWorkspaceService({ store });
  return { dbPath, store, svc };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Gate B0: Architectural Boundaries, SQLite PRAGMAs & DB Immutability', () => {
  it('@vaw/core has zero imports from node:*, sqlite, or external harnesses', () => {
    const coreSrcDir = path.resolve('packages/core/src');
    const files: string[] = [];
    const walk = (d: string): void => {
      for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.ts')) files.push(full);
      }
    };
    walk(coreSrcDir);
    expect(files.length).toBeGreaterThanOrEqual(6);

    const forbidden = /\bfrom\s+['"](?:node:|better-sqlite3|sqlite|@vaw\/sqlite|@deepseek-ai)/;
    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content, `Forbidden import in ${file}`).not.toMatch(forbidden);
    }
  });

  it('enforces SQLite WAL, synchronous=FULL, foreign_keys=ON, and DB-level immutability triggers', () => {
    const { dbPath, store, svc } = createTestEnv();
    const pragmas = store.getRuntimePragmas();
    expect(pragmas.foreignKeys).toBe(1);
    expect(pragmas.journalMode).toBe('wal');
    expect(pragmas.synchronous).toBe(2); // 2 === FULL

    const { workspace, rootCommit } = svc.initWorkspace({ name: 'immut-test', author: HUMAN });
    const turn = svc.beginTurn({
      workspaceId: workspace.id,
      branch: 'main',
      expectedHead: rootCommit.id,
      userMessage: { role: 'user', text: 'Immutable hello' },
      idempotencyKey: 'idem-immut-1',
      author: HUMAN,
    });
    svc.appendExecutionChunk({
      workspaceId: workspace.id,
      executionId: turn.execution.id,
      seq: 0,
      delta: 'chunk-0',
    });
    svc.completeTurn({
      workspaceId: workspace.id,
      executionId: turn.execution.id,
      expectedHead: turn.commit.id,
      assistantMessage: { role: 'assistant', text: 'Immutable reply' },
      idempotencyKey: 'idem-immut-2',
      author: MODEL,
    });
    store.close();

    // Open raw SQLite connection and verify triggers reject UPDATE/DELETE on all immutable tables
    const raw = new DatabaseSync(dbPath);
    try {
      raw.exec('PRAGMA foreign_keys = ON;');
      expect(() => raw.exec("UPDATE objects SET payload_json = '{}'")).toThrow(/IMMUTABLE/);
      expect(() => raw.exec('DELETE FROM objects')).toThrow(/IMMUTABLE/);
      expect(() => raw.exec("UPDATE work_commits SET kind = 'turn_checkpoint'")).toThrow(/IMMUTABLE/);
      expect(() => raw.exec('DELETE FROM work_commits')).toThrow(/IMMUTABLE/);
      expect(() => raw.exec('UPDATE commit_parents SET ordinal = 9')).toThrow(/IMMUTABLE/);
      expect(() => raw.exec('DELETE FROM commit_parents')).toThrow(/IMMUTABLE/);
      expect(() => raw.exec("UPDATE message_events SET role = 'system'")).toThrow(/IMMUTABLE/);
      expect(() => raw.exec('DELETE FROM message_events')).toThrow(/IMMUTABLE/);
      expect(() => raw.exec("UPDATE audit_events SET type = 'forged'")).toThrow(/IMMUTABLE/);
      expect(() => raw.exec('DELETE FROM audit_events')).toThrow(/IMMUTABLE/);
      expect(() => raw.exec("UPDATE execution_chunks SET delta = 'tampered'")).toThrow(/IMMUTABLE/);
      expect(() => raw.exec('DELETE FROM execution_chunks')).toThrow(/IMMUTABLE/);
      expect(() => raw.exec("UPDATE idempotency SET result_json = '{}'")).toThrow(/IMMUTABLE/);
      expect(() => raw.exec('DELETE FROM idempotency')).toThrow(/IMMUTABLE/);
      expect(() => raw.exec("UPDATE executions SET status = 'running'")).toThrow(/IMMUTABLE/);
      expect(() => raw.exec('DELETE FROM executions')).toThrow(/IMMUTABLE/);
    } finally {
      raw.close();
    }
  });
});

describe('T01: Branch Isolation, Checkout & Verified History Reconstruction', () => {
  it('isolates branch A turns and commits from main and sibling branch B, and reconstructs exact DAG history', () => {
    const { store, svc } = createTestEnv();
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 'iso-ws', author: HUMAN });

      // Turn 1 on main
      const t1Open = svc.beginTurn({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        userMessage: { role: 'user', text: 'Main baseline question' },
        idempotencyKey: 'main-t1-open',
        author: HUMAN,
        createdAt: '2026-11-26T10:00:01.000Z',
      });
      const t1Close = svc.completeTurn({
        workspaceId: workspace.id,
        executionId: t1Open.execution.id,
        expectedHead: t1Open.commit.id,
        assistantMessage: { role: 'assistant', text: 'Main baseline answer' },
        idempotencyKey: 'main-t1-close',
        author: MODEL,
        createdAt: '2026-11-26T10:00:02.000Z',
      });
      expect(t1Close.outcome).toBe('committed');
      if (t1Close.outcome !== 'committed') throw new Error('unreachable');
      const forkBase = t1Close.commit.id;

      // Fork branch-a and branch-b from main@forkBase
      svc.forkBranch({
        workspaceId: workspace.id,
        fromCommitId: forkBase,
        branchName: 'branch-a',
        author: HUMAN,
      });
      svc.forkBranch({
        workspaceId: workspace.id,
        fromCommitId: forkBase,
        branchName: 'branch-b',
        author: HUMAN,
      });

      // Execute turn + integration commit on branch-a
      const aOpen = svc.beginTurn({
        workspaceId: workspace.id,
        branch: 'branch-a',
        expectedHead: forkBase,
        userMessage: { role: 'user', text: 'SECRET_BRANCH_A_HYPOTHESIS' },
        idempotencyKey: 'a-t1-open',
        author: HUMAN,
        createdAt: '2026-11-26T10:01:00.000Z',
      });
      const aClose = svc.completeTurn({
        workspaceId: workspace.id,
        executionId: aOpen.execution.id,
        expectedHead: aOpen.commit.id,
        assistantMessage: { role: 'assistant', text: 'SECRET_BRANCH_A_REPLY' },
        idempotencyKey: 'a-t1-close',
        author: MODEL,
        createdAt: '2026-11-26T10:01:05.000Z',
      });
      if (aClose.outcome !== 'committed') throw new Error('unreachable');

      // Execute turn on branch-b
      const bOpen = svc.beginTurn({
        workspaceId: workspace.id,
        branch: 'branch-b',
        expectedHead: forkBase,
        userMessage: { role: 'user', text: 'BRANCH_B_EXPLORATION' },
        idempotencyKey: 'b-t1-open',
        author: HUMAN,
        createdAt: '2026-11-26T10:02:00.000Z',
      });
      const bClose = svc.completeTurn({
        workspaceId: workspace.id,
        executionId: bOpen.execution.id,
        expectedHead: bOpen.commit.id,
        assistantMessage: { role: 'assistant', text: 'BRANCH_B_REPLY' },
        idempotencyKey: 'b-t1-close',
        author: MODEL,
        createdAt: '2026-11-26T10:02:05.000Z',
      });
      if (bClose.outcome !== 'committed') throw new Error('unreachable');

      // Verify strict isolation
      const mainView = svc.checkout({ workspaceId: workspace.id, ref: 'main' });
      const bView = svc.checkout({ workspaceId: workspace.id, ref: 'branch-b' });
      const aView = svc.checkout({ workspaceId: workspace.id, ref: 'branch-a' });
      const histForkView = svc.checkout({ workspaceId: workspace.id, ref: forkBase });

      expect(mainView.messages.map((m) => m.content.text)).toEqual([
        'Main baseline question',
        'Main baseline answer',
      ]);
      expect(bView.messages.map((m) => m.content.text)).toEqual([
        'Main baseline question',
        'Main baseline answer',
        'BRANCH_B_EXPLORATION',
        'BRANCH_B_REPLY',
      ]);
      expect(bView.messages.some((m) => m.content.text.includes('SECRET_BRANCH_A'))).toBe(false);
      expect(aView.messages.some((m) => m.content.text.includes('BRANCH_B'))).toBe(false);
      expect(histForkView.messages.map((m) => m.content.text)).toEqual([
        'Main baseline question',
        'Main baseline answer',
      ]);

      // Verify dual-parent Context Squash Merge DAG structure (ADR-002)
      const mergeCommit = svc.commitIntegration({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: forkBase,
        additionalParents: [aClose.commit.id],
        reason: 'context squash merge branch-a',
        author: HUMAN,
        idempotencyKey: 'merge-a-into-main',
        mergeProposalId: 'prop-1',
        createdAt: '2026-11-26T10:03:00.000Z',
      });
      expect(mergeCommit.commit.parents).toEqual([forkBase, aClose.commit.id]);

      const fullHist = svc.reconstructHistory({
        workspaceId: workspace.id,
        commitId: mergeCommit.commit.id,
      });
      expect(fullHist.commits.map((c) => c.id)).toContain(rootCommit.id);
      expect(fullHist.commits.map((c) => c.id)).toContain(aClose.commit.id);
      // Active conversation on main does NOT dump branch-a's raw messages!
      expect(fullHist.messages.map((m) => m.content.text)).toEqual([
        'Main baseline question',
        'Main baseline answer',
      ]);
    } finally {
      store.close();
    }
  });
});

describe('T04: CAS Conflict Protection on Stale Head (Turn Open, Integration, Streaming Turn Close)', () => {
  it('rejects stale expectedHead with zero partial commit and orphans concurrent streaming output', () => {
    const { store, svc } = createTestEnv();
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 'cas-ws', author: HUMAN });

      // Advance main from rootCommit -> c1
      const c1 = svc.commitIntegration({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        reason: 'advance main',
        author: HUMAN,
        idempotencyKey: 'adv-1',
      });

      // Stale beginTurn on rootCommit fails CAS cleanly
      expect(() =>
        svc.beginTurn({
          workspaceId: workspace.id,
          branch: 'main',
          expectedHead: rootCommit.id,
          userMessage: { role: 'user', text: 'stale turn' },
          idempotencyKey: 'stale-begin-1',
          author: HUMAN,
        }),
      ).toThrow(CasConflictError);

      // Stale commitIntegration on rootCommit fails CAS cleanly
      expect(() =>
        svc.commitIntegration({
          workspaceId: workspace.id,
          branch: 'main',
          expectedHead: rootCommit.id,
          reason: 'stale integration',
          author: HUMAN,
          idempotencyKey: 'stale-int-1',
        }),
      ).toThrow(CasConflictError);

      expect(store.getRef(workspace.id, 'main')?.headCommitId).toBe(c1.commit.id);

      // Concurrent streaming scenario (ADR-001 / ADR-003):
      // Execution opens turn at c1 -> head becomes turnOpen.commit.id
      const turnOpen = svc.beginTurn({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: c1.commit.id,
        userMessage: { role: 'user', text: 'Long running question' },
        idempotencyKey: 'stream-open-1',
        author: HUMAN,
      });
      svc.appendExecutionChunk({
        workspaceId: workspace.id,
        executionId: turnOpen.execution.id,
        seq: 0,
        delta: 'Thinking...',
      });

      // While model is streaming, another commit advances main head
      const concurrentAdvance = svc.commitIntegration({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: turnOpen.commit.id,
        reason: 'concurrent user revision',
        author: HUMAN,
        idempotencyKey: 'concurrent-rev-1',
      });

      // Now model finishes and attempts completeTurn against its pinned startCommitId
      const closeRes = svc.completeTurn({
        workspaceId: workspace.id,
        executionId: turnOpen.execution.id,
        expectedHead: turnOpen.commit.id,
        assistantMessage: { role: 'assistant', text: 'Stale model answer' },
        idempotencyKey: 'stream-close-1',
        author: MODEL,
      });

      expect(closeRes.outcome).toBe('orphaned');
      if (closeRes.outcome !== 'orphaned') throw new Error('expected orphaned');
      expect(closeRes.reason).toBe('head_moved');
      expect(closeRes.actualHead).toBe(concurrentAdvance.commit.id);
      expect(closeRes.execution.status).toBe('orphaned');

      // Main ref MUST remain at concurrentAdvance (never silently overwritten)
      expect(store.getRef(workspace.id, 'main')?.headCommitId).toBe(concurrentAdvance.commit.id);
      // Main conversation MUST NOT contain the stale model answer
      const mainView = svc.checkout({ workspaceId: workspace.id, ref: 'main' });
      expect(mainView.messages.map((m) => m.content.text)).toEqual(['Long running question']);
      // Orphaned artifact IS preserved in immutable objects store
      expect(store.getObject(closeRes.artifactHash)?.kind).toBe('orphaned_execution_output');
    } finally {
      store.close();
    }
  });
});

describe('T10: Idempotency Key Replay & Mismatch Fail-Closed', () => {
  it('replays identical request once without duplicating state and rejects reused key with mutated payload', () => {
    const { store, svc } = createTestEnv();
    try {
      const { workspace, rootCommit } = svc.initWorkspace({ name: 'idem-ws', author: HUMAN });

      const first = svc.beginTurn({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        userMessage: { role: 'user', text: 'Idempotent prompt', metadata: { b: 2, a: 1 } },
        idempotencyKey: 'idem-turn-open',
        author: HUMAN,
        createdAt: '2026-11-26T11:00:00.000Z',
      });

      // Retry with identical semantic request (even with different metadata key order!)
      const replay = svc.beginTurn({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: rootCommit.id,
        userMessage: { role: 'user', text: 'Idempotent prompt', metadata: { a: 1, b: 2 } },
        idempotencyKey: 'idem-turn-open',
        author: HUMAN,
        createdAt: '2026-11-26T11:05:00.000Z',
      });

      expect(replay.commit.id).toBe(first.commit.id);
      expect(replay.execution.id).toBe(first.execution.id);
      expect(store.getRef(workspace.id, 'main')?.version).toBe(2); // incremented only once!

      // Reuse same idempotencyKey with DIFFERENT text -> fail closed
      expect(() =>
        svc.beginTurn({
          workspaceId: workspace.id,
          branch: 'main',
          expectedHead: rootCommit.id,
          userMessage: { role: 'user', text: 'MUTATED PROMPT' },
          idempotencyKey: 'idem-turn-open',
          author: HUMAN,
        }),
      ).toThrow(IdempotencyMismatchError);

      // Verify completeTurn idempotency replay and mismatch fail-closed
      const cTurn1 = svc.completeTurn({
        workspaceId: workspace.id,
        executionId: first.execution.id,
        expectedHead: first.commit.id,
        assistantMessage: { role: 'assistant', text: 'Idempotent answer' },
        idempotencyKey: 'idem-turn-close',
        author: MODEL,
      });
      const cTurnReplay = svc.completeTurn({
        workspaceId: workspace.id,
        executionId: first.execution.id,
        expectedHead: first.commit.id,
        assistantMessage: { role: 'assistant', text: 'Idempotent answer' },
        idempotencyKey: 'idem-turn-close',
        author: MODEL,
      });
      expect(cTurn1.outcome).toBe('committed');
      expect(cTurnReplay).toEqual(cTurn1);
      expect(() =>
        svc.completeTurn({
          workspaceId: workspace.id,
          executionId: first.execution.id,
          expectedHead: first.commit.id,
          assistantMessage: { role: 'assistant', text: 'MUTATED ANSWER' },
          idempotencyKey: 'idem-turn-close',
          author: MODEL,
        }),
      ).toThrow(IdempotencyMismatchError);

      // Same verification for commitIntegration
      if (cTurn1.outcome !== 'committed') throw new Error('unreachable');
      const int1 = svc.commitIntegration({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: cTurn1.commit.id,
        reason: 'checkpoint integration',
        author: HUMAN,
        idempotencyKey: 'idem-int-1',
      });
      const intReplay = svc.commitIntegration({
        workspaceId: workspace.id,
        branch: 'main',
        expectedHead: cTurn1.commit.id,
        reason: 'checkpoint integration',
        author: HUMAN,
        idempotencyKey: 'idem-int-1',
      });
      expect(intReplay.commit.id).toBe(int1.commit.id);

      expect(() =>
        svc.commitIntegration({
          workspaceId: workspace.id,
          branch: 'main',
          expectedHead: cTurn1.commit.id,
          reason: 'DIFFERENT REASON',
          author: HUMAN,
          idempotencyKey: 'idem-int-1',
        }),
      ).toThrow(IdempotencyMismatchError);
    } finally {
      store.close();
    }
  });
});
