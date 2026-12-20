/**
 * Stable 10% holdout. The same customer id always lands in the same bucket,
 * so a restart or a demo reset does not reshuffle the experiment.
 * Bucket 0 is the control group: they still see a priced offer, but not the conversational agent.
 */
export function holdoutGroup(userId: string): 'treatment' | 'control' {
  let h = 2166136261;
  for (let i = 0; i < userId.length; i++) {
    h ^= userId.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 10 === 0 ? 'control' : 'treatment';
}

export const HOLDOUT_REPLY =
  'This account is in the holdout group. The conversational agent is withheld so we can measure how many extra customers finish when the agent is present. The price, cover limit, and exclusions on the offer are the full product. Use the consent checkbox and the buy button if you want this cover.';
