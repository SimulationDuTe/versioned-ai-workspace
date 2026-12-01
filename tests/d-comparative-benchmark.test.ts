import { describe, expect, it } from 'vitest';
import { runGateDBenchmark } from '../benchmarks/gate-d/src/harness.ts';

describe('Gate D comparative A/B/C benchmark', () => {
  it('runs all six scenarios on real disk SQLite and exposes baseline failure modes', () => {
    const report = runGateDBenchmark({
      baselineCommit: 'test-baseline',
      generatedAt: '2026-12-01T00:00:00.000Z',
    });

    expect(report.scenarios).toHaveLength(6);
    expect(report.scenarios.map((scenario) => scenario.id)).toEqual([
      'S1',
      'S2',
      'S3',
      'S4',
      'S5',
      'S6',
    ]);
    expect(report.methodology.mode).toBe('offline_deterministic');
    expect(report.methodology.cacheMetric).toBe('offline_deterministic_prefix_proxy');
    expect(report.methodology.networkCalls).toBe(0);
    expect(report.methodology.externalLlmCalls).toBe(0);
    expect(report.adapterNonBlankLines).toBeGreaterThan(0);

    const a = report.variants.A;
    const b = report.variants.B;
    const c = report.variants.C;

    expect(c.constraint_retention_rate).toBe(1);
    expect(c.incorrect_accepted_claim_rate).toBe(0);
    expect(c.evidence_link_completeness).toBe(1);
    expect(c.recovery_success_rate).toBe(1);
    expect(c.acceptedClaimCount).toBeGreaterThan(0);
    expect(c.constraintChecks).toBeGreaterThan(0);
    expect(c.recoveryAttempts).toBe(1);

    for (const baseline of [a, b]) {
      expect(baseline.constraint_retention_rate).toBeLessThan(c.constraint_retention_rate);
      expect(baseline.incorrect_accepted_claim_rate).toBeGreaterThan(
        c.incorrect_accepted_claim_rate,
      );
      expect(baseline.evidence_link_completeness).toBeLessThan(c.evidence_link_completeness);
      expect(baseline.recovery_success_rate).toBeLessThan(c.recovery_success_rate);
    }

    expect(a.adapterNonBlankLines).toBe(0);
    expect(b.adapterNonBlankLines).toBe(0);
    expect(c.adapterNonBlankLines).toBe(report.adapterNonBlankLines);
    expect(c.compileLatencyMs.samples).toBeGreaterThan(0);
    expect(c.cacheablePrefixHitRate).toBeGreaterThanOrEqual(0);
    expect(c.cacheablePrefixHitRate).toBeLessThanOrEqual(1);
    expect(c.cacheablePrefixTokenRatio).toBeGreaterThan(0);
    expect(c.cacheablePrefixTokenRatio).toBeLessThanOrEqual(1);

    const s2 = report.scenarios.find((scenario) => scenario.id === 'S2');
    const s2Details = s2?.variants.C.details as
      | { readonly conflictTypes?: readonly string[] }
      | undefined;
    expect(s2Details?.conflictTypes).toContain('slot_conflict');

    const s6 = report.scenarios.find((scenario) => scenario.id === 'S6');
    const s6Details = s6?.variants.C.details as
      | {
          readonly recoveryOk?: boolean;
          readonly interruptedExecutionIds?: readonly string[];
          readonly ghostMessage?: boolean;
        }
      | undefined;
    expect(s6Details?.recoveryOk).toBe(true);
    expect(s6Details?.interruptedExecutionIds?.length).toBeGreaterThan(0);
    expect(s6Details?.ghostMessage).toBe(false);
  }, 120_000);
});
