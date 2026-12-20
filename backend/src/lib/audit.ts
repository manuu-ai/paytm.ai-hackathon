import { createHash } from 'crypto';
import type { Db } from '../db';

export const GENESIS = '0'.repeat(64);
export const AUDIT_SHARDS = 16;

/** Deterministic JSON: sorted keys, so JSONB round-trips never change the hash. */
export function stable(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  const o = v as Record<string, unknown>;
  return '{' + Object.keys(o).sort().map((k) => JSON.stringify(k) + ':' + stable(o[k])).join(',') + '}';
}

export function computeHash(prev: string, rec: unknown): string {
  return createHash('sha256').update(prev + stable(rec)).digest('hex');
}

/** Routes each entity to one of 16 independent hash chains so writes scale without a single global lock. */
export function shardFor(entity: string, entityId: string): string {
  const digest = createHash('sha256').update(`${entity}:${entityId}`).digest();
  const bucket = digest[0] % AUDIT_SHARDS;
  return `shard-${String(bucket).padStart(2, '0')}`;
}

function lockKeyForShard(chainId: string): number {
  const digest = createHash('sha256').update(`audit-lock:${chainId}`).digest();
  return digest.readInt32BE(0);
}

/** Append-only, sharded hash-chained audit trail. Commits in the caller's DB transaction. */
export async function audit(db: Db, actor: string, action: string, entity: string, entityId: string, payload: unknown = {}) {
  const chainId = shardFor(entity, entityId);
  await db.query('SELECT pg_advisory_xact_lock($1)', [lockKeyForShard(chainId)]);
  const last = await db.query('SELECT hash FROM audit_log WHERE chain_id=$1 ORDER BY id DESC LIMIT 1', [chainId]);
  const prev: string = last.rows[0]?.hash ?? GENESIS;
  const clean = JSON.parse(JSON.stringify(payload ?? {}));
  const ts = new Date().toISOString();
  const hash = computeHash(prev, { actor, action, entity, entityId, payload: clean, ts });
  await db.query(
    'INSERT INTO audit_log(actor,action,entity,entity_id,payload,ts,prev_hash,hash,chain_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [actor, action, entity, entityId, clean, ts, prev, hash, chainId],
  );
}

/**
 * Streaming O(1)-memory verifier across all audit chains (including legacy 'global' rows).
 * Reads in bounded batches instead of loading the entire audit_log table into RAM.
 */
export async function verifyChain(db: Db, batchSize = 500) {
  const prevByChain = new Map<string, string>();
  let lastId = 0;
  let checked = 0;

  while (true) {
    const { rows } = await db.query(
      'SELECT id,actor,action,entity,entity_id,payload,ts,prev_hash,hash,chain_id FROM audit_log WHERE id > $1 ORDER BY id ASC LIMIT $2',
      [lastId, batchSize],
    );
    if (!rows.length) break;

    for (const r of rows) {
      const chainId: string = r.chain_id ?? 'global';
      const prev = prevByChain.get(chainId) ?? GENESIS;
      const expected = computeHash(prev, {
        actor: r.actor,
        action: r.action,
        entity: r.entity,
        entityId: r.entity_id,
        payload: r.payload,
        ts: r.ts,
      });
      if (r.prev_hash !== prev || r.hash !== expected) {
        return { ok: false, checked: checked + 1, brokenAtId: Number(r.id), chainId };
      }
      prevByChain.set(chainId, r.hash);
      lastId = Number(r.id);
      checked++;
    }
    if (rows.length < batchSize) break;
  }

  return {
    ok: true,
    checked,
    shards: prevByChain.size,
    heads: Object.fromEntries(prevByChain),
  };
}
