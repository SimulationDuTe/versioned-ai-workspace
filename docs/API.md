# VAW Public API

This document tracks the public surface exported by `packages/core/src/index.ts` and `packages/sqlite/src/index.ts` for **v1.1.0**.

VAW is an embedded library. It never starts a network service, calls an LLM, opens a UI, or requires MCP. All durable state is accessed through `VersionedWorkspaceService` and a host-supplied `WorkspaceStore` such as `SqliteWorkspaceStore`.

## 1. Core contracts

### `PrincipalRef`

```ts
interface PrincipalRef {
  id: string;
  kind: 'human' | 'system' | 'agent';
  displayName?: string;
}
```

Every command carries an explicit author/reviewer. `human` is required where the API performs authorization-sensitive promotion, review, or merge approval.

### CAS and idempotency

Branch-mutating commands that expose `expectedHead` reject stale writes with `CasConflictError`. Commands with `idempotencyKey` replay the stored result for the same request digest; reuse with a different payload throws `IdempotencyMismatchError`. The key is scoped to the workspace.

### Common refs

- `ref` accepts a branch name (`"main"`), a commit id, or another ref understood by the workspace resolver.
- `commitId` is an immutable WorkCommit id.
- `logicalId` is the stable knowledge identity; `slotKey` and `scopeKey` form the optional two-step conflict identity.

## 2. Command API

```ts
new VersionedWorkspaceService({
  store,
  clock?, ids?, schemaRegistry?, semanticMatcher?, tokenCounter?,
  contextSelectionPolicy?, contextCompressor?, knowledgeExtractor?,
  providerAdapter?, defaultContextMessageLimit?, onSubscriberError?,
})
```

### Workspace and branches

| Method | Purpose |
|---|---|
| `initWorkspace({ workspaceId?, name, author, defaultBranch?, createdAt? })` | Create a workspace, protected default branch, root commit and empty roots. |
| `forkBranch({ workspaceId, fromCommitId, branchName, author, protected?, createdAt? })` | Create a branch at an immutable commit. |
| `commitIntegration({ workspaceId, branch, expectedHead, additionalParents?, reason, author, idempotencyKey, knowledgeRoot?, contextPolicyRoot?, compressionRoot?, evidenceRoot?, mergeProposalId?, createdAt? })` | Create a `knowledge_integration` commit, including dual-parent merge commits. |
| `revertCommit({ workspaceId, branch, targetCommitId, expectedHead, idempotencyKey, author, reason?, createdAt? })` | Create a new commit that restores a prior knowledge state without rewriting history. |

### Turns and executions

| Method | Purpose |
|---|---|
| `beginTurn({ workspaceId, branch, expectedHead, userMessage, idempotencyKey, author, executionId?, createdAt?, explicitRevisions? })` | Atomically append the user message and open a running execution at a checkpoint commit. |
| `appendExecutionChunk({ workspaceId, executionId, seq, delta, createdAt? })` | Append a streamed chunk without advancing the branch head. |
| `completeTurn({ workspaceId, executionId, expectedHead, assistantMessage, idempotencyKey, author, createdAt? })` | Commit the assistant message, or return `{ outcome: 'orphaned', reason: 'head_moved', ... }` when CAS loses. |
| `markExecutionInterrupted({ workspaceId, executionId, reason, author, createdAt? })` | Transition a running execution to `interrupted` and audit it. |
| `recoverWorkspace({ workspaceId, author?, recoveredAt? })` | Run storage/DAG/reference integrity checks and mark dangling running executions as interrupted. Returns `RecoveryReport`. |

### Sensitive payloads

External sensitive payloads are stored outside immutable objects, audit details and FTS5 content. The plaintext is only returned by `getSensitivePayload` while the payload is active.

| Method | Purpose |
|---|---|
| `putSensitivePayload({ workspaceId, payloadText, mediaType?, idempotencyKey, author, createdAt? })` | Store an external payload and return only `{ id, workspaceId, contentSha256, mediaType, status: 'active', uri, createdAt }`. Neither the result nor the idempotency record contains `payloadText`; audit details contain only `payloadId`, `contentSha256` and `mediaType`. |
| `eraseSensitivePayload({ workspaceId, payloadId, reason, idempotencyKey, author, createdAt? })` | Human-only, one-way erasure. Requires a non-empty reason and returns `{ id, workspaceId, contentSha256, status: 'erased', erasedAt, erasureReason, walTruncated: true }`. The row is nulled in a single `BEGIN IMMEDIATE` transaction and the store then runs `wal_checkpoint(TRUNCATE)`. |

Knowledge records may reference an external payload without copying PII into `statement`, `objects` or FTS5:

```ts
sourceRefs: [{ id: `sensitive:${payload.id}`, uri: payload.uri, contentSha256: payload.contentSha256 }]
```

### Knowledge

| Method | Purpose |
|---|---|
| `applyExplicitRevision({ workspaceId, branch, expectedHead, idempotencyKey, author, revisions, reason?, createdAt? })` | Apply host-authorized explicit knowledge revisions immediately. |
| `proposeKnowledgeChange({ workspaceId, branch, expectedHead, idempotencyKey, author, revisions, reason?, createdAt? })` | Persist untrusted/model candidates as proposals subject to review. |
| `markSourceFreshness({ workspaceId, branch, expectedHead, idempotencyKey, author, logicalId, freshness, note?, createdAt? })` | Mark `fresh`, `source_unavailable`, `source_changed`, or `fact_invalidated`; transitive dependents are invalidated. |
| `reverifyRecord({ workspaceId, branch, expectedHead, idempotencyKey, author, logicalId, basis, sourceFreshness?, authorization?, createdAt? })` | Re-verify a record with pinned premise revisions and an explicit basis. |
| `extractKnowledgeProposals({ workspaceId, commitId, messages, existingRecords? })` | Invoke the optional KnowledgeExtractor; candidates are schema-checked, stripped of any forged authorization, forced to proposed, self-reported user_direct is downgraded to model_generated, external_untrusted is forced to informational_only, and governed_rule is capped at advisory. |

### Merge

| Method | Purpose |
|---|---|
| `prepareMerge({ workspaceId, sourceBranch, targetBranch, expectedSourceHead, expectedTargetHead, idempotencyKey, author, discussionDigest?, createdAt? })` | Analyze a three-way knowledge merge and persist a merge proposal. |
| `reviewMergeProposal({ workspaceId, proposalId, expectedProposalDigest, decision, reviewer, comment?, idempotencyKey, createdAt? })` | Approve or request changes on a digest-pinned proposal. |
| `resolveMergeConflict({ workspaceId, proposalId, conflictId, chosen, customRevision?, note?, idempotencyKey, author, createdAt? })` | Record a conflict resolution (`source`, `target`, `both` where permitted, or `custom` with a replacement `KnowledgeRevisionInput`). |
| `executeMerge({ workspaceId, proposalId, expectedTargetHead, expectedProposalDigest, idempotencyKey, author, createdAt? })` | Create the dual-parent Context Squash Merge commit after review/resolution. |
| `closeMergeProposal({ workspaceId, proposalId, reason, idempotencyKey, author, createdAt? })` | Close a proposal without merging. |

`chosen: 'custom'` is limited to `identity_conflict` and `slot_conflict`. It requires `customRevision`, validates identity/slot placement, applies the trust boundary immediately, and binds `customRevisionDigest = hash('merge_custom_revision', …)` into both the proposal digest and the resolution request digest. `dependency_conflict`, `trust_violation`, `fact_review_escalation` and `possible_conflict` cannot be custom-resolved.

### Compression

| Method | Purpose |
|---|---|
| `proposeCompression({ workspaceId, branch, expectedHead, idempotencyKey, author, anchor, proposal?, createdAt? })` | Create a compression proposal from an anchor range, using the injected compressor when `proposal` is omitted. |
| `applyCompression({ workspaceId, branch, proposalId, expectedHead, idempotencyKey, author, createdAt? })` | Apply an accepted proposal while preserving post-anchor tail messages and re-checking fidelity. |
| `rejectCompression({ workspaceId, proposalId, reason, idempotencyKey, author, createdAt? })` | Reject a compression proposal. |

### Context compile

| Method | Purpose |
|---|---|
| `compileContext({ workspaceId, ref, task, hostPrefix, budget, executionId?, query?, kinds?, statuses?, limit?, expectedHead?, idempotencyKey, author, hostCoverage?, createdAt? })` | Compile the three-zone context, persist an immutable receipt/exact input, and audit `context_compiled`. |

## 3. Query API

These methods are structured reads. They do not call an LLM or network.

| Method | Purpose |
|---|---|
| `checkout({ workspaceId, ref })` | Read-only branch/commit view including hydrated messages. |
| `reconstructHistory({ workspaceId, commitId })` | Reconstruct the commit ancestry and message lineage. |
| `listKnowledgeAt({ workspaceId, ref, filter? })` | List visible knowledge records, optionally filtered by kind/status/scope/slot/logicalId/critical. |
| `getSensitivePayload({ workspaceId, payloadId })` | Return the full external payload record. After erasure `status` is `'erased'` and `payloadText` is `null`; missing ids throw `NotFoundError`. |
| `listSensitivePayloads({ workspaceId, status? })` | List external payload metadata only. `payloadText` is never included. |
| `getKnowledgeRecord({ workspaceId, ref, logicalId })` | Read one visible record or `null`. |
| `diff({ from, to })` | Compare two refs in the same workspace. |
| `getDependencyImpact({ workspaceId, ref, logicalId })` | Return direct/transitive dependency impact with depth. |
| `getMergeProposal({ workspaceId, proposalId })` | Read a merge proposal. |
| `listMergeProposals({ workspaceId, state? })` | List merge proposals. |
| `listConflicts({ workspaceId, proposalId })` | List proposal conflicts. |
| `listMergeReviews({ workspaceId, proposalId })` | List proposal reviews. |
| `getCompressionProposal({ workspaceId, proposalId })` | Read a compression proposal. |
| `listCompressionProposals({ workspaceId, branch? })` | List compression proposals. |
| `searchAt({ workspaceId, ref, query, limit?, kinds?, statuses? })` | Version-safe FTS5 search over revisions visible at the ref. |
| `previewContext(input)` | Compile a preview context without persisting a receipt. Input matches `ContextCompileRequest`. |
| `getInputReceipt({ workspaceId, receiptId })` | Read a receipt and its exact input payload. |
| `listInputReceipts({ workspaceId, commitId?, branchName?, executionId? })` | List persisted receipts. |
| `blame({ workspaceId, ref, logicalId })` | Trace the revision/commit chain for one logical id. |
| `getWorkspace({ workspaceId })` | Read workspace metadata. |
| `listBranches({ workspaceId })` | List branch refs. |
| `getCommit({ workspaceId, commitId })` | Read a verified WorkCommit. |
| `listAuditEvents({ workspaceId, commitId?, branchName?, type? })` | Read the authoritative audit ledger with optional filters. |

## 4. Event Subscription API

```ts
const unsubscribe = vaw.subscribe((event) => {
  // event: WorkspaceEvent
});
unsubscribe();
```

Events are **post-commit, in-process, non-authoritative notifications**. They are not a replacement for `audit_events`; delivery happens after the write transaction commits, subscriber errors are isolated, and subscribers should not treat the event stream as durable state.

The five event types are:

| Type | Payload summary |
|---|---|
| `branch.head_updated` | `branchName`, previous/head commit ids, commit kind, author. |
| `knowledge.revision_committed` | `branchName`, commit id, `logicalIds`, revision/status pairs, author. |
| `merge.proposal_created` | Proposal id, source/target branch, base/source/target heads, state, author. |
| `merge.completed` | Proposal id, source/target branch, merge commit id, author. |
| `dependency.invalidation_changed` | Branch/commit and changed logical ids with previous/status and optional reason. |

## 5. Optional strategy ports

All five ports are host-injected and optional. Core re-validates their output; a port cannot bypass trust, visibility, conflict, or fidelity checks.

### `KnowledgeExtractor`

```ts
interface KnowledgeExtractor {
  extract(input: {
    workspaceId: string;
    commitId: string;
    messages: readonly HydratedMessage[];
    existingRecords: readonly KnowledgeRecord[];
  }): readonly KnowledgeRevisionInput[];
}
```

### `SemanticMatcher`

```ts
interface SemanticMatcher {
  proposePossibleConflicts(input: {
    workspaceId: string;
    baseCommitId: string;
    sourceHead: string;
    targetHead: string;
    sourceChanged: readonly KnowledgeRecord[];
    targetChanged: readonly KnowledgeRecord[];
    baseRecords: readonly KnowledgeRecord[];
  }): readonly PossibleConflictCandidate[];
}
```

The matcher may only propose review-required `possible_conflict` candidates; it cannot force a merge or resolve a conflict.

### `ContextCompressor`

```ts
interface ContextCompressor {
  proposeCompression(input: {
    branchName: string;
    baseCommitId: string;
    sourceStartEventId: string;
    sourceEndEventId: string;
    policyRevisionId: string;
    records: readonly KnowledgeRecord[];
  }): {
    proposedSummary: string;
    extractedRecordIds?: readonly string[];
    preservedConstraintIds?: readonly string[];
    referencedRecordStatuses?: Readonly<Record<string, KnowledgeRecord['status']>>;
    omittedTopics?: readonly string[];
    modelAndPromptHash: string;
  };
}
```

### `ContextSelectionPolicy`

```ts
interface ContextSelectionPolicy {
  select(input: {
    workspaceId: string;
    commitId: string;
    task: string;
    candidates: readonly ContextSelectionCandidate[];
    limit: number;
  }): readonly string[];
}
```

Core still enforces visibility, status, trust and critical-constraint retention after selection.

### `ProviderAdapter`

```ts
interface ProviderAdapter {
  readonly name: string;
  readonly hostCoverage: 'full' | 'managed_portion_only';
  countTokens?(text: string): number;
  formatContext(compiled: CompiledContext): unknown;
  complete?(formatted: unknown): unknown | Promise<unknown>;
}
```

`ProviderAdapter` is a pure host-side boundary. Core never invokes `complete()` or performs network I/O. `hostCoverage: 'full'` is an explicit host claim and must be used honestly; the compiler defaults to `managed_portion_only`.

## 6. Typed errors

All public error classes are either the `VawError` base or a subclass carrying a stable `code`.

| Class | `code` |
|---|---|
| `VawError` | caller-supplied base code |
| `CanonicalizationError` | `CANONICALIZATION_ERROR` |
| `CasConflictError` | `CAS_CONFLICT` |
| `IdempotencyMismatchError` | `IDEMPOTENCY_MISMATCH` |
| `NotFoundError` | `NOT_FOUND` |
| `InvalidStateError` | `INVALID_STATE` |
| `InvariantViolationError` | `INVARIANT_VIOLATION` |
| `TrustViolationError` | `TRUST_VIOLATION` |
| `AuthorizationError` | `AUTHORIZATION_ERROR` |
| `MergeConflictError` | `MERGE_CONFLICT` |
| `ProposalStaleError` | `PROPOSAL_STALE` |
| `CompressionFidelityError` | `COMPRESSION_FIDELITY_VIOLATION` |
| `CompressionStaleError` | `COMPRESSION_STALE` |
| `ContextBudgetExceededError` | `CONTEXT_BUDGET_EXCEEDED` |
| `UnsupportedSchemaVersionError` | `UNSUPPORTED_SCHEMA_VERSION` |

Structured fields such as `branch`, `expectedHead`, `actualHead`, `proposalId`, `conflictTypes`, `requiredTokens`, and `protectedConstraintIds` are available on the corresponding subclasses.

## 7. `@vaw/sqlite`

```ts
import { SqliteWorkspaceStore, GATE_B0_SCHEMA_SQL } from '@vaw/sqlite';

const store = new SqliteWorkspaceStore({
  dbPath: './workspace.db',
  busyTimeoutMs: 5000,
  maxBusyRetries: 5,
});
```

`SqliteStoreOptions`:

| Option | Default | Meaning |
|---|---:|---|
| `dbPath` | required | File path or `':memory:'`. |
| `busyTimeoutMs` | `5000` | SQLite busy timeout. |
| `maxBusyRetries` | `5` | Retries for `SQLITE_BUSY` / `SQLITE_BUSY_SNAPSHOT`. |
| `onFaultPoint` | unset | Test-only fault hook; never set in production. |

Reliability defaults:

- `PRAGMA journal_mode = WAL` for file databases;
- `PRAGMA synchronous = FULL`;
- `PRAGMA foreign_keys = ON`;
- `PRAGMA secure_delete = ON` on every connection, so erased sensitive cells are physically cleared;
- every write transaction uses `BEGIN IMMEDIATE`;
- immutable database triggers protect audit/version rows and enforce one-way `sensitive_payloads` erasure/tombstones;
- `getRuntimePragmas()` exposes the active pragma snapshot, including `secureDelete`;
- `checkStorageIntegrity()` runs storage and foreign-key checks;
- `checkpointTruncate()` runs `PRAGMA wal_checkpoint(TRUNCATE)` for file databases and is a no-op on `:memory:`.

The adapter requires Node.js `>=24.0.0 <25.0.0` and the built-in `node:sqlite` module. It has no third-party runtime dependency and depends only on `@vaw/core`.
