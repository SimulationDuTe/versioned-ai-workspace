# @vaw/sqlite

SQLite persistence adapter for `@vaw/core`. It uses Node.js 24's built-in `node:sqlite` and is designed for a single embedded application process.

```ts
import { VersionedWorkspaceService } from '@vaw/core';
import { SqliteWorkspaceStore } from '@vaw/sqlite';

const store = new SqliteWorkspaceStore({ dbPath: './workspace.db' });
const vaw = new VersionedWorkspaceService({ store });
const { workspace } = vaw.initWorkspace({
  name: 'my-agent',
  author: { id: 'user:1', kind: 'human' },
});
console.log(vaw.listBranches({ workspaceId: workspace.id }));
store.close();
```

## Reliability defaults

- `journal_mode = WAL`
- `synchronous = FULL`
- `foreign_keys = ON`
- write transactions use `BEGIN IMMEDIATE`
- immutable audit and version objects are protected by database triggers
- busy retry defaults: `busyTimeoutMs = 5000`, `maxBusyRetries = 5`

## Options

```ts
new SqliteWorkspaceStore({
  dbPath: './workspace.db', // or ':memory:'
  busyTimeoutMs: 5000,
  maxBusyRetries: 5,
});
```

`onFaultPoint` is a test-only hook and must not be set in production. Use `getRuntimePragmas()` to inspect active SQLite settings and `checkStorageIntegrity()` for startup/storage diagnostics.

Requires Node.js `>=24.0.0 <25.0.0`. MIT licensed.
