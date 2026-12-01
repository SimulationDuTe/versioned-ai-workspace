import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CORE_DIR = path.join(ROOT, 'packages', 'core');
const SQLITE_DIR = path.join(ROOT, 'packages', 'sqlite');
const dirs: string[] = [];

const SERVICE_METHODS = [
  'initWorkspace',
  'forkBranch',
  'checkout',
  'reconstructHistory',
  'beginTurn',
  'appendExecutionChunk',
  'completeTurn',
  'markExecutionInterrupted',
  'commitIntegration',
  'recoverWorkspace',
  'putSensitivePayload',
  'getSensitivePayload',
  'listSensitivePayloads',
  'eraseSensitivePayload',
  'applyExplicitRevision',
  'proposeKnowledgeChange',
  'markSourceFreshness',
  'reverifyRecord',
  'listKnowledgeAt',
  'getKnowledgeRecord',
  'diff',
  'getDependencyImpact',
  'prepareMerge',
  'reviewMergeProposal',
  'resolveMergeConflict',
  'executeMerge',
  'closeMergeProposal',
  'getMergeProposal',
  'listMergeProposals',
  'listConflicts',
  'listMergeReviews',
  'proposeCompression',
  'applyCompression',
  'rejectCompression',
  'getCompressionProposal',
  'listCompressionProposals',
  'searchAt',
  'previewContext',
  'compileContext',
  'getInputReceipt',
  'listInputReceipts',
  'blame',
  'getWorkspace',
  'listBranches',
  'getCommit',
  'listAuditEvents',
  'subscribe',
  'extractKnowledgeProposals',
  'revertCommit',
] as const;

const ERROR_CLASSES = [
  'VawError',
  'CanonicalizationError',
  'CasConflictError',
  'IdempotencyMismatchError',
  'NotFoundError',
  'InvalidStateError',
  'InvariantViolationError',
  'TrustViolationError',
  'AuthorizationError',
  'MergeConflictError',
  'ProposalStaleError',
  'CompressionFidelityError',
  'CompressionStaleError',
  'ContextBudgetExceededError',
  'UnsupportedSchemaVersionError',
] as const;

afterEach(() => {
  while (dirs.length > 0) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

function readJson<T>(filePath: string): T {
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
}

function walkFiles(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(directory, entry.name);
    return entry.isDirectory() ? walkFiles(fullPath) : [fullPath];
  });
}

function packManifest(workspaceName: string): {
  readonly name: string;
  readonly version: string;
  readonly size: number;
  readonly unpackedSize: number;
  readonly files: readonly { readonly path: string; readonly size: number }[];
} {
  const npmCli = process.env.npm_execpath;
  const args = ['pack', '--dry-run', '--json', '--workspace', workspaceName];
  const stdout = npmCli
    ? execFileSync(process.execPath, [npmCli, ...args], {
        cwd: ROOT,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    : execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, {
        cwd: ROOT,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: process.platform === 'win32',
      });
  const parsed = JSON.parse(stdout) as Array<{
    name: string;
    version: string;
    size: number;
    unpackedSize: number;
    files: Array<{ path: string; size: number }>;
  }>;
  return parsed[0]!;
}

function assertPackageManifest(packageJsonPath: string, workspaceName: string): void {
  const pkg = readJson<Record<string, unknown>>(packageJsonPath);
  expect(pkg['name']).toBe(workspaceName);
  expect(pkg['version']).toBe('1.1.0');
  expect(pkg['private']).not.toBe(true);
  expect(typeof pkg['description']).toBe('string');
  expect(pkg['license']).toBe('MIT');
  expect(Array.isArray(pkg['keywords'])).toBe(true);
  expect(pkg['sideEffects']).toBe(false);
  expect(pkg['engines']).toEqual({ node: '>=24.0.0 <25.0.0' });
  expect(pkg['publishConfig']).toEqual({ access: 'public' });
  expect(pkg['files']).toEqual(['dist', 'README.md', 'LICENSE']);
  expect(pkg['exports']).toEqual({
    '.': {
      types: './dist/index.d.ts',
      import: './dist/index.js',
    },
  });
  expect(fs.existsSync(path.join(path.dirname(packageJsonPath), 'dist/index.js'))).toBe(true);
  expect(fs.existsSync(path.join(path.dirname(packageJsonPath), 'dist/index.d.ts'))).toBe(true);
  expect(fs.existsSync(path.join(path.dirname(packageJsonPath), 'README.md'))).toBe(true);
  expect(fs.existsSync(path.join(path.dirname(packageJsonPath), 'LICENSE'))).toBe(true);

  if (workspaceName === '@vaw/core') {
    expect(pkg['dependencies']).toBeUndefined();
  } else {
    expect(pkg['dependencies']).toEqual({ '@vaw/core': '^1.1.0' });
  }

  const manifest = packManifest(workspaceName);
  expect(manifest.name).toBe(workspaceName);
  expect(manifest.version).toBe('1.1.0');
  expect(manifest.size).toBeGreaterThan(0);
  expect(manifest.unpackedSize).toBeGreaterThan(0);
  expect(manifest.files.some((entry) => entry.path === 'dist/index.js')).toBe(true);
  expect(manifest.files.some((entry) => entry.path === 'dist/index.d.ts')).toBe(true);
  expect(manifest.files.some((entry) => entry.path === 'README.md')).toBe(true);
  expect(manifest.files.some((entry) => entry.path === 'LICENSE')).toBe(true);
  expect(manifest.files.some((entry) => entry.path === 'package.json')).toBe(true);

  for (const entry of manifest.files) {
    const included =
      entry.path === 'package.json' ||
      entry.path === 'README.md' ||
      entry.path === 'LICENSE' ||
      entry.path.startsWith('dist/');
    expect(included, `unexpected packed file: ${entry.path}`).toBe(true);
    expect(entry.path.startsWith('src/')).toBe(false);
    expect(entry.path.startsWith('tests/')).toBe(false);
    expect(entry.path.startsWith('benchmarks/')).toBe(false);
    expect(entry.path.endsWith('.db')).toBe(false);
  }
}

describe('Gate E package release readiness', () => {
  it('publishes v1.1.0 metadata with an allowlisted tarball manifest', () => {
    assertPackageManifest(path.join(CORE_DIR, 'package.json'), '@vaw/core');
    assertPackageManifest(path.join(SQLITE_DIR, 'package.json'), '@vaw/sqlite');
  }, 120_000);

  it('imports built artifacts and runs the public release closure on real disk SQLite', async () => {
    const core = (await import(
      `${pathToFileURL(path.join(CORE_DIR, 'dist/index.js')).href}?gate-e=${Date.now()}`
    )) as typeof import('@vaw/core');
    const sqlite = (await import(
      `${pathToFileURL(path.join(SQLITE_DIR, 'dist/index.js')).href}?gate-e=${Date.now()}`
    )) as typeof import('@vaw/sqlite');

    expect(typeof core.VersionedWorkspaceService).toBe('function');
    expect(typeof core.hashCanonicalObject).toBe('function');
    expect(typeof sqlite.SqliteWorkspaceStore).toBe('function');
    expect(typeof sqlite.GATE_B0_SCHEMA_SQL).toBe('string');

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vaw-e-release-'));
    dirs.push(dir);
    const dbPath = path.join(dir, 'release.db');
    const store = new sqlite.SqliteWorkspaceStore({ dbPath });
    try {
      const service = new core.VersionedWorkspaceService({ store });

      for (const method of SERVICE_METHODS) {
        expect(
          typeof (service as unknown as Record<string, unknown>)[method],
          `missing public method ${method}`,
        ).toBe('function');
      }
      for (const errorClass of ERROR_CLASSES) {
        const constructor = (core as unknown as Record<string, unknown>)[errorClass];
        expect(typeof constructor, `missing error class ${errorClass}`).toBe('function');
        if (errorClass !== 'VawError') {
          expect(
            (constructor as { prototype: object }).prototype instanceof core.VawError,
            `${errorClass} must extend VawError`,
          ).toBe(true);
        }
      }

      const human = { id: 'user:release', kind: 'human' as const, displayName: 'Release test' };
      const initialized = service.initWorkspace({ name: 'gate-e-release', author: human });
      const head = service.applyExplicitRevision({
        workspaceId: initialized.workspace.id,
        branch: 'main',
        expectedHead: initialized.rootCommit.id,
        idempotencyKey: 'gate-e-seed',
        author: human,
        revisions: [
          {
            identity: { logicalId: 'C-release', scopeKey: 'global' },
            kind: 'constraint',
            status: 'accepted',
            statement: 'Release readiness requires SQLite audit integrity',
            sourceTrust: 'user_direct',
            instructionAuthority: 'governed_rule',
            critical: true,
            sourceRefs: [{ id: 'gate-e:source' }],
          },
        ],
      }).commit;

      const search = service.searchAt({
        workspaceId: initialized.workspace.id,
        ref: 'main',
        query: 'SQLite',
        limit: 10,
      });
      expect(search.hits.some((hit) => hit.logicalId === 'C-release')).toBe(true);

      const compiled = service.compileContext({
        workspaceId: initialized.workspace.id,
        ref: 'main',
        task: 'Verify the release closure',
        hostPrefix: { systemInstructions: 'Gate E release readiness' },
        budget: { maxInputTokens: 2000 },
        idempotencyKey: 'gate-e-compile',
        author: human,
      });
      expect(compiled.context.workspacePrefix.some((entry) => entry.logicalId === 'C-release')).toBe(
        true,
      );
      expect(compiled.receipt.inputHash).toMatch(/^[a-f0-9]{64}$/);

      const receipt = service.getInputReceipt({
        workspaceId: initialized.workspace.id,
        receiptId: compiled.receipt.id,
      });
      const exactInput = receipt.exactInput;
      expect(exactInput).not.toBeNull();
      if (!exactInput) throw new Error('expected persisted exact input');
      expect(
        core.hashCanonicalObject('compiled_context_input', core.CURRENT_SCHEMA_VERSION, exactInput)
          .hash,
      ).toBe(receipt.receipt.inputHash);

      const recovery = service.recoverWorkspace({ workspaceId: initialized.workspace.id });
      expect(recovery.ok).toBe(true);
      expect(recovery.storageIntegrity.ok).toBe(true);
      expect(recovery.interruptedExecutionIds).toEqual([]);
      expect(head.id).toMatch(/^[a-f0-9]{64}$/);
    } finally {
      store.close();
    }
  }, 120_000);

  it('keeps @vaw/core dist free of node: and sqlite imports', () => {
    const distDir = path.join(CORE_DIR, 'dist');
    expect(fs.existsSync(distDir)).toBe(true);
    const jsFiles = walkFiles(distDir).filter((filePath) => filePath.endsWith('.js'));
    expect(jsFiles.length).toBeGreaterThan(0);

    for (const filePath of jsFiles) {
      const source = fs.readFileSync(filePath, 'utf8');
      const specifiers = [
        ...source.matchAll(/(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/g),
      ].map((match) => match[1]!);
      for (const specifier of specifiers) {
        expect(specifier.startsWith('node:'), `${filePath} imports ${specifier}`).toBe(false);
        expect(/sqlite/i.test(specifier), `${filePath} imports ${specifier}`).toBe(false);
      }
    }
  });
});
