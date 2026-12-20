import { inr, type OfferDTO, type PolicyDTO, type TransactionResponseDTO } from '@moment-cover/contracts';
import React, { useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { OfferSheet } from '../components/OfferSheet';
import { api } from '../lib/api';
import { useApp } from '../lib/AppContext';
import { triggerTapHaptic } from '../lib/device';

const days = (n: number) => new Date(Date.now() + n * 86400_000).toISOString();
const CAPS = [200, 500, 1000, 2000];

const SCENARIOS = [
  { label: 'Groceries', sub: 'BigBasket · no risk moment', merchant: 'BigBasket', category: 'grocery' as const, amount: 640 },
  { label: 'Flight BLR → DEL', sub: 'IndiGo 6E-204 · departs in 3d', merchant: 'IndiGo', category: 'flight' as const, amount: 8450, meta: () => ({ route: 'BLR-DEL', flightNo: '6E-204', departure: days(3) }) },
  { label: 'Flight BLR → BOM', sub: 'IndiGo 6E-501 · departs in 4d', merchant: 'IndiGo', category: 'flight' as const, amount: 9000, meta: () => ({ route: 'BLR-BOM', flightNo: '6E-501', departure: days(4) }) },
  { label: 'Apple iPhone 16', sub: 'Electronics purchase', merchant: 'Apple Store', category: 'electronics' as const, amount: 79900, meta: () => ({ device: 'Apple iPhone 16' }) },
];

export default function HomeScreen() {
  const { users, userId, me, loading, error, switchUser, refresh, clearError } = useApp();
  const [offer, setOffer] = useState<OfferDTO | null>(null);
  const [autoNotice, setAutoNotice] = useState<PolicyDTO | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const pushLog = (msg: string) => setLog((p) => [msg, ...p].slice(0, 6));

  const pay = async (s: (typeof SCENARIOS)[number]) => {
    setBusy(true);
    clearError();
    await triggerTapHaptic();
    try {
      const r = await api<TransactionResponseDTO>('/api/transactions', {
        method: 'POST',
        idem: true,
        body: { merchant: s.merchant, category: s.category, amountRupees: s.amount, meta: s.meta?.() ?? {} },
      });
      if (r.autoPolicy) {
        setAutoNotice(r.autoPolicy);
        setOffer(null);
        pushLog(`Auto-protect issued ${r.autoPolicy.policyNumber} (${inr(r.autoPolicy.premiumPaise)})`);
      } else if (r.offer) {
        setOffer(r.offer);
        setAutoNotice(null);
        pushLog(`Offer shown: ${r.offer.productCode} for ${inr(r.offer.premiumPaise)}`);
      } else {
        setOffer(null);
        pushLog(r.detection.suppressedBy[0] ?? r.detection.reasons[0] ?? 'No cover needed');
      }
      await refresh();
    } catch (e: any) {
      pushLog(`Error: ${e.message}`);
    } finally {
      setBusy(false);
    }
  };

  const acceptOffer = async (offerId: string) => {
    setBusy(true);
    try {
      const r = await api<{ policy: PolicyDTO }>(`/api/offers/${offerId}/accept`, {
        method: 'POST',
        idem: true,
        body: { consentAccepted: true },
      });
      setOffer(null);
      pushLog(`Policy ${r.policy.policyNumber} issued!`);
      await refresh();
    } catch (e: any) {
      pushLog(`Purchase failed: ${e.message}`);
    } finally {
      setBusy(false);
    }
  };

  const declineOffer = async (offerId: string) => {
    setBusy(true);
    try {
      await api(`/api/offers/${offerId}/decline`, { method: 'POST', idem: true });
      setOffer(null);
      pushLog('Offer declined (7-day cooldown started)');
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const saveAuto = async (enabled: boolean, monthlyCapRupees: number) => {
    setBusy(true);
    try {
      await api('/api/auto-protect', { method: 'PUT', body: { enabled, monthlyCapRupees } });
      pushLog(enabled ? `Auto-protect ON (cap ₹${monthlyCapRupees}/mo)` : 'Auto-protect OFF');
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const undoNotice = async () => {
    if (!autoNotice) return;
    setBusy(true);
    try {
      await api(`/api/policies/${autoNotice.id}/undo`, { method: 'POST', idem: true });
      pushLog(`Refunded ${inr(autoNotice.premiumPaise)} to wallet`);
      setAutoNotice(null);
      await refresh();
    } catch (e: any) {
      pushLog(`Undo failed: ${e.message}`);
    } finally {
      setBusy(false);
    }
  };

  const ap = me?.autoProtect;
  const capRupees = Math.round((ap?.monthlyCapPaise ?? 50000) / 100);

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={loading} onRefresh={refresh} tintColor="#00baf2" />}
    >
      {error ? <Text style={styles.errBox}>{error}</Text> : null}

      {/* Wallet Card */}
      <View style={styles.walletCard}>
        <Text style={styles.walletLabel}>PAYTM WALLET BALANCE</Text>
        <Text style={styles.walletAmount}>{me ? inr(me.user.wallet_paise) : '—'}</Text>
        <Text style={styles.walletUser}>
          {me ? `${me.user.name} · ${me.user.language.toUpperCase()} · ${me.user.city ?? ''}` : 'Loading profile...'}
        </Text>
      </View>

      {/* Demo Persona Switcher */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 14 }}>
        {users.map((u) => (
          <Pressable
            key={u.id}
            style={[styles.pill, u.id === userId && styles.pillActive]}
            onPress={() => { setOffer(null); setAutoNotice(null); switchUser(u.id); }}
          >
            <Text style={[styles.pillText, u.id === userId && styles.pillTextActive]}>
              {u.name.split(' ')[0]} ({u.language.toUpperCase()})
            </Text>
          </Pressable>
        ))}
      </ScrollView>

      {/* Auto-Protect Notice Banner */}
      {autoNotice ? (
        <View style={styles.noticeCard}>
          <View style={{ flex: 1 }}>
            <Text style={styles.noticeTitle}>Auto-covered: {autoNotice.productName}</Text>
            <Text style={styles.noticeSub}>{inr(autoNotice.premiumPaise)} debited · 10-min undo available</Text>
          </View>
          <Pressable style={styles.undoBtn} onPress={undoNotice} disabled={busy}>
            <Text style={styles.undoText}>Undo</Text>
          </Pressable>
        </View>
      ) : null}

      {/* Auto-Protect Settings */}
      <View style={styles.card}>
        <View style={styles.rowBetween}>
          <View style={{ flex: 1, paddingRight: 12 }}>
            <Text style={styles.cardTitle}>Auto-Protect</Text>
            <Text style={styles.cardSub}>
              {ap ? `${inr(ap.spent30dPaise)} used of ${inr(ap.monthlyCapPaise)} monthly cap` : 'Set your monthly limit'}
            </Text>
          </View>
          <Switch
            value={!!ap?.enabled}
            disabled={busy || !ap}
            onValueChange={(v) => saveAuto(v, capRupees)}
            trackColor={{ true: '#00baf2', false: '#cbd5e1' }}
          />
        </View>
        <View style={styles.capRow}>
          {CAPS.map((c) => (
            <Pressable
              key={c}
              style={[styles.capBtn, capRupees === c && styles.capBtnActive]}
              onPress={() => saveAuto(!!ap?.enabled, c)}
            >
              <Text style={[styles.capText, capRupees === c && styles.capTextActive]}>₹{c}</Text>
            </Pressable>
          ))}
        </View>
      </View>

      {/* Simulated Payment Triggers */}
      <Text style={styles.sectionTitle}>Simulate a payment moment</Text>
      {SCENARIOS.map((s) => (
        <Pressable key={s.label} style={styles.scenarioRow} disabled={busy} onPress={() => pay(s)}>
          <View style={{ flex: 1 }}>
            <Text style={styles.scenarioTitle}>{s.label}</Text>
            <Text style={styles.scenarioSub}>{s.sub}</Text>
          </View>
          <Text style={styles.scenarioAmt}>{inr(s.amount * 100)}</Text>
        </Pressable>
      ))}

      {busy ? <ActivityIndicator color="#00baf2" style={{ marginVertical: 10 }} /> : null}

      {/* Live Trace */}
      {log.length > 0 ? (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Recent events</Text>
          {log.map((l, i) => (
            <Text key={i} style={styles.logLine}>• {l}</Text>
          ))}
        </View>
      ) : null}

      <OfferSheet
        offer={offer}
        busy={busy}
        onAccept={acceptOffer}
        onDecline={declineOffer}
        onClose={() => setOffer(null)}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#f5f8fc' },
  content: { padding: 16, paddingBottom: 32 },
  errBox: { backgroundColor: '#fee2e2', color: '#991b1b', padding: 12, borderRadius: 12, marginBottom: 12, fontSize: 13 },
  walletCard: { backgroundColor: '#002e6e', borderRadius: 20, padding: 20, marginBottom: 14 },
  walletLabel: { color: '#7dd3fc', fontSize: 11, fontWeight: '700', letterSpacing: 1 },
  walletAmount: { color: '#fff', fontSize: 34, fontWeight: '900', marginVertical: 4 },
  walletUser: { color: '#cbd5e1', fontSize: 13 },
  pill: { backgroundColor: '#fff', paddingHorizontal: 14, paddingVertical: 8, borderRadius: 99, marginRight: 8, borderWidth: 1, borderColor: '#e2e8f0' },
  pillActive: { backgroundColor: '#00baf2', borderColor: '#00baf2' },
  pillText: { color: '#334155', fontWeight: '600', fontSize: 13 },
  pillTextActive: { color: '#fff' },
  noticeCard: { backgroundColor: '#ecfdf5', borderColor: '#10b981', borderWidth: 1, borderRadius: 16, padding: 14, flexDirection: 'row', alignItems: 'center', marginBottom: 14 },
  noticeTitle: { fontSize: 14, fontWeight: '700', color: '#065f46' },
  noticeSub: { fontSize: 12, color: '#047857', marginTop: 2 },
  undoBtn: { backgroundColor: '#065f46', paddingHorizontal: 14, paddingVertical: 8, borderRadius: 10 },
  undoText: { color: '#fff', fontWeight: '700', fontSize: 13 },
  card: { backgroundColor: '#fff', borderRadius: 16, padding: 16, marginBottom: 14, borderWidth: 1, borderColor: '#e2e8f0' },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  cardTitle: { fontSize: 16, fontWeight: '800', color: '#0f172a' },
  cardSub: { fontSize: 12, color: '#64748b', marginTop: 2 },
  capRow: { flexDirection: 'row', gap: 8, marginTop: 12 },
  capBtn: { flex: 1, paddingVertical: 8, borderRadius: 10, backgroundColor: '#f1f5f9', alignItems: 'center' },
  capBtnActive: { backgroundColor: '#002e6e' },
  capText: { fontSize: 13, fontWeight: '700', color: '#334155' },
  capTextActive: { color: '#fff' },
  sectionTitle: { fontSize: 14, fontWeight: '800', color: '#475569', marginBottom: 8, textTransform: 'uppercase', letterSpacing: 0.6 },
  scenarioRow: { backgroundColor: '#fff', borderRadius: 14, padding: 14, marginBottom: 8, flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderColor: '#e2e8f0' },
  scenarioTitle: { fontSize: 15, fontWeight: '700', color: '#0f172a' },
  scenarioSub: { fontSize: 12, color: '#64748b', marginTop: 2 },
  scenarioAmt: { fontSize: 15, fontWeight: '800', color: '#002e6e' },
  logLine: { fontSize: 12, color: '#475569', marginTop: 6 },
});
