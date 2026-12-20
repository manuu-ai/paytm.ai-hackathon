import AsyncStorage from '@react-native-async-storage/async-storage';

export interface ClaimDraft {
  policyId: string;
  claimedRupees: string;
  description: string;
  invoiceNumber: string;
  image?: { mediaType: 'image/jpeg' | 'image/png' | 'image/webp'; base64: string } | null;
  savedAt: string;
}

const DRAFT_KEY = 'mc_damage_claim_draft_v1';

export async function saveClaimDraft(draft: Omit<ClaimDraft, 'savedAt'>): Promise<void> {
  const payload: ClaimDraft = { ...draft, savedAt: new Date().toISOString() };
  await AsyncStorage.setItem(DRAFT_KEY, JSON.stringify(payload));
}

export async function loadClaimDraft(): Promise<ClaimDraft | null> {
  const raw = await AsyncStorage.getItem(DRAFT_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as ClaimDraft;
  } catch {
    return null;
  }
}

export async function clearClaimDraft(): Promise<void> {
  await AsyncStorage.removeItem(DRAFT_KEY);
}
