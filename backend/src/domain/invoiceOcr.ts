import { claudeJson } from './claude';

export interface ExtractedInvoice {
  invoiceNumber: string | null;
  amountRupees: number | null;
  purchaseDate: string | null;
  missingFields: string[];
  confidence: number;
  generatedBy: 'claude' | 'rules';
}

function finalizeFields(raw: {
  invoiceNumber: string | null;
  amountRupees: number | null;
  purchaseDate: string | null;
  confidence: number;
  generatedBy: 'claude' | 'rules';
}): ExtractedInvoice {
  const missingFields: string[] = [];
  if (!raw.invoiceNumber) missingFields.push('invoiceNumber');
  if (!raw.amountRupees || raw.amountRupees <= 0) missingFields.push('amountRupees');
  if (!raw.purchaseDate) missingFields.push('purchaseDate');
  return {
    invoiceNumber: raw.invoiceNumber,
    amountRupees: raw.amountRupees && raw.amountRupees > 0 ? raw.amountRupees : null,
    purchaseDate: raw.purchaseDate,
    missingFields,
    confidence: Math.min(1, Math.max(0, Math.round(raw.confidence * 100) / 100)),
    generatedBy: raw.generatedBy,
  };
}

/** Deterministic parser over pasted/OCR text — never fabricates missing fields. */
export function parseInvoiceText(text: string): ExtractedInvoice {
  // Require at least one digit in the captured token so words like "receipt only" are never misread as an invoice ID.
  const invMatch = text.match(/(?:invoice|inv|bill|receipt)(?:\s*(?:no|number|#|:|-))*\s+((?=[A-Z0-9\-/]*\d)[A-Z0-9][A-Z0-9\-/]{2,24})/i);
  const amtMatch = text.match(/(?:total|amount|payable|net|grand\s*total)[^0-9₹]{0,16}(?:₹|rs\.?|inr)?\s*([\d,]+(?:\.\d{1,2})?)/i)
    ?? text.match(/(?:₹|rs\.?\s*|inr\s*)([\d,]+(?:\.\d{1,2})?)/i);
  const dateMatch = text.match(/\b(\d{4}-\d{2}-\d{2})\b/) ?? text.match(/\b(\d{2}[/-]\d{2}[/-]\d{4})\b/);

  const invoiceNumber = invMatch ? invMatch[1].trim().toUpperCase() : null;
  const amountRupees = amtMatch ? Number(amtMatch[1].replace(/,/g, '')) : null;
  let purchaseDate: string | null = null;
  if (dateMatch) {
    const raw = dateMatch[1];
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) purchaseDate = raw;
    else {
      const [d, m, y] = raw.split(/[/-]/);
      purchaseDate = `${y}-${m}-${d}`;
    }
  }

  const found = [invoiceNumber, amountRupees, purchaseDate].filter(Boolean).length;
  const confidence = found === 3 ? 0.92 : found === 2 ? 0.72 : found === 1 ? 0.45 : 0.1;

  return finalizeFields({ invoiceNumber, amountRupees, purchaseDate, confidence, generatedBy: 'rules' });
}

/** Extracts repair invoice metadata via Claude Vision/JSON when keyed, falling back to deterministic text parsing. */
export async function extractInvoice(input: {
  invoiceText?: string;
  image?: { mediaType: 'image/jpeg' | 'image/png' | 'image/webp'; base64: string };
}): Promise<ExtractedInvoice> {
  const system = `Extract structured repair invoice details for an insurance claim. NEVER guess missing fields — return null if unclear.
Return ONLY JSON: {"invoiceNumber": string|null, "amountRupees": number|null, "purchaseDate": "YYYY-MM-DD"|null, "confidence": number between 0 and 1}.`;

  const blocks: any[] = [];
  if (input.image) {
    blocks.push({ type: 'image', source: { type: 'base64', media_type: input.image.mediaType, data: input.image.base64 } });
  }
  if (input.invoiceText) {
    blocks.push({ type: 'text', text: input.invoiceText.slice(0, 3500) });
  } else {
    blocks.push({ type: 'text', text: 'Extract invoice details from this image.' });
  }

  const llm = await claudeJson<{
    invoiceNumber?: string | null;
    amountRupees?: number | null;
    purchaseDate?: string | null;
    confidence?: number;
  }>(system, blocks, 250);

  if (llm && typeof llm === 'object') {
    return finalizeFields({
      invoiceNumber: typeof llm.invoiceNumber === 'string' && llm.invoiceNumber.trim() ? llm.invoiceNumber.trim() : null,
      amountRupees: typeof llm.amountRupees === 'number' && Number.isFinite(llm.amountRupees) ? llm.amountRupees : null,
      purchaseDate: typeof llm.purchaseDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(llm.purchaseDate) ? llm.purchaseDate : null,
      confidence: typeof llm.confidence === 'number' ? llm.confidence : 0.5,
      generatedBy: 'claude',
    });
  }

  return parseInvoiceText(input.invoiceText ?? '');
}
