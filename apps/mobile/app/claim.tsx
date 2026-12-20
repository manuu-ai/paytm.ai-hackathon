import { inr, type ClaimDTO } from '@moment-cover/contracts';
import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { api } from '../lib/api';
import { useApp } from '../lib/AppContext';
import { captureDamagePhoto, triggerTapHaptic } from '../lib/device';
import { clearClaimDraft, loadClaimDraft, saveClaimDraft } from '../lib/drafts';

export default function ClaimScreen() {
  const { me, refresh, showPayout } = useApp();
  const devicePolicies = (me?.policies ?? []).filter((p) => p.productCode === 'DEVICE_SCREEN' && p.status === 'active');

  const [policyId, setPolicyId] = useState('');
  const [claimedRupees, setClaimedRupees] = useState('8000');
  const [description, setDescription] = useState('');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [photo, setPhoto] = useState<{ mediaType: 'image/jpeg' | 'image/png' | 'image/webp'; base64: string; uri?: string } | null>(null);
  const [statusMsg, setStatusMsg] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!policyId && devicePolicies[0]) setPolicyId(devicePolicies[0].id);
  }, [devicePolicies, policyId]);

  useEffect(() => {
    loadClaimDraft().then((draft) => {
      if (!draft) return;
      if (draft.policyId) setPolicyId(draft.policyId);
      if (draft.claimedRupees) setClaimedRupees(draft.claimedRupees);
      if (draft.description) setDescription(draft.description);
      if (draft.invoiceNumber) setInvoiceNumber(draft.invoiceNumber);
      if (draft.image) setPhoto(draft.image);
      setStatusMsg(`Restored offline draft saved ${new Date(draft.savedAt).toLocaleTimeString()}`);
    });
  }, []);

  const handleCapture = async () => {
    try {
      const captured = await captureDamagePhoto();
      if (captured) {
        setPhoto(captured);
        setStatusMsg('Photo captured (only SHA-256 hash & size are stored on server).');
      }
    } catch (e: any) {
      setStatusMsg(e.message);
    }
  };

  const handleSaveDraft = async () => {
    await saveClaimDraft({ policyId, claimedRupees, description, invoiceNumber, image: photo ? { mediaType: photo.mediaType, base64: photo.base64 } : null });
    setStatusMsg('Draft saved offline on device.');
  };

  const submit = async () => {
    if (!policyId) {
      setStatusMsg('Select an active Screen Damage policy first.');
      return;
    }
    setBusy(true);
    setStatusMsg('');
    await triggerTapHaptic();
    const before = me?.user?.wallet_paise ?? 0;
    try {
      const res = await api<{ claim: ClaimDTO }>('/api/claims/damage', {
        method: 'POST',
        idem: true,
        body: {
          policyId,
          claimedRupees: Number(claimedRupees),
          description,
          incidentDate: new Date().toISOString(),
          invoiceNumber: invoiceNumber || undefined,
          image: photo ? { mediaType: photo.mediaType, base64: photo.base64 } : undefined,
        },
      });
      await clearClaimDraft();
      setDescription('');
      setInvoiceNumber('');
      setPhoto(null);
      const updated = await refresh();
      const after = updated?.user?.wallet_paise ?? before;
      if (after > before) showPayout(after - before, before, after);
      setStatusMsg(`Claim ${res.claim.status.replace('_', ' ')}: ${res.claim.decision.explanation}`);
    } catch (e: any) {
      setStatusMsg(e.message);
    } finally {
      setBusy(false);
    }
  };

  const claims = me?.claims ?? [];

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <View style={styles.card}>
        <Text style={styles.title}>Submit Screen Damage Claim</Text>
        <Text style={styles.sub}>Rules decide eligibility; AI never auto-rejects a claim.</Text>

        {devicePolicies.length === 0 ? (
          <Text style={styles.warn}>Buy a Screen Damage Cover from the Home tab first (e.g., Apple iPhone 16).</Text>
        ) : (
          <>
            <View style={styles.pickerRow}>
              {devicePolicies.map((p) => (
                <Pressable key={p.id} style={[styles.pickBtn, policyId === p.id && styles.pickBtnActive]} onPress={() => setPolicyId(p.id)}>
                  <Text style={[styles.pickText, policyId === p.id && styles.pickTextActive]}>
                    {p.details.device ?? p.policyNumber}
                  </Text>
                </Pressable>
              ))}
            </View>

            <Text style={styles.label}>Repair estimate (₹)</Text>
            <TextInput style={styles.input} keyboardType="numeric" value={claimedRupees} onChangeText={setClaimedRupees} />

            <Text style={styles.label}>What happened? (EN / HI / KN)</Text>
            <TextInput
              style={[styles.input, { minHeight: 74, textAlignVertical: 'top' }]}
              multiline
              placeholder="e.g. Phone slipped and screen cracked across the display, no water damage"
              value={description}
              onChangeText={setDescription}
            />

            <Text style={styles.label}>Repair invoice number (optional)</Text>
            <TextInput style={styles.input} placeholder="INV-1001" value={invoiceNumber} onChangeText={setInvoiceNumber} />

            <View style={styles.btnRow}>
              <Pressable style={styles.secBtn} onPress={handleCapture}>
                <Text style={styles.secText}>{photo ? '✓ Retake photo' : '📷 Capture photo'}</Text>
              </Pressable>
              <Pressable style={styles.secBtn} onPress={handleSaveDraft}>
                <Text style={styles.secText}>Save offline draft</Text>
              </Pressable>
            </View>

            <Pressable style={[styles.primaryBtn, busy && { opacity: 0.5 }]} disabled={busy} onPress={submit}>
              <Text style={styles.primaryText}>{busy ? 'Submitting...' : 'Submit claim'}</Text>
            </Pressable>
          </>
        )}

        {statusMsg ? <Text style={styles.statusMsg}>{statusMsg}</Text> : null}
      </View>

      {/* Claims Status Timeline */}
      <Text style={styles.sectionTitle}>Claim history & rule checks</Text>
      {claims.map((c) => (
        <View key={c.id} style={styles.card}>
          <View style={styles.rowBetween}>
            <Text style={styles.claimHead}>{c.policyNumber ?? c.policyId}</Text>
            <Text style={[styles.chip, c.status === 'auto_approved' || c.status === 'approved' ? styles.chipOk : c.status === 'rejected' ? styles.chipBad : styles.chipWarn]}>
              {c.status.replace('_', ' ').toUpperCase()}
            </Text>
          </View>
          <Text style={styles.claimMeta}>{c.kind} · Claimed {inr(c.claimedPaise)} · Payout {inr(c.payoutPaise)} · Risk {c.fraudScore}</Text>
          <Text style={styles.claimBody}>{c.decision.explanation}</Text>
          {c.decision.checks.map((k) => (
            <Text key={k.id} style={[styles.checkLine, { color: k.passed ? '#166534' : '#991b1b' }]}>
              {k.passed ? 'PASS' : 'FAIL'} · {k.label}
            </Text>
          ))}
          {c.reviewNote ? <Text style={styles.note}>Reviewer note: {c.reviewNote}</Text> : null}
        </View>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#f5f8fc' },
  content: { padding: 16, paddingBottom: 32 },
  card: { backgroundColor: '#fff', borderRadius: 16, padding: 16, marginBottom: 12, borderWidth: 1, borderColor: '#e2e8f0' },
  title: { fontSize: 17, fontWeight: '800', color: '#0f172a' },
  sub: { fontSize: 12, color: '#64748b', marginTop: 2, marginBottom: 12 },
  warn: { color: '#92400e', backgroundColor: '#fef3c7', padding: 12, borderRadius: 10, fontSize: 13 },
  pickerRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 12 },
  pickBtn: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, backgroundColor: '#f1f5f9' },
  pickBtnActive: { backgroundColor: '#002e6e' },
  pickText: { fontSize: 12, fontWeight: '700', color: '#334155' },
  pickTextActive: { color: '#fff' },
  label: { fontSize: 12, fontWeight: '700', color: '#475569', marginTop: 6, marginBottom: 4 },
  input: { borderWidth: 1, borderColor: '#cbd5e1', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14, color: '#0f172a', backgroundColor: '#fff' },
  btnRow: { flexDirection: 'row', gap: 8, marginTop: 12 },
  secBtn: { flex: 1, backgroundColor: '#e0f4fc', paddingVertical: 11, borderRadius: 10, alignItems: 'center' },
  secText: { color: '#002e6e', fontWeight: '700', fontSize: 12 },
  primaryBtn: { marginTop: 10, backgroundColor: '#00baf2', paddingVertical: 14, borderRadius: 12, alignItems: 'center' },
  primaryText: { color: '#fff', fontWeight: '800', fontSize: 15 },
  statusMsg: { marginTop: 10, fontSize: 12, color: '#002e6e', backgroundColor: '#f1f5f9', padding: 10, borderRadius: 8 },
  sectionTitle: { fontSize: 13, fontWeight: '800', color: '#475569', marginVertical: 8, textTransform: 'uppercase', letterSpacing: 0.6 },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  claimHead: { fontSize: 14, fontWeight: '800', color: '#0f172a' },
  chip: { fontSize: 10, fontWeight: '800', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 99 },
  chipOk: { backgroundColor: '#dcfce7', color: '#166534' },
  chipWarn: { backgroundColor: '#fef3c7', color: '#92400e' },
  chipBad: { backgroundColor: '#fee2e2', color: '#991b1b' },
  claimMeta: { fontSize: 11, color: '#64748b', marginTop: 3 },
  claimBody: { fontSize: 13, color: '#334155', marginVertical: 6 },
  checkLine: { fontSize: 11, fontWeight: '600', marginTop: 2 },
  note: { fontSize: 12, color: '#475569', fontStyle: 'italic', marginTop: 6 },
});
