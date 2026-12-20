import { createHmac, timingSafeEqual } from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { config } from '../config';
import { HttpError } from './util';

export type Role = 'customer' | 'ops';
export interface Session { sub: string; role: Role; exp: number }

const b64 = (s: string) => Buffer.from(s).toString('base64url');
const mac = (body: string) => createHmac('sha256', config.authSecret).update(body).digest('base64url');

export function signToken(sub: string, role: Role, ttlSec = 8 * 3600): string {
  const body = b64(JSON.stringify({ sub, role, exp: Math.floor(Date.now() / 1000) + ttlSec } satisfies Session));
  return `${body}.${mac(body)}`;
}
export function verifyToken(token: string): Session | null {
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const expected = mac(body);
  if (sig.length !== expected.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const s = JSON.parse(Buffer.from(body, 'base64url').toString()) as Session;
    if (!s || typeof s.sub !== 'string' || (s.role !== 'customer' && s.role !== 'ops') || typeof s.exp !== 'number') return null;
    return s.exp > Date.now() / 1000 ? s : null;
  } catch {
    return null;
  }
}
export const session = (req: Request) => (req as any).session as Session;

/** RBAC middleware. Customer routes additionally scope every query to session.sub (object-level authorisation). */
export const requireRole = (...roles: Role[]) => (req: Request, _res: Response, next: NextFunction) => {
  const h = req.header('authorization') ?? '';
  const s = h.startsWith('Bearer ') ? verifyToken(h.slice(7)) : null;
  if (!s) return next(new HttpError(401, 'Missing or invalid token'));
  if (!roles.includes(s.role)) return next(new HttpError(403, 'Not allowed for this role'));
  (req as any).session = s;
  next();
};
