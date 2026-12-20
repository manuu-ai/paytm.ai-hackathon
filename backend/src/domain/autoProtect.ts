export { CAP_MAX_RUPEES, CAP_MIN_RUPEES, UNDO_MINUTES } from '@moment-cover/contracts';
export interface AutoSettings { enabled: boolean; monthlyCapPaise: number }

const inr = (paise: number) => '₹' + Math.round(paise / 100).toLocaleString('en-IN');

/**
 * Auto-protect is "insurance as the default", but always inside guardrails the customer set:
 * a monthly spend cap, enough wallet balance, and a 10-minute undo with full refund.
 * This runs AFTER the normal suppression rules (consent, fatigue, cooldown, already covered).
 */
export function decideAutoBuy(s: AutoSettings | null, spent30dPaise: number, premiumPaise: number, walletPaise: number): { buy: boolean; reason: string } {
  if (!s || !s.enabled) return { buy: false, reason: 'Auto-protect is off' };
  if (spent30dPaise + premiumPaise > s.monthlyCapPaise) return { buy: false, reason: `Monthly cap ${inr(s.monthlyCapPaise)} would be exceeded (already ${inr(spent30dPaise)} this month), so you are asked instead` };
  if (walletPaise < premiumPaise) return { buy: false, reason: 'Wallet balance is too low for auto-purchase, so you are asked instead' };
  return { buy: true, reason: `Within your monthly cap (${inr(spent30dPaise + premiumPaise)} of ${inr(s.monthlyCapPaise)})` };
}
