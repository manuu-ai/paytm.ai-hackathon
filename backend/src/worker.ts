import { pool } from './db';
import { processOutboxBatch } from './lib/outbox';
import { migrate } from './migrate';

const POLL_MS = Number(process.env.WORKER_POLL_MS ?? 2000);
const BATCH_SIZE = Number(process.env.WORKER_BATCH_SIZE ?? 25);

let stopping = false;
process.on('SIGINT', () => { stopping = true; });
process.on('SIGTERM', () => { stopping = true; });

await migrate();
console.log(JSON.stringify({ event: 'worker_started', pollMs: POLL_MS, batchSize: BATCH_SIZE }));

while (!stopping) {
  try {
    const res = await processOutboxBatch(BATCH_SIZE);
    if (res.claimed > 0) console.log(JSON.stringify({ event: 'outbox_batch', ...res }));
    if (res.claimed < BATCH_SIZE) await Bun.sleep(POLL_MS);
  } catch (err: any) {
    console.error(JSON.stringify({ event: 'worker_error', message: String(err?.message ?? err) }));
    await Bun.sleep(POLL_MS);
  }
}

await pool.end();
console.log(JSON.stringify({ event: 'worker_stopped' }));
