# @vaw/core

Embeddable versioned AI context library. This package contains the domain model, command/query service, event subscription surface, strategy ports, typed errors, canonical hashing, and storage interfaces. It has **zero runtime dependencies** and imports neither `node:*` nor SQLite.

```bash
npm install @vaw/core @vaw/sqlite
```

```ts
import { VersionedWorkspaceService } from '@vaw/core';
import { SqliteWorkspaceStore } from '@vaw/sqlite';

const store = new SqliteWorkspaceStore({ dbPath: './workspace.db' });
const vaw = new VersionedWorkspaceService({ store });
const { workspace, rootCommit } = vaw.initWorkspace({
  name: 'my-agent',
  author: { id: 'user:1', kind: 'human' },
});
const view = vaw.checkout({ workspaceId: workspace.id, ref: 'main' });
console.log(rootCommit.id, view.messages.length);
store.close();
```

Use `docs/API.md` in the repository for the complete Command, Query, Event, strategy-port, error, and SQLite reference. VAW is a library, not an agent runtime, service, UI, MCP server, or model SDK.

v1.1 adds external `sensitive://` payload references with human-only one-way erasure, plus digest-bound `chosen: 'custom'` synthesis for identity and slot merge conflicts. Plaintext is never written to objects, audit details, idempotency results or FTS5.

MIT licensed.
