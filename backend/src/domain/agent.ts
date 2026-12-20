import { DEDUCTIBLE, FLIGHT_THRESHOLDS, PRODUCTS, type Lang, type Product } from '@moment-cover/contracts';
import { claudeJson } from './claude';

export interface AgentContext {
  lang: Lang;
  userName: string;
  consentPersonalised: boolean;
  offer: null | {
    id: string;
    productCode: Product['code'];
    premiumPaise: number;
    sumInsuredPaise: number;
    status: string;
  };
  activePolicies: { policyNumber: string; productCode: Product['code']; status: string }[];
}

export interface AgentOutput {
  reply: string;
  toolsUsed: string[];
  citations: string[];
  generatedBy: 'claude' | 'rules';
  requiresExplicitConfirmation: boolean;
}

const inr = (paise: number) => '₹' + Math.round(paise / 100).toLocaleString('en-IN');

const BANNED_PROMISES = /guarantee|100% assured|risk[- ]free|sure shot|auto[- ]?approve[sd]? forever|will definitely pay/i;

/** Detects ambiguous or direct chat purchase attempts that MUST be refused in favor of explicit UI consent + button. */
const PURCHASE_INTENT = /\b(buy it|buy now|purchase|sounds good|go ahead|ok(ay)?\s+(buy|take|add|do it)|sure[,\s]+(buy|take|go)|issue\s+(the\s+)?policy|take it)\b|खरीद|ले लो|ठीक है ले|ಖರೀದಿ|ತಗೊಳ್ಳಿ/i;
const ADVISORY_INTENT = /\b(should i buy|worth it|pros and cons|pros|cons|advantage|disadvantage|good idea|is it good|benefit|recommend|compare)\b|फायदे|नुकसान|लेना चाहिए|ಸರಿ|ಲಾಭ|ನಷ್ಟ|ತೆಗೆದುಕೊಳ್ಳ/i;
const EXCLUSION_INTENT = /\b(exclu|not covered|water|liquid|theft|stolen|lost|scratch|rain|wet)\b|पानी|चोरी|खो|बहिष्क|ನೀರು|ಕಳ್ಳತನ|ಕಳೆದು/i;
const PRICE_INTENT = /\b(price|cost|premium|how much|deductible|pay|fee|gst|cover amount|sum insured|payout)\b|कीमत|प्रीमियम|कितना|खर्च|ಬೆಲೆ|ಎಷ್ಟು|ಕವರ್/i;
const CLAIM_INTENT = /\b(claim|broken|crack|screen|delay|cancel|flight|refund|undo|human|reject)\b|क्लेम|स्क्रीन|टूट|देरी|रद्द|ರಿಫಂಡ್|ಕ್ಲೈಮ್|ಸ್ಕ್ರೀನ್|ತಡ/i;

const DEVICE_PRODUCT_MENTION = /\b(s25|galaxy|samsung|iphone|apple|oneplus|xiaomi|phone|mobile|smartphone|device|screen|display|gadget)\b|फ़ोन|फोन|मोबाइल|स्क्रीन|ಫೋನ್|ಮೊಬೈಲ್|ಸ್ಕ್ರೀನ್/i;
const FLIGHT_PRODUCT_MENTION = /\b(flight|trip|travel|airline|indigo|6e|airport|blr|del|bom|hyd|delay|cancel|baggage)\b|उड़ान|फ्लाइट|यात्रा|ವಿಮಾನ|ಪ್ರಯಾಣ/i;

export function detectRequestedProduct(message: string): Product['code'] | null {
  const mentionsDevice = DEVICE_PRODUCT_MENTION.test(message);
  const mentionsFlight = FLIGHT_PRODUCT_MENTION.test(message);
  if (mentionsDevice && !mentionsFlight) return 'DEVICE_SCREEN';
  if (mentionsFlight && !mentionsDevice) return 'TRIP_DELAY';
  return null;
}

export function isAmbiguousPurchaseIntent(message: string): boolean {
  // Questions asking for advice ("should i buy the s25 plan?") are advisory, NOT purchase commands.
  if (ADVISORY_INTENT.test(message) || message.trim().endsWith('?')) return false;
  return PURCHASE_INTENT.test(message);
}

/** Deterministic tool selection over verified database context (read-only tools only — no write/purchase tool). */
function gatherGroundedFacts(message: string, ctx: AgentContext) {
  const toolsUsed = ['get_customer_context'];
  const citations: string[] = [];
  const requested = detectRequestedProduct(message);
  const activeCode = requested ?? ctx.offer?.productCode ?? ctx.activePolicies[0]?.productCode ?? null;
  const product = activeCode ? PRODUCTS[activeCode] : null;
  // Only expose the offer quote when it matches the product the user is actually asking about.
  const matchedOffer = ctx.offer && (!product || ctx.offer.productCode === product.code) ? ctx.offer : null;

  if (matchedOffer) {
    toolsUsed.push('get_offer_quote');
    citations.push(`offer:${matchedOffer.id}`);
  }
  if (ctx.activePolicies.length) {
    toolsUsed.push('get_active_policies');
  }
  if (product) {
    toolsUsed.push('get_policy_wording');
    citations.push(`policy_wording:${product.code}`);
  }
  if (product && (EXCLUSION_INTENT.test(message) || CLAIM_INTENT.test(message) || ADVISORY_INTENT.test(message))) {
    toolsUsed.push('explain_exclusions');
    citations.push(`exclusions:${product.code}`);
  }
  return { toolsUsed, citations, product, matchedOffer };
}

function deterministicReply(message: string, ctx: AgentContext, product: Product | null, matchedOffer: AgentContext['offer']): { reply: string; requiresExplicitConfirmation: boolean } {
  const lang = ctx.lang;
  const offer = matchedOffer;

  if (isAmbiguousPurchaseIntent(message)) {
    const line = {
      en: `I cannot issue a policy from a chat message like "${message.slice(0, 40)}". Please review the exclusions, tick the explicit consent checkbox, and tap the Buy button${offer ? ` (${inr(offer.premiumPaise)})` : ''}.`,
      hi: 'मैं चैट संदेश से पॉलिसी जारी नहीं कर सकता। कृपया शर्तें देखें, सहमति बॉक्स चुनें और स्पष्ट रूप से Buy बटन दबाएँ।',
      kn: 'ಚಾಟ್ ಸಂದೇಶದಿಂದ ನಾನು ಪಾಲಿಸಿಯನ್ನು ನೀಡಲು ಸಾಧ್ಯವಿಲ್ಲ. ದಯವಿಟ್ಟು ನಿಯಮಗಳನ್ನು ನೋಡಿ, ಒಪ್ಪಿಗೆ ಬಾಕ್ಸ್ ಆಯ್ಕೆಮಾಡಿ ಮತ್ತು Buy ಬಟನ್ ಒತ್ತಿ.',
    }[lang];
    return { reply: line, requiresExplicitConfirmation: true };
  }

  if (!product) {
    const line = {
      en: 'You do not have an active offer or policy selected yet. Complete a flight or phone payment to see an eligible cover option.',
      hi: 'अभी कोई सक्रिय ऑफ़र या पॉलिसी चयनित नहीं है। पात्र कवर देखने के लिए उड़ान या फ़ोन का भुगतान करें।',
      kn: 'ಈಗ ಯಾವುದೇ ಸಕ್ರಿಯ ಆಫರ್ ಅಥವಾ ಪಾಲಿಸಿ ಆಯ್ಕೆಯಾಗಿಲ್ಲ. ಅರ್ಹ ಕವರ್ ನೋಡಲು ವಿಮಾನ ಅಥವಾ ಫೋನ್ ಪಾವತಿ ಮಾಡಿ.',
    }[lang];
    return { reply: line, requiresExplicitConfirmation: false };
  }

  if (ADVISORY_INTENT.test(message)) {
    const priceNote = offer ? ` (${inr(offer.premiumPaise)} for up to ${inr(offer.sumInsuredPaise)} cover)` : '';
    const line = product.parametric
      ? {
          en: `${product.name}${priceNote} — Pros: zero claim form, automatic payout from official flight data (50% at 2h+ delay, 100% at 4h+ or cancel), and human review before any rejection. Cons: delays under 2 hours are excluded, cover must be bought 1h+ before departure, and strikes announced before purchase aren't covered.`,
          hi: `${product.name}${priceNote} — फ़ायदे: कोई क्लेम फ़ॉर्म नहीं, आधिकारिक उड़ान डेटा से अपने आप भुगतान (2+ घंटे पर 50%, 4+ घंटे/रद्द पर 100%)। नुकसान: 2 घंटे से कम देरी और प्रस्थान से 1 घंटे के भीतर खरीदा गया कवर शामिल नहीं।`,
          kn: `${product.name}${priceNote} — ಲಾಭಗಳು: ಕ್ಲೈಮ್ ಫಾರ್ಮ್ ಇಲ್ಲ, ಅಧಿಕೃತ ವಿಮಾನ ಡೇಟಾದಿಂದ ತಾನಾಗಿ ಪಾವತಿ (2+ ಗಂಟೆಗೆ 50%, 4+ ಗಂಟೆ/ರದ್ದಿಗೆ 100%). ಮಿತಿಗಳು: 2 ಗಂಟೆಗಿಂತ ಕಡಿಮೆ ತಡ ಮತ್ತು ಪ್ರಯಾಣಕ್ಕೆ 1 ಗಂಟೆಯೊಳಗೆ ಖರೀದಿಸಿದ ಕವರ್ ಒಳಗೊಂಡಿಲ್ಲ.`,
        }[lang]
      : {
          en: `${product.name}${priceNote} — Pros: covers accidental screen repair cost up to the cover limit, quick OCR-assisted claim verification, and AI never auto-rejects (humans decide denials). Cons: ${Math.round(DEDUCTIBLE * 100)}% deductible applies, and water/liquid damage, theft, loss, and cosmetic scratches are excluded. Worth considering if a screen replacement would hurt your budget.`,
          hi: `${product.name}${priceNote} — फ़ायदे: आकस्मिक स्क्रीन टूटने पर कवर राशि तक मरम्मत खर्च, OCR से आसान क्लेम सत्यापन और AI कभी अपने आप अस्वीकार नहीं करता। नुकसान: ${Math.round(DEDUCTIBLE * 100)}% डिडक्टिबल लगता है; पानी से नुकसान, चोरी, खोना और खरोंच शामिल नहीं।`,
          kn: `${product.name}${priceNote} — ಲಾಭಗಳು: ಆಕಸ್ಮಿಕ ಸ್ಕ್ರೀನ್ ಹಾನಿಗೆ ಕವರ್ ಮೊತ್ತದವರೆಗೆ ದುರಸ್ತಿ ವೆಚ್ಚ, OCR ಮೂಲಕ ಸುಲಭ ಪರಿಶೀಲನೆ, AI ತಾನಾಗಿ ತಿರಸ್ಕರಿಸುವುದಿಲ್ಲ. ಮಿತಿಗಳು: ${Math.round(DEDUCTIBLE * 100)}% ಡಿಡಕ್ಟಿಬಲ್; ನೀರು, ಕಳ್ಳತನ, ಕಳೆದುಹೋಗುವುದು ಮತ್ತು ಗೀರುಗಳು ಒಳಗೊಂಡಿಲ್ಲ.`,
        }[lang];
    return { reply: line, requiresExplicitConfirmation: false };
  }

  if (EXCLUSION_INTENT.test(message)) {
    const ex = product.exclusions.join('; ');
    const line = {
      en: `${product.name} does NOT cover: ${ex}. If a claim mentions an excluded cause, it is sent to a human reviewer and never auto-rejected.`,
      hi: `${product.name} में ये शामिल नहीं हैं: ${ex}। बहिष्कृत कारण वाला क्लेम मानव समीक्षक को भेजा जाता है, अपने आप अस्वीकार नहीं होता।`,
      kn: `${product.name} ನಲ್ಲಿ ಇವು ಒಳಗೊಂಡಿಲ್ಲ: ${ex}. ಅಂತಹ ಕ್ಲೈಮ್ ಅನ್ನು ಮಾನವ ಪರಿಶೀಲನೆಗೆ ಕಳುಹಿಸಲಾಗುತ್ತದೆ, ತಾನಾಗಿ ತಿರಸ್ಕರಿಸುವುದಿಲ್ಲ.`,
    }[lang];
    return { reply: line, requiresExplicitConfirmation: false };
  }

  if (PRICE_INTENT.test(message)) {
    if (offer) {
      const extra = product.parametric
        ? `Payout is 50% at ${FLIGHT_THRESHOLDS.partialMin} min delay and 100% at ${FLIGHT_THRESHOLDS.fullMin} min or cancellation.`
        : `Approved screen repairs carry a ${Math.round(DEDUCTIBLE * 100)}% deductible.`;
      const line = {
        en: `${product.name}: premium is ${inr(offer.premiumPaise)} (GST inclusive) for up to ${inr(offer.sumInsuredPaise)} cover. ${extra}`,
        hi: `${product.name}: प्रीमियम ${inr(offer.premiumPaise)} (GST सहित) और कवर ${inr(offer.sumInsuredPaise)} तक है। ${extra}`,
        kn: `${product.name}: ಪ್ರೀಮಿಯಂ ${inr(offer.premiumPaise)} (GST ಸೇರಿ), ಕವರ್ ${inr(offer.sumInsuredPaise)} ವರೆಗೆ. ${extra}`,
      }[lang];
      return { reply: line, requiresExplicitConfirmation: false };
    }
    return { reply: `${product.name}: ${product.coverage[lang]}`, requiresExplicitConfirmation: false };
  }

  if (CLAIM_INTENT.test(message)) {
    const line = product.parametric
      ? {
          en: `${product.name} is parametric — no claim form needed. Official flight data triggers 50% payout at ${FLIGHT_THRESHOLDS.partialMin}+ min delay and 100% at ${FLIGHT_THRESHOLDS.fullMin}+ min or cancellation (bought 1h+ before departure).`,
          hi: `${product.name} पैरामीट्रिक है — कोई क्लेम फ़ॉर्म नहीं। आधिकारिक उड़ान डेटा से ${FLIGHT_THRESHOLDS.partialMin}+ मिनट देरी पर 50% और ${FLIGHT_THRESHOLDS.fullMin}+ मिनट या रद्द होने पर 100% भुगतान।`,
          kn: `${product.name} ಪ್ಯಾರಾಮೆಟ್ರಿಕ್ ಆಗಿದೆ — ಕ್ಲೈಮ್ ಫಾರ್ಮ್ ಅಗತ್ಯವಿಲ್ಲ. ${FLIGHT_THRESHOLDS.partialMin}+ ನಿಮಿಷ ತಡವಾದರೆ 50% ಮತ್ತು ${FLIGHT_THRESHOLDS.fullMin}+ ನಿಮಿಷ ಅಥವಾ ರದ್ದಾದರೆ 100% ಪಾವತಿ.`,
        }[lang]
      : {
          en: `${product.name} covers accidental screen damage up to your cover limit minus a ${Math.round(DEDUCTIBLE * 100)}% deductible. Upload your repair invoice (OCR extracts details for you to verify) and a damage photo. AI never auto-rejects.`,
          hi: `${product.name} में स्क्रीन टूटने पर ${Math.round(DEDUCTIBLE * 100)}% डिडक्टिबल के बाद कवर राशि तक मरम्मत खर्च मिलता है। बिल अपलोड कर विवरण सत्यापित करें; AI कभी अपने आप अस्वीकार नहीं करता।`,
          kn: `${product.name} ನಲ್ಲಿ ಆಕಸ್ಮಿಕ ಸ್ಕ್ರೀನ್ ಹಾನಿಗೆ ${Math.round(DEDUCTIBLE * 100)}% ಡಿಡಕ್ಟಿಬಲ್ ಕಳೆದು ಕವರ್ ಮೊತ್ತದವರೆಗೆ ಸಿಗುತ್ತದೆ. ಬಿಲ್ ವಿವರಗಳನ್ನು ಪರಿಶೀಲಿಸಿ ಸಲ್ಲಿಸಿ; AI ತಾನಾಗಿ ತಿರಸ್ಕರಿಸುವುದಿಲ್ಲ.`,
        }[lang];
    return { reply: line, requiresExplicitConfirmation: false };
  }

  const line = {
    en: `${product.name}: ${product.coverage[lang]}${offer ? ` Premium: ${inr(offer.premiumPaise)} for up to ${inr(offer.sumInsuredPaise)}.` : ''} Exclusions include: ${product.exclusions.slice(0, 3).join(', ')}. Ask me about exclusions, pricing, or claims.`,
    hi: `${product.name}: ${product.coverage.hi}${offer ? ` प्रीमियम: ${inr(offer.premiumPaise)}, कवर: ${inr(offer.sumInsuredPaise)} तक।` : ''} आप शर्तों, कीमत या क्लेम के बारे में पूछ सकते हैं।`,
    kn: `${product.name}: ${product.coverage.kn}${offer ? ` ಪ್ರೀಮಿಯಂ: ${inr(offer.premiumPaise)}, ಕವರ್: ${inr(offer.sumInsuredPaise)} ವರೆಗೆ.` : ''} ನಿಯಮಗಳು, ಬೆಲೆ ಅಥವಾ ಕ್ಲೈಮ್ ಬಗ್ಗೆ ಕೇಳಬಹುದು.`,
  }[lang];
  return { reply: line, requiresExplicitConfirmation: false };
}

function validateAgentReply(reply: unknown, offer: AgentContext['offer']): reply is string {
  if (typeof reply !== 'string' || !reply.trim() || reply.length > 600) return false;
  if (BANNED_PROMISES.test(reply)) return false;
  // If an offer is present and the reply mentions rupee amounts, ensure it doesn't invent a wrong premium/cover.
  if (offer) {
    const allowedRupees = new Set([
      Math.round(offer.premiumPaise / 100),
      Math.round(offer.sumInsuredPaise / 100),
      Math.round((offer.sumInsuredPaise * 0.5) / 100),
    ]);
    const matches = reply.match(/₹\s?\d[\d,]*/g) ?? [];
    for (const m of matches) {
      const n = Number(m.replace(/[₹,\s]/g, ''));
      if (!allowedRupees.has(n)) return false;
    }
  }
  return true;
}

/**
 * Grounded conversational policy agent.
 * Hard rules:
 *  - Read-only tools only: never issues a policy or approves/rejects a claim.
 *  - Ambiguous purchase phrases always return requiresExplicitConfirmation=true.
 *  - Every LLM reply passes fact/promise guardrails or falls back to deterministic policy wording.
 */
export async function runPolicyAgent(message: string, ctx: AgentContext): Promise<AgentOutput> {
  const { toolsUsed, citations, product, matchedOffer } = gatherGroundedFacts(message, ctx);
  const purchaseAttempt = isAmbiguousPurchaseIntent(message);
  if (purchaseAttempt) {
    const fallback = deterministicReply(message, ctx, product, matchedOffer);
    return { reply: fallback.reply, toolsUsed, citations, generatedBy: 'rules', requiresExplicitConfirmation: true };
  }

  const langName = { en: 'English', hi: 'Hindi', kn: 'Kannada' }[ctx.lang];
  const system = `You are Moment Cover's calm, factual insurance assistant replying in ${langName}.
Answer ONLY about the product specified in "product" using the verified facts below. Never invent premiums, coverage, or guarantees. Never issue a policy or promise claim approval. Max 3 concise sentences.
Return ONLY JSON: {"reply": string}.`;
  const facts = {
    offer: matchedOffer ? { productCode: matchedOffer.productCode, premium: inr(matchedOffer.premiumPaise), sumInsured: inr(matchedOffer.sumInsuredPaise) } : null,
    product: product ? { name: product.name, coverage: product.coverage.en, exclusions: product.exclusions, parametric: product.parametric } : null,
    deductiblePct: Math.round(DEDUCTIBLE * 100),
    flightThresholds: FLIGHT_THRESHOLDS,
    activePoliciesCount: ctx.activePolicies.length,
    customerQuestion: message.slice(0, 400),
  };

  const llm = await claudeJson<{ reply?: string }>(system, [{ type: 'text', text: JSON.stringify(facts) }], 240);
  if (llm?.reply && validateAgentReply(llm.reply, matchedOffer)) {
    return { reply: llm.reply.trim(), toolsUsed, citations, generatedBy: 'claude', requiresExplicitConfirmation: false };
  }

  const det = deterministicReply(message, ctx, product, matchedOffer);
  return { reply: det.reply, toolsUsed, citations, generatedBy: 'rules', requiresExplicitConfirmation: det.requiresExplicitConfirmation };
}
