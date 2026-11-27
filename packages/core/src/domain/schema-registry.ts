import { UnsupportedSchemaVersionError, InvariantViolationError } from './errors.js';
import type {
  AuditEventBody,
  MessageContent,
  MessageEventBody,
  StoredObject,
  WorkCommitBody,
} from './types.js';
import type { KnowledgeManifestBody, KnowledgeRecordBody } from './knowledge.js';
import type { CompressionManifestBody } from './compression.js';
import type {
  CompiledContextInputBody,
  InputReceiptBody,
} from './context.js';
import { hashCanonicalObject } from '../hash/sha256.js';

export type ObjectDecoder<T = unknown> = (raw: unknown) => T;

/**
 * Versioned object decoder registry (ADR-007).
 * Historical objects are decoded by their recorded schemaVersion without
 * rewriting or re-hashing historical commits when new schema versions are added.
 */
export class SchemaDecoderRegistry {
  private readonly decoders = new Map<string, ObjectDecoder>();

  register<T>(kind: string, schemaVersion: number, decoder: ObjectDecoder<T>): void {
    this.decoders.set(`${kind}:v${schemaVersion}`, decoder);
  }

  decode<T = unknown>(obj: StoredObject, verifyHash = true): T {
    const key = `${obj.kind}:v${obj.schemaVersion}`;
    const decoder = this.decoders.get(key);
    if (!decoder) {
      throw new UnsupportedSchemaVersionError(obj.kind, obj.schemaVersion);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(obj.payloadJson);
    } catch {
      throw new InvariantViolationError(`Corrupt JSON payload for object ${obj.hash}`);
    }
    if (verifyHash) {
      const computed = hashCanonicalObject(obj.kind, obj.schemaVersion, parsed).hash;
      if (computed !== obj.hash) {
        throw new InvariantViolationError(
          `Content hash mismatch for ${obj.kind} v${obj.schemaVersion}: stored ${obj.hash}, computed ${computed}`,
        );
      }
    }
    return decoder(parsed) as T;
  }
}

function asRecord(raw: unknown, label: string): Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new InvariantViolationError(`Expected object for ${label}`);
  }
  return raw as Record<string, unknown>;
}

export function createDefaultSchemaRegistry(): SchemaDecoderRegistry {
  const reg = new SchemaDecoderRegistry();

  // v1 legacy WorkCommit decoder (for schema evolution forward-compatibility, ADR-007)
  // Decodes v1 commits into the v2 runtime shape WITHOUT modifying their stored v1 hash.
  reg.register<WorkCommitBody>('work_commit', 1, (raw) => {
    const r = asRecord(raw, 'work_commit:v1');
    const heads = (r['conversationHeads'] as Record<string, string> | undefined) ?? {};
    const sessionIds = Object.keys(heads).sort();
    const activeSessionId = sessionIds[0] ?? 'legacy-session';
    return {
      schemaVersion: 1,
      kind: 'knowledge_integration',
      parents: (r['parents'] as string[]) ?? [],
      workspaceId: String(r['workspaceId'] ?? ''),
      author: r['author'] as WorkCommitBody['author'],
      createdAt: String(r['createdAt'] ?? ''),
      reason: String(r['reason'] ?? ''),
      activeSessionId,
      activeConversationHead: heads[activeSessionId],
      knowledgeRoot: String(r['knowledgeRoot'] ?? ''),
      contextPolicyRoot: String(r['contextPolicyRoot'] ?? ''),
      compressionRoot: String(r['compressionRoot'] ?? ''),
      evidenceRoot: String(r['evidenceRoot'] ?? ''),
      auditEventIds: (r['auditEventIds'] as string[]) ?? [],
      mergeProposalId: r['mergeProposalId'] as string | undefined,
    };
  });

  // v2 WorkCommit decoder (v0.2.1 frozen contract)
  reg.register<WorkCommitBody>('work_commit', 2, (raw) => {
    const r = asRecord(raw, 'work_commit:v2');
    return {
      schemaVersion: 2,
      kind: r['kind'] as WorkCommitBody['kind'],
      parents: r['parents'] as string[],
      workspaceId: r['workspaceId'] as string,
      author: r['author'] as WorkCommitBody['author'],
      createdAt: r['createdAt'] as string,
      reason: r['reason'] as string,
      activeSessionId: r['activeSessionId'] as string,
      activeConversationHead: r['activeConversationHead'] as string | undefined,
      archivedSessionHeads: r['archivedSessionHeads'] as Record<string, string> | undefined,
      knowledgeRoot: r['knowledgeRoot'] as string,
      contextPolicyRoot: r['contextPolicyRoot'] as string,
      compressionRoot: r['compressionRoot'] as string,
      evidenceRoot: r['evidenceRoot'] as string,
      auditEventIds: r['auditEventIds'] as string[],
      mergeProposalId: r['mergeProposalId'] as string | undefined,
    };
  });

  reg.register<MessageContent>('message_content', 2, (raw) => {
    const r = asRecord(raw, 'message_content:v2');
    return {
      schemaVersion: 2,
      role: r['role'] as MessageContent['role'],
      text: r['text'] as string,
      metadata: r['metadata'] as Record<string, unknown> | undefined,
    };
  });

  reg.register<MessageEventBody>('message_event', 2, (raw) => {
    const r = asRecord(raw, 'message_event:v2');
    return {
      schemaVersion: 2,
      workspaceId: r['workspaceId'] as string,
      sessionId: r['sessionId'] as string,
      parentMessageId: (r['parentMessageId'] as string | null) ?? null,
      role: r['role'] as MessageEventBody['role'],
      contentHash: r['contentHash'] as string,
      createdAt: r['createdAt'] as string,
    };
  });

  reg.register<AuditEventBody>('audit_event', 2, (raw) => {
    const r = asRecord(raw, 'audit_event:v2');
    return {
      schemaVersion: 2,
      workspaceId: r['workspaceId'] as string,
      branchName: (r['branchName'] as string | null) ?? null,
      commitId: (r['commitId'] as string | null) ?? null,
      executionId: (r['executionId'] as string | null) ?? null,
      type: r['type'] as string,
      actor: r['actor'] as AuditEventBody['actor'],
      details: (r['details'] as Record<string, unknown>) ?? {},
      createdAt: r['createdAt'] as string,
    };
  });

  reg.register<Record<string, unknown>>('empty_root', 2, (raw) => asRecord(raw, 'empty_root:v2'));
  reg.register<Record<string, unknown>>('orphaned_execution_output', 2, (raw) =>
    asRecord(raw, 'orphaned_execution_output:v2'),
  );

  // Gate B1: immutable knowledge revision objects.
  reg.register<KnowledgeRecordBody>('knowledge_record', 2, (raw) => {
    const r = asRecord(raw, 'knowledge_record:v2');
    const sourceRefs = (r['sourceRefs'] as KnowledgeRecordBody['sourceRefs'] | undefined) ?? [];
    const dependsOn = (r['dependsOn'] as KnowledgeRecordBody['dependsOn'] | undefined) ?? [];
    return {
      schemaVersion: 2,
      identity: r['identity'] as KnowledgeRecordBody['identity'],
      kind: r['kind'] as KnowledgeRecordBody['kind'],
      status: r['status'] as KnowledgeRecordBody['status'],
      critical: r['critical'] as boolean | undefined,
      statement: r['statement'] as string,
      tags: r['tags'] as string[] | undefined,
      branchScope: (r['branchScope'] as KnowledgeRecordBody['branchScope']) ?? 'workspace',
      sourceTrust: r['sourceTrust'] as KnowledgeRecordBody['sourceTrust'],
      instructionAuthority: r['instructionAuthority'] as KnowledgeRecordBody['instructionAuthority'],
      sourceRefs,
      sourceFreshness: r['sourceFreshness'] as KnowledgeRecordBody['sourceFreshness'] | undefined,
      recordedAt: r['recordedAt'] as string,
      validFrom: r['validFrom'] as string | undefined,
      validUntil: r['validUntil'] as string | undefined,
      dependsOn,
      applicability: r['applicability'] as string | undefined,
      supersedes: r['supersedes'] as string | undefined,
      proposedBy: r['proposedBy'] as KnowledgeRecordBody['proposedBy'],
      reviewedBy: r['reviewedBy'] as KnowledgeRecordBody['reviewedBy'],
      approvalBasis: r['approvalBasis'] as string | undefined,
      statusReason: r['statusReason'] as string | undefined,
      lastReverification: r['lastReverification'] as KnowledgeRecordBody['lastReverification'],
    };
  });

  reg.register<KnowledgeManifestBody>('knowledge_manifest', 2, (raw) => {
    const r = asRecord(raw, 'knowledge_manifest:v2');
    return {
      schemaVersion: 2,
      entries: (r['entries'] as KnowledgeManifestBody['entries']) ?? [],
    };
  });

  reg.register<CompressionManifestBody>('compression_manifest', 2, (raw) => {
    const r = asRecord(raw, 'compression_manifest:v2');
    return {
      schemaVersion: 2,
      entries: (r['entries'] as CompressionManifestBody['entries']) ?? [],
    };
  });

  // Gate B2: exact compile input and immutable InputReceipt bodies.
  reg.register<CompiledContextInputBody>('compiled_context_input', 2, (raw) => {
    const r = asRecord(raw, 'compiled_context_input:v2');
    return {
      schemaVersion: 2,
      workspaceId: r['workspaceId'] as string,
      ref: r['ref'] as string,
      branchName: (r['branchName'] as string | null) ?? null,
      workspaceCommitId: r['workspaceCommitId'] as string,
      executionId: (r['executionId'] as string | null) ?? null,
      task: r['task'] as string,
      hostPrefix: r['hostPrefix'] as CompiledContextInputBody['hostPrefix'],
      budget: r['budget'] as CompiledContextInputBody['budget'],
      hostCoverage: r['hostCoverage'] as CompiledContextInputBody['hostCoverage'],
      limit: Number(r['limit'] ?? 8),
      query: r['query'] as string | undefined,
      kinds: r['kinds'] as CompiledContextInputBody['kinds'],
      statuses: r['statuses'] as CompiledContextInputBody['statuses'],
      workspacePrefix: (r['workspacePrefix'] as CompiledContextInputBody['workspacePrefix']) ?? [],
      dynamicContext: r['dynamicContext'] as CompiledContextInputBody['dynamicContext'],
      prefixHashes: r['prefixHashes'] as CompiledContextInputBody['prefixHashes'],
      sourceMap: (r['sourceMap'] as CompiledContextInputBody['sourceMap']) ?? [],
      excluded: (r['excluded'] as CompiledContextInputBody['excluded']) ?? [],
    };
  });

  reg.register<InputReceiptBody>('input_receipt', 2, (raw) => {
    const r = asRecord(raw, 'input_receipt:v2');
    return {
      schemaVersion: 2,
      workspaceId: r['workspaceId'] as string,
      branchName: (r['branchName'] as string | null) ?? null,
      workspaceCommitId: r['workspaceCommitId'] as string,
      executionId: (r['executionId'] as string | null) ?? null,
      prefixHashes: r['prefixHashes'] as InputReceiptBody['prefixHashes'],
      inputHash: r['inputHash'] as string,
      exactInputRef: r['exactInputRef'] as string,
      sourceMap: (r['sourceMap'] as InputReceiptBody['sourceMap']) ?? [],
      excluded: (r['excluded'] as InputReceiptBody['excluded']) ?? [],
      hostCoverage: r['hostCoverage'] as InputReceiptBody['hostCoverage'],
      usage: r['usage'] as InputReceiptBody['usage'],
      author: r['author'] as InputReceiptBody['author'],
      createdAt: r['createdAt'] as string,
    };
  });

  return reg;
}
