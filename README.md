<div align="center">

# VAW — Versioned AI Workspace

**An embeddable, deterministic, versioned AI working-context library.**

[English](README.md) · [简体中文](README.zh-CN.md)

![Version](https://img.shields.io/badge/version-v1.1.0-blue)
![License](https://img.shields.io/badge/license-MIT-green)
![Node](https://img.shields.io/badge/node-%3E%3D24.0.0%20%3C25.0.0-brightgreen)
![Core Dependencies](https://img.shields.io/badge/%40vaw%2Fcore%20deps-0-success)
![Tests](https://img.shields.io/badge/tests-32%20files%20%2F%2094%20passing-brightgreen)

</div>

---

**VAW** gives AI applications Git-grade deterministic control over working context: an immutable **WorkCommit DAG**, atomic **Turn Checkpoints**, governed **Knowledge Revisions**, **Three-Way Context Squash Merge** (with custom conflict synthesis), transitive **Dependency Invalidation**, a **Three-Zone Context Compiler**, **Version-Safe FTS5 Search**, immutable **Input Receipts & Blame**, and **Physical Erasure of External Sensitive Payloads**.

### Why Library-First? (ADR-012)

VAW is deliberately **not** a complete agent runtime, **not** a background daemon, and **not** a UI or MCP server.

- **Zero model SDKs**: no OpenAI/Anthropic SDK bundled.
- **Zero network dependency**: 100% deterministic offline execution; no mandatory LLM call.
- **Clean ownership boundary**: your host application owns the agent loop, model provider, tools, UI, and policies; VAW owns the versioned context state machine, persistence invariants, and trust/safety boundaries.

---

## Architecture

```mermaid
flowchart LR
  Host["Host Application<br/>(Agent Loop / UI / Tools / LLM Provider)"]
  Ports["Optional Strategy Ports<br/>(Extractor / Matcher / Compressor / Policy / Provider)"]
  Core["@vaw/core v1.1.0<br/>(Pure TypeScript · 0 Runtime Deps)<br/>WorkCommit DAG · Knowledge Governance<br/>3-Way Merge · 3-Zone Compiler · Receipts & Blame"]
  SQLite["@vaw/sqlite v1.1.0<br/>(Node 24 node:sqlite)<br/>WAL + FULL · BEGIN IMMEDIATE<br/>FTS5 · DB Immutability Triggers · Secure Delete"]

  Host --> Core
  Host -.-> Ports
  Ports -.-> Core
  Core --> SQLite
```

### Packages

| Package | Version | Runtime Dependencies | Highlights |
| --- | --- | --- | --- |
| [`@vaw/core`](packages/core/) | `1.1.0` | **0** (zero `node:*` / SQLite imports) | 49 public service methods, 15 typed `VawError` classes, RFC 8785 JCS canonical hashing, 5 strategy ports, 5 post-commit event types |
| [`@vaw/sqlite`](packages/sqlite/) | `1.1.0` | `@vaw/core` + Node 24 built-in `node:sqlite` | Single-file SQLite WAL store, `synchronous=FULL`, `foreign_keys=ON`, `secure_delete=ON`, DB-level `IMMUTABLE` triggers, FTS5 version-safe index |

---

## Core Capabilities

- **Immutable WorkCommit DAG & Crash Recovery**: content-addressed commits (RFC 8785 JCS + SHA-256), lightweight branch refs, CAS `expectedHead` guards, idempotency keys with request-digest verification, durable `audit_events` ledger, atomic Turn Checkpoints (`beginTurn` / `completeTurn`), and deterministic `recoverWorkspace`.
- **Knowledge Governance & Trust Boundary**: typed `decision` / `constraint` / `fact` records; strict separation of `sourceTrust` and `instructionAuthority` (untrusted external sources cannot silently mint `governed_rule`); freshness tracking, `reverifyRecord`, and transitive `dependsOn` invalidation (`needs_review`).
- **Three-Way Context Squash Merge**: `prepareMerge` → conflict inspection (`identity_conflict`, `slot_conflict`, `dependency_conflict`, `authority_conflict`) → `resolveMergeConflict` (`source` / `target` / `both` / digest-bound **`custom`** synthesis) → `reviewMergeProposal` → `executeMerge` producing a dual-parent merge commit.
- **Anchored Compression with Fidelity Guard**: `proposeCompression` → `applyCompression` / `rejectCompression` preserving post-anchor tail messages and rejecting summaries that drop active constraints or critical state.
- **Three-Zone Context Compiler**: deterministically assembles **Host Prefix**, stable **Workspace Prefix**, and **Dynamic Context** within a strict token budget while protecting `critical` constraints from silent eviction.
- **Version-Safe FTS5 Search**: `searchAt(ref, query)` returns only knowledge revisions visible at that exact commit/branch — never leaking future commits or sibling branches.
- **Immutable `InputReceipt`, `blame` & `revertCommit`**: every `compileContext` persists an exact input hash, source map, and excluded-item record; `blame` traces lineage across merges; `revertCommit` restores prior knowledge state via a forward commit without rewriting history.
- **External Sensitive Payloads (`v1.1.0`)**: opaque `sensitive://` URIs stored outside immutable commits, audit details, idempotency results, and FTS5; human-only one-way `eraseSensitivePayload` backed by `PRAGMA secure_delete = ON`, one-way SQLite triggers, and `PRAGMA wal_checkpoint(TRUNCATE)` for physical erasure.
- **Post-Commit `subscribe` & 5 Strategy Ports**: five in-process observability events (`branch.head_updated`, `knowledge.revision_committed`, `merge.proposal_created`, `merge.completed`, `dependency.invalidation_changed`) and five optional host extension ports (`KnowledgeExtractor`, `SemanticMatcher`, `ContextCompressor`, `ContextSelectionPolicy`, `ProviderAdapter`).

---

## Quick Start

### Requirements

- **Node.js `>=24.0.0 <25.0.0`** (uses built-in `node:sqlite`)

### Install / Build from Source

> Packages are release-ready at `v1.1.0` (not yet published to the public npm registry). Clone and build locally with npm workspaces:

```bash
git clone https://github.com/SimulationDuTe/versioned-ai-workspace.git
cd versioned-ai-workspace
npm install
npm run build
```

*(Once published to npm: `npm install @vaw/core @vaw/sqlite`)*

### Minimal Example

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

// 1. Commit an explicit critical constraint
const { commit: head } = vaw.applyExplicitRevision({
  workspaceId: workspace.id,
  branch: 'main',
  expectedHead: rootCommit.id,
  idempotencyKey: 'seed-c1',
  author,
  revisions: [
    {
      identity: { logicalId: 'C1', scopeKey: 'global' },
      kind: 'constraint',
      status: 'accepted',
      statement: 'Never delete audit events',
      sourceTrust: 'user_direct',
      instructionAuthority: 'governed_rule',
      critical: true,
      sourceRefs: [{ id: 'user:demo:C1' }],
    },
  ],
});

// 2. Compile deterministic three-zone context & persist an immutable InputReceipt
const compiled = vaw.compileContext({
  workspaceId: workspace.id,
  ref: 'main',
  task: 'Explain the active constraint',
  hostPrefix: { systemInstructions: 'Offline quickstart' },
  budget: { maxInputTokens: 2000 },
  idempotencyKey: 'compile-1',
  author,
});

console.log({
  head: head.id,
  workspacePrefix: compiled.context.workspacePrefix,
  inputHash: compiled.receipt.inputHash,
});

store.close();
```

Run the full offline minimal host agent walkthrough:

```bash
npm run example:minimal
```

---

## Offline Deterministic Benchmark (Gate D)

To quantify VAW's engineering trade-offs objectively, [`benchmarks/gate-d/`](benchmarks/gate-d/) evaluates three variants across **6 scenarios** (long-horizon constraint retention, conflicting branch merges, dependency invalidation, untrusted source injection, anchored compression, and crash recovery) against real disk SQLite WAL with **0 network / LLM calls**:

- **A — Linear Window**: single linear transcript with budget truncation and no structured state.
- **B — Branch + Summary**: in-memory branching + free-form summary concatenation without conflict/dependency/fidelity checks.
- **C — Embedded VAW**: `@vaw/core` + `@vaw/sqlite` integrated through a thin host adapter (`271` non-blank LOC).

| Metric | A (Linear) | B (Summary) | C (Embedded VAW) |
| --- | ---: | ---: | ---: |
| `constraint_retention_rate` | `0.50` (`3/6`) | `0.833` (`5/6`) | **`1.00` (`6/6`)** |
| `incorrect_accepted_claim_rate` | `1.00` | `1.00` | **`0.00`** |
| `evidence_link_completeness` | `0.00` | `0.00` | **`1.00`** |
| `recovery_success_rate` | `0.00` | `0.00` | **`1.00`** |
| `compileLatencyMs` (p50 / p95) | `0.0015 / 0.0098 ms` | `0.0066 / 0.0338 ms` | **`6.79 / 8.58 ms`** *(incl. durable Receipt + Audit commit)* |
| `cacheablePrefixTokenRatio` *(offline proxy)* | `22.6%` | `55.1%` | **`69.2%`** |
| `adapterNonBlankLines` | `0` | `0` | **`271`** |

> **Transparency note**: Gate D is an **offline deterministic comparison** (`offline_deterministic_prefix_proxy`), not a live LLM evaluation or vendor Prompt Cache billing benchmark. Full methodology and raw data are in [docs/GATE_D_EVALUATION.md](docs/GATE_D_EVALUATION.md) and [benchmarks/gate-d/results/gate-d-results.json](benchmarks/gate-d/results/gate-d-results.json).

---

## Repository Structure

```text
.
├── packages/
│   ├── core/            # @vaw/core — pure TypeScript domain engine (0 runtime deps)
│   └── sqlite/          # @vaw/sqlite — Node 24 node:sqlite WAL + FTS5 persistence adapter
├── examples/
│   └── minimal-agent/   # Complete offline host embedding example
├── benchmarks/
│   └── gate-d/          # Reproducible offline A/B/C comparative evaluation harness
├── tests/               # 32 test suites / 94 real disk SQLite tests (T01–T23 + v1.1.0)
├── docs/
│   ├── API.md           # Full public Command/Query/Event/Port/Error/SQLite reference
│   ├── EVALUATION.md    # Gate A competitive baseline analysis
│   └── GATE_D_EVALUATION.md
└── DESIGN.md            # Architecture specification, invariants, T01–T23 matrix, ADR-001..012
```

---

## Local Verification

```bash
npm run build             # Compile @vaw/core and @vaw/sqlite
npm run typecheck         # Type-check packages, examples, and benchmarks
npm test                  # Run all 32 test files / 94 real disk SQLite tests
npm run example:minimal   # Run offline minimal agent host integration
npm run benchmark:gate-d  # Re-run Gate D offline A/B/C comparative benchmark
```

---

## Documentation

- [DESIGN.md](DESIGN.md) — Architecture, data invariants, T01–T23 acceptance matrix, and ADR-001–ADR-012.
- [docs/API.md](docs/API.md) — Complete API reference for all 49 methods, 15 errors, 5 events, 5 strategy ports, and SQLite pragmas/tables.
- [docs/EVALUATION.md](docs/EVALUATION.md) — Gate A baseline research and comparison.
- [docs/GATE_D_EVALUATION.md](docs/GATE_D_EVALUATION.md) — Gate D offline A/B/C comparative evaluation report.
- [examples/minimal-agent/](examples/minimal-agent/) — Minimal host application embedding VAW offline.

---

## License

[MIT](LICENSE)
