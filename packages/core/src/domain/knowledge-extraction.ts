import { InvalidStateError } from './errors.js';
import { assertKnowledgeIdentity, type KnowledgeRevisionInput } from './knowledge.js';
import type { KnowledgeExtractor, KnowledgeExtractorInput } from '../ports/strategies.js';

/**
 * Core-owned validation bridge for any host-supplied KnowledgeExtractor.
 *
 * Extractor output is untrusted by definition. Every candidate is schema-checked,
 * forced to `proposed`, and limited to advisory authority. A self-reported
 * `user_direct` source is downgraded to `model_generated`, and extractor-supplied
 * `authorization` is stripped; only an explicit later command / human review can
 * promote provenance or authority.
 */
export function extractKnowledgeProposals(
  extractor: KnowledgeExtractor | undefined,
  input: KnowledgeExtractorInput,
): KnowledgeRevisionInput[] {
  if (!extractor) return [];
  return extractor.extract(input).map((candidate) => {
    assertKnowledgeIdentity(candidate.identity);
    if (typeof candidate.statement !== 'string' || candidate.statement.trim().length === 0) {
      throw new InvalidStateError(
        `KnowledgeExtractor candidate ${candidate.identity.logicalId} has an empty statement`,
      );
    }
    if (
      candidate.kind !== 'fact' &&
      candidate.kind !== 'decision' &&
      candidate.kind !== 'constraint'
    ) {
      throw new InvalidStateError(
        `KnowledgeExtractor candidate ${candidate.identity.logicalId} has an invalid kind`,
      );
    }
    if (
      candidate.sourceTrust !== 'user_direct' &&
      candidate.sourceTrust !== 'verified_local_file' &&
      candidate.sourceTrust !== 'external_untrusted' &&
      candidate.sourceTrust !== 'model_generated'
    ) {
      throw new InvalidStateError(
        `KnowledgeExtractor candidate ${candidate.identity.logicalId} has an invalid sourceTrust`,
      );
    }
    if (
      candidate.instructionAuthority !== 'informational_only' &&
      candidate.instructionAuthority !== 'advisory' &&
      candidate.instructionAuthority !== 'governed_rule'
    ) {
      throw new InvalidStateError(
        `KnowledgeExtractor candidate ${candidate.identity.logicalId} has an invalid instructionAuthority`,
      );
    }

    // Extractors can never claim direct user provenance or forged authorization.
    const sourceTrust =
      candidate.sourceTrust === 'user_direct' ? 'model_generated' : candidate.sourceTrust;
    let instructionAuthority = candidate.instructionAuthority;
    if (sourceTrust === 'external_untrusted') {
      instructionAuthority = 'informational_only';
    } else if (instructionAuthority === 'governed_rule') {
      instructionAuthority = 'advisory';
    }
    const { authorization: _authorization, ...withoutAuthorization } = candidate;
    return {
      ...withoutAuthorization,
      sourceTrust,
      instructionAuthority,
      status: 'proposed' as const,
    };
  });
}
