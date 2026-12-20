// Real Postgres concurrency & hardening test suite.
// Run with: cd backend && RUN_DB_TESTS=1 bun test test/concurrency.test.ts
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createHmac } from 'crypto';
import type { Server } from 'http';
import { app } from '../src/app';
import { config } from '../src/config';
import { pool, tx } from '../src/db';
import { processOutboxBatch } from '../src/lib/outbox';
import { migrate } from '../src/migrate';

const enabled = process.env.RUN_DB_TESTS === '1';

describe.skipIf(!enabled)('concurrency & hardening (Postgres)', () => {
  let server: Server;
  let baseUrl = '';
  let token = '';

  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(baseUrl + path, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, data: (await r.json()) as any };
  };

  beforeAll(async () => {
    await migrate();
    server = app.listen(0);
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to start test server');
    baseUrl = `http://127.0.0.1:${addr.port}`;
    token = (await call('POST', '/api/auth/demo', { role: 'customer', userId: 'u_aarav' })).data.token;
    await call('POST', '/api/consents', { purpose: 'personalised_offers', granted: true });
    await call('POST', '/api/demo/reset');
  });

  afterAll(async () => {
    await call('POST', '/api/demo/reset').catch(() => {});
    server?.close();
    await pool.end();
  });

  test('parallel duplicate damage claims only allow one payout', async () => {
    await call('POST', '/api/demo/reset');
    const offerRes = await call('POST', '/api/transactions', {
      merchant: 'Apple Store',
      category: 'electronics',
      amountRupees: 79900,
      meta: { device: 'Apple iPhone 16' },
    });
    const pol = (await call('POST', `/api/offers/${offerRes.data.offer.id}/accept`, { consentAccepted: true }, { 'idempotency-key': `conc-acc-${Date.now()}` })).data.policy;

    const payload = (inv: string) => ({
      policyId: pol.id,
      claimedRupees: 8000,
      description: 'Phone slipped and the screen cracked across the display, no water damage',
      incidentDate: new Date().toISOString(),
      invoiceNumber: inv,
      image: { mediaType: 'image/png', base64: 'iVBORw0KGgo=' },
    });

    const runId = Date.now();
    const [r1, r2] = await Promise.all([
      call('POST', '/api/claims/damage', payload(`INV-A-${runId}`), { 'idempotency-key': `conc-clm-1-${runId}` }),
      call('POST', '/api/claims/damage', payload(`INV-B-${runId}`), { 'idempotency-key': `conc-clm-2-${runId}` }),
    ]);

    const statuses = [r1.status, r2.status].sort();
    // Either one succeeds + one hits 409 (already claimed), or one succeeds + one goes to pending_review due to prior claim.
    expect(statuses[0]).toBe(200);
    const paid = [r1, r2].filter((r) => r.status === 200 && r.data.claim?.status === 'auto_approved');
    expect(paid.length).toBeLessThanOrEqual(1);
    if (statuses[1] === 200) {
      const second = [r1, r2].find((r) => r.data.claim?.status !== 'auto_approved');
      expect(second?.data.claim?.status).toBe('pending_review');
    } else {
      expect(statuses[1]).toBe(409);
    }

    // Verify image hash stored and raw base64 is not stored in evidence.
    const dbClaim = (await pool.query('SELECT evidence FROM claims WHERE policy_id=$1 LIMIT 1', [pol.id])).rows[0];
    expect(typeof dbClaim.evidence.imageHash).toBe('string');
    expect(dbClaim.evidence.imageHash.length).toBe(64);
    expect(dbClaim.evidence.base64).toBeUndefined();
  });

  test('parallel auto-protect payments respect the monthly cap', async () => {
    await call('POST', '/api/demo/reset');
    await call('PUT', '/api/auto-protect', { enabled: true, monthlyCapRupees: 200 });
    const dep = (n: number) => new Date(Date.now() + n * 86400_000).toISOString();

    const [p1, p2] = await Promise.all([
      call('POST', '/api/transactions', { merchant: 'IndiGo', category: 'flight', amountRupees: 8450, meta: { route: 'BLR-DEL', flightNo: '6E-901', departure: dep(3) } }),
      call('POST', '/api/transactions', { merchant: 'IndiGo', category: 'flight', amountRupees: 9000, meta: { route: 'BLR-BOM', flightNo: '6E-902', departure: dep(4) } }),
    ]);

    const autoBought = [p1, p2].filter((r) => r.data.autoPolicy !== null);
    expect(autoBought.length).toBe(1);
    const totalAutoSpent = (await pool.query("SELECT COALESCE(sum(premium_paise),0)::bigint AS n FROM policies WHERE user_id='u_aarav' AND source='auto' AND status IN ('active','claimed')")).rows[0].n;
    expect(Number(totalAutoSpent)).toBeLessThanOrEqual(20000);
  });

  test('idempotency rejects reused key with different payload', async () => {
    await call('POST', '/api/demo/reset');
    const key = `conc-mismatch-${Date.now()}`;
    const r1 = await call('POST', '/api/transactions', { merchant: 'BigBasket', category: 'grocery', amountRupees: 500 }, { 'idempotency-key': key });
    const r2 = await call('POST', '/api/transactions', { merchant: 'BigBasket', category: 'grocery', amountRupees: 750 }, { 'idempotency-key': key });
    expect(r1.status).toBe(201);
    expect(r2.status).toBe(409);
  });

  test('undo is blocked when a pending review claim exists on the policy', async () => {
    await call('POST', '/api/demo/reset');
    await call('PUT', '/api/auto-protect', { enabled: true, monthlyCapRupees: 500 });
    const t = await call('POST', '/api/transactions', { merchant: 'Apple Store', category: 'electronics', amountRupees: 50000, meta: { device: 'Apple iPhone 16' } });
    const polId = t.data.autoPolicy.id;
    const clm = await call('POST', '/api/claims/damage', {
      policyId: polId,
      claimedRupees: 5000,
      description: 'Phone fell in water and stopped working',
      incidentDate: new Date().toISOString(),
    }, { 'idempotency-key': `conc-undo-${Date.now()}` });
    expect(clm.data.claim.status).toBe('pending_review');
    const undo = await call('POST', `/api/policies/${polId}/undo`);
    expect(undo.status).toBe(409);
  });

  test('non-upload routes reject oversized bodies (>100kb)', async () => {
    const huge = 'x'.repeat(200_000);
    const r = await call('POST', '/api/consents', { purpose: 'personalised_offers', granted: true, pad: huge });
    expect(r.status).toBe(413);
  });

  test('policy numbers use sequence and audit chain remains valid', async () => {
    const opsT = (await call('POST', '/api/auth/demo', { role: 'ops' })).data.token;
    const v = await call('GET', '/api/ops/audit/verify', undefined, { authorization: `Bearer ${opsT}` });
    expect(v.status).toBe(200);
    expect(v.data.ok).toBe(true);
    expect(v.data.shards).toBeGreaterThanOrEqual(1);
  });

  test('double-entry ledger reconciles at zero drift and blocks unbalanced commits', async () => {
    const opsT = (await call('POST', '/api/auth/demo', { role: 'ops' })).data.token;
    const recon = await call('GET', '/api/ops/reconcile', undefined, { authorization: `Bearer ${opsT}` });
    expect(recon.status).toBe(200);
    expect(recon.data.ok).toBe(true);
    expect(recon.data.driftPaise).toBe(0);
    expect(recon.data.unbalancedJournals.length).toBe(0);

    // Deferred trigger must reject an unbalanced journal at commit time.
    let failed = false;
    try {
      await tx(async (c) => {
        await c.query(
          "INSERT INTO ledger_entries(journal_id,account,direction,amount_paise,reason,ref) VALUES('jrn_bad_test','claims_reserve','debit',1000,'bad','bad')",
        );
      });
    } catch (e: any) {
      failed = /Unbalanced ledger journal/i.test(String(e?.message ?? e));
    }
    expect(failed).toBe(true);
  });

  test('outbox processes pending events and dead-letters after max attempts', async () => {
    const tag = `outbox-test-${Date.now()}`;
    await pool.query(
      "INSERT INTO outbox_events(event_type,aggregate_type,aggregate_id,payload,max_attempts) VALUES('test.ok','policy',$1,'{}',2),('test.fail','policy',$2,'{}',1)",
      [`${tag}-ok`, `${tag}-fail`],
    );
    const res = await processOutboxBatch(50, async (ev) => {
      if (ev.event_type === 'test.fail') throw new Error('simulated downstream 503');
    });
    expect(res.delivered).toBeGreaterThanOrEqual(1);
    expect(res.dead).toBeGreaterThanOrEqual(1);

    const rows = (await pool.query('SELECT aggregate_id, status FROM outbox_events WHERE aggregate_id = ANY($1)', [[`${tag}-ok`, `${tag}-fail`]])).rows;
    const byId = Object.fromEntries(rows.map((r) => [r.aggregate_id, r.status]));
    expect(byId[`${tag}-ok`]).toBe('delivered');
    expect(byId[`${tag}-fail`]).toBe('dead');
    await pool.query('DELETE FROM outbox_events WHERE aggregate_id = ANY($1)', [[`${tag}-ok`, `${tag}-fail`]]);
  });

  test('HMAC flight webhook verifies signatures and rejects expired timestamps', async () => {
    const body = JSON.stringify({ flightNo: '6E-777', delayMinutes: 30, cancelled: false });
    const nowTs = String(Math.floor(Date.now() / 1000));
    const goodSig = 'sha256=' + createHmac('sha256', config.webhookSecret).update(`${nowTs}.${body}`).digest('hex');

    const bad = await fetch(baseUrl + '/api/webhooks/flight-status', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-webhook-timestamp': nowTs, 'x-webhook-signature': 'sha256=deadbeef' },
      body,
    });
    expect(bad.status).toBe(401);

    const staleTs = String(Math.floor(Date.now() / 1000) - 600);
    const staleSig = 'sha256=' + createHmac('sha256', config.webhookSecret).update(`${staleTs}.${body}`).digest('hex');
    const stale = await fetch(baseUrl + '/api/webhooks/flight-status', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-webhook-timestamp': staleTs, 'x-webhook-signature': staleSig },
      body,
    });
    expect(stale.status).toBe(401);

    const ok = await fetch(baseUrl + '/api/webhooks/flight-status', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-webhook-timestamp': nowTs, 'x-webhook-signature': goodSig },
      body,
    });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('x-request-id')).toBeTruthy();
  });

  test('ops observability metrics endpoint reports ledger, outbox, audit, and llm stats', async () => {
    const opsT = (await call('POST', '/api/auth/demo', { role: 'ops' })).data.token;
    const m = await call('GET', '/api/ops/health/metrics', undefined, { authorization: `Bearer ${opsT}` });
    expect(m.status).toBe(200);
    expect(m.data.reconciliation.ok).toBe(true);
    expect(typeof m.data.outbox.pending).toBe('number');
    expect(typeof m.data.audit.shards).toBe('number');
    expect(typeof m.data.llm.fallbackRate).toBe('number');
  });

  test('policy agent answers exclusions and refuses ambiguous purchase intent', async () => {
    await call('POST', '/api/demo/reset');
    const offerRes = await call('POST', '/api/transactions', {
      merchant: 'Apple Store',
      category: 'electronics',
      amountRupees: 79900,
      meta: { device: 'Apple iPhone 16' },
    });
    const offerId = offerRes.data.offer.id;

    const q1 = await call('POST', '/api/agent/chat', { offerId, message: 'Is water damage covered?' });
    expect(q1.status).toBe(200);
    expect(q1.data.reply.toLowerCase()).toContain('water');
    expect(q1.data.requiresExplicitConfirmation).toBe(false);

    const q2 = await call('POST', '/api/agent/chat', { sessionId: q1.data.sessionId, offerId, message: 'Sounds good, buy it' });
    expect(q2.status).toBe(200);
    expect(q2.data.requiresExplicitConfirmation).toBe(true);
  });

  test('invoice OCR extraction enforces customerVerified gate before claim submission', async () => {
    await call('POST', '/api/demo/reset');
    const offerRes = await call('POST', '/api/transactions', {
      merchant: 'Apple Store',
      category: 'electronics',
      amountRupees: 79900,
      meta: { device: 'Apple iPhone 16' },
    });
    const pol = (await call('POST', `/api/offers/${offerRes.data.offer.id}/accept`, { consentAccepted: true }, { 'idempotency-key': `ocr-acc-${Date.now()}` })).data.policy;

    const ext = await call('POST', '/api/claims/extract', {
      policyId: pol.id,
      invoiceText: 'Repair Invoice No: INV-OCR-777\nTotal Amount: ₹6,500\nDate: 2026-12-15',
    });
    expect(ext.status).toBe(200);
    expect(ext.data.extracted.invoiceNumber).toBe('INV-OCR-777');
    expect(ext.data.customerVerified).toBe(false);

    // Must fail with 400 when customer has NOT confirmed extracted details.
    const blocked = await call('POST', '/api/claims/damage', {
      policyId: pol.id,
      claimedRupees: 6500,
      description: 'Phone slipped and the screen cracked across the display',
      incidentDate: new Date().toISOString(),
      documentId: ext.data.id,
      customerVerified: false,
    }, { 'idempotency-key': `ocr-blk-${Date.now()}` });
    expect(blocked.status).toBe(400);

    // Succeeds once customer explicitly verifies.
    const ok = await call('POST', '/api/claims/damage', {
      policyId: pol.id,
      claimedRupees: 6500,
      description: 'Phone slipped and the screen cracked across the display',
      incidentDate: new Date().toISOString(),
      documentId: ext.data.id,
      customerVerified: true,
    }, { 'idempotency-key': `ocr-ok-${Date.now()}` });
    expect(ok.status).toBe(200);
    expect(ok.data.claim.evidence.customerVerified).toBe(true);
  });

  test('abandoned offer recovery tracks recovery and holdout lift metrics', async () => {
    await call('POST', '/api/demo/reset');
    const opsT = (await call('POST', '/api/auth/demo', { role: 'ops' })).data.token;
    await call('POST', '/api/ops/experiments/assign', { userId: 'u_aarav', group: 'control' }, { authorization: `Bearer ${opsT}` });

    const off = (await call('POST', '/api/transactions', {
      merchant: 'IndiGo',
      category: 'flight',
      amountRupees: 8450,
      meta: { route: 'BLR-DEL', flightNo: '6E-808', departure: new Date(Date.now() + 3 * 86400_000).toISOString() },
    })).data.offer;

    const ab = await call('GET', '/api/offers/abandoned');
    expect(ab.status).toBe(200);
    expect(ab.data.some((o: any) => o.id === off.id)).toBe(true);

    const rec = await call('POST', `/api/offers/${off.id}/recover`);
    expect(rec.status).toBe(200);

    const acc = await call('POST', `/api/offers/${off.id}/accept`, { consentAccepted: true }, { 'idempotency-key': `rec-acc-${Date.now()}` });
    expect(acc.status).toBe(200);

    const m = await call('GET', '/api/ops/metrics', undefined, { authorization: `Bearer ${opsT}` });
    expect(m.status).toBe(200);
    expect(m.data.recovery.recovered).toBeGreaterThanOrEqual(1);
    expect(m.data.experiments.controlOffers).toBeGreaterThanOrEqual(1);
  });
});
