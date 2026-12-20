'use client';
import { useCallback, useEffect, useState } from 'react';
import { api, inr, pct } from '../../lib/api';

export default function Ops() {
  const [token, setToken] = useState('');
  const [tab, setTab] = useState<'dash' | 'review' | 'audit'>('dash');
  const [m, setM] = useState<any>(null);
  const [recon, setRecon] = useState<any>(null);
  const [queue, setQueue] = useState<any[]>([]);
  const [audit, setAudit] = useState<any[]>([]);
  const [verify, setVerify] = useState<any>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [err, setErr] = useState('');

  const load = useCallback(async (t: string) => {
    try {
      const [mm, q, a, rc] = await Promise.all([
        api('/api/ops/metrics', { token: t }),
        api('/api/ops/claims?status=pending_review', { token: t }),
        api('/api/ops/audit?limit=40', { token: t }),
        api('/api/ops/reconcile', { token: t }),
      ]);
      setM(mm); setQueue(q); setAudit(a); setRecon(rc); setErr('');
    } catch (e: any) { setErr(e.message); }
  }, []);
  useEffect(() => { api('/api/auth/demo', { method: 'POST', body: { role: 'ops' } }).then((r) => { setToken(r.token); load(r.token); }).catch((e) => setErr(`Cannot reach API: ${e.message}`)); }, [load]);
  useEffect(() => { if (!token) return; const i = setInterval(() => load(token), 4000); return () => clearInterval(i); }, [token, load]);

  const review = async (id: string, decision: 'approve' | 'reject') => {
    try { await api(`/api/ops/claims/${id}/review`, { method: 'POST', token, body: { decision, note: notes[id] || (decision === 'approve' ? 'Verified documents and approved' : 'Cause excluded under policy wording') } }); await load(token); }
    catch (e: any) { setErr(e.message); }
  };
  const max = m ? Math.max(1, ...Object.values(m.funnel as Record<string, number>)) : 1;

  return (
    <div>
      {err && <div className="err">{err}</div>}
      <div className="tabs">{(['dash', 'review', 'audit'] as const).map((t) => <button key={t} className={`btn ${tab === t ? 'dark' : 'sec'}`} onClick={() => setTab(t)}>{{ dash: 'Business dashboard', review: `Review queue (${queue.length})`, audit: 'Audit trail' }[t]}</button>)}</div>

      {tab === 'dash' && m && (<>
        <div className="kpis">
          <div className="kpi"><small>Offer to purchase</small><div>{pct(m.conversion)}</div></div>
          <div className="kpi"><small>Gross premium</small><div>{inr(m.grossPremiumPaise)}</div></div>
          <div className="kpi"><small>Paytm commission (20%)</small><div>{inr(m.commissionPaise)}</div></div>
          <div className="kpi"><small>Claims auto-approved</small><div>{pct(m.claims.autoRate)}</div></div>
          <div className="kpi"><small>Offers suppressed</small><div>{m.suppressedOffers}</div></div>
          <div className="kpi"><small>Auto-protect covers (undone)</small><div>{m.autoProtect.policies} ({m.autoProtect.undone})</div></div>
          <div className="kpi"><small>Loss ratio (tiny demo sample)</small><div>{pct(m.lossRatio)}</div></div>
          {recon && <div className="kpi"><small>Ledger drift (double-entry)</small><div>{recon.ok ? '₹0 (balanced)' : inr(recon.driftPaise)}</div></div>}
          {m.experiments && <div className="kpi"><small>Incremental lift (agent vs holdout)</small><div>{m.experiments.incrementalLiftPct > 0 ? `+${m.experiments.incrementalLiftPct}%` : `${m.experiments.incrementalLiftPct}%`}</div><p className="tiny mut" style={{ margin: '6px 0 0', fontSize: 11, fontWeight: 500 }}>Agent {pct(m.experiments.treatmentRate)} ({m.experiments.treatmentAccepted}/{m.experiments.treatmentOffers}) · Holdout {pct(m.experiments.controlRate)} ({m.experiments.controlAccepted}/{m.experiments.controlOffers})</p></div>}
          {m.agent && <div className="kpi"><small>Agent chats (ambiguous refused)</small><div>{m.agent.sessions} ({m.agent.purchaseRefused})</div></div>}
          {m.ocr && <div className="kpi"><small>Invoices OCR verified</small><div>{m.ocr.documentsVerified}/{m.ocr.documentsExtracted}</div></div>}
          {m.recovery && <div className="kpi"><small>Abandoned recovered</small><div>{m.recovery.recovered}/{m.recovery.nudgesSent}</div></div>}
        </div>
        <div className="two">
          <div className="card"><h3>Funnel</h3>
            {Object.entries(m.funnel as Record<string, number>).map(([k, v]) => (
              <div key={k} className="frow"><span className="small">{{ transactions: 'Payments', momentsDetected: 'Moments detected', offersShown: 'Offers shown', policiesSold: 'Policies sold', claims: 'Claims' }[k]}</span><div className="bar"><i style={{ width: `${(v / max) * 100}%` }} /></div><b>{v}</b></div>))}
          </div>
          <div className="card"><h3>By moment</h3>
            <table><thead><tr><th>Moment</th><th>Offers</th><th>Accepted</th></tr></thead><tbody>{m.byMoment.map((b: any) => <tr key={b.moment_type}><td>{b.moment_type}</td><td>{b.offers}</td><td>{b.accepted}</td></tr>)}</tbody></table>
            <div className="small mut" style={{ marginTop: 10 }}>Payouts so far {inr(m.payoutsPaise)}. Pending human review: {m.claims.pendingReview}.</div>
          </div>
        </div>
      </>)}

      {tab === 'review' && (<div style={{ display: 'grid', gap: 12 }}>
        {!queue.length && <div className="card mut">Nothing waiting. Submit a risky claim from the customer app (for example the "Water damage" preset).</div>}
        {queue.map((c) => (
          <div key={c.id} className="card">
            <div className="row"><b>{c.userName} · {c.policyNumber}</b><span className="chip warn">System proposes: {c.decision.proposed}</span></div>
            <div className="small mut" style={{ margin: '4px 0' }}>{c.kind} claim · claimed {inr(c.claimedPaise)} · payout if approved {inr(c.decision.payoutPaise)} · risk score {c.fraudScore}</div>
            <div style={{ margin: '6px 0' }}>{c.decision.explanation}</div>
            <table><tbody>{c.decision.checks.map((k: any) => <tr key={k.id}><td style={{ width: 70 }}><span className={`chip ${k.passed ? 'ok' : 'bad'}`}>{k.passed ? 'pass' : 'fail'}</span></td><td>{k.label}<div className="tiny mut">{k.detail}</div></td></tr>)}</tbody></table>
            {!!c.decision.signals.length && <div className="small mut" style={{ marginTop: 6 }}>Risk signals: {c.decision.signals.map((s: any) => `${s.signal} (+${s.weight})`).join('; ')}</div>}
            <input style={{ marginTop: 10 }} placeholder="Reviewer note (required, min 5 characters)" value={notes[c.id] ?? ''} onChange={(e) => setNotes({ ...notes, [c.id]: e.target.value })} />
            <div className="sp" style={{ marginTop: 8 }}><button className="btn" onClick={() => review(c.id, 'approve')}>Approve</button><button className="btn bad" onClick={() => review(c.id, 'reject')}>Reject</button></div>
          </div>))}
      </div>)}

      {tab === 'audit' && (<div className="card">
        <div className="row" style={{ marginBottom: 10 }}><h3 style={{ margin: 0 }}>Hash-chained audit trail</h3>
          <div className="sp" style={{ alignItems: 'center' }}>{verify && <span className={`chip ${verify.ok ? 'ok' : 'bad'}`}>{verify.ok ? `Chain intact (${verify.checked} entries)` : `Broken at entry ${verify.brokenAtId}`}</span>}
            <button className="btn sm" onClick={async () => setVerify(await api('/api/ops/audit/verify', { token }))}>Verify chain</button></div></div>
        <table><thead><tr><th>#</th><th>Actor</th><th>Action</th><th>Entity</th><th>Hash</th></tr></thead><tbody>
          {audit.map((a) => <tr key={a.id}><td>{a.id}</td><td>{a.actor}</td><td>{a.action}</td><td className="small">{a.entity} {a.entity_id}</td><td className="mono">{a.hash.slice(0, 16)}…</td></tr>)}</tbody></table>
      </div>)}
    </div>
  );
}
