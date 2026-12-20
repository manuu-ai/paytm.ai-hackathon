import { describe, expect, test } from 'bun:test';
import { BASE, annual, breakEvenConversionPct, marginPerPolicy, ramp, sensitivity } from '../../frontend/lib/model';

describe('business model', () => {
  test('base case arithmetic', () => {
    const a = annual(BASE);
    expect(a.policies).toBe(1_600_000);
    expect(a.gwp).toBe(320_000_000);
    expect(a.commission).toBe(64_000_000);
    expect(a.claims).toBe(172_800_000);
    expect(Math.round(a.lossRatio * 100)).toBe(54);
    expect(Math.round(a.profit)).toBe(24_400_000);
  });
  test('profit is zero exactly at the break-even conversion', () => {
    const c = breakEvenConversionPct(BASE)!;
    expect(Math.abs(annual({ ...BASE, conversionPct: c }).profit)).toBeLessThan(1);
    expect(c).toBeLessThan(BASE.conversionPct);
  });
  test('no break-even if each policy loses money', () => {
    const bad = { ...BASE, costPerPolicy: 100 };
    expect(marginPerPolicy(bad)).toBeLessThan(0);
    expect(breakEvenConversionPct(bad)).toBeNull();
  });
  test('ramp starts negative and the cumulative line ends at the right place', () => {
    const r = ramp(BASE);
    expect(r.rows[1].cumulative).toBeLessThan(0);
    expect(r.rows.length).toBe(25);
    expect(r.breakEven).not.toBeNull();
  });
  test('sensitivity is monotonic in conversion', () => {
    const s = sensitivity(BASE).map((x) => x.profit);
    expect([...s].sort((a, b) => a - b)).toEqual(s);
  });
});
