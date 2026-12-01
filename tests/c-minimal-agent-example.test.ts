import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runMinimalAgentExample } from '../examples/minimal-agent/src/index.js';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('Gate C minimal offline agent example', () => {
  it('runs the complete disk-backed flow with zero network/model dependencies', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vaw-c-example-'));
    dirs.push(dir);
    const dbPath = path.join(dir, 'workspace.db');

    const summary = await runMinimalAgentExample(dbPath);

    expect(fs.existsSync(dbPath)).toBe(true);
    expect(summary.workspaceId).toBeTruthy();
    expect(summary.finalCommitId).toMatch(/^[a-f0-9]{64}$/);
    expect(summary.branches).toBeGreaterThanOrEqual(3);
    expect(summary.commits).toBeGreaterThanOrEqual(10);
    expect(summary.knowledgeRecords).toBeGreaterThanOrEqual(6);
    expect(summary.auditEvents).toBeGreaterThan(0);
    expect(summary.observedEvents).toBeGreaterThan(0);
    expect(summary.mergeProposals).toBe(1);
    expect(summary.searchHits).toBeGreaterThan(0);
    expect(summary.blameSteps).toBeGreaterThan(0);
    expect(summary.receiptId).toMatch(/^rcpt_/);
    expect(summary.receiptVerified).toBe(true);
    expect(summary.recovered).toBe(true);
    expect(summary.eventTypes).toEqual(
      expect.arrayContaining([
        'branch.head_updated',
        'knowledge.revision_committed',
        'merge.proposal_created',
        'merge.completed',
        'dependency.invalidation_changed',
      ]),
    );
  }, 30_000);
});
