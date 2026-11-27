import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  VersionedWorkspaceService,
  type KnowledgeRevisionInput,
  type PrincipalRef,
  type WorkspaceServiceOptions,
} from '@vaw/core';
import { SqliteWorkspaceStore } from '@vaw/sqlite';

export const HUMAN: PrincipalRef = { id: 'user:alice', kind: 'human', displayName: 'Alice' };
export const AGENT: PrincipalRef = { id: 'agent:assistant', kind: 'agent', displayName: 'Assistant' };
export const SYSTEM: PrincipalRef = { id: 'system:test', kind: 'system' };

const tempDirs: string[] = [];

export interface TestEnv {
  readonly dbPath: string;
  readonly store: SqliteWorkspaceStore;
  readonly svc: VersionedWorkspaceService;
}

export function createTestEnv(prefix = 'vaw-b1', options?: Partial<WorkspaceServiceOptions>): TestEnv {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));
  tempDirs.push(dir);
  const dbPath = path.join(dir, 'workspace.db');
  const store = new SqliteWorkspaceStore({ dbPath });
  const svc = new VersionedWorkspaceService({ store, ...options });
  return { dbPath, store, svc };
}

export function disposeTestEnv(): void {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export function knowledgeInput(
  overrides: Partial<KnowledgeRevisionInput> & {
    logicalId: string;
    statement: string;
    slotKey?: string;
    scopeKey?: string;
  },
): KnowledgeRevisionInput {
  const { logicalId, statement, slotKey, scopeKey, ...rest } = overrides;
  return {
    identity: {
      logicalId,
      ...(slotKey ? { slotKey } : {}),
      scopeKey: scopeKey ?? 'global',
    },
    kind: 'decision',
    status: 'accepted',
    statement,
    sourceTrust: 'user_direct',
    instructionAuthority: 'advisory',
    sourceRefs: [{ id: `${logicalId}-source` }],
    ...rest,
  };
}

export function appendAcceptedKnowledge(
  env: TestEnv,
  input: {
    workspaceId: string;
    branch: string;
    expectedHead: string;
    idempotencyKey: string;
    revisions: readonly KnowledgeRevisionInput[];
    author?: PrincipalRef;
    createdAt?: string;
  },
): { commitId: string; head: string } {
  const result = env.svc.applyExplicitRevision({
    workspaceId: input.workspaceId,
    branch: input.branch,
    expectedHead: input.expectedHead,
    idempotencyKey: input.idempotencyKey,
    author: input.author ?? HUMAN,
    revisions: input.revisions,
    createdAt: input.createdAt,
  });
  return { commitId: result.commit.id, head: result.commit.id };
}
