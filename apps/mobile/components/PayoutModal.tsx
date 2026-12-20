import { inr, type Lang } from '@moment-cover/contracts';
import React, { useEffect, useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { speakOfferOrPayout, stopSpeech, triggerPayoutHaptics } from '../lib/device';

const VOICE_LINE: Record<Lang, (n: number) => string> = {
  en: (n) => `Claim approved. ${n} rupees have been added to your Paytm Wallet.`,
  hi: (n) => `आपका क्लेम मंज़ूर हो गया। ${n} रुपये आपके पेटीएम वॉलेट में जमा हो गए हैं।`,
  kn: (n) => `ನಿಮ್ಮ ಕ್ಲೈಮ್ ಅನುಮೋದನೆಯಾಗಿದೆ. ${n} ರೂಪಾಯಿ ನಿಮ್ಮ ಪೇಟಿಎಂ ವಾಲೆಟ್‌ಗೆ ಜಮೆ ಆಗಿದೆ.`,
};

interface Props {
  event: { amount: number; from: number; to: number } | null;
  lang: Lang;
  onClose: () => void;
}

export function PayoutModal({ event, lang, onClose }: Props) {
  const [shown, setShown] = useState(event?.from ?? 0);

  useEffect(() => {
    if (!event) return;
    setShown(event.from);
    triggerPayoutHaptics();
    speakOfferOrPayout(VOICE_LINE[lang](Math.round(event.amount / 100)), lang);

    const start = Date.now();
    const timer = setInterval(() => {
      const k = Math.min(1, (Date.now() - start) / 1400);
      setShown(Math.round(event.from + (event.to - event.from) * (1 - Math.pow(1 - k, 3))));
      if (k >= 1) clearInterval(timer);
    }, 32);

    return () => {
      clearInterval(timer);
      stopSpeech();
    };
  }, [event, lang]);

  if (!event) return null;

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <View style={styles.card}>
          <View style={styles.tick}>
            <Text style={styles.tickText}>✓</Text>
          </View>
          <Text style={styles.sub}>Claim paid automatically</Text>
          <Text style={styles.big}>+ {inr(event.amount)}</Text>
          <Text style={styles.sub}>credited to your Paytm Wallet</Text>
          <View style={styles.balBox}>
            <Text style={styles.balLabel}>Wallet balance</Text>
            <Text style={styles.balVal}>{inr(shown)}</Text>
          </View>
          <Pressable style={styles.btn} onPress={() => { stopSpeech(); onClose(); }}>
            <Text style={styles.btnText}>Done</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(0, 46, 110, 0.72)', justifyContent: 'center', alignItems: 'center', padding: 24 },
  card: { width: '100%', backgroundColor: '#fff', borderRadius: 24, padding: 28, alignItems: 'center' },
  tick: { width: 64, height: 64, borderRadius: 32, backgroundColor: '#0f8a4b', justifyContent: 'center', alignItems: 'center', marginBottom: 14 },
  tickText: { color: '#fff', fontSize: 32, fontWeight: '800' },
  sub: { fontSize: 13, color: '#64748b' },
  big: { fontSize: 36, fontWeight: '900', color: '#0f8a4b', marginVertical: 6 },
  balBox: { backgroundColor: '#f1f5f9', borderRadius: 14, paddingVertical: 12, paddingHorizontal: 20, marginVertical: 18, width: '100%', alignItems: 'center' },
  balLabel: { fontSize: 12, color: '#64748b' },
  balVal: { fontSize: 22, fontWeight: '800', color: '#002e6e', marginTop: 2 },
  btn: { backgroundColor: '#002e6e', paddingHorizontal: 32, paddingVertical: 14, borderRadius: 14 },
  btnText: { color: '#fff', fontWeight: '700', fontSize: 15 },
});
