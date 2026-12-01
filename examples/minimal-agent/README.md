# Minimal offline agent example

A disk-backed, fully offline end-to-end walkthrough of the Gate C public API. It uses the real
SQLite storage adapter and no network, LLM, UI, Inspector, or service process.

## Run

From the repository root:

```bash
npm install
npm run example:minimal
```

The script prints a JSON summary and exits with status `0`. To choose the database file:

```bash
npm run build
node --experimental-strip-types examples/minimal-agent/src/index.ts ./tmp/minimal.db
```

## What it demonstrates

1. Workspace initialization and in-process event subscription.
2. Constraints, facts, and dependency invalidation.
3. Offline extractor/provider/matcher/selection/compressor stubs. Extractor output is forced
   back to `proposed` by Core and never silently trusted.
4. `beginTurn` → `compileContext` → provider formatting → `completeTurn`.
5. Branch fork, explicit revision, and compression proposal/apply.
6. Merge conflict detection, explicit resolution, approval, and `executeMerge`.
7. Versioned `searchAt`, `diff`, `blame`, and persisted `getInputReceipt`.
8. Append-only `revertCommit` and `recoverWorkspace` consistency verification.

The programmatic entry point is:

```ts
import { runMinimalAgentExample } from './src/index.js';

const summary = await runMinimalAgentExample('/path/to/workspace.db');
```

`runMinimalAgentExample` returns a `MinimalAgentSummary`; it never makes network calls.
