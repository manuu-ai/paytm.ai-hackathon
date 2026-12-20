import { claudeJson } from './claude';

export interface VisionResult { damageVisible: boolean; damageType: string; confidence: number }

/** Reads a damage photo with Claude vision. Returns null without an API key so the claim still processes (with a risk penalty). */
export async function analyseDamagePhoto(base64: string, mediaType: string): Promise<VisionResult | null> {
  const system = `You assess a photo submitted for a phone screen-damage insurance claim.
Return ONLY JSON: {"damageVisible": boolean, "damageType": "cracked_screen"|"scratches"|"water"|"none"|"unclear", "confidence": number between 0 and 1}.
Be conservative. If the image is not a phone, set damageVisible false.`;
  const out = await claudeJson<VisionResult>(system, [
    { type: 'image', source: { type: 'base64', media_type: mediaType, data: base64 } },
    { type: 'text', text: 'Assess this claim photo.' },
  ], 200);
  if (!out || typeof out.damageVisible !== 'boolean') return null;
  return { damageVisible: out.damageVisible, damageType: String(out.damageType ?? 'unclear'), confidence: Number(out.confidence ?? 0) };
}
