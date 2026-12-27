import { describe, expect, test } from 'vite-plus/test';
import { analyze } from '../src/engine/analyze';
import { emptyConfig, suggestLimits, validateConfig } from '../src/engine/config';
import { addDays, resolvePeriod, touchesPeakSeason } from '../src/engine/dates';
import { calibrate, forecastRemaining, rangeOf, widening } from '../src/engine/forecast';
import { gammaCdf, mulberry32, normal } from '../src/engine/stats';
import type { CustomerConfig, Row } from '../src/engine/types';

const NOW = new Date('2026-05-16T15:00:00Z');
const LAST = '2026-05-15';

const mapping = { dataMartId: 'm1', dataMartTitle: 'Mart', dateField: 'date', revenueField: 'rev', spendField: 'cost', conversionsField: 'orders', channelFields: ['ch'], campaignField: 'c', adSetField: 'a', adField: null };
function config(change: (c: CustomerConfig) => void = () => {}): CustomerConfig {
  const c = emptyConfig(mapping, 'America/New_York');
  c.goal.minimumRoas = 2;
  c.exploration = { ...c.exploration, percent: null, amount: 1000, campaignCap: 400, adSetCap: 300, trancheAmount: 100 };
  change(c);
  return c;
}

interface Spec { path: string[]; spend: number; roas: (age: number) => number; from?: number; until?: number; aov?: number }
/** Days before LAST are "age". Steady orders with mild seeded noise. */
function make(specs: Spec[], days = 400): Row[] {
  const rand = mulberry32(5);
  const out: Row[] = [];
  for (const s of specs)
    for (let age = days - 1; age >= (s.until ?? 0); age--) {
      const noise = Math.exp(normal(rand) * 0.15);
      if (age > (s.from ?? days)) continue;
      const revenue = s.spend * s.roas(age) * noise;
      out.push({ day: addDays(LAST, -age), path: s.path, revenue, spend: s.spend, conversions: revenue / (s.aov ?? 50) });
    }
  return out;
}
const run = (specs: Spec[], c = config(), platform: Parameters<typeof analyze>[0]['platform'] = null) => {
  const rows = make(specs);
  return analyze({ config: c, channelRows: rows.map(r => ({ ...r, path: [r.path[0]!] })), entityRows: rows, platform, now: NOW });
};
const steady = (roas: number) => () => roas;
const find = (a: ReturnType<typeof run>, name: string) => [...a.channels, ...a.entities].find(d => d.name === name)!;
const GOOD: Spec = { path: ['Meta', 'Good', 'g1'], spend: 200, roas: steady(4) };

describe('statistics', () => {
  test('gamma CDF matches known values', () => {
    expect(gammaCdf(1, 1)).toBeCloseTo(1 - Math.exp(-1), 8);
    expect(gammaCdf(5, 5)).toBeCloseTo(0.5595067, 5);
    expect(gammaCdf(50, 80)).toBeGreaterThan(0.999);
  });
});

describe('forecast', () => {
  const series = (seed: number, n = 400) => {
    const r = mulberry32(seed);
    return Array.from({ length: n }, () => 100 * Math.exp(normal(r) * 0.4));
  };
  test('80% ranges hold about 80% of unseen outcomes', () => {
    let hits = 0;
    const runs = 60;
    for (let s = 1; s <= runs; s++) {
      const y = series(s, 415);
      const f = forecastRemaining([y.slice(0, 400)], 20000, 15, 3, s, 1000);
      const range = rangeOf(f.draws![0]!);
      const actual = y.slice(400).reduce((a, b) => a + b, 0);
      if (actual >= range.low && actual <= range.high) hits++;
    }
    expect(hits / runs).toBeGreaterThan(0.65);
    expect(hits / runs).toBeLessThan(0.97);
  });
  test('same input gives the same answer', () => {
    const y = series(3);
    expect(forecastRemaining([y], 20000, 10, 3, 1).draws).toEqual(forecastRemaining([y], 20000, 10, 3, 1).draws);
  });
  test('short history never passes calibration', () => {
    expect(calibrate([series(1, 100)], 20000, 15, 3).passed).toBe(false);
  });
  test('ranges widen only when past coverage was too low', () => {
    expect(widening(0.85)).toBe(1);
    expect(widening(0.65)).toBeGreaterThan(1.2);
  });
});

describe('outlook', () => {
  test('comfortable goal is likely, impossible goal is not', () => {
    expect(run([GOOD]).outlook.probability!).toBeGreaterThan(0.95);
    expect(run([GOOD], config(c => (c.goal.minimumRoas = 9))).outlook.probability!).toBeLessThan(0.05);
  });
  test('no percentage without enough history', () => {
    const rows = make([GOOD], 60);
    const a = analyze({ config: config(), channelRows: rows.map(r => ({ ...r, path: ['Meta'] })), entityRows: rows, platform: null, now: NOW });
    expect(a.outlook.probability).toBeNull();
    expect(a.outlook.expected).toBeNull();
    expect(a.outlook.confidence).toBe('insufficient');
    expect(a.outlook.reasons.length).toBeGreaterThan(0);
  });
  test('old data gives no percentage and no scale or stop advice', () => {
    const a = run([{ ...GOOD, until: 10 }]);
    expect(a.health.stale).toBe(true);
    expect(a.outlook.probability).toBeNull();
    expect(a.channels.every(d => d.state === 'INVESTIGATE')).toBe(true);
  });
  test('organic revenue is excluded from a paid goal and included in a total goal', () => {
    const organic: Spec = { path: ['Email', 'x', 'y'], spend: 0, roas: steady(0) };
    const rows = [...make([GOOD]), ...make([organic]).map(r => ({ ...r, revenue: 500, conversions: 10 }))];
    const go = (scope: 'paid' | 'all') => analyze({ config: config(c => (c.goal.revenueScope = scope)), channelRows: rows.map(r => ({ ...r, path: [r.path[0]!] })), entityRows: rows, platform: null, now: NOW });
    expect(go('all').outlook.revenue.toDate - go('paid').outlook.revenue.toDate).toBeCloseTo(500 * 15, 4);
    expect(go('all').channels.map(d => d.name)).toEqual(['Meta']);
  });
  test('peak season is recognized', () => {
    expect(touchesPeakSeason('2026-11-10', '2026-11-30')).toBe(true);
    expect(touchesPeakSeason('2026-05-01', '2026-05-31')).toBe(false);
  });
});

describe('decisions', () => {
  test('proven performance is EXPLOIT', () => expect(find(run([GOOD]), 'Good').state).toBe('EXPLOIT'));

  test('one failing ad set does not stop its campaign or channel', () => {
    const a = run([GOOD, { path: ['Meta', 'Mixed', 'ok'], spend: 50, roas: steady(3.5) }, { path: ['Meta', 'Mixed', 'bad'], spend: 150, roas: steady(0.4) }]);
    expect(find(a, 'bad').state).toBe('STOP');
    expect(find(a, 'Mixed').state).toBe('INVESTIGATE');
    expect(find(a, 'Mixed').explanation.why).toContain('isolated');
    expect(find(a, 'Meta').state).not.toBe('STOP');
  });

  test('a poor first week is not enough to stop a new test', () => {
    const a = run([GOOD, { path: ['Meta', 'New', 'n1'], spend: 20, roas: steady(1.4), from: 8 }]);
    expect(find(a, 'New').state).toBe('EXPLORE');
  });

  test('spend without any conversions is never called potential', () => {
    const a = run([GOOD, { path: ['Meta', 'Empty', 'e1'], spend: 35, roas: steady(0), from: 9 }]);
    expect(['INVESTIGATE', 'STOP']).toContain(find(a, 'Empty').state);
  });

  test('deterioration is caught while cumulative ROAS is still above target', () => {
    const a = run([GOOD, { path: ['TikTok', 'Fading', 'f'], spend: 200, roas: age => (age < 18 ? 2.2 : 5) }]);
    const d = find(a, 'Fading');
    expect(d.cumulative.roas!).toBeGreaterThan(2);
    expect(d.deterioration.flagged).toBe(true);
    expect(d.state).toBe('INVESTIGATE');
    // The outlook follows what is happening now, not the 90-day average.
    expect(d.explanation.ifNothingChanges).toContain(`recent ROAS of ${d.recent.roas!.toFixed(2)}`);
  });

  test('exposure cap stops even a winner', () => {
    const d = find(run([GOOD], config(c => (c.hardStops.campaignExposure = 1000))), 'Good');
    expect([d.state, d.hardStop]).toEqual(['STOP', true]);
  });

  test('a business limit overrides every other recommendation', () => {
    const a = run([GOOD], config(c => (c.hardStops.periodSpend = 500)));
    expect(a.businessStop).toContain('limit');
    expect([...a.channels, ...a.entities].every(d => d.state === 'STOP' && d.tranche === null)).toBe(true);
    expect(a.scenario).toBeNull();
  });

  test('reaching the revenue target stops further spend', () => {
    const a = run([GOOD], config(c => { c.strategy = 'reach_revenue_target'; c.goal.revenueTarget = 5000; c.goal.maximumSpend = 9000; }));
    expect(a.businessStop).toContain('target');
  });

  test('disagreement between platform and store blocks scaling', () => {
    const c = config(c => (c.reconciliation = { dataMartId: 'p', dataMartTitle: 'P', dateField: 'd', revenueField: 'r', spendField: null, channel: 'Meta' }));
    const platform = Array.from({ length: 60 }, (_, i) => ({ day: addDays(LAST, -i), revenue: 2000, spend: null }));
    const a = run([GOOD], c, platform);
    expect(a.health.reconciliation!.material).toBe(true);
    expect(find(a, 'Meta').state).toBe('INVESTIGATE');
    expect(find(a, 'Good').explanation.nextAction).not.toContain('more is justified');
  });

  test('without an order count, evidence is labeled as weaker', () => {
    const a = run([GOOD], config(c => (c.mapping = { ...mapping, conversionsField: null })));
    expect(a.channels[0]!.explanation.limitations.join()).toContain('weaker');
  });
});

describe('exploration budget', () => {
  const tests = (n: number): Spec[] => Array.from({ length: n }, (_, i) => ({ path: ['Meta', `T${i}`, `t${i}`], spend: 20, roas: steady(2.2), from: 6 }));
  test('pool and local caps hold together', () => {
    const a = run([GOOD, ...tests(6)]);
    const campaigns = a.entities.filter(d => d.level === 'campaign' && d.tranche);
    expect(campaigns.length).toBeGreaterThan(0);
    for (const d of campaigns) expect(d.period.spend + d.tranche!.amount).toBeLessThanOrEqual(400 + 1e-6);
    expect(a.exploration.used + a.exploration.proposed).toBeLessThanOrEqual(1000 + 1e-6);
  });
  test('an empty pool releases nothing', () => {
    const a = run([GOOD, ...tests(3)], config(c => (c.exploration.amount = 100)));
    expect(a.entities.some(d => d.tranche)).toBe(false);
    expect(find(a, 'T0').state).toBe('INVESTIGATE');
  });
  test('ad sets inside a test do not count twice', () => {
    const a = run([GOOD, { path: ['Meta', 'T', 'a'], spend: 15, roas: steady(2.2), from: 6 }, { path: ['Meta', 'T', 'b'], spend: 15, roas: steady(2.2), from: 6 }]);
    expect(a.exploration.used).toBeCloseTo(find(a, 'T').period.spend, 6);
  });
  test('every EXPLORE with a tranche is fully specified', () => {
    for (const d of run([GOOD, ...tests(2)]).entities.filter(d => d.tranche))
      for (const k of ['hypothesis', 'expectedEvidence', 'success', 'stop', 'review'] as const) expect(d.tranche![k]).toBeTruthy();
  });
});

describe('scenario', () => {
  test('is separate from the outlook, cuts losers and states assumptions', () => {
    const a = run([GOOD, { path: ['Google', 'Loser', 'l'], spend: 200, roas: steady(0.3) }], config(c => (c.goal.minimumRoas = 2.5)));
    expect(a.scenario!.actions.join()).toContain('Stop channel “Google”');
    expect(a.scenario!.probability!).toBeGreaterThan(a.outlook.probability!);
    expect(a.scenario!.assumptions.length).toBeGreaterThan(2);
  });
  test('scaling stays inside the budget', () => {
    const a = run([GOOD], config(c => { c.strategy = 'maximize_revenue_fixed_budget'; c.goal.approvedBudget = 6250; }));
    expect(a.scenario?.spendChange ?? 0).toBeLessThanOrEqual(60);
  });
});

describe('settings', () => {
  const errors = (c: CustomerConfig) => validateConfig(c, '2026-05-16').filter(i => i.severity === 'error').map(i => i.field);
  test('each strategy requires its own limits', () => {
    expect(errors(config())).toEqual([]);
    expect(errors(config(c => (c.goal.minimumRoas = null)))).toContain('goal.minimumRoas');
    expect(errors(config(c => (c.strategy = 'maximize_revenue_fixed_budget')))).toContain('goal.approvedBudget');
    expect(errors(config(c => (c.strategy = 'reach_revenue_target')))).toEqual(['goal.revenueTarget', 'goal.maximumSpend']);
  });
  test('CPA without an order count is refused', () => {
    expect(errors(config(c => { c.goal.maximumCpa = 30; c.mapping = { ...mapping, conversionsField: null }; }))).toContain('goal.maximumCpa');
  });
  test('contradictions are reported', () => {
    const c = config(c => { c.strategy = 'reach_revenue_target'; c.goal.revenueTarget = 1000; c.goal.maximumSpend = 1000; });
    expect(validateConfig(c, '2026-05-16').some(i => i.severity === 'warning' && i.field === 'goal.maximumSpend')).toBe(true);
  });
  test('suggestions come from the customer history and are valid', () => {
    for (const s of ['maximize_revenue_efficiency', 'maximize_revenue_fixed_budget', 'reach_revenue_target'] as const) {
      const c = emptyConfig(mapping, 'America/New_York');
      c.strategy = s;
      expect(errors(suggestLimits(c, { revenue: 36000, spend: 9000, days: 90 }))).toEqual([]);
    }
  });
  test('periods resolve across year end', () => {
    expect(resolvePeriod({ type: 'quarter', start: null, end: null }, '2026-12-26')).toEqual({ start: '2026-10-01', end: '2026-12-31' });
    expect(resolvePeriod({ type: 'month', start: null, end: null }, '2028-02-10').end).toBe('2028-02-29');
  });
});
