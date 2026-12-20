import { describe, expect, test } from 'bun:test';
import { isAmbiguousPurchaseIntent, runPolicyAgent } from '../src/domain/agent';
import { parseInvoiceText } from '../src/domain/invoiceOcr';
import { shardFor } from '../src/lib/audit';
import { splitPremium } from '../src/lib/ledger';

describe('double-entry premium split', () => {
  test('splits any GST-inclusive premium with zero rounding drift', () => {
    for (const gross of [4900, 12900, 16200, 19900, 33333, 50000]) {
      const s = splitPremium(gross, 0.2);
      expect(s.insurerSharePaise + s.commissionPaise + s.gstPaise).toBe(gross);
      expect(s.netPremiumPaise + s.gstPaise).toBe(gross);
      expect(s.insurerSharePaise).toBeGreaterThan(0);
      expect(s.gstPaise).toBeGreaterThan(0);
    }
  });
});

describe('sharded audit chain', () => {
  test('routes entities deterministically across shard-00..shard-15', () => {
    const s1 = shardFor('policy', 'pol_abc123');
    const s2 = shardFor('policy', 'pol_abc123');
    expect(s1).toBe(s2);
    expect(s1).toMatch(/^shard-(0\d|1[0-5])$/);
    const seen = new Set<string>();
    for (let i = 0; i < 100; i++) seen.add(shardFor('policy', `pol_${i}`));
    expect(seen.size).toBeGreaterThan(8);
  });
});

describe('grounded policy agent', () => {
  test('refuses ambiguous purchase intent and requires explicit confirmation', async () => {
    expect(isAmbiguousPurchaseIntent('Sounds good, buy it')).toBe(true);
    expect(isAmbiguousPurchaseIntent('What is excluded?')).toBe(false);
    const out = await runPolicyAgent('Sounds good, go ahead', {
      lang: 'en',
      userName: 'Rahul',
      consentPersonalised: true,
      offer: { id: 'off_1', productCode: 'DEVICE_SCREEN', premiumPaise: 25000, sumInsuredPaise: 1500000, status: 'shown' },
      activePolicies: [],
    });
    expect(out.requiresExplicitConfirmation).toBe(true);
    expect(out.generatedBy).toBe('rules');
    expect(out.toolsUsed).toContain('get_offer_quote');
  });

  test('explains exclusions accurately from product wording without hallucinating', async () => {
    const out = await runPolicyAgent('Is water damage covered?', {
      lang: 'en',
      userName: 'Rahul',
      consentPersonalised: true,
      offer: { id: 'off_2', productCode: 'DEVICE_SCREEN', premiumPaise: 25000, sumInsuredPaise: 1500000, status: 'shown' },
      activePolicies: [],
    });
    expect(out.requiresExplicitConfirmation).toBe(false);
    expect(out.reply.toLowerCase()).toContain('water');
    expect(out.citations).toContain('exclusions:DEVICE_SCREEN');
  });

  test('routes S25 / phone questions to Screen Damage Cover even when a Flight offer is open', async () => {
    const flightOffer = { id: 'off_flt', productCode: 'TRIP_DELAY' as const, premiumPaise: 12900, sumInsuredPaise: 350000, status: 'shown' };
    const prosCons = await runPolicyAgent('pros and cons of taking the s25 coverage plan', {
      lang: 'en',
      userName: 'Aarav',
      consentPersonalised: true,
      offer: flightOffer,
      activePolicies: [],
    });
    expect(prosCons.reply).toContain('Screen Damage Cover');
    expect(prosCons.reply).toContain('Pros:');
    expect(prosCons.reply).toContain('Cons:');
    expect(prosCons.reply).not.toContain('₹129');
    expect(prosCons.citations).toContain('policy_wording:DEVICE_SCREEN');

    const advice = await runPolicyAgent('should i buy the s25 coverage plan?', {
      lang: 'hi',
      userName: 'Priya',
      consentPersonalised: true,
      offer: flightOffer,
      activePolicies: [],
    });
    expect(advice.reply).toContain('Screen Damage Cover');
    expect(advice.reply).toContain('फ़ायदे');
    expect(advice.requiresExplicitConfirmation).toBe(false);
  });
});

describe('invoice OCR parser', () => {
  test('extracts invoice number, amount, and date without fabricating missing fields', () => {
    const full = parseInvoiceText('Repair Invoice No: INV-1024\nTotal Amount: ₹4,500\nDate: 2026-12-10');
    expect(full.invoiceNumber).toBe('INV-1024');
    expect(full.amountRupees).toBe(4500);
    expect(full.purchaseDate).toBe('2026-12-10');
    expect(full.missingFields).toEqual([]);
    expect(full.confidence).toBeGreaterThan(0.8);

    const partial = parseInvoiceText('Screen repair receipt only');
    expect(partial.invoiceNumber).toBeNull();
    expect(partial.amountRupees).toBeNull();
    expect(partial.missingFields).toEqual(['invoiceNumber', 'amountRupees', 'purchaseDate']);
  });
});
