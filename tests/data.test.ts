import { describe, expect, test } from 'vite-plus/test';
import { demoGateway, DEMO_SCHEMA, memoryCollection } from '../src/data/demo';
import { owoxGateway, parseFields, pick } from '../src/data/gateway';
import type { OWOXApiClient } from '../src/data/owox-types';
import { runAnalysis } from '../src/data/run';
import { loadConfig, loadDecisionDays, loadSnapshot, saveConfig, saveReview, saveRun, trimSnapshot, type DecisionDay } from '../src/data/store';
import { readiness, suggestMapping } from '../src/data/suggest';
import { emptyConfig } from '../src/engine/config';
import type { Analysis, CustomerConfig } from '../src/engine/types';
import manifest from '../plugin.json';

const NOW = new Date('2026-06-18T15:00:00Z');
const demoConfig = () => {
  const c = emptyConfig(suggestMapping(DEMO_SCHEMA), 'America/New_York');
  c.goal.minimumRoas = 2.5;
  return c;
};

describe('schema reading', () => {
  test('ratios, hidden, removed and repeated fields are not offered as sums', () => {
    const f = parseFields({
      fields: [
        { name: 'revenue', type: 'FLOAT', status: 'CONNECTED' },
        { name: 'ROAS', type: 'FLOAT', calculated: { level: 'metric' } },
        { name: 'ctr', type: 'FLOAT' },
        { name: 'adCost', type: 'NUMERIC', allowedAggregations: ['SUM'] },
        { name: 'max_bid', type: 'FLOAT', allowedAggregations: ['MAX'] },
        { name: 'meta_cost', type: 'FLOAT', calculated: { level: 'metric', rollupAggregations: ['SUM'] } },
        { name: 'secret', type: 'FLOAT', isHiddenForReporting: true },
        { name: 'gone', type: 'FLOAT', status: 'DISCONNECTED' },
        { name: 'tags', type: 'STRING', mode: 'REPEATED' },
      ],
    });
    expect(f.filter(x => x.additive).map(x => x.name)).toEqual(['revenue', 'adCost', 'meta_cost']);
    expect(f.map(x => x.name)).not.toContain('secret');
    expect(parseFields(null)).toEqual([]);
  });
  test('mapping is proposed from names, with source and medium combined', () => {
    const fields = parseFields({ fields: [{ name: 'date', type: 'DATE' }, ...['source', 'medium', 'campaign', 'adContent'].map(name => ({ name, type: 'STRING' })), { name: 'revenue', type: 'FLOAT' }, { name: 'adCost', type: 'FLOAT' }] });
    const m = suggestMapping({ id: 'x', title: 'X', description: null, fields });
    expect(m).toMatchObject({ dateField: 'date', revenueField: 'revenue', spendField: 'adCost', channelFields: ['source', 'medium'], campaignField: 'campaign', adField: 'adContent', conversionsField: null });
  });
  test('readiness explains what is missing', () => {
    expect(readiness(DEMO_SCHEMA).status).toBe('ready');
    expect(readiness({ ...DEMO_SCHEMA, fields: DEMO_SCHEMA.fields.filter(f => f.kind !== 'date') }).status).toBe('incompatible');
  });
});

describe('OWOX reads', () => {
  test('aggregated row keys, string numbers and wrapped dates are understood', async () => {
    let sent: Record<string, unknown> = {};
    const client = {
      dataMarts: {
        traverseData: async (_: string, options: Record<string, unknown>) => {
          sent = options;
          return { rowChunks: async function* () { yield [{ date: { value: '2026-06-01' }, ch: null, 'rev | SUM': '12.5', meta: 3 }]; }, cancel: async () => {} };
        },
      },
    } as unknown as OWOXApiClient;
    const f = (name: string, type: string, precomputed = false) => ({ name, type, alias: null, description: null, kind: 'number' as const, additive: true, precomputed });
    const rows = await owoxGateway(client).read({ dataMartId: 'a', dateField: { ...f('date', 'TIMESTAMP'), kind: 'date' }, dimensions: ['ch'], metrics: [f('rev', 'FLOAT'), f('meta', 'FLOAT', true)], days: 30, timeZone: 'America/New_York' });
    expect(rows).toEqual([{ day: '2026-06-01', dimensions: ['(not set)'], metrics: [12.5, 3] }]);
    expect(sent.aggregation).toEqual([{ column: 'rev', function: 'SUM' }]);
    expect(sent.dateTrunc).toEqual([{ column: 'date', unit: 'DAY', timeZone: 'America/New_York' }]);
    expect(pick({ 'a | SUM': 1 }, 'b')).toBeUndefined();
  });
});

describe('end to end on demo data', () => {
  test('finds each planted problem at the right level', async () => {
    const a = await runAnalysis(demoGateway(NOW), demoConfig(), NOW);
    const state = (name: string) => [...a.channels, ...a.entities].find(d => d.name === name)?.state;
    expect(a.outlook.probability).not.toBeNull();
    expect(state('Competitor terms')).toBe('STOP');
    expect(state('Google')).not.toBe('STOP');
    expect(state('TikTok')).toBe('INVESTIGATE');
    expect(state('Meta')).toBe('EXPLOIT');
    expect(state('Creator videos')).toBe('EXPLORE');
  });
  test('a removed field gives a clear error', async () => {
    const c = demoConfig();
    c.mapping.revenueField = 'old_revenue';
    await expect(runAnalysis(demoGateway(NOW), c, NOW)).rejects.toThrow('old_revenue');
  });
});

describe('storage', () => {
  const stores = () => ({ config: memoryCollection<CustomerConfig>(), snapshots: memoryCollection<Analysis>(), decisions: memoryCollection<DecisionDay>() });
  test('settings, snapshot and history survive; a rerun keeps the human review', async () => {
    const s = stores();
    const c = demoConfig();
    await saveConfig(s, c);
    expect(await loadConfig(s)).toEqual(c);
    const a = await runAnalysis(demoGateway(NOW), c, NOW);
    await saveRun(s, a, c, 'schedule');
    const [day] = await loadDecisionDays(s, c.mapping.dataMartId, a.health.asOf, 14);
    const scope = day!.records[0]!.scope;
    await saveReview(s, c.mapping.dataMartId, a.health.asOf, scope, { verdict: 'approved', note: 'ok', by: 'u1', at: 'now' });
    await saveRun(s, a, c, 'manual');
    const [again] = await loadDecisionDays(s, c.mapping.dataMartId, a.health.asOf, 14);
    expect(again!.records.filter(r => r.review?.verdict === 'approved')).toHaveLength(1);
    expect(again!.records).toHaveLength(day!.records.length);
    expect((await loadSnapshot(s, c.mapping.dataMartId))!.health.asOf).toBe(a.health.asOf);
  });
  test('a very large account still fits in one document', async () => {
    const a = await runAnalysis(demoGateway(NOW), demoConfig(), NOW);
    const big = { ...a, entities: Array.from({ length: 5000 }, (_, i) => ({ ...a.entities[i % a.entities.length]!, id: String(i) })) };
    const t = trimSnapshot(big);
    expect(JSON.stringify(t).length).toBeLessThan(1_000_000);
    expect(t.omittedEntities).toBe(5000 - t.entities.length);
  });
});

test('nothing in the plugin can change a live campaign', () => {
  expect(manifest.credentials).toEqual([]);
  const { backend } = manifest as { backend?: { actions: object } };
  expect(Object.keys(backend?.actions ?? {}).filter(a => a !== 'run-forecast')).toEqual([]);
  expect(demoConfig().decisionMode).toBe('recommend_only');
});
