import { describe, it, expect } from 'vitest';
import {
  Bonsai,
  resolveTrace,
  type LLMProvider,
  type ContextPacket,
  type LLMChunk,
} from '../repos/bonsai/packages/core/src/index.js';
import { createInMemoryStorage } from '../repos/bonsai/packages/core/src/__testutil__/in-memory-storage.js';
import { InMemoryWikiStore } from '../repos/bonsai/packages/core/src/__testutil__/in-memory-wiki-store.js';

class DeterministicProvider implements LLMProvider {
  readonly providerId = 'gate-a-mock';
  private replies: Map<string, string>;
  constructor(replies: Record<string, string>) {
    this.replies = new Map(Object.entries(replies));
  }
  buildContextPacket(prompt: string): ContextPacket {
    return {
      projectId: 'p',
      branchId: 'b',
      model: 'mock',
      provider: this.providerId,
      timestamp: new Date().toISOString(),
      messages: [{ role: 'user', content: prompt }],
      includedMessageIds: [],
      includedMergeIds: [],
      includedWikiPageIds: [],
      tokenEstimate: Math.ceil(prompt.length / 4),
      renderedPromptPreview: prompt,
      systemPreamble: '',
      truncated: false,
    };
  }
  async *streamCompletion(packet: ContextPacket): AsyncIterable<LLMChunk> {
    const last = packet.messages[packet.messages.length - 1]?.content ?? '';
    for (const [needle, reply] of this.replies.entries()) {
      if (last.includes(needle)) {
        yield { content: reply, done: true };
        return;
      }
    }
    yield { content: `Summary of: ${last.slice(0, 60)}`, done: true };
  }
}

async function drain(iter: AsyncIterable<LLMChunk>): Promise<string> {
  let out = '';
  for await (const c of iter) out += c.content;
  return out;
}

describe('Gate A Baseline Scenarios on @bonsai/core', () => {
  it('S1: Branch isolation — experimental branch messages do not leak to main or sibling branch', async () => {
    const storage = createInMemoryStorage();
    const wiki = new InMemoryWikiStore();
    const provider = new DeterministicProvider({
      'Initial constraint': 'Noted: offline-first SQLite v0.',
      'Option A': 'Conclusion A: switch to PostgreSQL with pgvector.',
      'Option B': 'Conclusion B: switch to DuckDB embedded.',
    });
    const bonsai = new Bonsai({ storage, provider, wiki });
    const project = await bonsai.createProject({ name: 'vaw-eval' });
    const branches = await storage.branches.findByProjectId(project.id);
    const main = branches[0]!;

    await drain(bonsai.chat(main.id, 'Initial constraint: must run offline.'));
    const mainMsgs = await storage.messages.findByBranchId(main.id);
    const forkPoint = mainMsgs[mainMsgs.length - 1]!.id;

    const branchA = await bonsai.createBranch({ fromBranchId: main.id, forkPoint, name: 'research-a' });
    const branchB = await bonsai.createBranch({ fromBranchId: main.id, forkPoint, name: 'research-b' });

    await drain(bonsai.chat(branchA.id, 'Option A: evaluate PostgreSQL'));
    await drain(bonsai.chat(branchB.id, 'Option B: evaluate DuckDB'));

    const mainCtx = await bonsai.assembleContext(main.id);
    const bCtx = await bonsai.assembleContext(branchB.id);

    expect(mainCtx.renderedPromptPreview).not.toContain('PostgreSQL');
    expect(bCtx.renderedPromptPreview).not.toContain('PostgreSQL');
    expect(bCtx.renderedPromptPreview).toContain('DuckDB');
  });

  it('S2 & S3: Conflicting decisions on A & B merge silently without conflict check or CAS/review protection', async () => {
    const storage = createInMemoryStorage();
    const wiki = new InMemoryWikiStore();
    const provider = new DeterministicProvider({
      'Initial': 'Base: SQLite',
      'Option A': 'Decision: Use PostgreSQL',
      'Option B': 'Decision: Use DuckDB',
    });
    const bonsai = new Bonsai({ storage, provider, wiki });
    const project = await bonsai.createProject({ name: 'vaw-eval' });
    const main = (await storage.branches.findByProjectId(project.id))[0]!;
    await drain(bonsai.chat(main.id, 'Initial decision: SQLite'));
    const forkPoint = (await storage.messages.lastByBranch(main.id))!.id;

    const branchA = await bonsai.createBranch({ fromBranchId: main.id, forkPoint, name: 'research-a' });
    const branchB = await bonsai.createBranch({ fromBranchId: main.id, forkPoint, name: 'research-b' });
    await drain(bonsai.chat(branchA.id, 'Option A'));
    await drain(bonsai.chat(branchB.id, 'Option B'));

    let editedDraft = '';
    const mA = await bonsai.merge({
      sourceBranchId: branchA.id,
      targetBranchId: main.id,
      editSummary: (draft) => {
        editedDraft = `Decision: Adopt PostgreSQL (${draft})`;
        return editedDraft;
      },
    });
    expect(mA.merge.status).toBe('applied');

    // Merge contradictory branch B directly onto advanced main — NO stale-head CAS error, NO conflict error!
    const mB = await bonsai.merge({
      sourceBranchId: branchB.id,
      targetBranchId: main.id,
      editSummary: () => 'Decision: Adopt DuckDB instead of PostgreSQL',
    });
    expect(mB.merge.status).toBe('applied');

    const mainAfter = await bonsai.assembleContext(main.id);
    expect(mainAfter.includedMergeIds.length).toBe(2);
    expect(mainAfter.systemPreamble).toContain('Adopt PostgreSQL');
    expect(mainAfter.systemPreamble).toContain('Adopt DuckDB');
  });

  it('S4 (T11): Budget pressure silently drops ALL wiki/merge blocks when exceeding 20%/30% cap', async () => {
    const storage = createInMemoryStorage();
    const wiki = new InMemoryWikiStore();
    const provider = new DeterministicProvider({});
    const bonsai = new Bonsai({ storage, provider, wiki });
    const project = await bonsai.createProject({ name: 'vaw-budget' });
    const main = (await storage.branches.findByProjectId(project.id))[0]!;
    await drain(bonsai.chat(main.id, 'Hello'));

    // Create a critical constraint wiki page (~300 tokens)
    const longConstraint = 'CRITICAL CONSTRAINT: Never run rm -rf or drop tables. '.repeat(25);
    await storage.wikiPages.upsert({
      projectId: project.id,
      slug: 'critical-constraints',
      title: 'Critical Constraints',
      content: longConstraint,
      sourceBranchId: main.id,
      sourceMergeId: null,
    });

    // With tokenBudget=1000, 20% cap = 200 tokens -> entire wiki block silently dropped!
    const packet = await bonsai.assembleContext(main.id, { tokenBudget: 1000 });
    expect(packet.includedWikiPageIds).toEqual([]);
    expect(packet.systemPreamble).not.toContain('CRITICAL CONSTRAINT');
  });

  it('S5: Distill + AuditTrace links wiki back to branch transcript', async () => {
    const storage = createInMemoryStorage();
    const wiki = new InMemoryWikiStore();
    const provider = new DeterministicProvider({
      'Distill': 'Decision record: use WAL mode.',
    });
    const bonsai = new Bonsai({ storage, provider, wiki });
    const project = await bonsai.createProject({ name: 'vaw-trace' });
    const main = (await storage.branches.findByProjectId(project.id))[0]!;
    await drain(bonsai.chat(main.id, 'We must use SQLite WAL mode.'));

    const distillation = await bonsai.distill({ branchId: main.id });
    const msgs = await storage.messages.findByBranchId(main.id);
    const trace = resolveTrace({ distillation, sourceBranch: main, sourceMessages: msgs });
    expect(trace.wikiSlug).toBe(distillation.wikiPageSlug);
    expect(trace.transcript.length).toBeGreaterThanOrEqual(2);
  });
});
