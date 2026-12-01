import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  VersionedWorkspaceService,
  hashCanonicalObject,
  type ContextCompressor,
  type ContextSelectionPolicy,
  type KnowledgeExtractor,
  type KnowledgeRevisionInput,
  type ProviderAdapter,
  type SemanticMatcher,
  type WorkspaceEvent,
} from '@vaw/core';
import { SqliteWorkspaceStore } from '@vaw/sqlite';

const HUMAN = { id: 'user:example', kind: 'human' as const, displayName: 'Example User' };

export interface MinimalAgentSummary {
  readonly workspaceId: string;
  readonly finalCommitId: string;
  readonly branches: number;
  readonly commits: number;
  readonly knowledgeRecords: number;
  readonly auditEvents: number;
  readonly observedEvents: number;
  readonly mergeProposals: number;
  readonly searchHits: number;
  readonly blameSteps: number;
  readonly receiptId: string;
  readonly receiptVerified: boolean;
  readonly recovered: boolean;
  readonly eventTypes: string[];
}

function buildOfflinePorts(): {
  extractor: KnowledgeExtractor;
  provider: ProviderAdapter;
  matcher: SemanticMatcher;
  policy: ContextSelectionPolicy;
  compressor: ContextCompressor;
} {
  const extractor: KnowledgeExtractor = {
    extract: ({ messages }) => {
      const lastText =
        messages
          .map((message) => message.content.text)
          .find((text) => text.includes('Remember:')) ?? '';
      if (!lastText) return [];
      return [
        {
          identity: { logicalId: 'X1', scopeKey: 'global' },
          kind: 'fact',
          status: 'accepted',
          statement: lastText.replace('Remember:', '').trim(),
          sourceTrust: 'user_direct',
          instructionAuthority: 'advisory',
          sourceRefs: [{ id: 'conversation:last-message' }],
        },
      ];
    },
  };
  const provider: ProviderAdapter = {
    name: 'offline-deterministic-stub',
    hostCoverage: 'managed_portion_only',
    countTokens: (text) => text.length,
    formatContext: (compiled) => ({
      instruction: compiled.hostPrefix,
      workspace: compiled.workspacePrefix.map((entry) => `${entry.logicalId}:${entry.statement}`),
      task: compiled.task,
    }),
  };
  const matcher: SemanticMatcher = { proposePossibleConflicts: () => [] };
  const policy: ContextSelectionPolicy = {
    select: ({ candidates, limit }) =>
      [...candidates]
        .sort((a, b) => Number(b.critical) - Number(a.critical) || a.logicalId.localeCompare(b.logicalId))
        .slice(0, limit)
        .map((candidate) => candidate.revisionId),
  };
  const compressor: ContextCompressor = {
    proposeCompression: ({ records }) => {
      const constraintIds = records
        .filter((record) => record.kind === 'constraint')
        .map((record) => record.identity.logicalId);
      return {
        proposedSummary: records
          .filter((record) => record.kind !== 'fact')
          .map((record) => record.statement)
          .join('; '),
        extractedRecordIds: constraintIds,
        preservedConstraintIds: constraintIds,
        referencedRecordStatuses: Object.fromEntries(
          records.map((record) => [record.identity.logicalId, record.status]),
        ),
        omittedTopics: ['benchmark details'],
        modelAndPromptHash: 'offline-deterministic-stub:v1',
      };
    },
  };
  return { extractor, provider, matcher, policy, compressor };
}

function knowledge(
  logicalId: string,
  statement: string,
  overrides: Partial<KnowledgeRevisionInput> = {},
): KnowledgeRevisionInput {
  return {
    identity: { logicalId, scopeKey: 'global' },
    kind: 'decision',
    status: 'accepted',
    statement,
    sourceTrust: 'user_direct',
    instructionAuthority: 'advisory',
    sourceRefs: [{ id: `${logicalId}:source` }],
    ...overrides,
  };
}

/**
 * Fully offline, disk-backed end-to-end script. It never performs network or model I/O.
 */
export async function runMinimalAgentExample(dbPath: string): Promise<MinimalAgentSummary> {
  const directory = path.dirname(dbPath);
  fs.mkdirSync(directory, { recursive: true });
  const store = new SqliteWorkspaceStore({ dbPath });
  const ports = buildOfflinePorts();
  const service = new VersionedWorkspaceService({
    store,
    semanticMatcher: ports.matcher,
    contextSelectionPolicy: ports.policy,
    contextCompressor: ports.compressor,
    knowledgeExtractor: ports.extractor,
    providerAdapter: ports.provider,
  });
  const events: WorkspaceEvent[] = [];
  const unsubscribe = service.subscribe((event) => events.push(event));

  try {
    const { workspace, rootCommit } = service.initWorkspace({
      name: 'minimal-agent-offline-demo',
      author: HUMAN,
    });

    let head = service.applyExplicitRevision({
      workspaceId: workspace.id,
      branch: 'main',
      expectedHead: rootCommit.id,
      idempotencyKey: 'minimal-seed',
      author: HUMAN,
      revisions: [
        knowledge('C1', 'Never delete audit events', {
          kind: 'constraint',
          critical: true,
          instructionAuthority: 'governed_rule',
        }),
        knowledge('F1', 'The offline benchmark is 40ms', { kind: 'fact' }),
        knowledge('D1', 'Use SQLite with WAL for the first release', {
          dependsOn: [{ logicalId: 'F1' }],
        }),
        knowledge('F2', 'The rollout window is Tuesday', { kind: 'fact' }),
        knowledge('D3', 'Schedule rollout from the Tuesday window', {
          dependsOn: [{ logicalId: 'F2' }],
        }),
      ],
    }).commit;

    // Dependency invalidation: deprecating F2 must ripple into D3.
    head = service.applyExplicitRevision({
      workspaceId: workspace.id,
      branch: 'main',
      expectedHead: head.id,
      idempotencyKey: 'minimal-dependency-invalidation',
      author: HUMAN,
      revisions: [
        knowledge('F2', 'The rollout window is no longer confirmed', {
          kind: 'fact',
          status: 'deprecated',
        }),
      ],
    }).commit;

    const opened = service.beginTurn({
      workspaceId: workspace.id,
      branch: 'main',
      expectedHead: head.id,
      userMessage: { role: 'user', text: 'Remember: keep the SQLite WAL mode enabled' },
      idempotencyKey: 'minimal-turn-open',
      author: HUMAN,
    });
    const compiled = service.compileContext({
      workspaceId: workspace.id,
      ref: 'main',
      task: 'Explain the current storage baseline',
      hostPrefix: { systemInstructions: 'Offline deterministic example' },
      budget: { maxInputTokens: 4000 },
      executionId: opened.execution.id,
      idempotencyKey: 'minimal-compile',
      author: HUMAN,
    });
    const formatted = ports.provider.formatContext(compiled.context);
    const closed = service.completeTurn({
      workspaceId: workspace.id,
      executionId: opened.execution.id,
      expectedHead: opened.commit.id,
      assistantMessage: {
        role: 'assistant',
        text: 'Use SQLite WAL; the deterministic provider stub produced this offline answer.',
        metadata: { provider: ports.provider.name, formatted: Boolean(formatted) },
      },
      idempotencyKey: 'minimal-turn-close',
      author: HUMAN,
    });
    if (closed.outcome !== 'committed') throw new Error('minimal example turn was not committed');
    head = closed.commit;

    // Extractor output is untrusted; Core forces it back to `proposed` before persistence.
    const extracted = service.extractKnowledgeProposals({
      workspaceId: workspace.id,
      commitId: head.id,
      messages: service.checkout({ workspaceId: workspace.id, ref: 'main' }).messages,
      existingRecords: service.listKnowledgeAt({ workspaceId: workspace.id, ref: 'main' }).records,
    });
    const sandbox = service.forkBranch({
      workspaceId: workspace.id,
      fromCommitId: head.id,
      branchName: 'extraction-sandbox',
      author: HUMAN,
    });
    if (extracted.length > 0) {
      service.proposeKnowledgeChange({
        workspaceId: workspace.id,
        branch: sandbox.name,
        expectedHead: sandbox.headCommitId,
        idempotencyKey: 'minimal-extracted-proposal',
        author: HUMAN,
        revisions: extracted,
      });
    }

    head = service.applyExplicitRevision({
      workspaceId: workspace.id,
      branch: 'main',
      expectedHead: head.id,
      idempotencyKey: 'minimal-revision',
      author: HUMAN,
      revisions: [knowledge('D2', 'Keep the evidence chain append-only')],
    }).commit;

    // Fork an exploration branch, run a full turn there, then compress it offline.
    const exploration = service.forkBranch({
      workspaceId: workspace.id,
      fromCommitId: head.id,
      branchName: 'exploration',
      author: HUMAN,
    });
    const explorationOpen = service.beginTurn({
      workspaceId: workspace.id,
      branch: exploration.name,
      expectedHead: exploration.headCommitId,
      userMessage: { role: 'user', text: 'Explore a safer migration order' },
      idempotencyKey: 'minimal-exploration-open',
      author: HUMAN,
    });
    const explorationClose = service.completeTurn({
      workspaceId: workspace.id,
      executionId: explorationOpen.execution.id,
      expectedHead: explorationOpen.commit.id,
      assistantMessage: { role: 'assistant', text: 'Migrate reads first, then writes.' },
      idempotencyKey: 'minimal-exploration-close',
      author: HUMAN,
    });
    if (explorationClose.outcome !== 'committed') throw new Error('exploration turn failed');
    const explorationRevision = service.applyExplicitRevision({
      workspaceId: workspace.id,
      branch: exploration.name,
      expectedHead: explorationClose.commit.id,
      idempotencyKey: 'minimal-exploration-revision',
      author: HUMAN,
      revisions: [knowledge('D-explore', 'Migrate reads before writes')],
    }).commit;

    const compressionProposal = service.proposeCompression({
      workspaceId: workspace.id,
      branch: exploration.name,
      expectedHead: explorationRevision.id,
      idempotencyKey: 'minimal-compression-propose',
      author: HUMAN,
      anchor: {
        baseCommitId: explorationRevision.id,
        sourceStartEventId: explorationOpen.message.id,
        sourceEndEventId: explorationClose.message.id,
        policyRevisionId: 'offline-policy:v1',
      },
    });
    // Appending a tail message after the anchor must not be lost by applyCompression.
    const tail = service.beginTurn({
      workspaceId: workspace.id,
      branch: exploration.name,
      expectedHead: explorationRevision.id,
      userMessage: { role: 'user', text: 'Tail message after the compression proposal' },
      idempotencyKey: 'minimal-compression-tail',
      author: HUMAN,
    });
    const compressed = service.applyCompression({
      workspaceId: workspace.id,
      branch: exploration.name,
      proposalId: compressionProposal.id,
      expectedHead: tail.commit.id,
      idempotencyKey: 'minimal-compression-apply',
      author: HUMAN,
    });
    const explorationMessages = service.checkout({
      workspaceId: workspace.id,
      ref: exploration.name,
    }).messages;
    if (explorationMessages.at(-1)?.content.text !== 'Tail message after the compression proposal') {
      throw new Error('compression lost the post-anchor tail message');
    }

    // Conflict path: main and exploration revise D1 differently from the same base.
    const targetCommit = service.applyExplicitRevision({
      workspaceId: workspace.id,
      branch: 'main',
      expectedHead: head.id,
      idempotencyKey: 'minimal-target-revision',
      author: HUMAN,
      revisions: [knowledge('D1', 'Use SQLite in rollback-journal mode')],
    }).commit;
    const sourceCommit = service.applyExplicitRevision({
      workspaceId: workspace.id,
      branch: exploration.name,
      expectedHead: compressed.commit.id,
      idempotencyKey: 'minimal-source-revision',
      author: HUMAN,
      revisions: [knowledge('D1', 'Use SQLite in WAL mode on the exploration branch')],
    }).commit;

    const prepared = service.prepareMerge({
      workspaceId: workspace.id,
      sourceBranch: exploration.name,
      targetBranch: 'main',
      expectedSourceHead: sourceCommit.id,
      expectedTargetHead: targetCommit.id,
      idempotencyKey: 'minimal-merge-prepare',
      author: HUMAN,
    });
    const conflict = prepared.conflicts.find((entry) => entry.type === 'identity_conflict');
    if (!conflict) throw new Error('minimal example expected an identity conflict');
    const resolved = service.resolveMergeConflict({
      workspaceId: workspace.id,
      proposalId: prepared.id,
      conflictId: conflict.id,
      chosen: 'target',
      note: 'Keep the target branch baseline',
      idempotencyKey: 'minimal-merge-resolve',
      author: HUMAN,
    });
    const reviewed = service.reviewMergeProposal({
      workspaceId: workspace.id,
      proposalId: resolved.id,
      expectedProposalDigest: resolved.proposalDigest,
      decision: 'approve',
      reviewer: HUMAN,
      idempotencyKey: 'minimal-merge-review',
    });
    const merged = service.executeMerge({
      workspaceId: workspace.id,
      proposalId: reviewed.proposal.id,
      expectedTargetHead: targetCommit.id,
      expectedProposalDigest: reviewed.proposal.proposalDigest,
      idempotencyKey: 'minimal-merge-execute',
      author: HUMAN,
    });
    head = merged.commit;

    const revertTarget = service.applyExplicitRevision({
      workspaceId: workspace.id,
      branch: 'main',
      expectedHead: head.id,
      idempotencyKey: 'minimal-revert-target',
      author: HUMAN,
      revisions: [knowledge('R1', 'Temporary rollout note')],
    }).commit;
    const afterRevertTarget = service.applyExplicitRevision({
      workspaceId: workspace.id,
      branch: 'main',
      expectedHead: revertTarget.id,
      idempotencyKey: 'minimal-revert-later',
      author: HUMAN,
      revisions: [knowledge('R2', 'Permanent follow-up note')],
    }).commit;
    const reverted = service.revertCommit({
      workspaceId: workspace.id,
      branch: 'main',
      targetCommitId: revertTarget.id,
      expectedHead: afterRevertTarget.id,
      idempotencyKey: 'minimal-revert',
      author: HUMAN,
      reason: 'remove temporary rollout note',
    });
    head = reverted.commit;

    const search = service.searchAt({
      workspaceId: workspace.id,
      ref: targetCommit.id,
      query: 'SQLite',
      limit: 10,
    });
    const diff = service.diff({
      from: { workspaceId: workspace.id, ref: rootCommit.id },
      to: { workspaceId: workspace.id, ref: 'main' },
    });
    const blame = service.blame({
      workspaceId: workspace.id,
      ref: 'main',
      logicalId: 'D2',
    });
    const receipt = service.getInputReceipt({
      workspaceId: workspace.id,
      receiptId: compiled.receipt.id,
    });
    const receiptVerified =
      receipt.exactInput !== null &&
      hashCanonicalObject('compiled_context_input', 2, receipt.exactInput).hash ===
        receipt.receipt.inputHash;
    const branches = service.listBranches({ workspaceId: workspace.id });
    const auditEvents = service.listAuditEvents({ workspaceId: workspace.id });
    const recovery = service.recoverWorkspace({ workspaceId: workspace.id });
    const commits = countCommits(store, workspace.id);

    unsubscribe();
    unsubscribe();

    return {
      workspaceId: workspace.id,
      finalCommitId: head.id,
      branches: branches.length,
      commits,
      knowledgeRecords: service.listKnowledgeAt({ workspaceId: workspace.id, ref: 'main' }).records
        .length,
      auditEvents: auditEvents.length,
      observedEvents: events.length,
      mergeProposals: service.listMergeProposals({ workspaceId: workspace.id }).length,
      searchHits: search.hits.length,
      blameSteps: blame.length,
      receiptId: receipt.receipt.id,
      receiptVerified,
      recovered: recovery.ok,
      eventTypes: [...new Set(events.map((event) => event.type))].sort(),
    };
  } finally {
    unsubscribe();
    store.close();
  }
}

function countCommits(store: SqliteWorkspaceStore, workspaceId: string): number {
  const branches = store.listRefs(workspaceId);
  const seen = new Set<string>();
  const visit = (commitId: string): void => {
    if (seen.has(commitId)) return;
    seen.add(commitId);
    const record = store.getCommitRecord(commitId);
    if (!record) return;
    for (const parent of store.getCommitParents(commitId)) visit(parent);
  };
  for (const branch of branches) visit(branch.headCommitId);
  return seen.size;
}

async function main(): Promise<void> {
  const dbPath =
    process.argv[2] ??
    path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vaw-minimal-agent-')), 'workspace.db');
  const summary = await runMinimalAgentExample(dbPath);
  console.log(JSON.stringify({ dbPath, ...summary }, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
