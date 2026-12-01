# VAW — Embeddable Versioned AI Context Library

VAW is an **embeddable, versioned AI working-context library**. It gives an AI application deterministic context state: WorkCommit DAG history, turn checkpoints, governed knowledge revisions, three-way context squash merge, dependency invalidation, a three-zone context compiler, immutable input receipts, version-safe search, and revert.

It is deliberately **not** a complete agent, not a service process, and not a UI/MCP product. There is no OpenAI/Anthropic SDK, no network dependency, and no mandatory LLM call. The host owns the agent loop, model provider, tools, interface, and policy choices; VAW owns the versioned context mechanism and safety boundaries.

## Install

```bash
npm install @vaw/core @vaw/sqlite
```

Requires Node.js `>=24.0.0 <25.0.0`.

## Quick start

```ts
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VersionedWorkspaceService, type PrincipalRef } from '@vaw/core';
import { SqliteWorkspaceStore } from '@vaw/sqlite';

const author: PrincipalRef = { id: 'user:demo', kind: 'human' };
const store = new SqliteWorkspaceStore({
  dbPath: join(mkdtempSync(join(tmpdir(), 'vaw-')), 'vaw.db'),
});
const vaw = new VersionedWorkspaceService({ store });
const { workspace, rootCommit } = vaw.initWorkspace({ name: 'quickstart', author });
const head = vaw.applyExplicitRevision({
  workspaceId: workspace.id, branch: 'main', expectedHead: rootCommit.id,
  idempotencyKey: 'seed', author,
  revisions: [{ identity: { logicalId: 'C1', scopeKey: 'global' }, kind: 'constraint',
    status: 'accepted', statement: 'Never delete audit events',
    sourceTrust: 'user_direct', instructionAuthority: 'governed_rule', critical: true,
    sourceRefs: [{ id: 'user:demo:C1' }] }],
}).commit;
const compiled = vaw.compileContext({
  workspaceId: workspace.id, ref: 'main', task: 'Explain the active constraint',
  hostPrefix: { systemInstructions: 'Offline quickstart' },
  budget: { maxInputTokens: 2000 }, idempotencyKey: 'compile', author,
});
console.log(compiled.context.workspacePrefix, compiled.receipt.inputHash);
store.close();
```

## Core capabilities

- **WorkCommit DAG** with immutable commits, branch refs, CAS `expectedHead`, idempotency keys, and a durable audit ledger.
- **Turn Checkpoint protocol**: `beginTurn` commits the user message and execution start atomically; `completeTurn` commits the assistant result or records an orphan.
- **Knowledge governance**: `decision / constraint / fact`, `sourceTrust` vs `instructionAuthority`, review states, explicit revisions, freshness invalidation, and transitive dependency propagation.
- **Three-way Context Squash Merge**: `prepareMerge` → conflict review/resolution → approval → `executeMerge` with a fixed dual-parent merge commit; conflicts support source, target, both, or digest-bound custom synthesis.
- **External sensitive payloads**: opaque `sensitive://` references, human-only one-way erasure, secure-delete and WAL truncation without persisting PII in objects, audit details, idempotency results or FTS5.
- **Compression with anchors**: propose, apply, or reject a summary while preserving post-anchor tail messages and re-validating state fidelity.
- **Three-zone Context Compiler**: host prefix, stable workspace prefix, and dynamic context under a token budget; critical constraints are protected from silent eviction.
- **Version-safe FTS5 search**: `searchAt(ref, query)` only returns revisions visible at that commit.
- **Immutable `InputReceipt` and `blame`**: every compile records its exact input hash and source map; `blame` follows revision history across merges.
- **`revertCommit`**: create a new commit that restores a prior knowledge state without rewriting history.
- **Post-commit `subscribe`**: five non-authoritative in-process event types for host observability; `audit_events` remains the authoritative record.
- **Optional strategy ports**: `KnowledgeExtractor`, `SemanticMatcher`, `ContextCompressor`, `ContextSelectionPolicy`, `ProviderAdapter`.

## Documentation

- [DESIGN.md](DESIGN.md) — architecture, invariants, API boundaries, ADRs.
- [docs/API.md](docs/API.md) — command/query/event/port/error and SQLite reference.
- [docs/EVALUATION.md](docs/EVALUATION.md) — Gate A competitive baseline.
- [docs/GATE_D_EVALUATION.md](docs/GATE_D_EVALUATION.md) — deterministic offline A/B/C embedded evaluation.
- [examples/minimal-agent/](examples/minimal-agent/) — runnable minimal host embedding.

## Verify locally

```bash
npm run build
npm run typecheck
npm test
npm run example:minimal
npm run benchmark:gate-d
```

`example:minimal` runs entirely offline against a real disk SQLite database. `benchmark:gate-d` is a deterministic offline comparison, not a vendor model or Prompt Cache bill.
