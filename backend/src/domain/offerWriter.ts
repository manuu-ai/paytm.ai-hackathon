import { claudeJson } from './claude';
import { DEDUCTIBLE, FLIGHT_THRESHOLDS, type Product } from './products';

export type Lang = 'en' | 'hi' | 'kn';
export interface OfferFacts {
  lang: Lang; product: Product; premium: number; sumInsured: number;
  route?: string; flightNo?: string; device?: string;
}
export interface OfferMessage { headline: string; body: string; whyNow: string; disclosure: string }

const DISCLOSURE = 'Cover is subject to policy wording and exclusions. Offer is optional; you can decline without any impact on your payment.';
const inr = (n: number) => '₹' + n.toLocaleString('en-IN');

export function templateOffer(f: OfferFacts): OfferMessage {
  const p = inr(f.premium), si = inr(f.sumInsured);
  const travel = f.product.code === 'TRIP_DELAY';
  const T = {
    en: travel
      ? { headline: 'Flight delayed? Get paid automatically', body: `If your ${f.route} flight is delayed 2+ hours, up to ${si} reaches your account on its own. Cover costs only ${p}.`, whyNow: 'You just booked this flight, so cover is available right now.' }
      : { headline: 'New phone, no screen worries', body: `If your screen breaks, get up to ${si} towards repair. Cover costs only ${p}.`, whyNow: `You just bought a ${f.device}.` },
    hi: travel
      ? { headline: 'उड़ान में देरी? पैसे अपने आप मिलेंगे', body: `आपकी ${f.route} की उड़ान 2 घंटे से ज़्यादा देरी से चली तो ${si} तक अपने आप आपके खाते में आ जाएंगे। कवर सिर्फ़ ${p} में।`, whyNow: 'आपने अभी यह टिकट बुक किया है, इसलिए कवर अभी उपलब्ध है।' }
      : { headline: 'नया फ़ोन, स्क्रीन की चिंता नहीं', body: `स्क्रीन टूटने पर ${si} तक मरम्मत का खर्च मिलेगा। कवर सिर्फ़ ${p} में।`, whyNow: `आपने अभी ${f.device} खरीदा है।` },
    kn: travel
      ? { headline: 'ವಿಮಾನ ತಡವಾದರೆ ಹಣ ತಾನಾಗಿ ಸಿಗುತ್ತದೆ', body: `ನಿಮ್ಮ ${f.route} ವಿಮಾನ 2 ಗಂಟೆಗಿಂತ ಹೆಚ್ಚು ತಡವಾದರೆ ${si} ವರೆಗೆ ತಾನಾಗಿ ನಿಮ್ಮ ಖಾತೆಗೆ ಬರುತ್ತದೆ. ಕೇವಲ ${p} ಗೆ.`, whyNow: 'ನೀವು ಈಗ ಈ ಟಿಕೆಟ್ ಬುಕ್ ಮಾಡಿದ್ದೀರಿ.' }
      : { headline: 'ಹೊಸ ಫೋನ್, ಸ್ಕ್ರೀನ್ ಚಿಂತೆ ಬೇಡ', body: `ಸ್ಕ್ರೀನ್ ಒಡೆದರೆ ${si} ವರೆಗೆ ದುರಸ್ತಿ ವೆಚ್ಚ ಸಿಗುತ್ತದೆ. ಕೇವಲ ${p} ಗೆ.`, whyNow: `ನೀವು ಈಗ ${f.device} ಖರೀದಿಸಿದ್ದೀರಿ.` },
  }[f.lang];
  return { ...T, disclosure: DISCLOSURE };
}

const BANNED = /guarantee|100%|assured|risk[- ]free|sure shot|hurry|last chance|only today/i;

/** Guardrails: the LLM may only restate facts we computed. Anything off-script falls back to the vetted template. */
export function validateOffer(m: any, f: OfferFacts): m is OfferMessage {
  if (!m || typeof m.headline !== 'string' || typeof m.body !== 'string' || typeof m.whyNow !== 'string') return false;
  const all = `${m.headline} ${m.body} ${m.whyNow}`;
  if (BANNED.test(all)) return false;
  if (!all.includes(inr(f.premium)) && !all.includes(String(f.premium))) return false;
  if (m.body.length > 320 || m.headline.length > 90 || m.whyNow.length > 160) return false;
  // Strip known product identifiers before scanning numbers so "iPhone 16" or "6E-204" aren't flagged while random digits are blocked.
  let sanitized = all;
  for (const id of [f.flightNo, f.device, f.route]) {
    if (id) sanitized = sanitized.split(id).join(' ');
  }
  const nums = (sanitized.match(/\d[\d,]*/g) ?? []).map((x) => Number(x.replace(/,/g, '')));
  const allowed = new Set<number>([f.premium, f.sumInsured]);
  if (f.product.code === 'TRIP_DELAY') {
    allowed.add(FLIGHT_THRESHOLDS.partialMin / 60); // 2h
    allowed.add(FLIGHT_THRESHOLDS.fullMin / 60);    // 4h
    allowed.add(FLIGHT_THRESHOLDS.partialMin);
    allowed.add(FLIGHT_THRESHOLDS.fullMin);
    allowed.add(50);
  } else {
    allowed.add(Math.round(DEDUCTIBLE * 100));
  }
  return nums.every((n) => allowed.has(n));
}

export async function writeOffer(f: OfferFacts): Promise<{ message: OfferMessage; generatedBy: 'claude' | 'template' }> {
  const langName = { en: 'English', hi: 'Hindi', kn: 'Kannada' }[f.lang];
  const system = `You write one short, calm, non-pushy insurance offer for a payments app in ${langName}.
Rules: use ONLY the facts given. Mention the premium exactly as given. Never promise approval or say "guaranteed". No urgency or fear tactics. No emojis.
Return ONLY JSON: {"headline": string (max 60 chars), "body": string (max 2 sentences), "whyNow": string (one sentence explaining why this offer appears now)}.`;
  const facts = { product: f.product.name, coverage: f.product.coverage.en, premium: `₹${f.premium}`, coverAmount: `₹${f.sumInsured}`, route: f.route, flight: f.flightNo, device: f.device, exclusions: f.product.exclusions };
  const out = await claudeJson(system, [{ type: 'text', text: JSON.stringify(facts) }]);
  if (out && validateOffer(out, f)) return { message: { headline: out.headline, body: out.body, whyNow: out.whyNow, disclosure: DISCLOSURE }, generatedBy: 'claude' };
  return { message: templateOffer(f), generatedBy: 'template' };
}
