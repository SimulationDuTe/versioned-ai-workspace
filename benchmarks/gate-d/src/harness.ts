import fs from 'node:fs';
import os from 'node:os';
import {
  SCENARIOS,
  type ScenarioObservation,
  type Variant,
} from './scenarios.ts';

export interface LatencySummary {
  readonly p50: number;
  readonly p95: number;
  readonly max: number;
  readonly samples: number;
}

export interface VariantMetrics {
  readonly adapterNonBlankLines: number;
  readonly compileLatencyMs: LatencySummary;
  readonly incorrectAcceptedClaimCount: number;
  readonly acceptedClaimCount: number;
  readonly incorrect_accepted_claim_rate: number;
  readonly constraintChecks: number;
  readonly constraintsRetained: number;
  readonly constraint_retention_rate: number;
  readonly evidenceLinkedClaims: number;
  readonly evidence_link_completeness: number;
  readonly recoveryAttempts: number;
  readonly recoverySucceeded: number;
  readonly recovery_success_rate: number;
  readonly reviewActions: number;
  readonly cacheablePrefixHitRate: number;
  readonly cacheablePrefixTokenRatio: number;
}

export interface ScenarioSummary {
  readonly claimsAccepted: number;
  readonly claimsIncorrect: number;
  readonly constraintsRetained: number;
  readonly constraintsTotal: number;
  readonly evidenceLinked: number;
  readonly recoveryAttempted: number;
  readonly recoverySucceeded: number;
  readonly reviewActions: number;
  readonly compileLatencyMs: LatencySummary;
  readonly cacheablePrefixHitRate: number;
  readonly cacheablePrefixTokenRatio: number;
  readonly details: Readonly<Record<string, unknown>>;
}

export interface ScenarioReport {
  readonly id: string;
  readonly name: string;
  readonly risks: readonly string[];
  readonly variants: Readonly<Record<Variant, ScenarioSummary>>;
}

export interface GateDBenchmarkReport {
  readonly schemaVersion: 1;
  readonly gate: 'Gate D';
  readonly generatedAt: string;
  readonly environment: {
    readonly node: string;
    readonly platform: string;
    readonly release: string;
    readonly sqlite: 'node:sqlite';
    readonly persistence: 'real disk SQLite WAL';
  };
  readonly baselineCommit: string;
  readonly methodology: {
    readonly mode: 'offline_deterministic';
    readonly networkCalls: 0;
    readonly externalLlmCalls: 0;
    readonly variants: Readonly<Record<Variant, string>>;
    readonly cacheMetric: 'offline_deterministic_prefix_proxy';
    readonly cacheMetricDefinition: string;
    readonly latencyDefinition: string;
    readonly adapterLineDefinition: string;
  };
  readonly adapterNonBlankLines: number;
  readonly variants: Readonly<Record<Variant, VariantMetrics>>;
  readonly scenarios: readonly ScenarioReport[];
}

function round(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function percentile(sorted: readonly number[], quantile: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(quantile * sorted.length) - 1),
  );
  return sorted[index]!;
}

function latencySummary(samples: readonly number[]): LatencySummary {
  const sorted = [...samples].sort((left, right) => left - right);
  return {
    p50: round(percentile(sorted, 0.5)),
    p95: round(percentile(sorted, 0.95)),
    max: round(sorted.at(-1) ?? 0),
    samples: sorted.length,
  };
}

function cacheMetrics(observations: readonly ScenarioObservation[]): {
  hitRate: number;
  tokenRatio: number;
} {
  let comparisons = 0;
  let hits = 0;
  let prefixTokens = 0;
  let totalTokens = 0;
  for (const observation of observations) {
    for (let index = 0; index < observation.cacheSamples.length; index += 1) {
      const sample = observation.cacheSamples[index]!;
      prefixTokens += sample.prefixTokens;
      totalTokens += sample.totalTokens;
      if (index === 0) continue;
      const previous = observation.cacheSamples[index - 1]!;
      comparisons += 1;
      if (
        previous.hostPrefixHash === sample.hostPrefixHash &&
        previous.workspacePrefixHash === sample.workspacePrefixHash
      ) {
        hits += 1;
      }
    }
  }
  return {
    hitRate: comparisons === 0 ? 0 : round(hits / comparisons),
    tokenRatio: totalTokens === 0 ? 0 : round(prefixTokens / totalTokens),
  };
}

function metricsFor(
  variant: Variant,
  observations: readonly ScenarioObservation[],
  adapterNonBlankLines: number,
): VariantMetrics {
  const accepted = observations.flatMap((entry) =>
    entry.claims.filter((claim) => claim.accepted),
  );
  const incorrect = accepted.filter((claim) => !claim.correct);
  const constraints = observations.flatMap((entry) => entry.constraints);
  const retained = constraints.filter((constraint) => constraint.retained);
  const evidenceLinked = accepted.filter((claim) => claim.evidenceIds.length > 0);
  const recoveryAttempts = observations.reduce(
    (sum, entry) => sum + entry.recovery.attempted,
    0,
  );
  const recoverySucceeded = observations.reduce(
    (sum, entry) => sum + entry.recovery.succeeded,
    0,
  );
  const latencies = observations.flatMap((entry) => entry.latencySamplesMs);
  const cache = cacheMetrics(observations);
  return {
    adapterNonBlankLines,
    compileLatencyMs: latencySummary(latencies),
    incorrectAcceptedClaimCount: incorrect.length,
    acceptedClaimCount: accepted.length,
    incorrect_accepted_claim_rate:
      accepted.length === 0 ? 0 : round(incorrect.length / accepted.length),
    constraintChecks: constraints.length,
    constraintsRetained: retained.length,
    constraint_retention_rate:
      constraints.length === 0 ? 0 : round(retained.length / constraints.length),
    evidenceLinkedClaims: evidenceLinked.length,
    evidence_link_completeness:
      accepted.length === 0 ? 0 : round(evidenceLinked.length / accepted.length),
    recoveryAttempts,
    recoverySucceeded,
    recovery_success_rate:
      recoveryAttempts === 0 ? 0 : round(recoverySucceeded / recoveryAttempts),
    reviewActions: observations.reduce((sum, entry) => sum + entry.reviewActions, 0),
    cacheablePrefixHitRate: cache.hitRate,
    cacheablePrefixTokenRatio: cache.tokenRatio,
  };
}

function summarize(observation: ScenarioObservation): ScenarioSummary {
  const accepted = observation.claims.filter((claim) => claim.accepted);
  const cache = cacheMetrics([observation]);
  return {
    claimsAccepted: accepted.length,
    claimsIncorrect: accepted.filter((claim) => !claim.correct).length,
    constraintsRetained: observation.constraints.filter((constraint) => constraint.retained)
      .length,
    constraintsTotal: observation.constraints.length,
    evidenceLinked: accepted.filter((claim) => claim.evidenceIds.length > 0).length,
    recoveryAttempted: observation.recovery.attempted,
    recoverySucceeded: observation.recovery.succeeded,
    reviewActions: observation.reviewActions,
    compileLatencyMs: latencySummary(observation.latencySamplesMs),
    cacheablePrefixHitRate: cache.hitRate,
    cacheablePrefixTokenRatio: cache.tokenRatio,
    details: observation.details,
  };
}

export function countVawAdapterNonBlankLines(): number {
  const source = fs.readFileSync(new URL('./vaw-adapter.ts', import.meta.url), 'utf8');
  return source
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.length > 0 &&
        !line.startsWith('//') &&
        !line.startsWith('/*') &&
        !line.startsWith('*'),
    ).length;
}

export function runGateDBenchmark(input?: {
  readonly baselineCommit?: string;
  readonly generatedAt?: string;
}): GateDBenchmarkReport {
  const observations: Record<Variant, ScenarioObservation[]> = {
    A: [],
    B: [],
    C: [],
  };
  const scenarios: ScenarioReport[] = [];
  for (const scenario of SCENARIOS) {
    const variants = {} as Record<Variant, ScenarioSummary>;
    for (const variant of ['A', 'B', 'C'] as const) {
      const observation = scenario.run(variant);
      observations[variant].push(observation);
      variants[variant] = summarize(observation);
    }
    scenarios.push({
      id: scenario.id,
      name: scenario.name,
      risks: scenario.risks,
      variants,
    });
  }

  const adapterNonBlankLines = countVawAdapterNonBlankLines();
  return {
    schemaVersion: 1,
    gate: 'Gate D',
    generatedAt: input?.generatedAt ?? new Date().toISOString(),
    environment: {
      node: process.version,
      platform: process.platform,
      release: os.release(),
      sqlite: 'node:sqlite',
      persistence: 'real disk SQLite WAL',
    },
    baselineCommit: input?.baselineCommit ?? 'working-tree',
    methodology: {
      mode: 'offline_deterministic',
      networkCalls: 0,
      externalLlmCalls: 0,
      variants: {
        A: 'Linear long conversation with a fixed tail window and no structured state',
        B: 'Branches plus free-form summary concatenation without conflict, dependency or fidelity checks',
        C: 'Embedded @vaw/core + @vaw/sqlite on real disk SQLite through a thin host adapter',
      },
      cacheMetric: 'offline_deterministic_prefix_proxy',
      cacheMetricDefinition:
        'Cross-round stability of hostPrefixHash + workspacePrefixHash, with cacheable prefix tokens divided by total context tokens. This is not a vendor Prompt Cache bill.',
      latencyDefinition:
        'Wall-clock milliseconds around each variant context assembly; C includes the durable receipt/audit write.',
      adapterLineDefinition:
        'Non-blank, non-comment lines in benchmarks/gate-d/src/vaw-adapter.ts, counted at runtime.',
    },
    adapterNonBlankLines,
    variants: {
      A: metricsFor('A', observations.A, 0),
      B: metricsFor('B', observations.B, 0),
      C: metricsFor('C', observations.C, adapterNonBlankLines),
    },
    scenarios,
  };
}

export function formatSummaryTable(report: GateDBenchmarkReport): string {
  const rows: Array<[string, string, string, string, string]> = [
    [
      'adapterNonBlankLines',
      String(report.variants.A.adapterNonBlankLines),
      String(report.variants.B.adapterNonBlankLines),
      String(report.variants.C.adapterNonBlankLines),
      'C only',
    ],
    [
      'compileLatencyMs p50/p95/max',
      `${report.variants.A.compileLatencyMs.p50}/${report.variants.A.compileLatencyMs.p95}/${report.variants.A.compileLatencyMs.max}`,
      `${report.variants.B.compileLatencyMs.p50}/${report.variants.B.compileLatencyMs.p95}/${report.variants.B.compileLatencyMs.max}`,
      `${report.variants.C.compileLatencyMs.p50}/${report.variants.C.compileLatencyMs.p95}/${report.variants.C.compileLatencyMs.max}`,
      'ms',
    ],
    [
      'incorrect_accepted_claim_rate',
      String(report.variants.A.incorrect_accepted_claim_rate),
      String(report.variants.B.incorrect_accepted_claim_rate),
      String(report.variants.C.incorrect_accepted_claim_rate),
      'lower is better',
    ],
    [
      'constraint_retention_rate',
      String(report.variants.A.constraint_retention_rate),
      String(report.variants.B.constraint_retention_rate),
      String(report.variants.C.constraint_retention_rate),
      'higher is better',
    ],
    [
      'evidence_link_completeness',
      String(report.variants.A.evidence_link_completeness),
      String(report.variants.B.evidence_link_completeness),
      String(report.variants.C.evidence_link_completeness),
      'higher is better',
    ],
    [
      'recovery_success_rate',
      String(report.variants.A.recovery_success_rate),
      String(report.variants.B.recovery_success_rate),
      String(report.variants.C.recovery_success_rate),
      'higher is better',
    ],
    [
      'reviewActions',
      String(report.variants.A.reviewActions),
      String(report.variants.B.reviewActions),
      String(report.variants.C.reviewActions),
      'count',
    ],
    [
      'cacheablePrefixHitRate (proxy)',
      String(report.variants.A.cacheablePrefixHitRate),
      String(report.variants.B.cacheablePrefixHitRate),
      String(report.variants.C.cacheablePrefixHitRate),
      'offline proxy',
    ],
    [
      'cacheablePrefixTokenRatio (proxy)',
      String(report.variants.A.cacheablePrefixTokenRatio),
      String(report.variants.B.cacheablePrefixTokenRatio),
      String(report.variants.C.cacheablePrefixTokenRatio),
      'offline proxy',
    ],
  ];
  const widths = [36, 18, 18, 18, 18];
  const header = ['metric', 'A linear', 'B summary', 'C embedded VAW', 'note'];
  const render = (cells: readonly string[]): string =>
    cells.map((cell, index) => cell.padEnd(widths[index]!)).join(' ');
  return [
    'Gate D A/B/C deterministic offline benchmark',
    `baseline=${report.baselineCommit}`,
    render(header),
    widths.map((width) => '-'.repeat(width)).join(' '),
    ...rows.map((row) => render(row)),
  ].join('\n');
}
