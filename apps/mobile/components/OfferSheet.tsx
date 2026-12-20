import { inr, type OfferDTO } from '@moment-cover/contracts';
import React, { useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { confirmWithBiometrics, speakOfferOrPayout, stopSpeech, triggerTapHaptic } from '../lib/device';

interface Props {
  offer: OfferDTO | null;
  busy: boolean;
  onAccept: (offerId: string) => Promise<void>;
  onDecline: (offerId: string) => Promise<void>;
  onClose: () => void;
}

export function OfferSheet({ offer, busy, onAccept, onDecline, onClose }: Props) {
  const [agreed, setAgreed] = useState(false);
  const [localError, setLocalError] = useState('');

  if (!offer) return null;

  const handleBuy = async () => {
    setLocalError('');
    await triggerTapHaptic();
    const bio = await confirmWithBiometrics(`Confirm ${inr(offer.premiumPaise)} cover purchase`);
    if (!bio.ok) {
      setLocalError(bio.reason ?? 'Biometric confirmation cancelled');
      return;
    }
    stopSpeech();
    await onAccept(offer.id);
    setAgreed(false);
  };

  return (
    <Modal visible={!!offer} animationType="slide" transparent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.handle} />
          <ScrollView contentContainerStyle={{ paddingBottom: 12 }}>
            <View style={styles.badgeRow}>
              <Text style={styles.badge}>{offer.generatedBy === 'claude' ? 'AI copy · Guardrail verified' : 'Vetted template'}</Text>
              <Pressable onPress={() => speakOfferOrPayout(`${offer.message.headline}. ${offer.message.body}. ${offer.message.whyNow}`, offer.language)}>
                <Text style={styles.listen}>🔊 Listen</Text>
              </Pressable>
            </View>

            <Text style={styles.headline}>{offer.message.headline}</Text>
            <Text style={styles.body}>{offer.message.body}</Text>
            <Text style={styles.whyNow}>Why now: {offer.message.whyNow}</Text>

            <View style={styles.priceBox}>
              <View style={styles.priceRow}>
                <Text style={styles.priceLabel}>Premium</Text>
                <Text style={styles.priceVal}>{inr(offer.premiumPaise)}</Text>
              </View>
              <View style={styles.priceRow}>
                <Text style={styles.priceLabel}>Cover amount</Text>
                <Text style={styles.coverVal}>{inr(offer.sumInsuredPaise)}</Text>
              </View>
              <View style={styles.divider} />
              <Text style={styles.factorTitle}>Pricing factors</Text>
              {offer.pricing.factors.map((f, i) => (
                <View key={i} style={styles.priceRow}>
                  <Text style={styles.factorText}>{f.name}</Text>
                  <Text style={styles.factorVal}>×{f.value}</Text>
                </View>
              ))}
            </View>

            <View style={styles.consentRow}>
              <Switch value={agreed} onValueChange={setAgreed} trackColor={{ true: '#00baf2', false: '#cbd5e1' }} />
              <Text style={styles.disclosure}>{offer.message.disclosure}</Text>
            </View>

            {localError ? <Text style={styles.err}>{localError}</Text> : null}

            <Pressable
              style={[styles.primaryBtn, (!agreed || busy) && styles.btnDisabled]}
              disabled={!agreed || busy}
              onPress={handleBuy}
            >
              <Text style={styles.primaryText}>{busy ? 'Issuing policy...' : `Buy cover · ${inr(offer.premiumPaise)}`}</Text>
            </Pressable>

            <Pressable
              style={styles.secondaryBtn}
              disabled={busy}
              onPress={async () => {
                stopSpeech();
                await onDecline(offer.id);
                setAgreed(false);
              }}
            >
              <Text style={styles.secondaryText}>Not now (7-day cooldown)</Text>
            </Pressable>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(15, 23, 42, 0.45)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: '#fff', borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 20, paddingTop: 10, paddingBottom: 28, maxHeight: '88%' },
  handle: { alignSelf: 'center', width: 42, height: 4, borderRadius: 2, backgroundColor: '#cbd5e1', marginBottom: 14 },
  badgeRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 },
  badge: { fontSize: 11, fontWeight: '700', color: '#002e6e', backgroundColor: '#e0f4fc', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 99 },
  listen: { fontSize: 13, fontWeight: '600', color: '#00baf2' },
  headline: { fontSize: 22, fontWeight: '800', color: '#0f172a', marginBottom: 6 },
  body: { fontSize: 15, color: '#334155', lineHeight: 22, marginBottom: 8 },
  whyNow: { fontSize: 13, color: '#64748b', marginBottom: 14 },
  priceBox: { backgroundColor: '#f8fafc', borderRadius: 16, padding: 14, borderWidth: 1, borderColor: '#e2e8f0', marginBottom: 14 },
  priceRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginVertical: 3 },
  priceLabel: { fontSize: 14, color: '#475569' },
  priceVal: { fontSize: 20, fontWeight: '800', color: '#002e6e' },
  coverVal: { fontSize: 16, fontWeight: '700', color: '#0f8a4b' },
  divider: { height: 1, backgroundColor: '#e2e8f0', marginVertical: 8 },
  factorTitle: { fontSize: 12, fontWeight: '700', color: '#64748b', marginBottom: 4 },
  factorText: { fontSize: 12, color: '#475569', flex: 1, paddingRight: 8 },
  factorVal: { fontSize: 12, fontWeight: '700', color: '#0f172a' },
  consentRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 14 },
  disclosure: { flex: 1, fontSize: 12, color: '#64748b', lineHeight: 16 },
  err: { color: '#b91c1c', fontSize: 13, marginBottom: 10 },
  primaryBtn: { backgroundColor: '#00baf2', borderRadius: 14, paddingVertical: 15, alignItems: 'center', marginBottom: 10 },
  btnDisabled: { opacity: 0.45 },
  primaryText: { color: '#fff', fontSize: 16, fontWeight: '800' },
  secondaryBtn: { paddingVertical: 12, alignItems: 'center' },
  secondaryText: { color: '#64748b', fontSize: 14, fontWeight: '600' },
});
