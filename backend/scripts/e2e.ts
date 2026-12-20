// Full-journey smoke test against a running API: bun scripts/e2e.ts
const API = process.env.API_URL ?? 'http://localhost:4000';
let ok = 0, bad = 0;
const RUN = Date.now().toString(36); // idempotency keys are remembered by the DB, so make them unique per run
const check = (name: string, cond: boolean, extra = '') => { cond ? ok++ : bad++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); };
async function call(method: string, path: string, token?: string, body?: any, headers: Record<string, string> = {}) {
  const r = await fetch(API + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: (await r.json()) as any };
}
const login = async (role: string, userId?: string) => (await call('POST', '/api/auth/demo', undefined, { role, userId })).data.token as string;
const days = (n: number) => new Date(Date.now() + n * 86400_000).toISOString();

const t = await login('customer', 'u_aarav');
const opsT = await login('ops');
await call('POST', '/api/demo/reset', t);

let r = await call('POST', '/api/transactions', t, { merchant: 'BigBasket', category: 'grocery', amountRupees: 640 });
check('grocery payment creates no offer', r.status === 201 && r.data.offer === null);

r = await call('POST', '/api/transactions', t, { merchant: 'IndiGo', category: 'flight', amountRupees: 8450, meta: { route: 'BLR-DEL', flightNo: '6E-204', departure: days(3) } });
const offer = r.data.offer;
check('flight booking creates a priced offer', !!offer && offer.premiumPaise >= 4900, `premium=${offer?.premiumPaise / 100} cover=${offer?.sumInsuredPaise / 100} by=${offer?.generatedBy}`);

check('accept requires idempotency key', (await call('POST', `/api/offers/${offer.id}/accept`, t, { consentAccepted: true })).status === 400);
const key = { 'idempotency-key': `e2e-accept-0001-${RUN}` };
const a1 = await call('POST', `/api/offers/${offer.id}/accept`, t, { consentAccepted: true }, key);
const a2 = await call('POST', `/api/offers/${offer.id}/accept`, t, { consentAccepted: true }, key);
check('policy issued once, replay is safe', a1.status === 200 && a2.data.replayed === true && a1.data.policy.id === a2.data.policy.id);
check('cannot accept twice with a new key', (await call('POST', `/api/offers/${offer.id}/accept`, t, { consentAccepted: true }, { 'idempotency-key': `e2e-accept-0002-${RUN}` })).status === 409);

r = await call('POST', '/api/demo/flight-event', t, { flightNo: '6E-204', delayMinutes: 45 });
check('45 min delay pays nothing', r.data.claims.length === 0 && r.data.skipped.length === 1);
r = await call('POST', '/api/demo/flight-event', t, { flightNo: '6E-204', delayMinutes: 185 });
check('185 min delay auto-pays 50%', r.data.claims[0]?.status === 'auto_approved' && r.data.claims[0].payoutPaise === a1.data.policy.sumInsuredPaise / 2, `payout=${r.data.claims[0]?.payoutPaise / 100}`);

r = await call('POST', '/api/transactions', t, { merchant: 'Apple Store', category: 'electronics', amountRupees: 79900, meta: { device: 'Apple iPhone 16' } });
check('phone purchase creates offer', !!r.data.offer);
const dev = (await call('POST', `/api/offers/${r.data.offer.id}/accept`, t, { consentAccepted: true }, { 'idempotency-key': `e2e-accept-0003-${RUN}` })).data.policy;
const body = (d: string, inv: string, img = true) => ({ policyId: dev.id, claimedRupees: 9000, description: d, incidentDate: new Date().toISOString(), invoiceNumber: inv, ...(img ? { image: { mediaType: 'image/png', base64: 'iVBORw0KGgo=' } } : {}) });
r = await call('POST', '/api/claims/damage', t, body('Phone slipped and the screen cracked across the display', 'INV-1001'), { 'idempotency-key': `e2e-claim-0001-${RUN}` });
check('damage claim returns an explained decision', !!r.data.claim?.decision?.explanation, `${r.data.claim?.status} score=${r.data.claim?.fraudScore}`);

const t2 = await login('customer', 'u_priya');
await call('POST', '/api/demo/reset', t2);
r = await call('POST', '/api/transactions', t2, { merchant: 'Croma', category: 'electronics', amountRupees: 45000, meta: { device: 'Samsung Galaxy S25' } });
check('hindi offer is generated', r.data.offer?.language === 'hi' && r.data.offer.message.body.includes('₹'));
const dev2 = (await call('POST', `/api/offers/${r.data.offer.id}/accept`, t2, { consentAccepted: true }, { 'idempotency-key': `e2e-accept-0004-${RUN}` })).data.policy;
r = await call('POST', '/api/claims/damage', t2, { policyId: dev2.id, claimedRupees: 8000, description: 'Phone fell in water and stopped working', incidentDate: new Date().toISOString() }, { 'idempotency-key': `e2e-claim-0002-${RUN}` });
check('excluded cause is held for human review, not rejected', r.data.claim.status === 'pending_review' && r.data.claim.decision.proposed === 'reject');
check('customer cannot use ops endpoints', (await call('GET', '/api/ops/claims', t2)).status === 403);
const q = await call('GET', '/api/ops/claims?status=pending_review', opsT);
const rv = await call('POST', `/api/ops/claims/${r.data.claim.id}/review`, opsT, { decision: 'reject', note: 'Water damage is excluded under the policy wording' });
check('ops reviews and finalises the claim', q.data.length >= 1 && rv.data.status === 'rejected');
check('cannot review twice', (await call('POST', `/api/ops/claims/${r.data.claim.id}/review`, opsT, { decision: 'approve', note: 'second attempt here' })).status === 409);

const t3 = await login('customer', 'u_rohan');
await call('POST', '/api/demo/reset', t3);
r = await call('POST', '/api/transactions', t3, { merchant: 'IndiGo', category: 'flight', amountRupees: 9000, meta: { route: 'BLR-BOM', flightNo: '6E-501', departure: days(4) } });
check('no consent means no offer', r.data.offer === null && r.data.detection.suppressedBy.length > 0);

// ---- Auto-protect, undo and wallet
const tl = await login('customer', 'u_lakshmi');
await call('POST', '/api/demo/reset', tl);
const wallet = async () => (await call('GET', '/api/me', tl)).data.user.wallet_paise as number;
const w0 = await wallet();
check('wallet starts at ₹10,000', w0 === 1000000);
check('cap outside ₹100 to ₹5,000 is rejected', (await call('PUT', '/api/auto-protect', tl, { enabled: true, monthlyCapRupees: 50 })).status === 400);
await call('PUT', '/api/auto-protect', tl, { enabled: true, monthlyCapRupees: 200 });
r = await call('POST', '/api/transactions', tl, { merchant: 'IndiGo', category: 'flight', amountRupees: 8450, meta: { route: 'BLR-DEL', flightNo: '6E-204', departure: days(3) } });
const auto = r.data.autoPolicy;
check('auto-protect buys cover without asking', auto?.source === 'auto' && r.data.offer === null, `premium=${auto?.premiumPaise / 100}`);
check('wallet is debited by the premium', (await wallet()) === w0 - auto.premiumPaise);
r = await call('POST', '/api/transactions', tl, { merchant: 'IndiGo', category: 'flight', amountRupees: 9000, meta: { route: 'BLR-BOM', flightNo: '6E-501', departure: days(4) } });
check('monthly cap stops auto-buy and asks instead', !!r.data.offer && r.data.autoPolicy === null && /cap/i.test(r.data.autoNote ?? ''), r.data.autoNote);
const u1 = await call('POST', `/api/policies/${auto.id}/undo`, tl);
check('undo refunds the premium in full', u1.status === 200 && (await wallet()) === w0);
check('undo cannot be repeated', (await call('POST', `/api/policies/${auto.id}/undo`, tl)).status === 409);
await call('PUT', '/api/auto-protect', tl, { enabled: true, monthlyCapRupees: 500 });
r = await call('POST', '/api/transactions', tl, { merchant: 'IndiGo', category: 'flight', amountRupees: 7000, meta: { route: 'BLR-HYD', flightNo: '6E-777', departure: days(2) } });
const pol3 = r.data.autoPolicy;
const wBefore = await wallet();
r = await call('POST', '/api/demo/flight-event', tl, { flightNo: '6E-777', delayMinutes: 200 });
check('claim payout lands in the wallet', r.data.claims[0]?.status === 'auto_approved' && (await wallet()) === wBefore + pol3.sumInsuredPaise / 2, `+${pol3.sumInsuredPaise / 200}`);
check('other users cannot undo your policy', (await call('POST', `/api/policies/${pol3.id}/undo`, t)).status === 404);

const m = (await call('GET', '/api/ops/metrics', opsT)).data;
check('metrics expose the business case', m.grossPremiumPaise > 0 && m.commissionPaise > 0, `conv=${(m.conversion * 100).toFixed(0)}% gwp=${m.grossPremiumPaise / 100} loss=${(m.lossRatio * 100).toFixed(0)}%`);
const v = (await call('GET', '/api/ops/audit/verify', opsT)).data;
check('audit hash chain verifies', v.ok === true, `${v.checked} entries`);
console.log(`\n${ok} passed, ${bad} failed`);
process.exit(bad ? 1 : 0);
