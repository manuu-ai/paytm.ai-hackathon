import { GST_RATE } from '@moment-cover/contracts';
import { config } from '../config';
import type { Db } from '../db';
import { newId } from './util';

export { GST_RATE };

export interface JournalLine {
  account: string;
  direction: 'debit' | 'credit';
  amountPaise: number;
}

export interface PremiumSplit {
  grossPaise: number;
  netPremiumPaise: number;
  gstPaise: number;
  commissionPaise: number;
  insurerSharePaise: number;
}

/** Splits a GST-inclusive premium (paise) into insurer share, platform commission, and 18% GST with zero rounding drift. */
export function splitPremium(grossPaise: number, commissionRate = config.commissionRate): PremiumSplit {
  const netPremiumPaise = Math.round(grossPaise / (1 + GST_RATE));
  const gstPaise = grossPaise - netPremiumPaise;
  const commissionPaise = Math.round(netPremiumPaise * commissionRate);
  const insurerSharePaise = netPremiumPaise - commissionPaise;
  return { grossPaise, netPremiumPaise, gstPaise, commissionPaise, insurerSharePaise };
}

/** Posts a balanced double-entry journal atomically inside the caller's DB transaction. */
export async function postJournal(db: Db, lines: JournalLine[], reason: string, ref: string): Promise<string> {
  const active = lines.filter((l) => l.amountPaise > 0);
  const debits = active.filter((l) => l.direction === 'debit').reduce((a, l) => a + l.amountPaise, 0);
  const credits = active.filter((l) => l.direction === 'credit').reduce((a, l) => a + l.amountPaise, 0);
  if (!active.length || debits !== credits) {
    throw new Error(`Unbalanced journal rejected (${reason}): debits=${debits} credits=${credits}`);
  }
  const journalId = newId('jrn');
  for (const line of active) {
    await db.query(
      'INSERT INTO ledger_entries(journal_id,account,direction,amount_paise,reason,ref) VALUES($1,$2,$3,$4,$5,$6)',
      [journalId, line.account, line.direction, line.amountPaise, reason, ref],
    );
  }
  return journalId;
}

export async function postPremiumJournal(db: Db, uid: string, grossPaise: number, ref: string, reverse = false) {
  const s = splitPremium(grossPaise);
  const uDir = reverse ? 'credit' : 'debit';
  const oDir = reverse ? 'debit' : 'credit';
  const lines: JournalLine[] = [
    { account: `user_wallet:${uid}`, direction: uDir, amountPaise: s.grossPaise },
    { account: 'insurer_premium_pool', direction: oDir, amountPaise: s.insurerSharePaise },
    { account: 'platform_commission', direction: oDir, amountPaise: s.commissionPaise },
    { account: 'gst_payable', direction: oDir, amountPaise: s.gstPaise },
  ];
  return { journalId: await postJournal(db, lines, reverse ? 'premium_refund' : 'premium_purchase', ref), split: s };
}

export async function postPayoutJournal(db: Db, uid: string, amountPaise: number, reason: string, ref: string) {
  return postJournal(db, [
    { account: 'claims_reserve', direction: 'debit', amountPaise },
    { account: `user_wallet:${uid}`, direction: 'credit', amountPaise },
  ], reason, ref);
}

/** Verifies ledger-wide double-entry invariants and computes per-account net balances (debit - credit). */
export async function reconcileLedger(db: Db) {
  const totals = (await db.query(`
    SELECT
      COALESCE(sum(amount_paise) FILTER (WHERE direction='debit'), 0)::bigint AS debits,
      COALESCE(sum(amount_paise) FILTER (WHERE direction='credit'), 0)::bigint AS credits,
      count(DISTINCT journal_id)::int AS journals,
      count(*)::int AS entries
    FROM ledger_entries
  `)).rows[0];

  const unbalanced = (await db.query(`
    SELECT journal_id,
      COALESCE(sum(amount_paise) FILTER (WHERE direction='debit'), 0)::bigint AS debits,
      COALESCE(sum(amount_paise) FILTER (WHERE direction='credit'), 0)::bigint AS credits
    FROM ledger_entries
    GROUP BY journal_id
    HAVING COALESCE(sum(amount_paise) FILTER (WHERE direction='debit'), 0) <>
           COALESCE(sum(amount_paise) FILTER (WHERE direction='credit'), 0)
    LIMIT 20
  `)).rows;

  const accountsRows = (await db.query(`
    SELECT
      CASE WHEN account LIKE 'user_wallet:%' THEN 'user_wallets' ELSE account END AS bucket,
      COALESCE(sum(amount_paise) FILTER (WHERE direction='debit'), 0)::bigint AS debits,
      COALESCE(sum(amount_paise) FILTER (WHERE direction='credit'), 0)::bigint AS credits
    FROM ledger_entries
    GROUP BY bucket
    ORDER BY bucket ASC
  `)).rows;

  const debits = Number(totals.debits);
  const credits = Number(totals.credits);
  const driftPaise = debits - credits;

  return {
    ok: driftPaise === 0 && unbalanced.length === 0,
    debitsPaise: debits,
    creditsPaise: credits,
    driftPaise,
    journals: Number(totals.journals),
    entries: Number(totals.entries),
    unbalancedJournals: unbalanced,
    accounts: accountsRows.map((r) => ({
      account: r.bucket as string,
      debitsPaise: Number(r.debits),
      creditsPaise: Number(r.credits),
      netPaise: Number(r.debits) - Number(r.credits),
    })),
  };
}
