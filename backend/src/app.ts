import { createHash, createHmac, timingSafeEqual } from 'crypto';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import { z } from 'zod';
import { config } from './config';
import { pool, tx } from './db';
import { AgentChatSchema, ExtractInvoiceSchema } from '@moment-cover/contracts';
import { runPolicyAgent } from './domain/agent';
import { HOLDOUT_REPLY, holdoutGroup } from './domain/experiments';
import { detectMoment } from './domain/moments';
import { evaluateDamage, evaluateParametric, type PolicyView } from './domain/claims';
import { llmStats } from './domain/claude';
import { extractInvoice } from './domain/invoiceOcr';
import { templateOffer, writeOffer } from './domain/offerWriter';
import { priceDevice, priceTravel } from './domain/pricing';
import { PRODUCTS } from './domain/products';
import { analyseDamagePhoto } from './domain/vision';
import { audit, stable, verifyChain } from './lib/audit';
import { requireRole, session, signToken } from './lib/auth';
import { postPayoutJournal, postPremiumJournal, reconcileLedger } from './lib/ledger';
import { correlationAndLogging, obsSnapshot } from './lib/obs';
import { enqueueOutbox, outboxStats } from './lib/outbox';
import { HttpError, newId, toPaise } from './lib/util';
import { walletMove } from './lib/wallet';
import { CAP_MAX_RUPEES, CAP_MIN_RUPEES, UNDO_MINUTES, decideAutoBuy } from './domain/autoProtect';
import type { PoolClient } from 'pg';

export const app = express();
app.use(helmet());
app.use(correlationAndLogging);
const localDev = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
// Allow the configured origins, plus any localhost port while DEMO_MODE=true. In production set CORS_ORIGIN and DEMO_MODE=false.
app.use(cors({ origin: (origin, cb) => cb(null, !origin || config.corsOrigin.includes(origin) || (config.demoMode && localDev.test(origin))) }));

const captureRawBody = (req: Request, _res: Response, buf: Buffer) => { (req as any).rawBody = buf.toString('utf8'); };
const jsonSmall = express.json({ limit: '100kb', verify: captureRawBody });
const jsonUpload = express.json({ limit: '6mb' });
// Keep the default body limit small globally; allow 6mb strictly on image upload routes.
app.use((req, res, next) => (req.method === 'POST' && (req.path === '/api/claims/damage' || req.path === '/api/claims/extract') ? jsonUpload : jsonSmall)(req, res, next));
app.use(rateLimit({ windowMs: 60_000, limit: 300, standardHeaders: true, legacyHeaders: false }));

const h = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);
function parse<S extends z.ZodTypeAny>(schema: S, data: unknown): z.output<S> {
  const r = schema.safeParse(data);
  if (!r.success) throw new HttpError(400, 'Invalid request', r.error.flatten());
  return r.data;
}

const requestHash = (payload: unknown) => createHash('sha256').update(stable(payload ?? null)).digest('hex');

/**
 * Atomic, single-transaction idempotency for DB-only mutations.
 * Reserves the key inside the same transaction as the write so crashes or concurrent retries never double-execute.
 */
async function idempotentTx<T extends Record<string, any>>(
  req: Request,
  scope: string,
  payload: unknown,
  fn: (c: PoolClient) => Promise<T>,
  opts: { required?: boolean } = {},
): Promise<T & { replayed?: true }> {
  const rawKey = req.header('idempotency-key');
  if (!rawKey) {
    if (opts.required !== false) throw new HttpError(400, 'Idempotency-Key header (min 8 chars) is required');
    return await tx(fn);
  }
  if (rawKey.length < 8 || rawKey.length > 128) throw new HttpError(400, 'Idempotency-Key header must be 8-128 chars');
  const k = `${session(req).sub}:${rawKey}`;
  const reqHash = requestHash(payload);

  return await tx(async (c) => {
    const ins = await c.query(
      `INSERT INTO idempotency_keys(key,scope,response,status,request_hash)
       VALUES($1,$2,'{}','in_progress',$3) ON CONFLICT (key,scope) DO NOTHING RETURNING key`,
      [k, scope, reqHash],
    );
    if (!ins.rowCount) {
      const hit = (await c.query('SELECT response, status, request_hash FROM idempotency_keys WHERE key=$1 AND scope=$2 FOR UPDATE', [k, scope])).rows[0];
      if (hit.request_hash && hit.request_hash !== reqHash) throw new HttpError(409, 'Idempotency-Key reused with a different request payload');
      if (hit.status === 'in_progress') throw new HttpError(409, 'Request with this Idempotency-Key is already in progress');
      return { ...hit.response, replayed: true } as T & { replayed?: true };
    }
    const out = await fn(c);
    await c.query("UPDATE idempotency_keys SET response=$3, status='completed' WHERE key=$1 AND scope=$2", [k, scope, JSON.parse(JSON.stringify(out))]);
    return out;
  });
}

/**
 * Two-phase idempotency for mutations that call an external API (e.g., Vision) before committing.
 * Avoids holding a DB row lock during external HTTP calls while still blocking concurrent duplicate runs.
 */
async function reserveIdempotencyKey(req: Request, scope: string, payload: unknown) {
  const rawKey = req.header('idempotency-key');
  if (!rawKey || rawKey.length < 8 || rawKey.length > 128) throw new HttpError(400, 'Idempotency-Key header (min 8 chars) is required');
  const k = `${session(req).sub}:${rawKey}`;
  const reqHash = requestHash(payload);

  const ins = await pool.query(
    `INSERT INTO idempotency_keys(key,scope,response,status,request_hash)
     VALUES($1,$2,'{}','in_progress',$3) ON CONFLICT (key,scope) DO NOTHING RETURNING key`,
    [k, scope, reqHash],
  );
  if (!ins.rowCount) {
    const hit = (await pool.query('SELECT response, status, request_hash FROM idempotency_keys WHERE key=$1 AND scope=$2', [k, scope])).rows[0];
    if (hit?.request_hash && hit.request_hash !== reqHash) throw new HttpError(409, 'Idempotency-Key reused with a different request payload');
    if (!hit || hit.status === 'in_progress') throw new HttpError(409, 'Request with this Idempotency-Key is already in progress');
    return { replay: { ...hit.response, replayed: true } as any, key: k, scope };
  }
  return { replay: null, key: k, scope };
}

const mapPolicy = (r: any) => ({
  id: r.id, policyNumber: r.policy_number, productCode: r.product_code, productName: PRODUCTS[r.product_code as keyof typeof PRODUCTS]?.name,
  premiumPaise: r.premium_paise, sumInsuredPaise: r.sum_insured_paise, status: r.status, startsAt: r.starts_at, endsAt: r.ends_at, details: r.details, source: r.source, undoUntil: r.undo_until,
});
const mapClaim = (r: any) => ({
  id: r.id, policyId: r.policy_id, userId: r.user_id, userName: r.user_name, policyNumber: r.policy_number, kind: r.kind, status: r.status,
  claimedPaise: r.claimed_paise, payoutPaise: r.payout_paise, decision: r.decision, evidence: r.evidence, fraudScore: r.fraud_score,
  createdAt: r.created_at, decidedAt: r.decided_at, reviewedBy: r.reviewed_by, reviewNote: r.review_note,
});
const mapOffer = (r: any) => ({
  id: r.id, momentType: r.moment_type, productCode: r.product_code, premiumPaise: r.premium_paise, sumInsuredPaise: r.sum_insured_paise,
  language: r.language, message: r.message, rationale: r.rationale, pricing: r.pricing, generatedBy: r.generated_by, status: r.status, expiresAt: r.expires_at,
  experimentGroup: r.experiment_group ?? 'treatment',
  recoverySentAt: r.recovery_sent_at ?? null,
  recovered: !!r.recovered,
});
const CLAIM_SQL = `SELECT c.*, u.name AS user_name, p.policy_number FROM claims c JOIN users u ON u.id=c.user_id JOIN policies p ON p.id=c.policy_id`;

app.get('/api/health', h(async (_q, res) => {
  await pool.query('SELECT 1');
  res.json({
    ok: true,
    llm: config.anthropicKey ? 'claude' : 'templates',
    llmStats: { ...llmStats, fallbackRate: llmStats.attempts ? llmStats.fallbacks / llmStats.attempts : 0 },
  });
}));

/* ---------- Demo auth (disabled when DEMO_MODE=false; production would use Paytm SSO) ---------- */
app.get('/api/demo/users', h(async (_q, res) => {
  if (!config.demoMode) throw new HttpError(404, 'Not found');
  res.json((await pool.query('SELECT id,name,phone_masked,language,city,experiment_group FROM users ORDER BY id')).rows);
}));
app.post('/api/auth/demo', h(async (req, res) => {
  if (!config.demoMode) throw new HttpError(404, 'Not found');
  const b = parse(z.object({ role: z.enum(['customer', 'ops']), userId: z.string().optional() }), req.body);
  if (b.role === 'ops') return res.json({ token: signToken('ops-1', 'ops'), role: 'ops' });
  const u = await pool.query('SELECT id FROM users WHERE id=$1', [b.userId]);
  if (!u.rows[0]) throw new HttpError(404, 'Unknown demo user');
  res.json({ token: signToken(u.rows[0].id, 'customer'), role: 'customer' });
}));

/* ---------- Customer ---------- */
const customer = requireRole('customer');

async function spentLast30d(db: { query: PoolClient['query'] }, uid: string): Promise<number> {
  const r = await db.query("SELECT COALESCE(sum(premium_paise),0)::bigint AS n FROM policies WHERE user_id=$1 AND source='auto' AND status IN ('active','claimed') AND created_at > now() - interval '30 days'", [uid]);
  return Number(r.rows[0].n);
}

async function loadDetectContext(db: { query: PoolClient['query'] }, uid: string, now: Date, pre: ReturnType<typeof detectMoment>, meta: Record<string, any>) {
  // Run sequentially so callers passing a single transactional PoolClient avoid pg@9 pipelining deprecation.
  const consent = await db.query("SELECT granted FROM consents WHERE user_id=$1 AND purpose='personalised_offers' ORDER BY id DESC LIMIT 1", [uid]);
  const recent = await db.query("SELECT count(*)::int AS n FROM offers WHERE user_id=$1 AND created_at > now() - interval '24 hours'", [uid]);
  const declined = await db.query("SELECT 1 FROM offers WHERE user_id=$1 AND status='declined' AND moment_type=$2 AND created_at > now() - interval '7 days' LIMIT 1", [uid, pre.momentType ?? '']);
  const hasCover = pre.productCode
    ? ((await db.query(
        "SELECT 1 FROM policies WHERE user_id=$1 AND product_code=$2 AND status='active' AND (details->>'flightNo' IS NOT DISTINCT FROM $3) AND (details->>'device' IS NOT DISTINCT FROM $4) LIMIT 1",
        [uid, pre.productCode, meta.flightNo ?? null, meta.device ?? null],
      )).rowCount ?? 0) > 0
    : false;
  return {
    now,
    consentPersonalised: consent.rows[0]?.granted ?? false,
    offersLast24h: recent.rows[0].n,
    maxOffersPerDay: config.maxOffersPerDay,
    declinedSameMomentRecently: (declined.rowCount ?? 0) > 0,
    alreadyCovered: hasCover,
  };
}

/** One place that turns an offer into a policy: used by manual accept and by auto-protect. Debits the wallet, records consent, audits, all atomically. */
async function issuePolicy(c: PoolClient, o: any, meta: any, uid: string, source: 'manual' | 'auto') {
  const now = new Date();
  const travel = o.product_code === 'TRIP_DELAY';
  const ends = travel ? new Date(new Date(meta.departure).getTime() + 24 * 3600_000) : new Date(+now + 365 * 86400_000);
  const details = travel ? { flightNo: meta.flightNo, route: meta.route, departure: meta.departure } : { device: meta.device };
  const pid = newId('pol');
  const seq = Number((await c.query("SELECT nextval('policy_number_seq') AS n")).rows[0].n);
  const number = `MC-${now.getFullYear()}-${String(seq).padStart(6, '0')}`;
  await walletMove(c, uid, -o.premium_paise, 'premium', pid);
  const { journalId, split } = await postPremiumJournal(c, uid, Number(o.premium_paise), pid, false);
  await c.query("UPDATE offers SET status='accepted', recovered=(recovery_sent_at IS NOT NULL) WHERE id=$1", [o.id]);
  await c.query('INSERT INTO consents(user_id,purpose,granted,text_version) VALUES($1,$2,true,$3)', [uid, source === 'auto' ? 'auto_protect_purchase' : 'purchase_disclosure', 'v1']);
  const undoUntil = source === 'auto' ? new Date(+now + UNDO_MINUTES * 60_000) : null;
  const p = (await c.query(
    'INSERT INTO policies(id,policy_number,user_id,offer_id,product_code,premium_paise,sum_insured_paise,starts_at,ends_at,details,source,undo_until) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *',
    [pid, number, uid, o.id, o.product_code, o.premium_paise, o.sum_insured_paise, now, ends, details, source, undoUntil],
  )).rows[0];
  await audit(c, source === 'auto' ? 'auto-protect' : uid, source === 'auto' ? 'policy.auto_issued' : 'policy.issued', 'policy', pid, { offerId: o.id, premiumPaise: o.premium_paise, source, journalId, gstPaise: split.gstPaise });
  await enqueueOutbox(c, source === 'auto' ? 'policy.auto_issued' : 'policy.issued', 'policy', pid, { userId: uid, policyNumber: number, productCode: o.product_code, premiumPaise: Number(o.premium_paise), source, journalId });
  return p;
}

app.get('/api/me', customer, h(async (req, res) => {
  const uid = session(req).sub;
  const [u, c, p, cl, o, ap, spent, led] = await Promise.all([
    pool.query('SELECT id,name,phone_masked,language,city,kyc_status,wallet_paise,experiment_group FROM users WHERE id=$1', [uid]),
    pool.query("SELECT granted FROM consents WHERE user_id=$1 AND purpose='personalised_offers' ORDER BY id DESC LIMIT 1", [uid]),
    pool.query('SELECT * FROM policies WHERE user_id=$1 ORDER BY created_at DESC', [uid]),
    pool.query(`${CLAIM_SQL} WHERE c.user_id=$1 ORDER BY c.created_at DESC`, [uid]),
    pool.query("SELECT * FROM offers WHERE user_id=$1 AND status='shown' AND expires_at > now() ORDER BY created_at DESC LIMIT 3", [uid]),
    pool.query('SELECT enabled, monthly_cap_paise FROM auto_protect WHERE user_id=$1', [uid]),
    spentLast30d(pool, uid),
    pool.query('SELECT delta_paise, reason, balance_paise, created_at FROM wallet_ledger WHERE user_id=$1 ORDER BY id DESC LIMIT 8', [uid]),
  ]);
  res.json({
    user: u.rows[0], consentPersonalised: c.rows[0]?.granted ?? false, policies: p.rows.map(mapPolicy), claims: cl.rows.map(mapClaim), openOffers: o.rows.map(mapOffer),
    autoProtect: { enabled: ap.rows[0]?.enabled ?? false, monthlyCapPaise: ap.rows[0]?.monthly_cap_paise ?? 50000, spent30dPaise: spent },
    ledger: led.rows,
  });
}));

app.post('/api/consents', customer, h(async (req, res) => {
  const b = parse(z.object({ purpose: z.literal('personalised_offers'), granted: z.boolean() }), req.body);
  const uid = session(req).sub;
  await tx(async (c) => {
    await c.query('INSERT INTO consents(user_id,purpose,granted) VALUES($1,$2,$3)', [uid, b.purpose, b.granted]);
    await audit(c, uid, 'consent.recorded', 'user', uid, b);
  });
  res.json({ ok: true, ...b });
}));

/** The core pipeline: payment event -> moment detection -> pricing -> grounded offer -> atomic audit (+ optional auto-protect). */
app.post('/api/transactions', customer, rateLimit({ windowMs: 60_000, limit: 60 }), h(async (req, res) => {
  const b = parse(z.object({
    merchant: z.string().min(2).max(80), category: z.enum(['flight', 'electronics', 'grocery', 'food', 'other']),
    amountRupees: z.number().positive().max(1_000_000), meta: z.record(z.any()).default({}),
  }), req.body);
  const uid = session(req).sub;
  const amountPaise = toPaise(b.amountRupees);
  const now = new Date();
  const user = (await pool.query('SELECT language FROM users WHERE id=$1', [uid])).rows[0];
  if (!user) throw new HttpError(404, 'User not found');

  // Step 1: Pre-check and generate LLM offer copy outside DB locks so we never block Postgres on external HTTP.
  const pre = detectMoment({ category: b.category, amountPaise, meta: b.meta }, { now, consentPersonalised: true, offersLast24h: 0, maxOffersPerDay: 99, declinedSameMomentRecently: false, alreadyCovered: false });
  const preCtx = await loadDetectContext(pool, uid, now, pre, b.meta);
  const preDetection = detectMoment({ category: b.category, amountPaise, meta: b.meta }, preCtx);

  let offerDraft: null | { pricing: ReturnType<typeof priceTravel>; message: any; generatedBy: string } = null;
  if (preDetection.eligible && preDetection.productCode) {
    const product = PRODUCTS[preDetection.productCode];
    const pricing = preDetection.productCode === 'TRIP_DELAY' ? priceTravel(amountPaise, b.meta) : priceDevice(amountPaise, b.meta);
    const w = await writeOffer({ lang: user.language, product, premium: pricing.premiumPaise / 100, sumInsured: pricing.sumInsuredPaise / 100, route: b.meta.route, flightNo: b.meta.flightNo, device: b.meta.device });
    offerDraft = { pricing, message: w.message, generatedBy: w.generatedBy };
  }

  // Step 2: Re-verify suppression rules, fatigue cap, and auto-protect spend cap inside a locked transaction.
  const out = await idempotentTx(req, 'create-transaction', b, async (c) => {
    const lockedUser = (await c.query('SELECT language, wallet_paise, experiment_group FROM users WHERE id=$1 FOR UPDATE', [uid])).rows[0];
    const experimentGroup = lockedUser.experiment_group ?? 'treatment';
    const settings = (await c.query('SELECT enabled, monthly_cap_paise FROM auto_protect WHERE user_id=$1 FOR UPDATE', [uid])).rows[0];
    const freshCtx = await loadDetectContext(c, uid, now, pre, b.meta);
    const detection = detectMoment({ category: b.category, amountPaise, meta: b.meta }, freshCtx);

    const txnId = newId('txn');
    await c.query('INSERT INTO transactions(id,user_id,merchant,category,amount_paise,meta) VALUES($1,$2,$3,$4,$5,$6)', [txnId, uid, b.merchant, b.category, amountPaise, b.meta]);
    await audit(c, uid, 'transaction.created', 'transaction', txnId, { category: b.category, amountPaise });
    if (detection.momentType) await audit(c, 'moment-engine', 'moment.detected', 'transaction', txnId, { momentType: detection.momentType, eligible: detection.eligible, suppressedBy: detection.suppressedBy });
    if (!detection.eligible || !detection.productCode || !detection.momentType) {
      if (detection.momentType) await audit(c, 'moment-engine', 'offer.suppressed', 'transaction', txnId, { reasons: detection.suppressedBy });
      return { transactionId: txnId, detection, offer: null, autoPolicy: null, autoNote: null as string | null, experimentGroup };
    }

    const product = PRODUCTS[detection.productCode];
    const draft = offerDraft ?? (() => {
      const pricing = detection.productCode === 'TRIP_DELAY' ? priceTravel(amountPaise, b.meta) : priceDevice(amountPaise, b.meta);
      return { pricing, message: templateOffer({ lang: lockedUser.language, product, premium: pricing.premiumPaise / 100, sumInsured: pricing.sumInsuredPaise / 100, route: b.meta.route, flightNo: b.meta.flightNo, device: b.meta.device }), generatedBy: 'template' };
    })();

    const offerId = newId('off');
    const rationale = { reasons: detection.reasons, pricingFactors: draft.pricing.breakdown };
    const r = await c.query(
      `INSERT INTO offers(id,user_id,transaction_id,moment_type,product_code,premium_paise,sum_insured_paise,language,message,rationale,pricing,generated_by,experiment_group,expires_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13, now() + interval '30 minutes') RETURNING *`,
      [offerId, uid, txnId, detection.momentType, detection.productCode, draft.pricing.premiumPaise, draft.pricing.sumInsuredPaise, lockedUser.language, draft.message, rationale, draft.pricing.breakdown, draft.generatedBy, experimentGroup],
    );
    await audit(c, 'offer-writer', 'offer.generated', 'offer', offerId, { productCode: detection.productCode, premiumPaise: draft.pricing.premiumPaise, generatedBy: draft.generatedBy });

    if (!settings?.enabled) return { transactionId: txnId, detection, offer: mapOffer(r.rows[0]), autoPolicy: null, autoNote: null as string | null, experimentGroup };
    const decision = decideAutoBuy({ enabled: true, monthlyCapPaise: Number(settings.monthly_cap_paise) }, await spentLast30d(c, uid), draft.pricing.premiumPaise, Number(lockedUser.wallet_paise));
    if (!decision.buy) return { transactionId: txnId, detection, offer: mapOffer(r.rows[0]), autoPolicy: null, autoNote: decision.reason, experimentGroup };
    const pol = await issuePolicy(c, r.rows[0], b.meta, uid, 'auto');
    return { transactionId: txnId, detection, offer: null, autoPolicy: mapPolicy(pol), autoNote: decision.reason, experimentGroup };
  }, { required: false });

  res.status(201).json(out);
}));

app.post('/api/offers/:id/accept', customer, h(async (req, res) => {
  const b = parse(z.object({ consentAccepted: z.literal(true) }), req.body);
  const uid = session(req).sub;
  res.json(await idempotentTx(req, 'accept-offer', { offerId: req.params.id, ...b }, async (c) => {
    const o = (await c.query('SELECT * FROM offers WHERE id=$1 AND user_id=$2 FOR UPDATE', [req.params.id, uid])).rows[0];
    if (!o) throw new HttpError(404, 'Offer not found');
    if (o.status !== 'shown') throw new HttpError(409, `Offer is already ${o.status}`);
    if (new Date(o.expires_at) < new Date()) throw new HttpError(410, 'Offer has expired');
    const t = (await c.query('SELECT meta FROM transactions WHERE id=$1', [o.transaction_id])).rows[0];
    const p = await issuePolicy(c, o, t.meta, uid, 'manual');
    return { policy: mapPolicy(p) };
  }));
}));

app.post('/api/offers/:id/decline', customer, h(async (req, res) => {
  const uid = session(req).sub;
  const out = await idempotentTx(req, 'decline-offer', { offerId: req.params.id }, async (c) => {
    const r = await c.query("UPDATE offers SET status='declined' WHERE id=$1 AND user_id=$2 AND status='shown' RETURNING id", [req.params.id, uid]);
    if (!r.rowCount) throw new HttpError(409, 'Offer cannot be declined');
    await audit(c, uid, 'offer.declined', 'offer', req.params.id);
    return { ok: true };
  }, { required: false });
  res.json(out);
}));

/* ---------- Grounded Conversational Policy Agent (read-only tools, no direct purchase) ---------- */
app.post('/api/agent/chat', customer, rateLimit({ windowMs: 60_000, limit: 60 }), h(async (req, res) => {
  const b = parse(AgentChatSchema, req.body);
  const uid = session(req).sub;

  const user = (await pool.query('SELECT name, language, experiment_group FROM users WHERE id=$1', [uid])).rows[0];
  if (!user) throw new HttpError(404, 'User not found');

  if (user.experiment_group === 'control') {
    return res.json({
      sessionId: b.sessionId ?? '',
      reply: HOLDOUT_REPLY,
      toolsUsed: ['holdout_suppressed'],
      citations: [],
      generatedBy: 'rules' as const,
      requiresExplicitConfirmation: false,
    });
  }

  let sessionId = b.sessionId;
  let linkedOfferId = b.offerId ?? null;
  if (sessionId) {
    const existing = (await pool.query('SELECT id, offer_id FROM agent_sessions WHERE id=$1 AND user_id=$2', [sessionId, uid])).rows[0];
    if (!existing) throw new HttpError(404, 'Agent session not found');
    linkedOfferId = linkedOfferId ?? existing.offer_id ?? null;
  } else {
    sessionId = newId('ags');
    await pool.query('INSERT INTO agent_sessions(id,user_id,offer_id,language) VALUES($1,$2,$3,$4)', [sessionId, uid, linkedOfferId, user.language]);
  }

  const [consent, offerRow, polRows] = await Promise.all([
    pool.query("SELECT granted FROM consents WHERE user_id=$1 AND purpose='personalised_offers' ORDER BY id DESC LIMIT 1", [uid]),
    linkedOfferId
      ? pool.query('SELECT id, product_code, premium_paise, sum_insured_paise, status FROM offers WHERE id=$1 AND user_id=$2', [linkedOfferId, uid])
      : pool.query("SELECT id, product_code, premium_paise, sum_insured_paise, status FROM offers WHERE user_id=$1 AND status='shown' ORDER BY created_at DESC LIMIT 1", [uid]),
    pool.query("SELECT policy_number, product_code, status FROM policies WHERE user_id=$1 AND status='active' ORDER BY created_at DESC LIMIT 5", [uid]),
  ]);

  const o = offerRow.rows[0];
  const out = await runPolicyAgent(b.message, {
    lang: user.language,
    userName: user.name,
    consentPersonalised: consent.rows[0]?.granted ?? false,
    offer: o ? { id: o.id, productCode: o.product_code, premiumPaise: Number(o.premium_paise), sumInsuredPaise: Number(o.sum_insured_paise), status: o.status } : null,
    activePolicies: polRows.rows.map((p) => ({ policyNumber: p.policy_number, productCode: p.product_code, status: p.status })),
  });

  await tx(async (c) => {
    await c.query('INSERT INTO agent_messages(session_id,role,content) VALUES($1,$2,$3)', [sessionId, 'user', b.message]);
    await c.query(
      'INSERT INTO agent_messages(session_id,role,content,tools_used,citations,generated_by,requires_explicit_confirmation) VALUES($1,$2,$3,$4,$5,$6,$7)',
      [sessionId, 'agent', out.reply, JSON.stringify(out.toolsUsed), JSON.stringify(out.citations), out.generatedBy, out.requiresExplicitConfirmation],
    );
    await c.query('UPDATE agent_sessions SET updated_at=now(), offer_id=COALESCE(offer_id,$2) WHERE id=$1', [sessionId, linkedOfferId]);
    await audit(
      c,
      uid,
      out.requiresExplicitConfirmation ? 'agent.purchase_refused' : 'agent.replied',
      'agent_session',
      sessionId!,
      { toolsUsed: out.toolsUsed, citations: out.citations, generatedBy: out.generatedBy, requiresExplicitConfirmation: out.requiresExplicitConfirmation },
    );
  });

  res.json({ sessionId, ...out });
}));

/* ---------- Abandoned-Offer Recovery ---------- */
app.get('/api/offers/abandoned', customer, h(async (req, res) => {
  const uid = session(req).sub;
  const rows = (await pool.query(
    `SELECT * FROM offers
     WHERE user_id=$1 AND status IN ('shown','expired') AND recovery_sent_at IS NULL
     ORDER BY created_at DESC LIMIT 5`,
    [uid],
  )).rows;
  res.json(rows.map(mapOffer));
}));

app.post('/api/offers/:id/recover', requireRole('customer', 'ops'), h(async (req, res) => {
  const s = session(req);
  const out = await tx(async (c) => {
    const o = (await c.query(
      `SELECT * FROM offers WHERE id=$1 AND ($2::text IS NULL OR user_id=$2) FOR UPDATE`,
      [req.params.id, s.role === 'customer' ? s.sub : null],
    )).rows[0];
    if (!o) throw new HttpError(404, 'Offer not found');
    if (o.status === 'accepted' || o.status === 'declined') throw new HttpError(409, `Cannot recover a ${o.status} offer`);
    if (o.recovery_sent_at) throw new HttpError(409, 'Recovery nudge already sent for this offer');

    const consent = await c.query("SELECT granted FROM consents WHERE user_id=$1 AND purpose='personalised_offers' ORDER BY id DESC LIMIT 1", [o.user_id]);
    if (!consent.rows[0]?.granted) throw new HttpError(403, 'User has not consented to personalised offers');

    const updated = (await c.query(
      `UPDATE offers
       SET recovery_sent_at=now(), status='shown', expires_at=GREATEST(expires_at, now() + interval '30 minutes')
       WHERE id=$1 RETURNING *`,
      [o.id],
    )).rows[0];
    await audit(c, s.sub, 'offer.recovery_sent', 'offer', o.id, { userId: o.user_id });
    await enqueueOutbox(c, 'offer.recovery_sent', 'offer', o.id, { userId: o.user_id, productCode: o.product_code });
    return { offer: mapOffer(updated) };
  });
  res.json(out);
}));

/* ---------- Invoice OCR Extraction (customer must verify before submitting claim) ---------- */
app.post('/api/claims/extract', customer, h(async (req, res) => {
  const b = parse(ExtractInvoiceSchema, req.body);
  if (!b.invoiceText?.trim() && !b.image) throw new HttpError(400, 'Provide either invoiceText or an invoice image');
  const uid = session(req).sub;
  if (b.policyId) {
    const p = await pool.query('SELECT id FROM policies WHERE id=$1 AND user_id=$2', [b.policyId, uid]);
    if (!p.rowCount) throw new HttpError(404, 'Policy not found');
  }
  const fileHash = b.image ? createHash('sha256').update(Buffer.from(b.image.base64, 'base64')).digest('hex') : null;
  const fileBytes = b.image ? Buffer.from(b.image.base64, 'base64').byteLength : 0;
  const extracted = await extractInvoice({ invoiceText: b.invoiceText, image: b.image });
  const docId = newId('doc');
  const data = {
    invoiceNumber: extracted.invoiceNumber,
    amountRupees: extracted.amountRupees,
    purchaseDate: extracted.purchaseDate,
  };
  await tx(async (c) => {
    await c.query(
      `INSERT INTO claim_documents(id,user_id,policy_id,document_type,file_hash,file_bytes,extracted_data,missing_fields,confidence,generated_by)
       VALUES($1,$2,$3,'repair_invoice',$4,$5,$6,$7,$8,$9)`,
      [docId, uid, b.policyId ?? null, fileHash, fileBytes, data, JSON.stringify(extracted.missingFields), extracted.confidence, extracted.generatedBy],
    );
    await audit(c, uid, 'claim_document.extracted', 'claim_document', docId, { missingFields: extracted.missingFields, confidence: extracted.confidence, generatedBy: extracted.generatedBy });
  });
  res.json({
    id: docId,
    documentType: 'repair_invoice',
    extracted: data,
    missingFields: extracted.missingFields,
    confidence: extracted.confidence,
    customerVerified: false,
    generatedBy: extracted.generatedBy,
  });
}));

async function createClaim(c: PoolClient, p: any, kind: 'parametric' | 'damage', claimedPaise: number, d: any, evidence: any, invoiceHash: string | null) {
  if (p.status !== 'active') throw new HttpError(409, `Policy is already ${p.status}`);
  const existingPaid = await c.query("SELECT 1 FROM claims WHERE policy_id=$1 AND status IN ('auto_approved','approved') LIMIT 1", [p.id]);
  if (existingPaid.rowCount) throw new HttpError(409, 'Policy already has an approved claim');

  const id = newId('clm');
  const auto = d.outcome === 'auto_approved';
  const r = await c.query(
    `INSERT INTO claims(id,policy_id,user_id,kind,status,claimed_paise,payout_paise,decision,evidence,fraud_score,invoice_hash,decided_at)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, $12) RETURNING id`,
    [id, p.id, p.user_id, kind, auto ? 'auto_approved' : 'pending_review', claimedPaise, auto ? d.payoutPaise : 0, d, evidence, d.fraudScore, invoiceHash, auto ? new Date() : null],
  );
  if (auto) {
    await c.query("UPDATE policies SET status='claimed' WHERE id=$1", [p.id]);
    if (d.payoutPaise > 0) {
      await walletMove(c, p.user_id, d.payoutPaise, 'claim payout', id);
      await postPayoutJournal(c, p.user_id, Number(d.payoutPaise), 'claim_payout_auto', id);
    }
  }
  await audit(c, 'claims-engine', auto ? 'claim.auto_approved' : 'claim.sent_to_review', 'claim', id, { kind, payoutPaise: d.payoutPaise, fraudScore: d.fraudScore });
  await enqueueOutbox(c, auto ? 'claim.auto_approved' : 'claim.pending_review', 'claim', id, { userId: p.user_id, policyId: p.id, kind, payoutPaise: Number(d.payoutPaise) });
  return (await c.query(`${CLAIM_SQL} WHERE c.id=$1`, [r.rows[0].id])).rows[0];
}
const policyView = (r: any): PolicyView => ({ status: r.status, startsAt: new Date(r.starts_at), endsAt: new Date(r.ends_at), createdAt: new Date(r.created_at), sumInsuredPaise: r.sum_insured_paise, details: r.details });

async function ingestFlightEvent(flightNo: string, delayMinutes: number, cancelled: boolean, userIdScope: string | null, actor: string) {
  return tx(async (c) => {
    const ev = (await c.query('INSERT INTO flight_events(flight_no,delay_minutes,cancelled) VALUES($1,$2,$3) RETURNING id, observed_at', [flightNo, delayMinutes, cancelled])).rows[0];
    await audit(c, actor, 'flight.event', 'flight', flightNo, { flightNo, delayMinutes, cancelled, eventId: Number(ev.id) });
    await enqueueOutbox(c, 'flight.event', 'flight', flightNo, { flightNo, delayMinutes, cancelled, eventId: Number(ev.id) });
    const pols = (await c.query("SELECT * FROM policies WHERE product_code='TRIP_DELAY' AND status='active' AND details->>'flightNo'=$1 AND ($2::text IS NULL OR user_id=$2) FOR UPDATE", [flightNo, userIdScope])).rows;
    const claims: any[] = [];
    const skipped: any[] = [];
    for (const p of pols) {
      const d = evaluateParametric(policyView(p), { flightNo, delayMinutes, cancelled, observedAt: new Date(ev.observed_at) });
      if (d.outcome === 'not_triggered') { skipped.push({ policyId: p.id, decision: d }); continue; }
      claims.push(mapClaim(await createClaim(c, p, 'parametric', d.payoutPaise, d, { source: 'flight-feed', delayMinutes, cancelled }, null)));
    }
    return { matchedPolicies: pols.length, claims, skipped };
  });
}

function verifyWebhookSignature(req: Request): boolean {
  const ts = req.header('x-webhook-timestamp');
  const sig = req.header('x-webhook-signature');
  const rawBody: string = (req as any).rawBody ?? '';
  if (!ts || !sig || !sig.startsWith('sha256=')) return false;
  const tsNum = Number(ts);
  if (!Number.isFinite(tsNum) || Math.abs(Date.now() / 1000 - tsNum) > 300) return false;
  const expected = 'sha256=' + createHmac('sha256', config.webhookSecret).update(`${ts}.${rawBody}`).digest('hex');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Production twin of /api/demo/flight-event: HMAC-SHA256 verified webhook with 5-minute replay window. */
app.post('/api/webhooks/flight-status', h(async (req, res) => {
  if (!verifyWebhookSignature(req)) throw new HttpError(401, 'Invalid or expired webhook signature');
  const b = parse(z.object({ flightNo: z.string().min(3), delayMinutes: z.number().int().min(0).max(1440), cancelled: z.boolean().default(false) }), req.body);
  res.json(await ingestFlightEvent(b.flightNo, b.delayMinutes, b.cancelled, null, 'flight-webhook'));
}));

/** Simulates the airline data feed. In production this is a webhook from an aviation data provider. */
app.post('/api/demo/flight-event', requireRole('customer', 'ops'), h(async (req, res) => {
  if (!config.demoMode) throw new HttpError(404, 'Not found');
  const b = parse(z.object({ flightNo: z.string().min(3), delayMinutes: z.number().int().min(0).max(1440), cancelled: z.boolean().default(false) }), req.body);
  const s = session(req);
  res.json(await ingestFlightEvent(b.flightNo, b.delayMinutes, b.cancelled, s.role === 'customer' ? s.sub : null, 'flight-feed'));
}));

app.post('/api/claims/damage', customer, h(async (req, res) => {
  const b = parse(z.object({
    policyId: z.string(), claimedRupees: z.number().positive().max(200000), description: z.string().min(3).max(600), incidentDate: z.string().datetime(),
    invoiceNumber: z.string().max(60).optional(),
    documentId: z.string().max(64).optional(),
    customerVerified: z.boolean().optional(),
    image: z.object({ mediaType: z.enum(['image/jpeg', 'image/png', 'image/webp']), base64: z.string().max(5_000_000) }).optional(),
  }), req.body);
  const uid = session(req).sub;
  if (b.documentId && b.customerVerified !== true) {
    throw new HttpError(400, 'Please verify the extracted invoice details before submitting your claim');
  }
  const imageHash = b.image ? createHash('sha256').update(Buffer.from(b.image.base64, 'base64')).digest('hex') : null;
  const imageBytes = b.image ? Buffer.from(b.image.base64, 'base64').byteLength : 0;
  const docRow = b.documentId
    ? (await pool.query('SELECT id, extracted_data FROM claim_documents WHERE id=$1 AND user_id=$2', [b.documentId, uid])).rows[0]
    : null;
  if (b.documentId && !docRow) throw new HttpError(404, 'Claim document not found');
  const resolvedInvoiceNumber = b.invoiceNumber || docRow?.extracted_data?.invoiceNumber || undefined;
  const invoiceHash = resolvedInvoiceNumber ? createHash('sha256').update(String(resolvedInvoiceNumber).trim().toLowerCase()).digest('hex') : null;
  const payloadFingerprint = { policyId: b.policyId, claimedRupees: b.claimedRupees, description: b.description, incidentDate: b.incidentDate, invoiceHash, imageHash, documentId: b.documentId ?? null };

  const reserved = await reserveIdempotencyKey(req, 'damage-claim', payloadFingerprint);
  if (reserved.replay) return res.json(reserved.replay);

  try {
    // Validate policy ownership and call Vision outside the write transaction.
    const exists = (await pool.query("SELECT id FROM policies WHERE id=$1 AND user_id=$2 AND product_code='DEVICE_SCREEN'", [b.policyId, uid])).rows[0];
    if (!exists) throw new HttpError(404, 'Device policy not found');
    const vision = b.image ? await analyseDamagePhoto(b.image.base64, b.image.mediaType) : null;

    const out = await tx(async (c) => {
      const pr = (await c.query("SELECT * FROM policies WHERE id=$1 AND user_id=$2 AND product_code='DEVICE_SCREEN' FOR UPDATE", [b.policyId, uid])).rows[0];
      if (!pr) throw new HttpError(404, 'Device policy not found');
      const dup = invoiceHash ? await c.query('SELECT 1 FROM claims WHERE invoice_hash=$1 LIMIT 1', [invoiceHash]) : { rowCount: 0 };
      const prior = await c.query('SELECT count(*)::int AS n FROM claims WHERE policy_id=$1', [pr.id]);
      const recent = await c.query("SELECT count(*)::int AS n FROM claims WHERE user_id=$1 AND created_at > now() - interval '30 days'", [uid]);
      const d = evaluateDamage(policyView(pr), {
        claimedPaise: toPaise(b.claimedRupees), description: b.description, incidentAt: new Date(b.incidentDate), invoiceHash, now: new Date(),
        hasImage: !!b.image, vision, priorClaimsOnPolicy: prior.rows[0].n, claimsByUserLast30d: recent.rows[0].n, duplicateInvoice: (dup.rowCount ?? 0) > 0,
      });
      // Raw image bytes are never persisted — only size, SHA-256 hash, and structured vision output.
      const evidence = { hasImage: !!b.image, imageBytes, imageHash, vision, description: b.description, documentId: b.documentId ?? null, customerVerified: !!b.customerVerified };
      const row = await createClaim(c, pr, 'damage', toPaise(b.claimedRupees), d, evidence, invoiceHash);
      if (b.documentId) {
        await c.query(
          'UPDATE claim_documents SET claim_id=$2, customer_verified=true, verified_at=now() WHERE id=$1 AND user_id=$3',
          [b.documentId, row.id, uid],
        );
      }
      const response = { claim: mapClaim(row) };
      await c.query("UPDATE idempotency_keys SET response=$3, status='completed' WHERE key=$1 AND scope=$2", [reserved.key, reserved.scope, JSON.parse(JSON.stringify(response))]);
      return response;
    });
    res.json(out);
  } catch (err) {
    await pool.query("DELETE FROM idempotency_keys WHERE key=$1 AND scope=$2 AND status='in_progress'", [reserved.key, reserved.scope]).catch(() => {});
    throw err;
  }
}));

app.get('/api/claims', customer, h(async (req, res) => {
  res.json((await pool.query(`${CLAIM_SQL} WHERE c.user_id=$1 ORDER BY c.created_at DESC`, [session(req).sub])).rows.map(mapClaim));
}));

app.post('/api/demo/reset', requireRole('customer'), h(async (req, res) => {
  if (!config.demoMode) throw new HttpError(404, 'Not found');
  const uid = session(req).sub;
  await tx(async (c) => {
    // Delete balanced journals touching this demo user so reconciliation stays at 0 paise drift after resets.
    await c.query('DELETE FROM ledger_entries WHERE journal_id IN (SELECT DISTINCT journal_id FROM ledger_entries WHERE account=$1)', [`user_wallet:${uid}`]);
    for (const t of ['claim_documents', 'agent_sessions', 'claims', 'policies', 'offers', 'transactions', 'wallet_ledger', 'auto_protect']) await c.query(`DELETE FROM ${t} WHERE user_id=$1`, [uid]);
    await c.query('UPDATE users SET wallet_paise=1000000, experiment_group=$2 WHERE id=$1', [uid, holdoutGroup(uid)]);
    await audit(c, uid, 'demo.reset', 'user', uid);
  });
  res.json({ ok: true });
}));

app.get('/api/auto-protect', customer, h(async (req, res) => {
  const uid = session(req).sub;
  const r = (await pool.query('SELECT enabled, monthly_cap_paise FROM auto_protect WHERE user_id=$1', [uid])).rows[0];
  res.json({ enabled: r?.enabled ?? false, monthlyCapPaise: r?.monthly_cap_paise ?? 50000, spent30dPaise: await spentLast30d(pool, uid) });
}));
app.put('/api/auto-protect', customer, h(async (req, res) => {
  const b = parse(z.object({ enabled: z.boolean(), monthlyCapRupees: z.number().int().min(CAP_MIN_RUPEES).max(CAP_MAX_RUPEES) }), req.body);
  const uid = session(req).sub;
  await tx(async (c) => {
    await c.query(`INSERT INTO auto_protect(user_id,enabled,monthly_cap_paise,updated_at) VALUES($1,$2,$3,now())
                   ON CONFLICT (user_id) DO UPDATE SET enabled=$2, monthly_cap_paise=$3, updated_at=now()`, [uid, b.enabled, toPaise(b.monthlyCapRupees)]);
    await c.query('INSERT INTO consents(user_id,purpose,granted,text_version) VALUES($1,$2,$3,$4)', [uid, 'auto_protect', b.enabled, 'v1']);
    await audit(c, uid, 'autoprotect.updated', 'user', uid, b);
  });
  res.json({ ok: true, ...b });
}));

/** 10-minute undo for auto-purchased covers, with a full refund to the wallet. Blocked if a claim is open or approved. */
app.post('/api/policies/:id/undo', customer, h(async (req, res) => {
  const uid = session(req).sub;
  const out = await idempotentTx(req, 'undo-policy', { policyId: req.params.id }, async (c) => {
    const p = (await c.query('SELECT * FROM policies WHERE id=$1 AND user_id=$2 FOR UPDATE', [req.params.id, uid])).rows[0];
    if (!p) throw new HttpError(404, 'Policy not found');
    if (p.source !== 'auto') throw new HttpError(409, 'Only auto-protect covers can be undone');
    if (p.status !== 'active') throw new HttpError(409, `Policy is already ${p.status}`);
    if (!p.undo_until || new Date(p.undo_until) < new Date()) throw new HttpError(410, 'The undo window has passed');
    const openClaim = await c.query("SELECT 1 FROM claims WHERE policy_id=$1 AND status IN ('pending_review','approved','auto_approved') LIMIT 1", [p.id]);
    if (openClaim.rowCount) throw new HttpError(409, 'Cannot undo a policy with an open or approved claim');
    await c.query("UPDATE policies SET status='cancelled' WHERE id=$1", [p.id]);
    const walletPaise = await walletMove(c, uid, p.premium_paise, 'refund (undo)', p.id);
    const { journalId } = await postPremiumJournal(c, uid, Number(p.premium_paise), p.id, true);
    await audit(c, uid, 'policy.undone', 'policy', p.id, { refundPaise: p.premium_paise, journalId });
    await enqueueOutbox(c, 'policy.undone', 'policy', p.id, { userId: uid, refundPaise: Number(p.premium_paise), journalId });
    return { ok: true, walletPaise };
  }, { required: false });
  res.json(out);
}));

/* ---------- Ops console ---------- */
const ops = requireRole('ops');

app.get('/api/ops/claims', ops, h(async (req, res) => {
  const status = typeof req.query.status === 'string' ? req.query.status : null;
  res.json((await pool.query(`${CLAIM_SQL} WHERE ($1::text IS NULL OR c.status=$1) ORDER BY c.created_at DESC LIMIT 100`, [status])).rows.map(mapClaim));
}));

app.post('/api/ops/claims/:id/review', ops, h(async (req, res) => {
  const b = parse(z.object({ decision: z.enum(['approve', 'reject']), note: z.string().min(5).max(500) }), req.body);
  const reviewer = session(req).sub;
  const out = await idempotentTx(req, 'review-claim', { claimId: req.params.id, ...b }, async (c) => {
    const cl = (await c.query('SELECT * FROM claims WHERE id=$1 FOR UPDATE', [req.params.id])).rows[0];
    if (!cl) throw new HttpError(404, 'Claim not found');
    if (cl.status !== 'pending_review') throw new HttpError(409, `Claim is already ${cl.status}`);
    const approve = b.decision === 'approve';
    await c.query('UPDATE claims SET status=$2, payout_paise=$3, decided_at=now(), reviewed_by=$4, review_note=$5 WHERE id=$1', [cl.id, approve ? 'approved' : 'rejected', approve ? cl.decision.payoutPaise : 0, reviewer, b.note]);
    if (approve) {
      await c.query("UPDATE policies SET status='claimed' WHERE id=$1", [cl.policy_id]);
      if (cl.decision.payoutPaise > 0) {
        await walletMove(c, cl.user_id, cl.decision.payoutPaise, 'claim payout (reviewed)', cl.id);
        await postPayoutJournal(c, cl.user_id, Number(cl.decision.payoutPaise), 'claim_payout_reviewed', cl.id);
      }
    }
    await audit(c, reviewer, approve ? 'claim.approved_by_human' : 'claim.rejected_by_human', 'claim', cl.id, { note: b.note, systemProposed: cl.decision.proposed });
    await enqueueOutbox(c, approve ? 'claim.approved' : 'claim.rejected', 'claim', cl.id, { userId: cl.user_id, policyId: cl.policy_id, payoutPaise: approve ? Number(cl.decision.payoutPaise) : 0 });
    return mapClaim((await c.query(`${CLAIM_SQL} WHERE c.id=$1`, [cl.id])).rows[0]);
  }, { required: false });
  res.json(out);
}));

app.post('/api/ops/experiments/assign', ops, h(async (req, res) => {
  const b = parse(z.object({ userId: z.string().min(2), group: z.enum(['treatment', 'control']) }), req.body);
  const reviewer = session(req).sub;
  await tx(async (c) => {
    const r = await c.query('UPDATE users SET experiment_group=$2 WHERE id=$1 RETURNING id', [b.userId, b.group]);
    if (!r.rowCount) throw new HttpError(404, 'User not found');
    await audit(c, reviewer, 'experiment.assigned', 'user', b.userId, b);
  });
  res.json({ ok: true, ...b });
}));

app.get('/api/ops/metrics', ops, h(async (_req, res) => {
  const q = (s: string) => pool.query(s).then((r) => r.rows);
  const [[tx_], [det], [off], [pol], cl, bt, [exp], [rec], [ag], [doc]] = await Promise.all([
    q('SELECT count(*)::int AS n FROM transactions'),
    q("SELECT count(*)::int AS n FROM audit_log WHERE action='moment.detected'"),
    q("SELECT count(*)::int AS shown, count(*) FILTER (WHERE status='accepted')::int AS accepted, count(*) FILTER (WHERE status='declined')::int AS declined FROM offers"),
    q("SELECT count(*) FILTER (WHERE status<>'cancelled')::int AS n, COALESCE(sum(premium_paise) FILTER (WHERE status<>'cancelled'),0)::bigint AS gwp, count(*) FILTER (WHERE source='auto' AND status<>'cancelled')::int AS auto, count(*) FILTER (WHERE status='cancelled')::int AS undone FROM policies"),
    q("SELECT status, count(*)::int AS n, COALESCE(sum(payout_paise),0)::bigint AS payout, COALESCE(avg(EXTRACT(EPOCH FROM (decided_at - created_at))),0)::float AS tat FROM claims GROUP BY status"),
    q("SELECT o.moment_type, count(*)::int AS offers, count(*) FILTER (WHERE o.status='accepted')::int AS accepted FROM offers o GROUP BY o.moment_type"),
    q(`SELECT
         count(*) FILTER (WHERE experiment_group='treatment')::int AS t_off,
         count(*) FILTER (WHERE experiment_group='treatment' AND status='accepted')::int AS t_acc,
         count(*) FILTER (WHERE experiment_group='control')::int AS c_off,
         count(*) FILTER (WHERE experiment_group='control' AND status='accepted')::int AS c_acc
       FROM offers`),
    q("SELECT count(*) FILTER (WHERE recovery_sent_at IS NOT NULL)::int AS nudges, count(*) FILTER (WHERE recovered)::int AS recovered FROM offers"),
    q(`SELECT
         (SELECT count(*)::int FROM agent_sessions) AS sessions,
         (SELECT count(*)::int FROM agent_messages) AS messages,
         (SELECT count(*)::int FROM agent_messages WHERE requires_explicit_confirmation=true) AS refused`),
    q("SELECT count(*)::int AS extracted, count(*) FILTER (WHERE customer_verified)::int AS verified FROM claim_documents"),
  ]);
  const [sup] = await q("SELECT count(*)::int AS n FROM audit_log WHERE action='offer.suppressed'");
  const claimsTotal = cl.reduce((a, r) => a + r.n, 0);
  const auto = cl.find((r) => r.status === 'auto_approved')?.n ?? 0;
  const decided = cl.filter((r) => r.status !== 'pending_review').reduce((a, r) => a + r.n, 0);
  const payouts = cl.filter((r) => ['auto_approved', 'approved'].includes(r.status)).reduce((a, r) => a + Number(r.payout), 0);
  const gwp = Number(pol.gwp);
  const tRate = exp.t_off ? exp.t_acc / exp.t_off : 0;
  const cRate = exp.c_off ? exp.c_acc / exp.c_off : 0;
  res.json({
    funnel: { transactions: tx_.n, momentsDetected: det.n, offersShown: off.shown, policiesSold: pol.n, claims: claimsTotal },
    conversion: off.shown ? off.accepted / off.shown : 0, offersDeclined: off.declined, suppressedOffers: sup.n,
    grossPremiumPaise: gwp, commissionPaise: Math.round(gwp * config.commissionRate), payoutsPaise: payouts, lossRatio: gwp ? payouts / gwp : 0,
    claims: { total: claimsTotal, autoApproved: auto, autoRate: decided ? auto / decided : 0, pendingReview: cl.find((r) => r.status === 'pending_review')?.n ?? 0, avgAutoDecisionSeconds: cl.find((r) => r.status === 'auto_approved')?.tat ?? 0 },
    byMoment: bt,
    autoProtect: { policies: pol.auto, undone: pol.undone },
    experiments: {
      treatmentOffers: exp.t_off,
      treatmentAccepted: exp.t_acc,
      treatmentRate: tRate,
      controlOffers: exp.c_off,
      controlAccepted: exp.c_acc,
      controlRate: cRate,
      incrementalLiftPct: Math.round((tRate - cRate) * 1000) / 10,
    },
    recovery: { nudgesSent: rec.nudges, recovered: rec.recovered },
    agent: { sessions: ag.sessions, messages: ag.messages, purchaseRefused: ag.refused },
    ocr: { documentsExtracted: doc.extracted, documentsVerified: doc.verified },
    llm: { ...llmStats, fallbackRate: llmStats.attempts ? llmStats.fallbacks / llmStats.attempts : 0 },
  });
}));

app.get('/api/ops/audit', ops, h(async (req, res) => {
  const limit = Math.min(Number(req.query.limit ?? 40), 200);
  res.json((await pool.query('SELECT id,actor,action,entity,entity_id,payload,ts,hash,chain_id FROM audit_log ORDER BY id DESC LIMIT $1', [limit])).rows);
}));
app.get('/api/ops/audit/verify', ops, h(async (_req, res) => { res.json(await verifyChain(pool)); }));
app.get('/api/ops/reconcile', ops, h(async (_req, res) => { res.json(await reconcileLedger(pool)); }));
app.get('/api/ops/health/metrics', ops, h(async (_req, res) => {
  const [outbox, recon, claimStats, auditCount] = await Promise.all([
    outboxStats(pool),
    reconcileLedger(pool),
    pool.query("SELECT status, count(*)::int AS n FROM claims GROUP BY status").then((r) => r.rows),
    pool.query('SELECT count(*)::int AS entries, count(DISTINCT chain_id)::int AS shards FROM audit_log').then((r) => r.rows[0]),
  ]);
  const totalClaims = claimStats.reduce((a, r) => a + r.n, 0);
  const autoApproved = claimStats.find((r) => r.status === 'auto_approved')?.n ?? 0;
  const decided = claimStats.filter((r) => r.status !== 'pending_review').reduce((a, r) => a + r.n, 0);
  res.json({
    ...obsSnapshot(),
    llm: { ...llmStats, fallbackRate: llmStats.attempts ? llmStats.fallbacks / llmStats.attempts : 0 },
    outbox,
    claims: { total: totalClaims, autoApproved, autoApproveRate: decided ? autoApproved / decided : 0, pendingReview: claimStats.find((r) => r.status === 'pending_review')?.n ?? 0 },
    reconciliation: { ok: recon.ok, driftPaise: recon.driftPaise, unbalancedJournals: recon.unbalancedJournals.length, journals: recon.journals },
    audit: { entries: Number(auditCount.entries), shards: Number(auditCount.shards) },
  });
}));

app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, details: err.details });
  if (err?.type === 'entity.too.large' || err?.status === 413) return res.status(413).json({ error: 'Request payload too large' });
  if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON body' });
  if (err?.code === '23505') return res.status(409).json({ error: 'Duplicate request' });
  if (err?.code === '23514') return res.status(409).json({ error: 'Constraint violation' });
  console.error(err);
  res.status(500).json({ error: 'Internal error' });
});
