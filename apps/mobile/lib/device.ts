import type { Lang } from '@moment-cover/contracts';
import * as Haptics from 'expo-haptics';
import * as ImagePicker from 'expo-image-picker';
import * as LocalAuthentication from 'expo-local-authentication';
import * as Speech from 'expo-speech';
import { Platform } from 'react-native';

const LANG_TAG: Record<Lang, string> = {
  en: 'en-IN',
  hi: 'hi-IN',
  kn: 'kn-IN',
};

export function speakOfferOrPayout(text: string, lang: Lang): void {
  try {
    Speech.stop();
    Speech.speak(text, { language: LANG_TAG[lang], rate: 0.95 });
  } catch {
    // Graceful no-op if speech engine is unavailable on a simulator.
  }
}

export function stopSpeech(): void {
  try {
    Speech.stop();
  } catch {
    // no-op
  }
}

export async function triggerPayoutHaptics(): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  } catch {
    // no-op
  }
}

export async function triggerTapHaptic(): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  } catch {
    // no-op
  }
}

/**
 * Prompts biometric confirmation for policy purchase consent when available.
 * Gracefully allows proceeding on simulators/devices without enrolled biometrics.
 */
export async function confirmWithBiometrics(promptMessage: string): Promise<{ ok: boolean; usedBiometrics: boolean; reason?: string }> {
  if (Platform.OS === 'web') return { ok: true, usedBiometrics: false };
  try {
    const hasHardware = await LocalAuthentication.hasHardwareAsync();
    const isEnrolled = await LocalAuthentication.isEnrolledAsync();
    if (!hasHardware || !isEnrolled) {
      return { ok: true, usedBiometrics: false };
    }
    const res = await LocalAuthentication.authenticateAsync({
      promptMessage,
      fallbackLabel: 'Use passcode',
      cancelLabel: 'Cancel',
    });
    return {
      ok: res.success,
      usedBiometrics: true,
      reason: res.success ? undefined : 'Confirmation cancelled',
    };
  } catch {
    return { ok: true, usedBiometrics: false };
  }
}

export async function captureDamagePhoto(): Promise<{ mediaType: 'image/jpeg' | 'image/png' | 'image/webp'; base64: string; uri: string } | null> {
  const perm = await ImagePicker.requestCameraPermissionsAsync();
  if (!perm.granted) {
    throw new Error('Camera permission is required to capture damage evidence.');
  }
  const result = await ImagePicker.launchCameraAsync({
    mediaTypes: ['images'],
    quality: 0.5,
    base64: true,
    allowsEditing: false,
  });
  if (result.canceled || !result.assets?.[0]?.base64) return null;
  const asset = result.assets[0];
  const mediaType = asset.mimeType === 'image/png' ? 'image/png' : asset.mimeType === 'image/webp' ? 'image/webp' : 'image/jpeg';
  return { mediaType, base64: asset.base64 as string, uri: asset.uri };
}
