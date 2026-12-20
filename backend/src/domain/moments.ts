import type { MomentType, Product } from './products';

export interface Txn { category: string; amountPaise: number; meta: Record<string, any> }
export interface DetectCtx {
  now: Date;
  consentPersonalised: boolean;
  offersLast24h: number;
  maxOffersPerDay: number;
  declinedSameMomentRecently: boolean;
  alreadyCovered: boolean;
}
export interface Detection {
  momentType: MomentType | null;
  productCode: Product['code'] | null;
  eligible: boolean;
  reasons: string[];
  suppressedBy: string[];
}

const MIN_FLIGHT_PAISE = 2000_00;
const MIN_DEVICE_PAISE = 8000_00;

/**
 * Step 1 of the pipeline. Deterministic rules decide IF a risk moment exists; suppression rules decide
 * whether we are allowed to speak. Nudge, not pitch: consent, fatigue caps and cooldowns always win over revenue.
 */
export function detectMoment(t: Txn, ctx: DetectCtx): Detection {
  const d: Detection = { momentType: null, productCode: null, eligible: false, reasons: [], suppressedBy: [] };

  if (t.category === 'flight') {
    const dep = t.meta.departure ? new Date(t.meta.departure) : null;
    if (t.amountPaise < MIN_FLIGHT_PAISE) d.reasons.push('Flight fare below ₹2,000 minimum');
    else if (!dep || isNaN(+dep)) d.reasons.push('Missing departure time');
    else if (+dep - +ctx.now < 2 * 3600_000) d.reasons.push('Departure is less than 2 hours away');
    else {
      d.momentType = 'travel'; d.productCode = 'TRIP_DELAY';
      d.reasons.push('Flight booked with a future departure', `Route ${t.meta.route ?? 'unknown'}, fare ₹${Math.round(t.amountPaise / 100).toLocaleString('en-IN')}`);
    }
  } else if (t.category === 'electronics') {
    if (t.amountPaise < MIN_DEVICE_PAISE) d.reasons.push('Purchase below ₹8,000 minimum');
    else if (!t.meta.device) d.reasons.push('Device details missing');
    else {
      d.momentType = 'device'; d.productCode = 'DEVICE_SCREEN';
      d.reasons.push('High-value phone purchase', `Device ${t.meta.device}`);
    }
  } else {
    d.reasons.push(`No risk moment for category "${t.category}"`);
  }

  if (!d.momentType) return d;
  if (!ctx.consentPersonalised) d.suppressedBy.push('User has not consented to personalised offers');
  if (ctx.offersLast24h >= ctx.maxOffersPerDay) d.suppressedBy.push(`Fatigue cap: ${ctx.maxOffersPerDay} offers per 24h reached`);
  if (ctx.declinedSameMomentRecently) d.suppressedBy.push('User declined this cover type in the last 7 days');
  if (ctx.alreadyCovered) d.suppressedBy.push('User already holds active cover for this');
  d.eligible = d.suppressedBy.length === 0;
  return d;
}
