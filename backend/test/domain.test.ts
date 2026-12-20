import { describe, expect, test } from 'bun:test';
import { detectMoment, type DetectCtx } from '../src/domain/moments';
import { priceDevice, priceTravel } from '../src/domain/pricing';
import { evaluateDamage, evaluateParametric, type PolicyView } from '../src/domain/claims';
import { templateOffer, validateOffer } from '../src/domain/offerWriter';
import { PRODUCTS } from '../src/domain/products';
import { computeHash, stable } from '../src/lib/audit';
import { decideAutoBuy } from '../src/domain/autoProtect';
import { holdoutGroup } from '../src/domain/experiments';
import { validateConfig } from '../src/config';

const now = new Date('2026-12-19T10:00:00Z');
const ctx = (o: Partial<DetectCtx> = {}): DetectCtx => ({ now, consentPersonalised: true, offersLast24h: 0, maxOffersPerDay: 3, declinedSameMomentRecently: false, alreadyCovered: false, ...o });
const flight = { category: 'flight', amountPaise: 8450_00, meta: { route: 'BLR-DEL', flightNo: '6E-204', departure: '2026-12-22T06:00:00Z' } };

describe('holdout assignment', () => {
  test('is stable and keeps about one in ten customers out of the agent', () => {
    expect(holdoutGroup('u_aarav')).toBe('treatment');
    expect(holdoutGroup('u_lakshmi')).toBe('control');
    expect(holdoutGroup('u_lakshmi')).toBe(holdoutGroup('u_lakshmi'));
    let control = 0;
    for (let i = 0; i < 1000; i++) if (holdoutGroup(`user_${i}`) === 'control') control++;
    expect(control).toBeGreaterThan(70);
    expect(control).toBeLessThan(140);
  });
});

describe('moment detection', () => {
  test('flight booking creates travel moment', () => {
    const d = detectMoment(flight, ctx());
    expect(d.eligible).toBe(true);
    expect(d.productCode).toBe('TRIP_DELAY');
  });
  test('groceries create no moment', () => expect(detectMoment({ category: 'grocery', amountPaise: 640_00, meta: {} }, ctx()).momentType).toBeNull());
  test('no consent suppresses the offer', () => {
    const d = detectMoment(flight, ctx({ consentPersonalised: false }));
    expect(d.eligible).toBe(false);
    expect(d.suppressedBy[0]).toContain('consented');
  });
  test('fatigue cap, recent decline and existing cover suppress', () => {
    expect(detectMoment(flight, ctx({ offersLast24h: 3 })).eligible).toBe(false);
    expect(detectMoment(flight, ctx({ declinedSameMomentRecently: true })).eligible).toBe(false);
    expect(detectMoment(flight, ctx({ alreadyCovered: true })).eligible).toBe(false);
  });
  test('imminent departure is not offered', () => {
    expect(detectMoment({ ...flight, meta: { ...flight.meta, departure: '2026-12-19T11:00:00Z' } }, ctx()).momentType).toBeNull();
  });
});

describe('pricing', () => {
  test('travel premium is inside the micro-cover band and explained', () => {
    const p = priceTravel(8450_00, flight.meta);
    expect(p.premiumPaise).toBeGreaterThanOrEqual(49_00);
    expect(p.premiumPaise).toBeLessThanOrEqual(500_00);
    expect(p.breakdown.factors.length).toBe(3);
  });
  test('winter fog loads Delhi routes', () => {
    const winter = priceTravel(8450_00, flight.meta).breakdown.rawPremium;
    const summer = priceTravel(8450_00, { ...flight.meta, departure: '2026-06-22T06:00:00Z' }).breakdown.rawPremium;
    expect(winter).toBeGreaterThan(summer);
  });
  test('device premium is capped and cover limited', () => {
    const p = priceDevice(79900_00, { device: 'Apple iPhone 16' });
    expect(p.sumInsuredPaise).toBe(15000_00);
    expect(p.premiumPaise).toBeLessThanOrEqual(500_00);
  });
});

const policy = (o: Partial<PolicyView> = {}): PolicyView => ({
  status: 'active', startsAt: new Date('2026-12-19T10:00:00Z'), endsAt: new Date('2026-12-23T06:00:00Z'), createdAt: new Date('2026-12-19T10:00:00Z'),
  sumInsuredPaise: 3500_00, details: { flightNo: '6E-204', departure: '2026-12-22T06:00:00Z' }, ...o,
});
const ev = (o: any = {}) => ({ flightNo: '6E-204', delayMinutes: 150, cancelled: false, observedAt: new Date('2026-12-22T07:00:00Z'), ...o });

describe('parametric claims', () => {
  test('150 min delay pays 50% automatically', () => {
    const d = evaluateParametric(policy(), ev());
    expect(d.outcome).toBe('auto_approved');
    expect(d.payoutPaise).toBe(1750_00);
  });
  test('4h delay and cancellation pay in full', () => {
    expect(evaluateParametric(policy(), ev({ delayMinutes: 260 })).payoutPaise).toBe(3500_00);
    expect(evaluateParametric(policy(), ev({ cancelled: true, delayMinutes: 0 })).payoutPaise).toBe(3500_00);
  });
  test('short delay is not triggered', () => expect(evaluateParametric(policy(), ev({ delayMinutes: 45 })).outcome).toBe('not_triggered'));
  test('cover bought right before departure goes to a human', () => {
    const d = evaluateParametric(policy({ createdAt: new Date('2026-12-22T05:30:00Z'), startsAt: new Date('2026-12-22T05:30:00Z') }), ev());
    expect(d.outcome).toBe('pending_review');
  });
});

const dmg = (o: any = {}) => ({
  claimedPaise: 9000_00, description: 'Phone slipped and the screen cracked across the display', incidentAt: new Date('2026-12-20T10:00:00Z'), invoiceHash: 'x', now: new Date('2026-12-20T12:00:00Z'),
  hasImage: true, vision: { damageVisible: true }, priorClaimsOnPolicy: 0, claimsByUserLast30d: 0, duplicateInvoice: false, ...o,
});
const dpol = policy({ sumInsuredPaise: 15000_00, endsAt: new Date('2027-12-19T10:00:00Z'), details: { device: 'Apple iPhone' } });

describe('damage claims', () => {
  test('clean claim is auto-approved with 10% deductible', () => {
    const d = evaluateDamage(dpol, dmg());
    expect(d.outcome).toBe('auto_approved');
    expect(d.payoutPaise).toBe(8100_00);
  });
  test('excluded cause is never auto-rejected, it goes to a human', () => {
    const d = evaluateDamage(dpol, dmg({ description: 'Dropped my phone in water and it stopped working' }));
    expect(d.outcome).toBe('pending_review');
    expect(d.proposed).toBe('reject');
  });
  test('duplicate invoice with no photo raises risk above the review line', () => {
    const d = evaluateDamage(dpol, dmg({ duplicateInvoice: true, hasImage: false, vision: null }));
    expect(d.outcome).toBe('pending_review');
    expect(d.fraudScore).toBeGreaterThanOrEqual(0.7);
  });
});

describe('multilingual claims', () => {
  test('hindi and kannada screen damage is understood', () => {
    expect(evaluateDamage(dpol, dmg({ description: 'फोन गिर गया और स्क्रीन टूट गई है, दरार आ गई' })).checks.find((c) => c.id === 'peril')?.passed).toBe(true);
    expect(evaluateDamage(dpol, dmg({ description: 'ಫೋನ್ ಬಿದ್ದು ಸ್ಕ್ರೀನ್ ಒಡೆದು ಹೋಗಿದೆ' })).checks.find((c) => c.id === 'peril')?.passed).toBe(true);
  });
  test('hindi water damage is still excluded', () => {
    expect(evaluateDamage(dpol, dmg({ description: 'फोन पानी में गिर गया और स्क्रीन बंद हो गई' })).checks.find((c) => c.id === 'peril')?.passed).toBe(false);
  });
  test('negated exclusions do not falsely fail the peril check', () => {
    expect(evaluateDamage(dpol, dmg({ description: 'Screen cracked badly after a drop, no water damage and not stolen' })).checks.find((c) => c.id === 'peril')?.passed).toBe(true);
    expect(evaluateDamage(dpol, dmg({ description: 'स्क्रीन टूट गई, पानी नहीं लगा' })).checks.find((c) => c.id === 'peril')?.passed).toBe(true);
    expect(evaluateDamage(dpol, dmg({ description: 'No screen damage, just asking about policy' })).checks.find((c) => c.id === 'peril')?.passed).toBe(false);
  });
});

describe('offer guardrails', () => {
  const f = { lang: 'en' as const, product: PRODUCTS.TRIP_DELAY, premium: 135, sumInsured: 3500, route: 'BLR-DEL', flightNo: '6E-204' };
  test('templates always pass validation', () => expect(validateOffer(templateOffer(f), f)).toBe(true));
  test('rejects guarantees and wrong prices', () => {
    expect(validateOffer({ headline: 'Guaranteed payout', body: 'Pay ₹135', whyNow: 'now' }, f)).toBe(false);
    expect(validateOffer({ headline: 'Delay cover', body: 'Only ₹99 for ₹3,500 cover', whyNow: 'You booked a flight' }, f)).toBe(false);
  });
  test('rejects unwhitelisted single-digit numbers while allowing product ids', () => {
    expect(validateOffer({ headline: 'Delay cover', body: 'Pay ₹135 for 7-year protection up to ₹3,500', whyNow: 'You booked 6E-204' }, f)).toBe(false);
    expect(validateOffer({ headline: 'Delay cover', body: 'Pay ₹135 if flight 6E-204 is delayed 2 hours, up to ₹3,500', whyNow: 'You just booked 6E-204' }, f)).toBe(true);
    const df = { lang: 'en' as const, product: PRODUCTS.DEVICE_SCREEN, premium: 250, sumInsured: 15000, device: 'Apple iPhone 16' };
    expect(validateOffer({ headline: 'Screen cover', body: 'Cover your Apple iPhone 16 for ₹250 up to ₹15,000', whyNow: 'You bought Apple iPhone 16' }, df)).toBe(true);
    expect(validateOffer({ headline: 'Screen cover', body: 'Only ₹250 with 5% fee for up to ₹15,000', whyNow: 'You bought Apple iPhone 16' }, df)).toBe(false);
  });
  test('hindi and kannada templates include the price', () => {
    for (const lang of ['hi', 'kn'] as const) expect(templateOffer({ ...f, lang }).body).toContain('₹135');
  });
});

describe('audit chain', () => {
  test('stable stringify ignores key order, chain changes with prev hash', () => {
    expect(stable({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe(stable({ a: [2, { c: 2, d: 1 }], b: 1 }));
    expect(computeHash('a', { x: 1 })).not.toBe(computeHash('b', { x: 1 }));
  });
});

describe('auto-protect guardrails', () => {
  const on = { enabled: true, monthlyCapPaise: 500_00 };
  test('buys within cap and balance', () => expect(decideAutoBuy(on, 100_00, 162_00, 10000_00).buy).toBe(true));
  test('off means ask the user', () => expect(decideAutoBuy({ enabled: false, monthlyCapPaise: 500_00 }, 0, 162_00, 10000_00).buy).toBe(false));
  test('monthly cap is a hard stop', () => {
    const d = decideAutoBuy(on, 400_00, 162_00, 10000_00);
    expect(d.buy).toBe(false);
    expect(d.reason).toContain('cap');
  });
  test('low wallet falls back to asking', () => expect(decideAutoBuy(on, 0, 162_00, 100_00).buy).toBe(false));
});

describe('config security guard', () => {
  test('rejects default or weak AUTH_SECRET when DEMO_MODE is false', () => {
    expect(() => validateConfig({ demoMode: false, authSecret: 'dev-secret-change-me', webhookSecret: 'a-strong-webhook-secret-32chars' })).toThrow();
    expect(() => validateConfig({ demoMode: false, authSecret: 'short', webhookSecret: 'a-strong-webhook-secret-32chars' })).toThrow();
    expect(() => validateConfig({ demoMode: false, authSecret: 'a-strong-production-secret-32chars', webhookSecret: 'dev-webhook-secret-change-me' })).toThrow();
    expect(() => validateConfig({ demoMode: false, authSecret: 'a-strong-production-secret-32chars', webhookSecret: 'a-strong-webhook-secret-32chars' })).not.toThrow();
    expect(() => validateConfig({ demoMode: true, authSecret: 'dev-secret-change-me', webhookSecret: 'dev-webhook-secret-change-me' })).not.toThrow();
  });
});
