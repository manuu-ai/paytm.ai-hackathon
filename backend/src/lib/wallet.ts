import type { Db } from '../db';
import { HttpError } from './util';

/** Atomic wallet movement: the balance can never go negative, and every change leaves a ledger row. */
export async function walletMove(c: Db, uid: string, deltaPaise: number, reason: string, ref: string): Promise<number> {
  const r = await c.query('UPDATE users SET wallet_paise = wallet_paise + $2 WHERE id=$1 AND wallet_paise + $2 >= 0 RETURNING wallet_paise', [uid, deltaPaise]);
  if (!r.rowCount) throw new HttpError(402, 'Insufficient wallet balance');
  await c.query('INSERT INTO wallet_ledger(user_id,delta_paise,reason,ref,balance_paise) VALUES($1,$2,$3,$4,$5)', [uid, deltaPaise, reason, ref, r.rows[0].wallet_paise]);
  return r.rows[0].wallet_paise as number;
}
