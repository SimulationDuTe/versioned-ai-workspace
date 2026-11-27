export interface DagReader {
  getCommitParents(commitId: string): string[];
  getCommitCreatedAt?(commitId: string): string | undefined;
}

function collectAncestorDepths(startId: string, reader: DagReader): Map<string, number> {
  const depths = new Map<string, number>();
  const queue: Array<{ id: string; depth: number }> = [{ id: startId, depth: 0 }];
  let cursor = 0;
  while (cursor < queue.length) {
    const { id, depth } = queue[cursor]!;
    cursor += 1;
    const existing = depths.get(id);
    if (existing !== undefined && existing <= depth) continue;
    depths.set(id, depth);
    for (const parent of reader.getCommitParents(id)) {
      queue.push({ id: parent, depth: depth + 1 });
    }
  }
  return depths;
}

/**
 * Deterministic Lowest Common Ancestor (merge-base) over the dual-parent commit DAG (T19).
 *
 * Returns the maximal common ancestor: a common ancestor that is not itself an ancestor of
 * another common ancestor. Criss-cross ties are resolved deterministically by depth, then
 * createdAt, then commit id.
 */
export function computeLowestCommonAncestor(
  headA: string,
  headB: string,
  reader: DagReader,
): string | null {
  if (headA === headB) return headA;

  const depthsA = collectAncestorDepths(headA, reader);
  const depthsB = collectAncestorDepths(headB, reader);

  const common: string[] = [];
  for (const id of depthsA.keys()) {
    if (depthsB.has(id)) common.push(id);
  }
  if (common.length === 0) return null;

  const ancestorCache = new Map<string, Set<string>>();
  const ancestorsOf = (id: string): Set<string> => {
    const cached = ancestorCache.get(id);
    if (cached) return cached;
    const set = new Set<string>();
    const stack: string[] = [id];
    while (stack.length > 0) {
      const current = stack.pop()!;
      for (const parent of reader.getCommitParents(current)) {
        if (!set.has(parent)) {
          set.add(parent);
          stack.push(parent);
        }
      }
    }
    ancestorCache.set(id, set);
    return set;
  };

  // Keep only maximal common ancestors (not an ancestor of another common ancestor).
  const maximal = common.filter((candidate) => {
    return !common.some((other) => {
      if (other === candidate) return false;
      const ancestorsOfOther = ancestorsOf(other);
      return ancestorsOfOther.has(candidate);
    });
  });

  const chosen = maximal.length > 0 ? maximal : common;
  chosen.sort((left, right) => {
    const leftDepth = (depthsA.get(left) ?? 0) + (depthsB.get(left) ?? 0);
    const rightDepth = (depthsA.get(right) ?? 0) + (depthsB.get(right) ?? 0);
    if (leftDepth !== rightDepth) return leftDepth - rightDepth;
    const leftCreated = reader.getCommitCreatedAt?.(left) ?? '';
    const rightCreated = reader.getCommitCreatedAt?.(right) ?? '';
    if (leftCreated !== rightCreated) return leftCreated < rightCreated ? 1 : -1;
    return left.localeCompare(right);
  });

  return chosen[0] ?? null;
}

/** True when `candidateAncestor` is an ancestor (or equal) of `descendant`. */
export function isAncestorOrSelf(
  candidateAncestor: string,
  descendant: string,
  reader: DagReader,
): boolean {
  if (candidateAncestor === descendant) return true;
  const stack: string[] = [descendant];
  const seen = new Set<string>();
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (seen.has(current)) continue;
    seen.add(current);
    for (const parent of reader.getCommitParents(current)) {
      if (parent === candidateAncestor) return true;
      stack.push(parent);
    }
  }
  return false;
}
