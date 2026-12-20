import { toPaise } from '../lib/util';

export interface Pricing {
  sumInsuredPaise: number;
  premiumPaise: number;
  breakdown: { baseRate: number; sumInsuredRupees: number; factors: { name: string; value: number }[]; rawPremium: number; capped: string | null };
}
const roundTo = (n: number, step: number) => Math.round(n / step) * step;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const MIN_PREMIUM = 49, MAX_PREMIUM = 500;

const ROUTE_RISK: Record<string, number> = {
  'BLR-DEL': 1.1, 'DEL-BLR': 1.1, 'BLR-BOM': 1.05, 'BOM-BLR': 1.05, 'DEL-BOM': 1.25, 'BOM-DEL': 1.25, 'BLR-HYD': 0.9, 'HYD-BLR': 0.9,
};
const AIRLINE_RISK: Record<string, number> = { '6E': 1.0, AI: 1.15, UK: 0.95, SG: 1.2, QP: 1.0 };
const BRAND_RISK: Record<string, number> = { apple: 0.9, samsung: 1.0, oneplus: 1.05, xiaomi: 1.15 };

function finish(baseRate: number, si: number, factors: { name: string; value: number }[]): Pricing {
  const raw = si * baseRate * factors.reduce((a, f) => a * f.value, 1);
  const premium = Math.round(clamp(raw, MIN_PREMIUM, MAX_PREMIUM));
  const capped = raw < MIN_PREMIUM ? 'raised to minimum premium' : raw > MAX_PREMIUM ? 'capped at maximum premium' : null;
  return { sumInsuredPaise: toPaise(si), premiumPaise: toPaise(premium), breakdown: { baseRate, sumInsuredRupees: si, factors, rawPremium: Math.round(raw * 100) / 100, capped } };
}

/** Transparent, explainable pricing: every multiplier is shown to the user and to the regulator. */
export function priceTravel(amountPaise: number, meta: { route?: string; flightNo?: string; departure?: string }): Pricing {
  const fare = amountPaise / 100;
  const si = clamp(roundTo(fare * 0.4, 500), 2000, 10000);
  const route = ROUTE_RISK[meta.route ?? ''] ?? 1.1;
  const airline = AIRLINE_RISK[(meta.flightNo ?? '').slice(0, 2).toUpperCase()] ?? 1.1;
  const month = meta.departure ? new Date(meta.departure).getUTCMonth() : 5;
  const winterFog = (meta.route ?? '').includes('DEL') && [11, 0, 1].includes(month) ? 1.2 : 1;
  return finish(0.035, si, [
    { name: `Route delay history (${meta.route ?? 'n/a'})`, value: route },
    { name: `Airline on-time record (${(meta.flightNo ?? '').slice(0, 2) || 'n/a'})`, value: airline },
    { name: 'Winter fog season at Delhi', value: winterFog },
  ]);
}
export function priceDevice(amountPaise: number, meta: { device?: string }): Pricing {
  const price = amountPaise / 100;
  const si = clamp(roundTo(price * 0.25, 500), 2000, 15000);
  const brand = (meta.device ?? '').split(' ')[0].toLowerCase();
  return finish(0.03, si, [
    { name: `Repair-cost index (${brand || 'other'})`, value: BRAND_RISK[brand] ?? 1.2 },
    { name: 'Premium device, higher breakage exposure', value: price > 50000 ? 1.1 : 1 },
  ]);
}
