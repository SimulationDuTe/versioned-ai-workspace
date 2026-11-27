import {
  isTerminalStatus,
  type KnowledgeRecord,
  type KnowledgeStatus,
} from './knowledge.js';

export interface EffectiveStatus {
  readonly status: KnowledgeStatus;
  readonly reason?: string;
}

export interface DependencyImpactEntry {
  readonly logicalId: string;
  readonly depth: number;
  readonly status: KnowledgeStatus;
  readonly reason?: string;
}

const TERMINAL_OR_BLOCKED: readonly KnowledgeStatus[] = [
  'deprecated',
  'superseded',
  'needs_review',
];

/**
 * Collects every transitive upstream logicalId (excluding the record itself unless a cycle
 * re-enters it). Cycle-safe, deterministic.
 */
export function collectTransitiveUpstream(
  records: ReadonlyMap<string, KnowledgeRecord>,
  logicalId: string,
): Set<string> {
  const visited = new Set<string>();
  const upstream = new Set<string>();
  const stack: string[] = [logicalId];

  while (stack.length > 0) {
    const current = stack.pop()!;
    const record = records.get(current);
    if (!record) continue;
    for (const dep of record.dependsOn) {
      if (!visited.has(dep.logicalId)) {
        visited.add(dep.logicalId);
        upstream.add(dep.logicalId);
        stack.push(dep.logicalId);
      }
    }
  }
  return upstream;
}

/**
 * Computes effective knowledge status with full transitive dependency propagation (T06/T15).
 *
 * Rules:
 * - A record whose transitive upstream is deprecated / superseded / needs_review, whose
 *   upstream fact is `fact_invalidated`, whose pinnedRevisionId no longer matches, or whose
 *   re-verification premise pins drift, cannot remain unconditionally accepted.
 * - Only `accepted` / `disputed` records are escalated to `needs_review`; already proposed
 *   candidates stay proposed (they are not authoritative yet).
 * - Cycles are detected and safely terminate with `needs_review`.
 */
export function computeEffectiveStatuses(
  records: ReadonlyMap<string, KnowledgeRecord>,
  options: { readonly nextRevisionOf?: (logicalId: string) => string | undefined } = {},
): Map<string, EffectiveStatus> {
  const result = new Map<string, EffectiveStatus>();
  const stack = new Set<string>();
  const cycleNodes = new Set<string>();

  const currentRevisionOf = (logicalId: string): string | undefined =>
    options.nextRevisionOf
      ? options.nextRevisionOf(logicalId)
      : records.get(logicalId)?.revisionId;

  const evaluate = (logicalId: string): EffectiveStatus => {
    const memoized = result.get(logicalId);
    if (memoized) return memoized;

    if (stack.has(logicalId)) {
      cycleNodes.add(logicalId);
      return { status: 'needs_review', reason: `dependency cycle detected at ${logicalId}` };
    }

    const record = records.get(logicalId);
    if (!record) {
      return { status: 'deprecated', reason: `missing knowledge record ${logicalId}` };
    }

    stack.add(logicalId);
    let invalidReason: string | undefined;

    for (const dep of record.dependsOn) {
      const upstream = records.get(dep.logicalId);
      if (!upstream) {
        invalidReason = `upstream ${dep.logicalId} is missing`;
        break;
      }
      const upstreamStatus = evaluate(dep.logicalId);
      if (upstream.sourceFreshness === 'fact_invalidated') {
        invalidReason = `upstream fact ${dep.logicalId} is fact_invalidated`;
        break;
      }
      if (TERMINAL_OR_BLOCKED.includes(upstreamStatus.status)) {
        invalidReason = `upstream ${dep.logicalId} is ${upstreamStatus.status}`;
        break;
      }
      if (dep.pinnedRevisionId && dep.pinnedRevisionId !== upstream.revisionId) {
        invalidReason = `upstream ${dep.logicalId} moved from pinned ${dep.pinnedRevisionId} to ${upstream.revisionId}`;
        break;
      }
    }

    if (!invalidReason && record.lastReverification) {
      const pins = record.lastReverification.premiseRevisionPins;
      const upstreamIds = collectTransitiveUpstream(records, logicalId);
      for (const upstreamId of upstreamIds) {
        const pinned = pins[upstreamId];
        const current = currentRevisionOf(upstreamId);
        if (!pinned) {
          invalidReason = `re-verified premise ${upstreamId} has no revision pin`;
          break;
        }
        if (pinned !== current) {
          invalidReason = `re-verified premise ${upstreamId} drifted from ${pinned} to ${current ?? '<missing>'}`;
          break;
        }
      }
    }

    stack.delete(logicalId);

    let status: KnowledgeStatus = record.status;
    let reason = invalidReason;
    if (
      invalidReason &&
      !isTerminalStatus(record.status) &&
      (record.status === 'accepted' || record.status === 'disputed')
    ) {
      status = 'needs_review';
    }

    if (status === 'needs_review' && !reason) {
      reason = 'record requires explicit re-verification';
    }

    const effective: EffectiveStatus = reason ? { status, reason } : { status };
    result.set(logicalId, effective);
    return effective;
  };

  for (const logicalId of Array.from(records.keys()).sort()) {
    evaluate(logicalId);
  }

  // Force any record participating in a dependency cycle into needs_review.
  for (const cycleId of cycleNodes) {
    const record = records.get(cycleId);
    if (record && !isTerminalStatus(record.status)) {
      result.set(cycleId, { status: 'needs_review', reason: 'dependency cycle detected' });
    }
  }

  return result;
}

/**
 * Reverse dependency impact (Query API getDependencyImpact): returns affected downstream
 * records with the shortest link distance from the changed record, sorted by depth.
 */
export function computeDependencyImpact(
  records: ReadonlyMap<string, KnowledgeRecord>,
  logicalId: string,
): DependencyImpactEntry[] {
  const reverse = new Map<string, string[]>();
  for (const [id, record] of records) {
    for (const dep of record.dependsOn) {
      const bucket = reverse.get(dep.logicalId);
      if (bucket) bucket.push(id);
      else reverse.set(dep.logicalId, [id]);
    }
  }
  for (const bucket of reverse.values()) bucket.sort();

  const depths = new Map<string, number>();
  const queue: Array<{ id: string; depth: number }> = [];
  for (const direct of reverse.get(logicalId) ?? []) {
    if (!depths.has(direct)) {
      depths.set(direct, 1);
      queue.push({ id: direct, depth: 1 });
    }
  }

  let cursor = 0;
  while (cursor < queue.length) {
    const { id, depth } = queue[cursor]!;
    cursor += 1;
    for (const downstream of reverse.get(id) ?? []) {
      if (downstream === logicalId) continue;
      const existing = depths.get(downstream);
      const nextDepth = depth + 1;
      if (existing === undefined || existing > nextDepth) {
        depths.set(downstream, nextDepth);
        queue.push({ id: downstream, depth: nextDepth });
      }
    }
  }

  const effectiveStatuses = computeEffectiveStatuses(records);
  const entries: DependencyImpactEntry[] = [];
  for (const [id, depth] of depths) {
    const effective = effectiveStatuses.get(id);
    const record = records.get(id);
    if (!effective || !record) continue;
    entries.push({
      logicalId: id,
      depth,
      status: effective.status,
      ...(effective.reason ? { reason: effective.reason } : {}),
    });
  }
  entries.sort((a, b) => (a.depth !== b.depth ? a.depth - b.depth : a.logicalId.localeCompare(b.logicalId)));
  return entries;
}
