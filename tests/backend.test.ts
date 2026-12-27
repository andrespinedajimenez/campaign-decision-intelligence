import { expect, test } from 'vite-plus/test';
import { runDailyForecast } from '../src/data/backend';
import { DEMO_SCHEMA, demoGateway, memoryCollection } from '../src/data/demo';
import { loadDecisionDays, saveConfig, type Collection, type DecisionDay, type Stores } from '../src/data/store';
import { suggestMapping } from '../src/data/suggest';
import { emptyConfig } from '../src/engine/config';

/** A stand-in for the OWOX side of a scheduled run, answering from the demo data in OWOX's row format. */
function fakeContext() {
  const store = new Map<string, Collection<never>>();
  const collections = (name: string) => store.get(name) ?? store.set(name, memoryCollection<never>()).get(name)!;
  const demo = demoGateway();
  const calls: string[] = [];
  const owox = {
    getJson: async (path: string) => {
      calls.push(path);
      return { title: DEMO_SCHEMA.title, schema: { fields: DEMO_SCHEMA.fields.map(f => ({ name: f.name, type: f.type })) } };
    },
    dataMarts: {
      traverseData: async (id: string, o: { column: string[]; filter: { column: string; value: { n: number } & string[] }[]; aggregation: { column: string }[] }) => {
        const sums = o.aggregation.map(a => a.column);
        const dimensions = o.column.filter(c => c !== 'date' && !sums.includes(c));
        const only = o.filter[1] ? { field: o.filter[1].column, values: o.filter[1].value } : undefined;
        const field = (n: string) => DEMO_SCHEMA.fields.find(f => f.name === n)!;
        const rows = await demo.read({ dataMartId: id, dateField: field('date'), dimensions, metrics: sums.map(field), days: o.filter[0]!.value.n, timeZone: 'America/New_York', ...(only ? { only } : {}) });
        return {
          cancel: async () => {},
          rowChunks: async function* () {
            yield rows.map(r => ({ date: r.day, ...Object.fromEntries(dimensions.map((d, i) => [d, r.dimensions[i]])), ...Object.fromEntries(sums.map((s, i) => [`${s} | SUM`, String(r.metrics[i])])) }));
          },
        };
      },
    },
  };
  const ctx = { owox, collections, signal: new AbortController().signal, execution: { trigger: 'schedule' } };
  return { ctx: ctx as unknown as Parameters<typeof runDailyForecast>[0], collections, calls };
}

test('a scheduled run needs a saved setup', async () => {
  await expect(runDailyForecast(fakeContext().ctx)).rejects.toMatchObject({ code: 'SETUP_REQUIRED' });
});

test('a scheduled run saves the forecast and the decisions, once per day of data', async () => {
  const { ctx, collections, calls } = fakeContext();
  const config = emptyConfig({ ...suggestMapping(DEMO_SCHEMA) }, 'America/New_York');
  config.goal.minimumRoas = 2.5;
  await saveConfig({ config: collections('customer_config') as unknown as Stores['config'] }, config);
  const result = await runDailyForecast(ctx);
  await runDailyForecast(ctx);
  expect(result.probability).not.toBeNull();
  const days = await loadDecisionDays({ decisions: collections('decision_history') as unknown as Collection<DecisionDay> }, DEMO_SCHEMA.id, result.asOf, 14);
  expect(days).toHaveLength(1);
  expect(days[0]!.trigger).toBe('schedule');
  expect(days[0]!.records.length).toBe(result.decisions);
  expect(calls.every(c => c.startsWith('/api/data-marts/'))).toBe(true);
});
