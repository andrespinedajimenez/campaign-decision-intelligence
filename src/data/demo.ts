import { addDays, fromIndex, toIndex, todayIn, weekday } from '../engine/dates';
import { mulberry32, normal } from '../engine/stats';
import type { Gateway, MartSchema, ReadRow } from './gateway';
import type { Collection } from './store';

/** Invented store and campaigns, for trying the plugin outside OWOX. No customer data. */
const field = (name: string, type: string, description: string) => {
  const kind = type === 'DATE' ? ('date' as const) : type === 'STRING' ? ('text' as const) : ('number' as const);
  return { name, type, description, alias: null, kind, additive: kind === 'number' && name !== 'roas', precomputed: name === 'roas' };
};

export const DEMO_SCHEMA: MartSchema = {
  id: 'demo-marketing',
  title: 'Demo: Marketing performance',
  description: 'Invented data for a fictional store.',
  fields: [
    field('date', 'DATE', 'Calendar day'),
    field('channel', 'STRING', 'Advertising or traffic channel'),
    field('campaign_name', 'STRING', 'Campaign'),
    field('adset_name', 'STRING', 'Ad set or ad group'),
    field('net_revenue', 'FLOAT', 'Revenue after discounts and refunds'),
    field('ad_spend', 'FLOAT', 'Advertising cost'),
    field('orders', 'INTEGER', 'Completed orders'),
    field('roas', 'FLOAT', 'Revenue divided by ad spend'),
  ],
};

interface Unit {
  path: [string, string, string];
  spend: number;
  roas: number;
  /** Applied to ROAS over the last `days`. */
  shift?: { days: number; factor: number };
  startedDaysAgo?: number;
}

const UNITS: Unit[] = [
  { path: ['Meta', 'Evergreen', 'Broad US'], spend: 210, roas: 3.4 },
  { path: ['Meta', 'Evergreen', 'Past buyers'], spend: 70, roas: 5.2 },
  { path: ['Meta', 'Creator videos', 'Interests'], spend: 26, roas: 2.7, startedDaysAgo: 10 },
  { path: ['Google', 'Brand search', 'Brand'], spend: 60, roas: 7.5 },
  { path: ['Google', 'Generic search', 'Category terms'], spend: 120, roas: 2.9 },
  { path: ['Google', 'Generic search', 'Competitor terms'], spend: 65, roas: 0.7 },
  { path: ['TikTok', 'Prospecting', 'Gen Z'], spend: 95, roas: 3.3, shift: { days: 20, factor: 0.35 } },
  { path: ['Email', '(not set)', '(not set)'], spend: 0, roas: 0 },
];

function rows(now: Date): { day: string; path: string[]; metrics: number[] }[] {
  const last = toIndex(addDays(todayIn('America/New_York', now), -1));
  const out = [];
  const rand = mulberry32(20);
  for (let i = last - 400; i <= last; i++) {
    const age = last - i;
    const season = [0.92, 1.05, 1.02, 1, 0.98, 1.0, 1.03][weekday(i)]!;
    for (const u of UNITS) {
      const noise = Math.exp(normal(rand) * 0.12);
      const luck = rand();
      if (u.startedDaysAgo && age >= u.startedDaysAgo) continue;
      const spend = u.spend * season * noise;
      const expected = u.spend ? (spend * u.roas * (u.shift && age < u.shift.days ? u.shift.factor : 1)) / 62 : 5;
      // Poisson orders by inversion.
      let orders = 0;
      let p = Math.exp(-expected);
      for (let c = p; luck > c && orders < 200; c += p) p *= expected / ++orders;
      out.push({ day: fromIndex(i), path: u.path as string[], metrics: [orders * 62 * Math.exp(normal(rand) * 0.15), spend, orders] });
    }
  }
  return out;
}

export function demoGateway(now = new Date()): Gateway {
  const data = rows(now);
  const dims = ['channel', 'campaign_name', 'adset_name'];
  const mets = ['net_revenue', 'ad_spend', 'orders'];
  return {
    listMarts: async () => [{ id: DEMO_SCHEMA.id, title: DEMO_SCHEMA.title, description: DEMO_SCHEMA.description, canQuery: true }],
    getSchema: async () => DEMO_SCHEMA,
    async read(q) {
      const from = addDays(todayIn('America/New_York', now), -q.days + 1);
      const groups = new Map<string, ReadRow>();
      for (const r of data) {
        if (r.day < from || (q.only && !q.only.values.includes(r.path[dims.indexOf(q.only.field)]!))) continue;
        const dimensions = q.dimensions.map(d => r.path[dims.indexOf(d)]!);
        const key = JSON.stringify([r.day, dimensions]);
        const g = groups.get(key) ?? { day: r.day, dimensions, metrics: q.metrics.map(() => 0) };
        q.metrics.forEach((m, i) => (g.metrics[i]! += r.metrics[mets.indexOf(m.name)]!));
        groups.set(key, g);
      }
      return [...groups.values()];
    },
  };
}

export function memoryCollection<T>(): Collection<T> {
  const docs = new Map<string, { id: string; document: T; updatedAt: string }>();
  return {
    list: async () => ({ items: [...docs.values()], nextCursor: null }),
    get: async id => docs.get(id) ?? null,
    put: async (id, document) => docs.set(id, { id, document: structuredClone(document), updatedAt: new Date().toISOString() }),
  };
}
