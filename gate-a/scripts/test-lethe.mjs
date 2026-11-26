import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const LETHE_BIN = 'X:\\GGGIT\\gate-a\\bin\\lethe.exe';
const TMP_DIR = 'X:\\GGGIT\\gate-a\\tmp-lethe-eval';
fs.rmSync(TMP_DIR, { recursive: true, force: true });
fs.mkdirSync(TMP_DIR, { recursive: true });

const DB_PATH = path.join(TMP_DIR, 'lethe.db');
const PORT = 18599;
const API_KEY = 'gate-a-test-key-0123456789abcdef';
const MERGE_KEY_ID = 'k1';
const MERGE_SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef'; // >=32 bytes
const BASE = `http://127.0.0.1:${PORT}/api`;

const proc = spawn(LETHE_BIN, ['--http', `127.0.0.1:${PORT}`, '--db', DB_PATH, '--mode', 'hybrid'], {
  env: {
    ...process.env,
    LETHE_API_KEY: API_KEY,
    CHARON_MERGE_HMAC_KEYS: `${MERGE_KEY_ID}=${MERGE_SECRET}`,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let stderrLog = '';
proc.stderr.on('data', (d) => { stderrLog += d.toString(); });
proc.stdout.on('data', (d) => { stderrLog += d.toString(); });

async function api(method, urlPath, body) {
  const res = await fetch(`${BASE}${urlPath}`, {
    method,
    headers: {
      'Authorization': `Bearer ${API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { raw: text }; }
  return { status: res.status, json };
}

async function waitReady() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await api('GET', '/health');
      if (r.status === 200) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Lethe did not become ready:\n${stderrLog}`);
}

function canonicalJson(obj) {
  if (obj === null || typeof obj !== 'object') return JSON.stringify(obj);
  if (Array.isArray(obj)) return '[' + obj.map(canonicalJson).join(',') + ']';
  const keys = Object.keys(obj).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(obj[k])).join(',') + '}';
}

function signEnvelope(env) {
  // Go canonical.JSON encodes struct fields in declaration order without HTML escaping.
  const canonical = JSON.stringify(env);
  const sig = crypto.createHmac('sha256', Buffer.from(MERGE_SECRET, 'utf8')).update(canonical).digest('hex');
  return JSON.stringify({ envelope: env, signature: sig });
}

const results = {};

try {
  await waitReady();
  const project = 'vaw-gate-a';

  // Init legacy root on refs/shared/main
  const rootRes = await api('POST', `/memory/${project}/legacy-root`, {});
  const rootId = rootRes.json.changeset.changeset_id;
  results.init = { status: rootRes.status, rootId };

  // Create two experimental branches from root
  const brA = await api('POST', `/memory/${project}/branches`, {
    ref_name: 'refs/topics/research-a',
    head_changeset_id: rootId,
    principal: 'agent-a',
  });
  const brB = await api('POST', `/memory/${project}/branches`, {
    ref_name: 'refs/topics/research-b',
    head_changeset_id: rootId,
    principal: 'agent-b',
  });

  // S1: Branch A writes experimental decision & fact; check isolation on main & B
  const csA = await api('POST', '/memory/changesets', {
    project_id: project,
    ref_name: 'refs/topics/research-a',
    parent_ids: [rootId],
    expected_head: rootId,
    advance_ref: true,
    author_principal: 'agent-a',
    message: 'Branch A recommends PostgreSQL',
    idempotency_key: 'idem-a-1',
    ops: [
      {
        ordinal: 0,
        op_type: 'add_memory',
        resulting_event_id: 'mem-dec-a',
        payload: { kind: 'decision', scope: 'storage', content: 'Decision: Use PostgreSQL with pgvector' },
      },
      {
        ordinal: 1,
        op_type: 'add_memory',
        resulting_event_id: 'mem-fact-a',
        payload: { kind: 'fact', fact_key: 'db_latency', scope: 'storage', content: 'Postgres latency 12ms' },
      },
    ],
  });
  const csAId = csA.json.changeset_id;

  const ctxMainBefore = await api('GET', `/memory/${project}/context?ref=refs%2Fshared%2Fmain`);
  const ctxBBefore = await api('GET', `/memory/${project}/context?ref=refs%2Ftopics%2Fresearch-b`);
  const ctxA = await api('GET', `/memory/${project}/context?ref=refs%2Ftopics%2Fresearch-a`);
  results.S1_isolation = {
    branchA_active_count: ctxA.json.total_active,
    main_active_count: ctxMainBefore.json.total_active,
    branchB_active_count: ctxBBefore.json.total_active,
    isolated: ctxA.json.total_active === 2 && ctxMainBefore.json.total_active === 0 && ctxBBefore.json.total_active === 0,
  };

  // S2: Branch B writes contradictory decision & fact on SAME scope/fact_key
  const csB = await api('POST', '/memory/changesets', {
    project_id: project,
    ref_name: 'refs/topics/research-b',
    parent_ids: [rootId],
    expected_head: rootId,
    advance_ref: true,
    author_principal: 'agent-b',
    message: 'Branch B recommends DuckDB',
    idempotency_key: 'idem-b-1',
    ops: [
      {
        ordinal: 0,
        op_type: 'add_memory',
        resulting_event_id: 'mem-dec-b',
        payload: { kind: 'decision', scope: 'storage', content: 'Decision: Use DuckDB embedded' },
      },
      {
        ordinal: 1,
        op_type: 'add_memory',
        resulting_event_id: 'mem-fact-b',
        payload: { kind: 'fact', fact_key: 'db_latency', scope: 'storage', content: 'DuckDB latency 2ms' },
      },
    ],
  });
  const csBId = csB.json.changeset_id;

  const conflictRes = await api('POST', `/memory/${project}/conflicts/detect`, {
    base_changeset_id: rootId,
    left_changeset_id: csAId,
    right_changeset_id: csBId,
  });
  results.S2_conflict_detect = {
    status: conflictRes.status,
    count: (conflictRes.json.conflicts || []).length,
    types: (conflictRes.json.conflicts || []).map((c) => `${c.conflict_type}(${c.severity})`),
  };

  // S3a: Protected ref rejects direct write without signed merge authorization
  const directWrite = await api('POST', '/memory/changesets', {
    project_id: project,
    ref_name: 'refs/shared/main',
    parent_ids: [rootId],
    expected_head: rootId,
    advance_ref: true,
    author_principal: 'agent-a',
    message: 'Unauthorized direct write to main',
    idempotency_key: 'idem-unauth-1',
    ops: [{ ordinal: 0, op_type: 'add_memory', payload: { kind: 'fact', content: 'Sneak fact' } }],
  });

  // S3b: Idempotency key reuse with DIFFERENT payload -> 409 Conflict
  const idemMismatch = await api('POST', '/memory/changesets', {
    project_id: project,
    ref_name: 'refs/topics/research-a',
    parent_ids: [csAId],
    expected_head: csAId,
    advance_ref: true,
    author_principal: 'agent-a',
    message: 'Different payload with reused key',
    idempotency_key: 'idem-a-1',
    ops: [{ ordinal: 0, op_type: 'add_memory', payload: { kind: 'fact', content: 'Mutated' } }],
  });

  // S3c: CAS mismatch on stale expected_head -> 409 Conflict
  const casFail = await api('POST', '/memory/changesets', {
    project_id: project,
    ref_name: 'refs/topics/research-a',
    parent_ids: [rootId],
    expected_head: rootId, // stale! head is csAId
    advance_ref: true,
    author_principal: 'agent-a',
    message: 'Stale CAS write',
    idempotency_key: 'idem-cas-fail',
    ops: [{ ordinal: 0, op_type: 'add_memory', payload: { kind: 'fact', content: 'Stale' } }],
  });

  // S3d: Authorized protected merge with memory-git-merge/v2 envelope + replay rejection
  const now = new Date();
  const exp = new Date(now.getTime() + 5 * 60 * 1000);
  const env = {
    version: 'memory-git-merge/v2',
    project_id: project,
    ref_name: 'refs/shared/main',
    expected_head: rootId,
    new_head: csAId,
    proposal_id: 'prop-1',
    proposal_digest: crypto.createHash('sha256').update('prop-1').digest('hex'),
    reviewer_principal: 'human-reviewer',
    merger_principal: 'human-reviewer',
    strategy: 'fast_forward',
    issued_at: now.toISOString(),
    expires_at: exp.toISOString(),
    nonce: crypto.randomBytes(16).toString('hex'),
    key_id: MERGE_KEY_ID,
  };
  const authToken = signEnvelope(env);
  const mergeBody = {
    ref_name: 'refs/shared/main',
    expected_head: rootId,
    new_head: csAId,
    merge_proposal_id: 'prop-1',
    reviewer_principal: 'human-reviewer',
    merge_authorization: authToken,
  };
  const mergeOk = await api('POST', `/memory/${project}/refs/merge`, mergeBody);
  const mergeReplay = await api('POST', `/memory/${project}/refs/merge`, mergeBody);

  results.S3_governance_cas_idem = {
    direct_write_to_main_status: directWrite.status,
    idem_mismatch_status: idemMismatch.status,
    cas_stale_head_status: casFail.status,
    signed_merge_status: mergeOk.status,
    replay_merge_status: mergeReplay.status,
  };

  // S4: Historical reconstruction + Input Manifest + Reachability check
  const ctxAtOldRoot = await api('GET', `/memory/${project}/context?ref=refs%2Fshared%2Fmain&head=${rootId}`);
  const ctxUnmergedReach = await api('GET', `/memory/${project}/context?ref=refs%2Fshared%2Fmain&head=${csBId}`);
  const ctxWithManifest = await api('POST', `/memory/${project}/context`, {
    ref_name: 'refs/shared/main',
    query: 'PostgreSQL',
    limit: 10,
    actor_id: 'eval-runner',
    create_manifest: true,
  });
  results.S4_history_and_manifest = {
    old_root_active_count: ctxAtOldRoot.json.total_active,
    unmerged_head_on_main_status: ctxUnmergedReach.status,
    new_main_manifest_id: ctxWithManifest.json.manifest_id,
    selected_count: (ctxWithManifest.json.memories || []).length,
  };

  // S6: Dependency invalidation propagation test (add_relationship + supersede upstream)
  const csDep = await api('POST', '/memory/changesets', {
    project_id: project,
    ref_name: 'refs/topics/research-a',
    parent_ids: [csAId],
    expected_head: csAId,
    advance_ref: true,
    author_principal: 'agent-a',
    message: 'Add downstream decision depending on mem-fact-a, then supersede mem-fact-a',
    idempotency_key: 'idem-dep-1',
    ops: [
      {
        ordinal: 0,
        op_type: 'add_memory',
        resulting_event_id: 'mem-downstream',
        payload: { kind: 'decision', scope: 'caching', content: 'Decision: Skip Redis because Postgres latency is 12ms' },
      },
      {
        ordinal: 1,
        op_type: 'add_relationship',
        target_event_id: 'mem-downstream',
        resulting_event_id: 'mem-fact-a',
        payload: { kind: 'depends_on' },
      },
      {
        ordinal: 2,
        op_type: 'supersede_memory',
        target_event_id: 'mem-fact-a',
        resulting_event_id: 'mem-fact-a-v2',
        payload: { kind: 'fact', fact_key: 'db_latency', scope: 'storage', content: 'Postgres latency degraded to 250ms' },
      },
    ],
  });
  const ctxDep = await api('GET', `/memory/${project}/context?ref=refs%2Ftopics%2Fresearch-a`);
  const downstream = (ctxDep.json.memories || []).find((m) => m.memory_id === 'mem-downstream');
  results.S6_dependency_invalidation = {
    downstream_present: Boolean(downstream),
    downstream_status: downstream?.status,
    relationships_count: (ctxDep.json.relationships || []).length,
    propagated_needs_review: downstream?.status === 'needs_review',
  };

  console.log(JSON.stringify(results, null, 2));
} finally {
  proc.kill();
}
