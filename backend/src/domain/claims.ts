import { DEDUCTIBLE, FLIGHT_THRESHOLDS } from './products';

export interface Check { id: string; label: string; passed: boolean; detail: string }
export interface Decision {
  outcome: 'auto_approved' | 'pending_review' | 'not_triggered';
  proposed: 'approve' | 'reject' | 'none';
  payoutPaise: number;
  fraudScore: number;
  checks: Check[];
  signals: { signal: string; weight: number }[];
  explanation: string;
}
export interface PolicyView {
  status: string; startsAt: Date; endsAt: Date; createdAt: Date; sumInsuredPaise: number; details: Record<string, any>;
}

const fmt = (paise: number) => '₹' + Math.round(paise / 100).toLocaleString('en-IN');

/** Parametric flight-delay claim: the data feed IS the claim. No forms, no fraud model needed, fully rule-based. */
export function evaluateParametric(p: PolicyView, ev: { flightNo: string; delayMinutes: number; cancelled: boolean; observedAt: Date }): Decision {
  const dep = new Date(p.details.departure);
  const checks: Check[] = [
    { id: 'active', label: 'Policy is active', passed: p.status === 'active', detail: `Status: ${p.status}` },
    { id: 'flight', label: 'Flight matches policy', passed: ev.flightNo === p.details.flightNo, detail: `${ev.flightNo} vs ${p.details.flightNo}` },
    { id: 'window', label: 'Event within cover window', passed: ev.observedAt >= p.startsAt && ev.observedAt <= p.endsAt, detail: 'Delay observed during the cover period' },
    { id: 'adverse', label: 'Cover bought 1h+ before departure', passed: +dep - +p.createdAt >= 3600_000, detail: 'Prevents buying cover after a delay is already visible' },
  ];
  const tier = ev.cancelled || ev.delayMinutes >= FLIGHT_THRESHOLDS.fullMin ? 1 : ev.delayMinutes >= FLIGHT_THRESHOLDS.partialMin ? 0.5 : 0;
  checks.push({ id: 'threshold', label: 'Delay crosses payout threshold', passed: tier > 0, detail: ev.cancelled ? 'Flight cancelled' : `${ev.delayMinutes} min delay (payout starts at ${FLIGHT_THRESHOLDS.partialMin})` });
  if (tier === 0 && checks.slice(0, 4).every((c) => c.passed)) {
    return { outcome: 'not_triggered', proposed: 'none', payoutPaise: 0, fraudScore: 0, checks, signals: [], explanation: `Delay of ${ev.delayMinutes} minutes is below the ${FLIGHT_THRESHOLDS.partialMin}-minute threshold, so no payout is due.` };
  }
  const eligible = checks.every((c) => c.passed);
  const payout = Math.round(p.sumInsuredPaise * tier);
  return eligible
    ? { outcome: 'auto_approved', proposed: 'approve', payoutPaise: payout, fraudScore: 0, checks, signals: [], explanation: `${ev.cancelled ? 'Flight cancelled' : `Delay of ${ev.delayMinutes} minutes`} triggers a ${tier === 1 ? 'full' : '50%'} payout of ${fmt(payout)}, paid automatically from official flight data.` }
    : { outcome: 'pending_review', proposed: 'reject', payoutPaise: payout, fraudScore: 0, checks, signals: [], explanation: `A policy rule failed (${checks.filter((c) => !c.passed).map((c) => c.label).join(', ')}). A human reviewer will confirm before any rejection is final.` };
}

export interface DamageInput {
  claimedPaise: number; description: string; incidentAt: Date; invoiceHash: string | null; now: Date;
  hasImage: boolean; vision: { damageVisible?: boolean; damageType?: string; confidence?: number } | null;
  priorClaimsOnPolicy: number; claimsByUserLast30d: number; duplicateInvoice: boolean;
}
// English plus Hindi and Kannada keywords, so dictated claims in the user's own language are understood.
const COVERED = /screen|display|glass|crack|shatter|touch|स्क्रीन|डिस्प्ले|कांच|काँच|शीशा|टूट|फूट|दरार|ಸ್ಕ್ರೀನ್|ಡಿಸ್ಪ್ಲೇ|ಗಾಜು|ಒಡೆ|ಬಿರುಕು/gi;
const EXCLUDED = /water|liquid|theft|stolen|lost|scratch|intentional|पानी|गीला|चोरी|खो गया|ನೀರು|ಕಳ್ಳತನ|ಕಳೆದು/gi;
const NEG_BEFORE = /(?:^|[\s,.;:!?])(no|not|without|never|none|zero|didn'?t|wasn'?t|isn'?t|बिना|नहीं|नही|ಇಲ್ಲ)\s+(?:\S+\s+){0,2}$/i;
const NEG_AFTER = /^\s*(?:\S+\s+){0,2}(नहीं|नही|अभाव|ಅಲ್ಲ|ಇಲ್ಲ)(?:$|[\s,.;:!?])/i;

/** Returns true if any regex match appears outside a short local negation window (e.g. "no water damage"). */
function hasUnnegatedMatch(text: string, pattern: RegExp): boolean {
  const re = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
  for (const m of text.matchAll(re)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    const before = text.slice(Math.max(0, start - 32), start);
    const after = text.slice(end, Math.min(text.length, end + 28));
    if (NEG_BEFORE.test(before) || NEG_AFTER.test(after)) continue;
    return true;
  }
  return false;
}

/**
 * Device damage claim. Rules decide eligibility, a transparent weighted score decides risk.
 * Hard rule: the system can auto-APPROVE, but it can never auto-REJECT. Rejections always go to a human.
 */
export function evaluateDamage(p: PolicyView, i: DamageInput): Decision {
  const hoursSincePurchase = (+i.incidentAt - +p.createdAt) / 3600_000;
  const coveredHit = hasUnnegatedMatch(i.description, COVERED);
  const excludedHit = hasUnnegatedMatch(i.description, EXCLUDED);
  const checks: Check[] = [
    { id: 'active', label: 'Policy is active', passed: p.status === 'active' && i.now <= p.endsAt, detail: `Status: ${p.status}` },
    { id: 'period', label: 'Incident within cover period', passed: i.incidentAt >= p.startsAt && i.incidentAt <= p.endsAt, detail: 'Incident date checked against policy dates' },
    { id: 'peril', label: 'Damage type is covered', passed: coveredHit && !excludedHit, detail: excludedHit ? 'Description mentions an excluded cause' : coveredHit ? 'Screen damage is covered' : 'Could not identify covered screen damage' },
    { id: 'limit', label: 'Claim within cover amount', passed: i.claimedPaise <= p.sumInsuredPaise, detail: `Claimed ${fmt(i.claimedPaise)} vs cover ${fmt(p.sumInsuredPaise)}` },
  ];
  const signals: { signal: string; weight: number }[] = [];
  if (hoursSincePurchase < 24) signals.push({ signal: 'Claim within 24h of buying cover', weight: 0.25 });
  if (i.claimedPaise > 0.9 * p.sumInsuredPaise) signals.push({ signal: 'Claim is above 90% of cover amount', weight: 0.15 });
  if (!i.hasImage) signals.push({ signal: 'No photo evidence', weight: 0.2 });
  if (i.description.trim().length < 15) signals.push({ signal: 'Very short description', weight: 0.1 });
  if (i.duplicateInvoice) signals.push({ signal: 'Invoice already used in another claim', weight: 0.5 });
  if (i.priorClaimsOnPolicy > 0) signals.push({ signal: 'Policy already has a claim', weight: 0.3 });
  if (i.claimsByUserLast30d >= 2) signals.push({ signal: 'Several claims by this user in 30 days', weight: 0.2 });
  if (i.vision && i.vision.damageVisible === false) signals.push({ signal: 'Photo does not show visible screen damage', weight: 0.4 });
  const fraudScore = Math.min(1, Math.round(signals.reduce((a, s) => a + s.weight, 0) * 100) / 100);

  const rulesOk = checks.every((c) => c.passed);
  const payout = Math.round(Math.min(i.claimedPaise, p.sumInsuredPaise) * (1 - DEDUCTIBLE));
  if (rulesOk && fraudScore < 0.35) {
    return { outcome: 'auto_approved', proposed: 'approve', payoutPaise: payout, fraudScore, checks, signals, explanation: `All policy checks passed and risk score ${fraudScore} is low. Payout ${fmt(payout)} (claim minus ${DEDUCTIBLE * 100}% deductible) is released instantly.` };
  }
  const proposed = !rulesOk || fraudScore >= 0.7 ? 'reject' : 'approve';
  const why = !rulesOk ? `Policy check failed: ${checks.filter((c) => !c.passed).map((c) => c.label).join(', ')}.` : `Risk score ${fraudScore} needs a second look: ${signals.map((s) => s.signal).join('; ')}.`;
  return { outcome: 'pending_review', proposed, payoutPaise: payout, fraudScore, checks, signals, explanation: `${why} Sent to a human reviewer; the system never rejects a claim on its own.` };
}
