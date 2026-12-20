import { z } from 'zod';

/* ---------- Core Domain Constants ---------- */
export type Lang = 'en' | 'hi' | 'kn';
export type MomentType = 'travel' | 'device';
export type ProductCode = 'TRIP_DELAY' | 'DEVICE_SCREEN';

export interface Product {
  code: ProductCode;
  momentType: MomentType;
  name: string;
  parametric: boolean;
  coverage: Record<Lang, string>;
  exclusions: string[];
}

export const PRODUCTS: Record<ProductCode, Product> = {
  TRIP_DELAY: {
    code: 'TRIP_DELAY',
    momentType: 'travel',
    name: 'Flight Delay Cover',
    parametric: true,
    coverage: {
      en: 'Fixed payout if your flight is delayed 2+ hours or cancelled. No claim form.',
      hi: 'उड़ान 2+ घंटे देरी से चले या रद्द हो तो तय राशि अपने आप। कोई क्लेम फ़ॉर्म नहीं।',
      kn: 'ವಿಮಾನ 2+ ಗಂಟೆ ತಡವಾದರೆ ಅಥವಾ ರದ್ದಾದರೆ ನಿಗದಿತ ಮೊತ್ತ ತಾನಾಗಿ. ಕ್ಲೈಮ್ ಫಾರ್ಮ್ ಇಲ್ಲ.',
    },
    exclusions: ['Delays under 2 hours', 'Cover bought less than 1 hour before departure', 'Strikes announced before purchase'],
  },
  DEVICE_SCREEN: {
    code: 'DEVICE_SCREEN',
    momentType: 'device',
    name: 'Screen Damage Cover',
    parametric: false,
    coverage: {
      en: 'Repair cost for accidental screen damage, up to the cover amount. 10% deductible.',
      hi: 'स्क्रीन टूटने पर मरम्मत का खर्च, कवर राशि तक। 10% डिडक्टिबल।',
      kn: 'ಆಕಸ್ಮಿಕ ಸ್ಕ್ರೀನ್ ಹಾನಿಗೆ ದುರಸ್ತಿ ವೆಚ್ಚ, ಕವರ್ ಮೊತ್ತದವರೆಗೆ. 10% ಡಿಡಕ್ಟಿಬಲ್.',
    },
    exclusions: ['Theft or loss', 'Water or liquid damage', 'Cosmetic scratches', 'Intentional damage', 'Damage before purchase of cover'],
  },
};

export const DEDUCTIBLE = 0.1;
export const FLIGHT_THRESHOLDS = { partialMin: 120, fullMin: 240 } as const;
export const CAP_MIN_RUPEES = 100;
export const CAP_MAX_RUPEES = 5000;
export const UNDO_MINUTES = 10;
export const GST_RATE = 0.18;

/* ---------- Currency & Formatting ---------- */
export const rupees = (paise: number) => Math.round(paise / 100);
export const toPaise = (r: number) => Math.round(r * 100);
export const inr = (paise: number) => '₹' + rupees(paise).toLocaleString('en-IN');
export const pct = (x: number) => `${Math.round(x * 100)}%`;

/* ---------- Shared Zod Request Schemas ---------- */
export const ConsentInputSchema = z.object({
  purpose: z.literal('personalised_offers'),
  granted: z.boolean(),
});

export const TransactionInputSchema = z.object({
  merchant: z.string().min(2).max(80),
  category: z.enum(['flight', 'electronics', 'grocery', 'food', 'other']),
  amountRupees: z.number().positive().max(1_000_000),
  meta: z.record(z.any()).default({}),
});

export const AcceptOfferSchema = z.object({
  consentAccepted: z.literal(true),
});

export const AutoProtectInputSchema = z.object({
  enabled: z.boolean(),
  monthlyCapRupees: z.number().int().min(CAP_MIN_RUPEES).max(CAP_MAX_RUPEES),
});

export const FlightEventSchema = z.object({
  flightNo: z.string().min(3),
  delayMinutes: z.number().int().min(0).max(1440),
  cancelled: z.boolean().default(false),
});

export const DamageClaimSchema = z.object({
  policyId: z.string(),
  claimedRupees: z.number().positive().max(200000),
  description: z.string().min(3).max(600),
  incidentDate: z.string().datetime(),
  invoiceNumber: z.string().max(60).optional(),
  documentId: z.string().max(64).optional(),
  customerVerified: z.boolean().optional(),
  image: z.object({
    mediaType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
    base64: z.string().max(5_000_000),
  }).optional(),
});

export const AgentChatSchema = z.object({
  sessionId: z.string().max(64).optional(),
  offerId: z.string().max(64).optional(),
  message: z.string().min(1).max(600),
});

export const ExtractInvoiceSchema = z.object({
  policyId: z.string().max(64).optional(),
  invoiceText: z.string().max(4000).optional(),
  image: z.object({
    mediaType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
    base64: z.string().max(5_000_000),
  }).optional(),
});

export interface AgentReplyDTO {
  sessionId: string;
  reply: string;
  toolsUsed: string[];
  citations: string[];
  generatedBy: 'claude' | 'rules';
  requiresExplicitConfirmation: boolean;
}

export interface ClaimDocumentDTO {
  id: string;
  documentType: string;
  extracted: {
    invoiceNumber: string | null;
    amountRupees: number | null;
    purchaseDate: string | null;
  };
  missingFields: string[];
  confidence: number;
  customerVerified: boolean;
  generatedBy: 'claude' | 'rules';
}

/* ---------- Shared API DTOs ---------- */
export interface UserDTO {
  id: string;
  name: string;
  phone_masked: string;
  language: Lang;
  city: string | null;
  kyc_status?: string;
  wallet_paise?: number;
}

export interface PolicyDTO {
  id: string;
  policyNumber: string;
  productCode: ProductCode;
  productName?: string;
  premiumPaise: number;
  sumInsuredPaise: number;
  status: 'active' | 'claimed' | 'expired' | 'cancelled';
  startsAt: string;
  endsAt: string;
  details: Record<string, any>;
  source: 'manual' | 'auto';
  undoUntil: string | null;
}

export interface OfferDTO {
  id: string;
  momentType: MomentType;
  productCode: ProductCode;
  premiumPaise: number;
  sumInsuredPaise: number;
  language: Lang;
  message: { headline: string; body: string; whyNow: string; disclosure: string };
  rationale: { reasons: string[]; pricingFactors: any };
  pricing: { baseRate: number; sumInsuredRupees: number; factors: { name: string; value: number }[]; rawPremium: number; capped: string | null };
  generatedBy: 'claude' | 'template';
  status: 'shown' | 'accepted' | 'declined' | 'expired';
  expiresAt: string;
}

export interface ClaimDTO {
  id: string;
  policyId: string;
  userId: string;
  userName?: string;
  policyNumber?: string;
  kind: 'parametric' | 'damage';
  status: 'auto_approved' | 'pending_review' | 'approved' | 'rejected';
  claimedPaise: number;
  payoutPaise: number;
  decision: {
    outcome: string;
    proposed: string;
    payoutPaise: number;
    fraudScore: number;
    checks: { id: string; label: string; passed: boolean; detail: string }[];
    signals: { signal: string; weight: number }[];
    explanation: string;
  };
  evidence: Record<string, any>;
  fraudScore: number;
  createdAt: string;
  decidedAt: string | null;
  reviewedBy: string | null;
  reviewNote: string | null;
}

export interface MeResponseDTO {
  user: Required<UserDTO>;
  consentPersonalised: boolean;
  policies: PolicyDTO[];
  claims: ClaimDTO[];
  openOffers: OfferDTO[];
  autoProtect: { enabled: boolean; monthlyCapPaise: number; spent30dPaise: number };
  ledger: { delta_paise: number; reason: string; balance_paise: number; created_at: string }[];
}

export interface TransactionResponseDTO {
  transactionId: string;
  detection: {
    momentType: MomentType | null;
    productCode: ProductCode | null;
    eligible: boolean;
    reasons: string[];
    suppressedBy: string[];
  };
  offer: OfferDTO | null;
  autoPolicy: PolicyDTO | null;
  autoNote: string | null;
  replayed?: boolean;
}

/* ---------- Business Simulator Math (Single Source of Truth) ---------- */
export interface Inputs {
  momentsM: number;
  conversionPct: number;
  premium: number;
  commissionPct: number;
  claimRatePct: number;
  avgPayout: number;
  costPerPolicy: number;
  fixedCr: number;
}
export const BASE: Inputs = { momentsM: 40, conversionPct: 4, premium: 200, commissionPct: 20, claimRatePct: 6, avgPayout: 1800, costPerPolicy: 6, fixedCr: 3 };
export const SCENARIOS: Record<string, Partial<Inputs>> = {
  Conservative: { conversionPct: 1.5 },
  Base: { conversionPct: 4 },
  Optimistic: { conversionPct: 7 },
};
export const INSURER_LOSS_RATIO_LIMIT = 0.65;

export interface Annual { policies: number; gwp: number; commission: number; claims: number; lossRatio: number; variable: number; fixed: number; profit: number }

export function annual(i: Inputs): Annual {
  const policies = i.momentsM * 1e6 * (i.conversionPct / 100);
  const gwp = policies * i.premium;
  const commission = gwp * (i.commissionPct / 100);
  const claims = policies * (i.claimRatePct / 100) * i.avgPayout;
  const variable = policies * i.costPerPolicy;
  const fixed = i.fixedCr * 1e7;
  return { policies, gwp, commission, claims, lossRatio: gwp ? claims / gwp : 0, variable, fixed, profit: commission - variable - fixed };
}

export const marginPerPolicy = (i: Inputs) => (i.premium * i.commissionPct) / 100 - i.costPerPolicy;

export function breakEvenConversionPct(i: Inputs): number | null {
  const m = marginPerPolicy(i);
  if (m <= 0 || i.momentsM <= 0) return null;
  return ((i.fixedCr * 1e7) / (i.momentsM * 1e6 * m)) * 100;
}

export function ramp(i: Inputs, months = 24) {
  const a = annual(i);
  const rows: { month: number; cumulative: number }[] = [{ month: 0, cumulative: 0 }];
  let cum = 0;
  let breakEven: number | null = null;
  let wasNegative = false;
  for (let m = 1; m <= months; m++) {
    const f = Math.min(1, m / 12);
    cum += f * ((a.commission - a.variable) / 12) - a.fixed / 12;
    if (cum < 0) wasNegative = true;
    if (breakEven === null && wasNegative && cum >= 0) breakEven = m;
    rows.push({ month: m, cumulative: cum });
  }
  if (breakEven === null && !wasNegative && cum >= 0) breakEven = 1;
  return { rows, breakEven };
}

export const sensitivity = (i: Inputs, conversions = [1.5, 3, 4, 6, 8]) => conversions.map((c) => ({ conversionPct: c, profit: annual({ ...i, conversionPct: c }).profit }));
export const crore = (n: number) => `${n < 0 ? '-' : ''}₹${Math.abs(n / 1e7).toFixed(1)} cr`;
