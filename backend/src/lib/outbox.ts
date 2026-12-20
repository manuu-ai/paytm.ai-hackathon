import type { Db } from '../db';
import { tx } from '../db';

export interface OutboxRow {
  id: number;
  event_type: string;
  aggregate_type: string;
  aggregate_id: string;
  payload: Record<string, any>;
  attempts: number;
  max_attempts: number;
}

/** Enqueues an event inside the caller's DB transaction so state changes and events commit atomically. */
export async function enqueueOutbox(
  db: Db,
  eventType: string,
  aggregateType: string,
  aggregateId: string,
  payload: unknown = {},
) {
  const clean = JSON.parse(JSON.stringify(payload ?? {}));
  await db.query(
    `INSERT INTO outbox_events(event_type,aggregate_type,aggregate_id,payload)
     VALUES($1,$2,$3,$4)`,
    [eventType, aggregateType, aggregateId, clean],
  );
}

export type OutboxHandler = (ev: OutboxRow) => Promise<void>;

const defaultHandler: OutboxHandler = async (ev) => {
  console.log(JSON.stringify({ event: 'outbox_delivered', id: ev.id, type: ev.event_type, aggregate: `${ev.aggregate_type}:${ev.aggregate_id}` }));
};

/**
 * Claims pending outbox events with FOR UPDATE SKIP LOCKED (safe across multiple concurrent workers),
 * dispatches them, and applies exponential backoff or dead-lettering on failure.
 */
export async function processOutboxBatch(limit = 20, handler: OutboxHandler = defaultHandler) {
  const claimed = await tx(async (c) => {
    const r = await c.query(
      `WITH picked AS (
         SELECT id FROM outbox_events
         WHERE status = 'pending' AND next_attempt_at <= now()
         ORDER BY id ASC
         LIMIT $1
         FOR UPDATE SKIP LOCKED
       )
       UPDATE outbox_events o
       SET status = 'processing', attempts = o.attempts + 1
       FROM picked
       WHERE o.id = picked.id
       RETURNING o.id, o.event_type, o.aggregate_type, o.aggregate_id, o.payload, o.attempts, o.max_attempts`,
      [limit],
    );
    return r.rows as OutboxRow[];
  });

  let delivered = 0;
  let retried = 0;
  let dead = 0;

  for (const ev of claimed) {
    try {
      await handler(ev);
      await tx(async (c) => {
        await c.query("UPDATE outbox_events SET status='delivered', delivered_at=now(), last_error=NULL WHERE id=$1", [ev.id]);
      });
      delivered++;
    } catch (err: any) {
      const msg = String(err?.message ?? err).slice(0, 500);
      const isDead = ev.attempts >= ev.max_attempts;
      const delaySec = Math.min(300, 2 ** Math.max(0, ev.attempts));
      await tx(async (c) => {
        if (isDead) {
          await c.query("UPDATE outbox_events SET status='dead', last_error=$2 WHERE id=$1", [ev.id, msg]);
        } else {
          await c.query(
            `UPDATE outbox_events
             SET status='pending', last_error=$2, next_attempt_at=now() + ($3 || ' seconds')::interval
             WHERE id=$1`,
            [ev.id, msg, String(delaySec)],
          );
        }
      });
      if (isDead) dead++;
      else retried++;
    }
  }

  return { claimed: claimed.length, delivered, retried, dead };
}

export async function outboxStats(db: Db) {
  const rows = (await db.query('SELECT status, count(*)::int AS n FROM outbox_events GROUP BY status')).rows;
  const byStatus: Record<string, number> = { pending: 0, processing: 0, delivered: 0, dead: 0 };
  for (const r of rows) byStatus[r.status] = Number(r.n);
  return byStatus;
}
