export const newId = (prefix: string) => `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`;
export const rupees = (paise: number) => Math.round(paise / 100);
export const toPaise = (r: number) => Math.round(r * 100);
export const fmtINR = (paise: number) => '₹' + rupees(paise).toLocaleString('en-IN');
export class HttpError extends Error {
  constructor(public status: number, message: string, public details?: unknown) { super(message); }
}
