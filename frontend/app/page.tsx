'use client';
import { useCallback, useEffect, useState } from 'react';
import { api, inr } from '../lib/api';
import { asLang, canListen, listen, speak, type Lang } from '../lib/voice';
import AgentChatbot from './AgentChatbot';
import PayoutOverlay from './PayoutOverlay';

type Ev = { title: string; tone: 'info' | 'ok' | 'warn'; lines: string[] };
type Scenario = { label: string; sub: string; merchant: string; category: string; amount: number; meta?: () => Record<string, unknown> };

const days = (n: number) => new Date(Date.now() + n * 86400_000).toISOString();
const SCENARIOS: Scenario[] = [
  { label: 'Groceries', sub: 'BigBasket, no risk moment', merchant: 'BigBasket', category: 'grocery', amount: 640 },
  { label: 'Flight BLR to DEL', sub: 'IndiGo 6E-204, departs in 3 days', merchant: 'IndiGo', category: 'flight', amount: 8450, meta: () => ({ route: 'BLR-DEL', flightNo: '6E-204', departure: days(3) }) },
  { label: 'Flight BLR to BOM', sub: 'IndiGo 6E-501, departs in 4 days', merchant: 'IndiGo', category: 'flight', amount: 9000, meta: () => ({ route: 'BLR-BOM', flightNo: '6E-501', departure: days(4) }) },
  { label: 'Apple iPhone 16', sub: 'Electronics purchase', merchant: 'Apple Store', category: 'electronics', amount: 79900, meta: () => ({ device: 'Apple iPhone 16' }) },
  { label: 'Samsung Galaxy S25', sub: 'Electronics purchase', merchant: 'Croma', category: 'electronics', amount: 45000, meta: () => ({ device: 'Samsung Galaxy S25' }) },
];
const CAPS = [200, 500, 1000, 2000];
const tone = (s: string) => (s === 'auto_approved' || s === 'approved' ? 'ok' : s === 'rejected' ? 'bad' : 'warn');

export default function Customer() {
  const [users, setUsers] = useState<any[]>([]);
  const [uid, setUid] = useState('u_aarav');
  const [token, setToken] = useState('');
  const [me, setMe] = useState<any>(null);
  const [offer, setOffer] = useState<any>(null);
  const [notice, setNotice] = useState<any>(null);
  const [agree, setAgree] = useState(false);
  const [events, setEvents] = useState<Ev[]>([]);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [vmsg, setVmsg] = useState('');
  const [claimFor, setClaimFor] = useState<any>(null);
  const [payout, setPayout] = useState<{ amount: number; from: number; to: number } | null>(null);
  const [now, setNow] = useState(Date.now());
  const [chatOpen, setChatOpen] = useState(false);

  const lang: Lang = asLang(me?.user?.language);
  const push = (e: Ev) => setEvents((p) => [e, ...p].slice(0, 12));
  const refresh = useCallback(async (t: string) => { const m = await api('/api/me', { token: t }); setMe(m); return m; }, []);
  const run = async (name: string, fn: () => Promise<void>) => {
    setBusy(name); setErr('');
    try { await fn(); } catch (e: any) { setErr(e.message); } finally { setBusy(''); }
  };
  const celebrate = (before: number, m: any) => {
    if (m.user.wallet_paise > before) setPayout({ amount: m.user.wallet_paise - before, from: before, to: m.user.wallet_paise });
  };

  useEffect(() => { const i = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(i); }, []);
  useEffect(() => { api('/api/demo/users').then(setUsers).catch((e) => setErr(`Cannot reach API: ${e.message}`)); }, []);
  useEffect(() => {
    run('login', async () => {
      const r = await api('/api/auth/demo', { method: 'POST', body: { role: 'customer', userId: uid } });
      setToken(r.token); setNotice(null); setEvents([]); setClaimFor(null); setPayout(null); setChatOpen(false);
      const m = await refresh(r.token);
      setOffer(m.openOffers?.[0] ?? null);
    });
  }, [uid, refresh]);

  const pay = (s: Scenario) => run('pay', async () => {
    const r = await api('/api/transactions', { method: 'POST', token, body: { merchant: s.merchant, category: s.category, amountRupees: s.amount, meta: s.meta?.() ?? {} }, idem: true });
    const bucket = r.experimentGroup === 'control' ? 'Holdout: agent withheld, offer only' : 'Treatment: conversational agent is available';
    push({ title: `Paid ${inr(s.amount * 100)} to ${s.merchant}`, tone: 'info', lines: ['Moment engine ran on the payment event', bucket, ...r.detection.reasons] });
    if (r.detection.suppressedBy.length) push({ title: 'Offer suppressed by policy rules', tone: 'warn', lines: r.detection.suppressedBy });
    setAgree(false); setVmsg(''); setNotice(null);
    if (r.autoPolicy) {
      setOffer(null); setNotice(r.autoPolicy);
      push({ title: `Auto-protect bought ${r.autoPolicy.productName} for ${inr(r.autoPolicy.premiumPaise)}`, tone: 'ok', lines: [r.autoNote, 'Wallet debited, consent on file, audit entry written', 'You can undo for 10 minutes with a full refund'] });
    } else if (r.offer) {
      setOffer(r.offer);
      if (r.autoNote) push({ title: 'Auto-protect did not buy', tone: 'warn', lines: [r.autoNote] });
      push({ title: `Offer written by ${r.offer.generatedBy === 'claude' ? 'Claude (validated)' : 'vetted template'}`, tone: 'ok', lines: [`Premium ${inr(r.offer.premiumPaise)} for cover of ${inr(r.offer.sumInsuredPaise)}`, ...r.offer.pricing.factors.map((f: any) => `${f.name}: x${f.value}`)] });
    } else setOffer(null);
    await refresh(token);
  });

  const accept = () => run('accept', async () => {
    const r = await api('/api/offers/' + offer.id + '/accept', { method: 'POST', token, body: { consentAccepted: true }, idem: true });
    push({ title: `Policy ${r.policy.policyNumber} issued`, tone: 'ok', lines: ['Wallet debited, consent recorded, policy created, audit entry written in one transaction'] });
    setOffer(null); setAgree(false); await refresh(token);
  });
  const remind = () => run('remind', async () => {
    const r = await api('/api/offers/' + offer.id + '/recover', { method: 'POST', token });
    setOffer(r.offer);
    push({ title: 'Abandoned offer recovered', tone: 'ok', lines: ['Same premium, consent still required', 'Recovery is counted only if this customer later buys'] });
  });
  const decline = () => run('decline', async () => {
    await api('/api/offers/' + offer.id + '/decline', { method: 'POST', token });
    push({ title: 'Offer declined', tone: 'info', lines: ['Same cover type will not be offered again for 7 days'] });
    setOffer(null); await refresh(token);
  });
  const undo = (p: any) => run('undo', async () => {
    await api(`/api/policies/${p.id}/undo`, { method: 'POST', token, idem: true });
    push({ title: `Undone: ${inr(p.premiumPaise)} refunded to wallet`, tone: 'info', lines: ['Policy cancelled inside the 10-minute window'] });
    setNotice(null); await refresh(token);
  });

  const flight = (p: any, minutes: number, cancelled = false) => run('flight', async () => {
    const before = me?.user?.wallet_paise ?? 0;
    const r = await api('/api/demo/flight-event', { method: 'POST', token, body: { flightNo: p.details.flightNo, delayMinutes: minutes, cancelled } });
    if (r.claims.length) {
      const c = r.claims[0];
      push({ title: `Flight feed: ${cancelled ? 'cancelled' : minutes + ' min delay'}. Claim ${c.status.replace('_', ' ')}`, tone: c.status === 'auto_approved' ? 'ok' : 'warn', lines: [c.decision.explanation, ...c.decision.checks.map((k: any) => `${k.passed ? 'PASS' : 'FAIL'}  ${k.label}`)] });
    } else push({ title: `Flight feed: ${minutes} min delay`, tone: 'info', lines: [r.skipped[0]?.decision.explanation ?? 'No matching active policy'] });
    celebrate(before, await refresh(token));
  });

  const reset = () => run('reset', async () => { await api('/api/demo/reset', { method: 'POST', token }); setOffer(null); setNotice(null); setEvents([]); await refresh(token); });
  const setConsent = (granted: boolean) => run('consent', async () => {
    await api('/api/consents', { method: 'POST', token, body: { purpose: 'personalised_offers', granted } });
    push({ title: granted ? 'Consent given for personalised offers' : 'Consent withdrawn', tone: 'info', lines: ['Recorded in the consent ledger and audit trail'] });
    await refresh(token);
  });
  const saveAuto = (enabled: boolean, cap: number) => run('auto', async () => {
    await api('/api/auto-protect', { method: 'PUT', token, body: { enabled, monthlyCapRupees: cap } });
    push({ title: enabled ? `Auto-protect on, cap ${inr(cap * 100)} a month` : 'Auto-protect off', tone: 'info', lines: ['Consent for automatic purchases recorded in the ledger', 'Every auto purchase sends a notice and can be undone for 10 minutes'] });
    await refresh(token);
  });
  const hear = async () => {
    const r = await speak(`${offer.message.headline}. ${offer.message.body}. ${offer.message.whyNow}`, asLang(offer.language));
    setVmsg(r.ok ? '' : r.reason ?? '');
  };

  const ap = me?.autoProtect;
  const left = notice?.undoUntil ? Math.max(0, Math.floor((new Date(notice.undoUntil).getTime() - now) / 1000)) : 0;

  return (
    <div>
      {err && <div className="err">{err}</div>}
      {payout && <PayoutOverlay {...payout} lang={lang} onClose={() => setPayout(null)} />}
      <div className="grid">
        <div className="phone">
          <div className="phead">
            <div className="row"><div><small>Signed in as</small><div><b>{me?.user?.name ?? '...'}</b></div></div>
              <select value={uid} onChange={(e) => setUid(e.target.value)}>{users.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.language}{u.experiment_group === 'control' ? ', holdout' : ''})</option>)}</select></div>
            <div className="row" style={{ marginTop: 10 }}>
              <label className="small" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input type="checkbox" style={{ width: 'auto' }} checked={!!me?.consentPersonalised} disabled={busy === 'consent'} onChange={(e) => setConsent(e.target.checked)} />
                Allow personalised offers
              </label>
              <span className="wallet small">Wallet {me ? inr(me.user.wallet_paise) : '...'}</span>
            </div>
          </div>
          <div className="pbody">
            <div>
              <div className="row" style={{ marginBottom: 8 }}><b>Pay</b><button className="btn sec sm" onClick={reset} disabled={!!busy}>Reset demo</button></div>
              <div style={{ display: 'grid', gap: 8 }}>
                {SCENARIOS.map((s) => (
                  <button key={s.label} className="pay-item" disabled={!!busy || !token} onClick={() => pay(s)}>
                    <div><b>{s.label}</b><span>{s.sub}</span></div><b>{inr(s.amount * 100)}</b>
                  </button>
                ))}
              </div>
            </div>

            <div className="card">
              <div className="row"><b>Auto-protect</b>
                <label className="small" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input type="checkbox" style={{ width: 'auto' }} checked={!!ap?.enabled} disabled={!!busy} onChange={(e) => saveAuto(e.target.checked, (ap?.monthlyCapPaise ?? 50000) / 100)} /> {ap?.enabled ? 'On' : 'Off'}
                </label></div>
              <div className="small mut" style={{ margin: '4px 0 8px' }}>Cover is added automatically at risk moments, within your cap. Each purchase sends a notice and can be undone for 10 minutes with a full refund.</div>
              <div className="row small"><span>Monthly cap</span>
                <select style={{ width: 'auto' }} value={(ap?.monthlyCapPaise ?? 50000) / 100} disabled={!!busy} onChange={(e) => saveAuto(!!ap?.enabled, Number(e.target.value))}>
                  {CAPS.map((c) => <option key={c} value={c}>{inr(c * 100)}</option>)}</select></div>
              {ap && <div className="tiny mut" style={{ marginTop: 6 }}>Spent this month on auto-protect: {inr(ap.spent30dPaise)}</div>}
            </div>

            {notice && (
              <div className="card notice">
                <div className="row"><span className="chip ok">Auto-protect added cover</span><b>{inr(notice.premiumPaise)}</b></div>
                <div style={{ marginTop: 6 }}><b>{notice.productName}</b> · cover {inr(notice.sumInsuredPaise)}</div>
                <div className="small mut">{notice.details.flightNo ? `${notice.details.flightNo} ${notice.details.route}` : notice.details.device}. Deducted from your wallet.</div>
                <div className="sp" style={{ marginTop: 8 }}>
                  <button className="btn sec sm" disabled={!!busy || left === 0} onClick={() => undo(notice)}>{left > 0 ? `Undo and refund (${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')})` : 'Undo window closed'}</button>
                  <button className="btn sm" onClick={() => setNotice(null)}>Keep cover</button></div>
              </div>
            )}

            {offer && (
              <div className="card offer">
                <div className="row"><span className="chip">{offer.experimentGroup === 'control' ? 'Holdout offer' : 'Optional offer'}</span><span className="price">{inr(offer.premiumPaise)}</span></div>
                {offer.recoverySentAt && <div className="small" style={{ marginTop: 6 }}>You left this cover earlier. The price has not changed. Buying now is counted as a recovered customer.</div>}
                <div className="h" style={{ marginTop: 8 }}>{offer.message.headline}</div>
                <div>{offer.message.body}</div>
                <div className="small mut" style={{ marginTop: 6 }}>{offer.message.whyNow}</div>
                <div style={{ marginTop: 8 }} className="sp">
                  <button className="btn sec sm" onClick={hear}>Listen to this offer</button>
                  {offer.experimentGroup !== 'control' && (
                    <button className="btn dark sm" onClick={() => setChatOpen(true)}>Ask AI Copilot</button>
                  )}
                </div>
                {vmsg && <div className="vmsg">{vmsg}</div>}
                <details><summary>Why this price and what is not covered</summary>
                  <ul>{offer.pricing.factors.map((f: any) => <li key={f.name} className="small">{f.name}: x{f.value}</li>)}</ul>
                  <div className="small" style={{ marginTop: 6 }}><b>Not covered</b></div>
                  <ul>{exclusionsFor(offer.productCode).map((x) => <li key={x} className="small">{x}</li>)}</ul>
                </details>
                {offer.experimentGroup === 'control' && (
                  <div className="small mut" style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid var(--line)' }}>
                    Holdout account. The conversational agent is withheld. This customer still sees the premium, the cover limit, and the exclusions, then decides with the checkbox.
                  </div>
                )}
                <label className="chk"><input type="checkbox" style={{ width: 'auto', marginTop: 3 }} checked={agree} onChange={(e) => setAgree(e.target.checked)} /><span>{offer.message.disclosure} I agree to add this cover.</span></label>
                <div className="sp"><button className="btn" disabled={!agree || !!busy} onClick={accept}>Add cover for {inr(offer.premiumPaise)}</button><button className="btn sec" disabled={!!busy || !!offer.recoverySentAt} onClick={remind}>{offer.recoverySentAt ? 'Reminder sent' : 'Remind me'}</button><button className="btn sec" disabled={!!busy} onClick={decline}>Not now</button></div>
              </div>
            )}

            <div>
              <b>My covers</b>
              {!me?.policies?.length && <div className="mut small" style={{ marginTop: 6 }}>No covers yet. Make a payment above.</div>}
              {me?.policies?.map((p: any) => (
                <div key={p.id} className="card" style={{ marginTop: 8 }}>
                  <div className="row"><b>{p.productName}</b><span className={`chip ${p.status === 'active' ? 'ok' : ''}`}>{p.status}{p.source === 'auto' ? ' · auto' : ''}</span></div>
                  <div className="small mut">{p.policyNumber} · cover {inr(p.sumInsuredPaise)} · paid {inr(p.premiumPaise)}</div>
                  <div className="small mut">{p.details.flightNo ? `${p.details.flightNo} ${p.details.route}` : p.details.device}</div>
                  {p.status === 'active' && p.productCode === 'TRIP_DELAY' && (
                    <div className="sp" style={{ marginTop: 8 }}>
                      <button className="btn sec sm" disabled={!!busy} onClick={() => flight(p, 45)}>Delay 45 min</button>
                      <button className="btn sm" disabled={!!busy} onClick={() => flight(p, 185)}>Delay 3 hrs</button>
                      <button className="btn dark sm" disabled={!!busy} onClick={() => flight(p, 0, true)}>Cancelled</button>
                    </div>)}
                  {p.status === 'active' && p.productCode === 'DEVICE_SCREEN' && <button className="btn sm" style={{ marginTop: 8 }} onClick={() => setClaimFor(p)}>Report screen damage</button>}
                </div>
              ))}
            </div>

            {claimFor && <ClaimForm policy={claimFor} lang={lang} onClose={() => setClaimFor(null)} token={token} onDone={async (c) => {
              const before = me?.user?.wallet_paise ?? 0;
              push({ title: `Claim ${c.status.replace('_', ' ')}${c.status === 'auto_approved' ? `: ${inr(c.payoutPaise)} paid` : ''}`, tone: c.status === 'auto_approved' ? 'ok' : 'warn',
                lines: [c.decision.explanation, ...c.decision.checks.map((k: any) => `${k.passed ? 'PASS' : 'FAIL'}  ${k.label}: ${k.detail}`), ...c.decision.signals.map((s: any) => `Risk +${s.weight}: ${s.signal}`)] });
              setClaimFor(null); celebrate(before, await refresh(token));
            }} />}

            {!!me?.claims?.length && (<div><b>My claims</b>{me.claims.map((c: any) => (
              <div key={c.id} className="card" style={{ marginTop: 8 }}>
                <div className="row"><span className="small">{c.policyNumber}</span><span className={`chip ${tone(c.status)}`}>{c.status.replace('_', ' ')}</span></div>
                <div className="small mut">{c.status === 'pending_review' ? 'A human reviewer will decide shortly.' : `Payout ${inr(c.payoutPaise)}`}</div>
                {c.decision?.explanation && <div className="tiny mut" style={{ marginTop: 4 }}>{c.decision.explanation}</div>}
              </div>))}</div>)}

            {!!me?.ledger?.length && (<div><b>Wallet activity</b><div className="card" style={{ marginTop: 8 }}>{me.ledger.slice(0, 5).map((l: any, i: number) => (
              <div key={i} className="row small" style={{ padding: '3px 0' }}><span>{l.reason}</span><b style={{ color: l.delta_paise > 0 ? 'var(--ok)' : 'var(--ink)' }}>{l.delta_paise > 0 ? '+' : '-'}{inr(Math.abs(l.delta_paise))}</b></div>))}</div></div>)}
          </div>
        </div>

        <div>
          <h2 style={{ margin: '0 0 4px' }}>Under the hood</h2>
          <div className="mut" style={{ marginBottom: 12 }}>Every step the system takes, explained. The LLM writes words; rules decide money.</div>
          <div className="trace">
            {!events.length && <div className="card mut">Make a payment on the left to watch the pipeline run: moment detection, suppression rules, pricing, offer writing, auto-protect, consent, claims.</div>}
            {events.map((e, i) => (<div key={i} className={`ev ${e.tone}`}><b>{e.title}</b><ul>{e.lines.map((l, j) => <li key={j} className="small">{l}</li>)}</ul></div>))}
          </div>
        </div>
      </div>

      {offer?.experimentGroup !== 'control' && (
        <AgentChatbot
          open={chatOpen}
          onOpenChange={setChatOpen}
          token={token}
          lang={lang}
          userName={me?.user?.name}
          offer={offer}
          activePoliciesCount={(me?.policies ?? []).filter((p: any) => p.status === 'active').length}
          onTrace={(title, tone, lines) => push({ title, tone, lines })}
        />
      )}
    </div>
  );
}

const exclusionsFor = (code: string) =>
  code === 'TRIP_DELAY' ? ['Delays under 2 hours', 'Cover bought less than 1 hour before departure', 'Strikes announced before purchase'] : ['Theft or loss', 'Water or liquid damage', 'Cosmetic scratches', 'Intentional damage'];

function ClaimForm({ policy, token, lang, onDone, onClose }: { policy: any; token: string; lang: Lang; onDone: (c: any) => void; onClose: () => void }) {
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState(9000);
  const [invoice, setInvoice] = useState('INV-' + Math.floor(Math.random() * 90000 + 10000));
  const [image, setImage] = useState<{ mediaType: string; base64: string } | null>(null);
  const [doc, setDoc] = useState<any>(null);
  const [verified, setVerified] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [hearing, setHearing] = useState(false);
  const [stop, setStop] = useState<(() => void) | null>(null);

  const scanInvoice = async () => {
    setBusy(true); setErr('');
    try {
      const sample = `Repair Invoice No: ${invoice}\nTotal Amount: ₹${amount}\nDate: ${new Date().toISOString().slice(0, 10)}`;
      const d = await api('/api/claims/extract', { method: 'POST', token, body: { policyId: policy.id, invoiceText: sample } });
      setDoc(d); setVerified(false);
      if (d.extracted.invoiceNumber) setInvoice(d.extracted.invoiceNumber);
      if (d.extracted.amountRupees) setAmount(d.extracted.amountRupees);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  const dictate = () => {
    if (hearing && stop) return stop();
    setErr('');
    const s = listen(lang, setDescription, setHearing, setErr);
    if (!s) return setErr('Voice input is not supported in this browser. Use Chrome.');
    setStop(() => s);
  };
  const onFile = (f?: File) => {
    if (!f) return setImage(null);
    if (f.size > 3_500_000) return setErr('Photo must be under 3.5 MB');
    const r = new FileReader();
    r.onload = () => setImage({ mediaType: f.type, base64: String(r.result).split(',')[1] });
    r.readAsDataURL(f);
  };
  const submit = async () => {
    setBusy(true); setErr('');
    try {
      const r = await api('/api/claims/damage', {
        method: 'POST',
        token,
        idem: true,
        body: {
          policyId: policy.id,
          claimedRupees: amount,
          description,
          incidentDate: new Date().toISOString(),
          invoiceNumber: invoice,
          documentId: doc?.id,
          customerVerified: doc ? verified : undefined,
          image: image ?? undefined,
        },
      });
      onDone(r.claim);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <div className="card" style={{ borderColor: 'var(--navy)' }}>
      <div className="row"><b>Report screen damage</b><button className="btn sec sm" onClick={onClose}>Close</button></div>
      {err && <div className="err" style={{ marginTop: 8 }}>{err}</div>}
      <div className="sp" style={{ margin: '8px 0' }}>
        <button className="btn sec sm" onClick={() => setDescription('Phone slipped from my hand and the screen cracked across the display')}>Cracked screen</button>
        <button className="btn sec sm" onClick={() => setDescription('Dropped my phone in water and the display stopped working')}>Water damage</button>
        {canListen() && <button className={`btn sm ${hearing ? 'dark' : ''}`} onClick={dictate}>{hearing ? 'Listening... tap to stop' : `Speak (${{ en: 'English', hi: 'Hindi', kn: 'Kannada' }[lang]})`}</button>}
      </div>
      <textarea placeholder="What happened? Type or speak." value={description} onChange={(e) => setDescription(e.target.value)} />
      <div className="two" style={{ marginTop: 8 }}>
        <div><div className="tiny mut">Repair estimate (₹)</div><input type="number" value={amount} onChange={(e) => setAmount(Number(e.target.value))} /></div>
        <div><div className="tiny mut">Invoice number</div><input value={invoice} onChange={(e) => setInvoice(e.target.value)} /></div>
      </div>
      <div style={{ marginTop: 8 }}>
        <button className="btn sec sm" type="button" disabled={busy} onClick={scanInvoice}>Extract & verify invoice (OCR)</button>
        {doc && (
          <div className="small" style={{ marginTop: 6, padding: 8, background: '#f8fafc', borderRadius: 8 }}>
            <div>Extracted: <b>{doc.extracted.invoiceNumber ?? 'missing'}</b> · ₹{doc.extracted.amountRupees ?? '?'} · {doc.extracted.purchaseDate ?? '?'} ({Math.round(doc.confidence * 100)}% conf)</div>
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 4 }}>
              <input type="checkbox" style={{ width: 'auto' }} checked={verified} onChange={(e) => setVerified(e.target.checked)} />
              I verified these extracted invoice details are correct.
            </label>
          </div>
        )}
      </div>
      <div style={{ marginTop: 8 }}><div className="tiny mut">Photo of damage (optional, read by Claude vision when enabled)</div><input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => onFile(e.target.files?.[0])} /></div>
      <button className="btn" style={{ marginTop: 10 }} disabled={busy || description.length < 3 || amount <= 0 || (!!doc && !verified)} onClick={submit}>Submit claim</button>
    </div>
  );
}
