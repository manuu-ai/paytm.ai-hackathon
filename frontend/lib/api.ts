export const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

export async function api<T = any>(path: string, o: { method?: string; token?: string; body?: unknown; idem?: boolean } = {}): Promise<T> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (o.token) headers.authorization = `Bearer ${o.token}`;
  if (o.idem) headers['idempotency-key'] = crypto.randomUUID();
  const r = await fetch(API + path, { method: o.method ?? 'GET', headers, body: o.body ? JSON.stringify(o.body) : undefined });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error ?? `Request failed (${r.status})`);
  return data as T;
}
export const inr = (paise: number) => '₹' + Math.round(paise / 100).toLocaleString('en-IN');
export const pct = (x: number) => `${Math.round(x * 100)}%`;
