import { inr, type PolicyDTO } from '@moment-cover/contracts';
import React, { useEffect, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { api } from '../lib/api';
import { useApp } from '../lib/AppContext';
import { triggerTapHaptic } from '../lib/device';

export default function CoversScreen() {
  const { me, loading, refresh, showPayout } = useApp();
  const [now, setNow] = useState(Date.now());
  const [busyId, setBusyId] = useState('');
  const [msg, setMsg] = useState('');

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const undo = async (p: PolicyDTO) => {
    setBusyId(p.id);
    setMsg('');
    await triggerTapHaptic();
    try {
      await api(`/api/policies/${p.id}/undo`, { method: 'POST', idem: true });
      setMsg(`Undone ${p.policyNumber}. Refunded ${inr(p.premiumPaise)} to wallet.`);
      await refresh();
    } catch (e: any) {
      setMsg(e.message);
    } finally {
      setBusyId('');
    }
  };

  const triggerFlight = async (p: PolicyDTO, delayMinutes: number, cancelled = false) => {
    setBusyId(p.id);
    setMsg('');
    const before = me?.user?.wallet_paise ?? 0;
    try {
      const r = await api('/api/demo/flight-event', {
        method: 'POST',
        body: { flightNo: p.details.flightNo, delayMinutes, cancelled },
      });
      const updated = await refresh();
      const after = updated?.user?.wallet_paise ?? before;
      if (after > before) {
        showPayout(after - before, before, after);
      } else {
        setMsg(r.skipped?.[0]?.decision?.explanation ?? 'Flight event logged.');
      }
    } catch (e: any) {
      setMsg(e.message);
    } finally {
      setBusyId('');
    }
  };

  const policies = me?.policies ?? [];

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={loading} onRefresh={refresh} tintColor="#00baf2" />}
    >
      {msg ? <View style={styles.banner}><Text style={styles.bannerText}>{msg}</Text></View> : null}

      {policies.length === 0 ? (
        <View style={styles.empty}>
          <Text style={styles.emptyTitle}>No covers yet</Text>
          <Text style={styles.emptySub}>Trigger a flight or phone purchase on the Home tab to get instant cover.</Text>
        </View>
      ) : null}

      {policies.map((p) => {
        const secsLeft = p.undoUntil ? Math.max(0, Math.floor((new Date(p.undoUntil).getTime() - now) / 1000)) : 0;
        const canUndo = p.source === 'auto' && p.status === 'active' && secsLeft > 0;
        const isFlight = p.productCode === 'TRIP_DELAY' && p.status === 'active';
        const mm = String(Math.floor(secsLeft / 60)).padStart(2, '0');
        const ss = String(secsLeft % 60).padStart(2, '0');

        return (
          <View key={p.id} style={styles.card}>
            <View style={styles.rowBetween}>
              <Text style={styles.title}>{p.productName ?? p.productCode}</Text>
              <Text style={[styles.chip, p.status === 'active' ? styles.chipOk : p.status === 'claimed' ? styles.chipBlue : styles.chipMuted]}>
                {p.status.toUpperCase()}
              </Text>
            </View>
            <Text style={styles.meta}>{p.policyNumber} · {p.source === 'auto' ? 'Auto-protect' : 'Manual opt-in'}</Text>
            <Text style={styles.meta}>
              {p.details.flightNo ? `${p.details.route ?? ''} · Flight ${p.details.flightNo}` : p.details.device ?? ''}
            </Text>
            <View style={styles.amounts}>
              <Text style={styles.amtText}>Premium: <Text style={styles.bold}>{inr(p.premiumPaise)}</Text></Text>
              <Text style={styles.amtText}>Cover: <Text style={styles.bold}>{inr(p.sumInsuredPaise)}</Text></Text>
            </View>

            {canUndo ? (
              <Pressable style={styles.undoBtn} disabled={busyId === p.id} onPress={() => undo(p)}>
                <Text style={styles.undoText}>Undo & refund ({mm}:{ss} left)</Text>
              </Pressable>
            ) : null}

            {isFlight ? (
              <View style={styles.flightActions}>
                <Text style={styles.feedLabel}>Simulate official flight feed:</Text>
                <View style={styles.btnRow}>
                  <Pressable style={styles.simBtn} disabled={busyId === p.id} onPress={() => triggerFlight(p, 150)}>
                    <Text style={styles.simText}>+150 min (50%)</Text>
                  </Pressable>
                  <Pressable style={styles.simBtn} disabled={busyId === p.id} onPress={() => triggerFlight(p, 260)}>
                    <Text style={styles.simText}>+260 min (100%)</Text>
                  </Pressable>
                  <Pressable style={[styles.simBtn, styles.cancelBtn]} disabled={busyId === p.id} onPress={() => triggerFlight(p, 0, true)}>
                    <Text style={[styles.simText, { color: '#991b1b' }]}>Cancel</Text>
                  </Pressable>
                </View>
              </View>
            ) : null}
          </View>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#f5f8fc' },
  content: { padding: 16, paddingBottom: 32 },
  banner: { backgroundColor: '#e0f4fc', borderRadius: 12, padding: 12, marginBottom: 12 },
  bannerText: { color: '#002e6e', fontSize: 13, fontWeight: '600' },
  empty: { backgroundColor: '#fff', borderRadius: 16, padding: 28, alignItems: 'center', marginTop: 20 },
  emptyTitle: { fontSize: 18, fontWeight: '700', color: '#0f172a', marginBottom: 6 },
  emptySub: { fontSize: 13, color: '#64748b', textAlign: 'center' },
  card: { backgroundColor: '#fff', borderRadius: 16, padding: 16, marginBottom: 12, borderWidth: 1, borderColor: '#e2e8f0' },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  title: { fontSize: 16, fontWeight: '800', color: '#0f172a' },
  chip: { fontSize: 10, fontWeight: '800', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 99 },
  chipOk: { backgroundColor: '#dcfce7', color: '#166534' },
  chipBlue: { backgroundColor: '#e0f4fc', color: '#002e6e' },
  chipMuted: { backgroundColor: '#f1f5f9', color: '#64748b' },
  meta: { fontSize: 12, color: '#64748b', marginTop: 3 },
  amounts: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: '#f1f5f9' },
  amtText: { fontSize: 13, color: '#475569' },
  bold: { fontWeight: '800', color: '#0f172a' },
  undoBtn: { marginTop: 12, backgroundColor: '#fef3c7', borderRadius: 10, paddingVertical: 10, alignItems: 'center' },
  undoText: { color: '#92400e', fontWeight: '700', fontSize: 13 },
  flightActions: { marginTop: 12, paddingTop: 10, borderTopWidth: 1, borderTopColor: '#f1f5f9' },
  feedLabel: { fontSize: 11, fontWeight: '700', color: '#64748b', marginBottom: 6 },
  btnRow: { flexDirection: 'row', gap: 6 },
  simBtn: { flex: 1, backgroundColor: '#e0f4fc', paddingVertical: 8, borderRadius: 8, alignItems: 'center' },
  cancelBtn: { backgroundColor: '#fee2e2' },
  simText: { color: '#002e6e', fontSize: 11, fontWeight: '700' },
});
