import { VersionedWorkspaceService } from '../../packages/core/dist/index.js';
import { SqliteWorkspaceStore } from '../../packages/sqlite/dist/index.js';

const mode = process.argv[2];
const dbPath = process.argv[3];
const workspaceId = process.argv[4];
const headCommitId = process.argv[5];
const executionId = process.argv[6];

const HUMAN = { id: 'user:alice', kind: 'human' };
const MODEL = { id: 'model:assistant', kind: 'agent' };

if (mode === 'crash_during_streaming') {
  const store = new SqliteWorkspaceStore({ dbPath });
  const svc = new VersionedWorkspaceService({ store });
  const opened = svc.beginTurn({
    workspaceId,
    branch: 'main',
    expectedHead: headCommitId,
    userMessage: { role: 'user', text: 'Prompt before hard streaming crash' },
    idempotencyKey: 'hard-crash-stream-open',
    author: HUMAN,
    executionId,
  });
  svc.appendExecutionChunk({
    workspaceId,
    executionId: opened.execution.id,
    seq: 0,
    delta: 'Partial token 1 ',
  });
  svc.appendExecutionChunk({
    workspaceId,
    executionId: opened.execution.id,
    seq: 1,
    delta: 'Partial token 2 ',
  });
  // Write out the committed Turn Open commit ID so parent can verify exact state, then crash hard!
  process.stdout.write(JSON.stringify({ openCommitId: opened.commit.id, executionId: opened.execution.id }));
  process.exit(1);
}

if (mode === 'crash_before_complete_commit') {
  const store = new SqliteWorkspaceStore({
    dbPath,
    onFaultPoint: (point, txLabel) => {
      if (txLabel === 'completeTurn' && point === 'before_commit') {
        // Hard process termination RIGHT BEFORE COMMIT (bypasses JS catch/ROLLBACK!)
        process.exit(42);
      }
    },
  });
  const svc = new VersionedWorkspaceService({ store });
  svc.completeTurn({
    workspaceId,
    executionId,
    expectedHead: headCommitId,
    assistantMessage: { role: 'assistant', text: 'UNCOMMITTED_GHOST_ASSISTANT_REPLY' },
    idempotencyKey: 'hard-crash-complete',
    author: MODEL,
  });
}
