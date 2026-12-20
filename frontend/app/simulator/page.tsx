'use client';
import { useMemo, useState } from 'react';
import { BASE, INSURER_LOSS_RATIO_LIMIT, SCENARIOS, annual, breakEvenConversionPct, crore, ramp, sensitivity, type Inputs } from '../../lib/model';

type Def = { key: keyof Inputs; label: string; min: number; max: number; step: number; fmt: (v: number) => string };
const DEFS: Def[] = [
  { key: 'momentsM', label: 'Eligible risk moments per year', min: 5, max: 150, step: 5, fmt: (v) => `${v} million` },
  { key: 'conversionPct', label: 'Offer to purchase conversion', min: 0.5, max: 10, step: 0.5, fmt: (v) => `${v}%` },
  { key: 'premium', label: 'Average premium', min: 50, max: 500, step: 10, fmt: (v) => `₹${v}` },
  { key: 'commissionPct', label: 'Paytm share of premium', min: 5, max: 35, step: 1, fmt: (v) => `${v}%` },
  { key: 'claimRatePct', label: 'Policies that claim', min: 1, max: 15, step: 0.5, fmt: (v) => `${v}%` },
  { key: 'avgPayout', label: 'Average payout per claim', min: 500, max: 5000, step: 100, fmt: (v) => `₹${v}` },
  { key: 'costPerPolicy', label: 'Servicing and AI cost per policy', min: 1, max: 60, step: 1, fmt: (v) => `₹${v}` },
  { key: 'fixedCr', label: 'Fixed team and compliance cost per year', min: 0.5, max: 15, step: 0.5, fmt: (v) => `₹${v} crore` },
];

export default function Simulator() {
  const [inp, setInp] = useState<Inputs>(BASE);
  const a = useMemo(() => annual(inp), [inp]);
  const r = useMemo(() => ramp(inp), [inp]);
  const be = useMemo(() => breakEvenConversionPct(inp), [inp]);
  const sens = useMemo(() => sensitivity(inp), [inp]);
  const viable = a.lossRatio <= INSURER_LOSS_RATIO_LIMIT;

  // line chart geometry
  const W = 640, H = 230, L = 56, R = 16, T = 16, B = 30;
  const vals = r.rows.map((x) => x.cumulative);
  const lo = Math.min(0, ...vals), hi = Math.max(0, ...vals);
  const span = hi - lo || 1;
  const X = (m: number) => L + (m / 24) * (W - L - R);
  const Y = (v: number) => T + (1 - (v - lo) / span) * (H - T - B);
  const path = r.rows.map((p, i) => `${i ? 'L' : 'M'}${X(p.month).toFixed(1)},${Y(p.cumulative).toFixed(1)}`).join(' ');
  const maxAbs = Math.max(1, ...sens.map((s) => Math.abs(s.profit)));

  return (
    <div>
      <h2 style={{ margin: '0 0 4px' }}>Business simulator</h2>
      <div className="mut" style={{ marginBottom: 14 }}>Move the sliders to see what Moment Cover is worth to Paytm. Every input is an assumption to replace with Paytm's own funnel data.</div>
      <div className="sim">
        <div className="card">
          <div className="sp" style={{ marginBottom: 6 }}>
            {Object.entries(SCENARIOS).map(([name, patch]) => <button key={name} className="btn sec sm" onClick={() => setInp({ ...BASE, ...patch })}>{name}</button>)}
            <button className="btn sm" onClick={() => setInp(BASE)}>Reset</button>
          </div>
          {DEFS.map((d) => (
            <div key={d.key} className="slider">
              <div className="row small"><span>{d.label}</span><b>{d.fmt(inp[d.key])}</b></div>
              <input type="range" min={d.min} max={d.max} step={d.step} value={inp[d.key]} onChange={(e) => setInp({ ...inp, [d.key]: Number(e.target.value) })} />
            </div>
          ))}
        </div>

        <div>
          <div className="kpis">
            <div className="kpi"><small>Policies per year</small><div>{(a.policies / 1e5).toFixed(1)} lakh</div></div>
            <div className="kpi"><small>Gross premium</small><div>{crore(a.gwp)}</div></div>
            <div className="kpi"><small>Paytm commission</small><div>{crore(a.commission)}</div></div>
            <div className="kpi"><small>Profit at run-rate</small><div style={{ color: a.profit >= 0 ? 'var(--ok)' : 'var(--bad)' }}>{crore(a.profit)}</div></div>
            <div className="kpi"><small>Insurer loss ratio</small><div>{Math.round(a.lossRatio * 100)}%</div><span className={`chip ${viable ? 'ok' : 'bad'}`}>{viable ? 'Partner can profit' : 'Too high for a partner'}</span></div>
            <div className="kpi"><small>Break-even conversion</small><div>{be === null ? 'never' : `${be.toFixed(1)}%`}</div><span className="tiny mut">Pilot target 4%, kill line 1.5%</span></div>
          </div>

          <div className="card" style={{ marginBottom: 14 }}>
            <div className="row"><h3 style={{ margin: 0 }}>Cumulative profit over 24 months</h3><span className="chip">{r.breakEven ? `Break-even in month ${r.breakEven}` : 'No break-even in 24 months'}</span></div>
            <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Cumulative profit over 24 months" style={{ marginTop: 8 }}>
              <line x1={L} x2={W - R} y1={Y(0)} y2={Y(0)} stroke="var(--line)" strokeDasharray="4 4" />
              <path d={path} fill="none" stroke="var(--blue)" strokeWidth="3" />
              {r.breakEven && <><line x1={X(r.breakEven)} x2={X(r.breakEven)} y1={T} y2={H - B} stroke="var(--ok)" strokeDasharray="3 3" /><circle cx={X(r.breakEven)} cy={Y(r.rows[r.breakEven].cumulative)} r="5" fill="var(--ok)" /></>}
              <text x={L - 6} y={Y(hi) + 4} textAnchor="end" fontSize="11" fill="var(--mut)">{crore(hi)}</text>
              <text x={L - 6} y={Y(lo) + 4} textAnchor="end" fontSize="11" fill="var(--mut)">{crore(lo)}</text>
              {[0, 6, 12, 18, 24].map((m) => <text key={m} x={X(m)} y={H - 8} textAnchor="middle" fontSize="11" fill="var(--mut)">{m === 0 ? 'Start' : `M${m}`}</text>)}
            </svg>
            <div className="tiny mut">Volume ramps up to the full run-rate by month 12. Fixed costs start on day one, which is why the line dips first.</div>
          </div>

          <div className="card">
            <h3>What if conversion is different?</h3>
            {sens.map((s) => (
              <div key={s.conversionPct} className="sbar">
                <span className="small">{s.conversionPct}%</span>
                <div className="t"><i style={{ background: s.profit >= 0 ? 'var(--ok)' : 'var(--bad)', width: `${(Math.abs(s.profit) / maxAbs) * 50}%`, left: s.profit >= 0 ? '50%' : `${50 - (Math.abs(s.profit) / maxAbs) * 50}%` }} /></div>
                <b className="small">{crore(s.profit)}</b>
              </div>))}
            <div className="tiny mut">Annual profit at run-rate. Bars to the right of centre are profit, to the left are loss.</div>
          </div>
        </div>
      </div>
    </div>
  );
}
