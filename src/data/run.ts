import { analyze, EVIDENCE_DAYS, HISTORY_DAYS } from '../engine/analyze';
import { daysBetween, resolvePeriod, todayIn } from '../engine/dates';
import type { Analysis, CustomerConfig, Row } from '../engine/types';
import { DataError, type Gateway, type MartField, type MartSchema, type ReadRow } from './gateway';

const SEPARATOR = ' / ';

function need(schema: MartSchema, name: string, role: string): MartField {
  const field = schema.fields.find(f => f.name === name);
  if (!field) throw new DataError(`The ${role} field “${name}” is no longer in “${schema.title}”. Choose another one in Setup.`);
  return field;
}

/** Reads the mapped Data Marts and runs the engine. Used by the page and by scheduled runs. */
export async function runAnalysis(gateway: Gateway, config: CustomerConfig, now = new Date()): Promise<Analysis> {
  const m = config.mapping;
  const schema = await gateway.getSchema(m.dataMartId);
  const dateField = need(schema, m.dateField, 'date');
  const metrics = [need(schema, m.revenueField, 'revenue'), need(schema, m.spendField, 'spend')];
  if (m.conversionsField) metrics.push(need(schema, m.conversionsField, 'conversions'));
  for (const f of metrics) if (!f.additive) throw new DataError(`“${f.name}” cannot be added up across days, so it cannot be used here.`);
  const deeper = [m.campaignField, m.adSetField, m.adField].filter((f): f is string => f !== null);
  for (const f of [...m.channelFields, ...deeper]) need(schema, f, 'grouping');

  const base = { dataMartId: m.dataMartId, dateField, metrics, timeZone: config.timeZone };
  const width = m.channelFields.length;
  const toRow = (r: ReadRow): Row => ({
    day: r.day,
    path: [r.dimensions.slice(0, width).join(SEPARATOR), ...r.dimensions.slice(width)],
    revenue: r.metrics[0]!,
    spend: r.metrics[1]!,
    conversions: m.conversionsField ? r.metrics[2]! : null,
  });

  const channelRead = await gateway.read({ ...base, dimensions: m.channelFields, days: HISTORY_DAYS });
  const channelRows = channelRead.map(toRow);
  if (!channelRows.length) throw new DataError(`“${schema.title}” has no rows in the last ${HISTORY_DAYS} days.`);

  let entityRows = channelRows;
  if (deeper.length) {
    const today = todayIn(config.timeZone, now);
    const sincePeriodStart = daysBetween(resolvePeriod(config.period, today).start, today) + 1;
    const values = [...new Set(channelRead.filter(r => r.metrics[1]! > 0).map(r => r.dimensions[0]!))];
    // Blank names cannot be matched by an "in" filter, so then every channel is read.
    const only = values.length && !values.includes('(not set)') ? { field: m.channelFields[0]!, values } : undefined;
    const days = Math.max(EVIDENCE_DAYS + config.evidence.conversionLagDays + 15, sincePeriodStart);
    entityRows = (await gateway.read({ ...base, dimensions: [...m.channelFields, ...deeper], days, ...(only ? { only } : {}) })).map(toRow);
  }

  let platform: { day: string; revenue: number | null; spend: number | null }[] | null = null;
  const second = config.reconciliation;
  if (second) {
    const s = await gateway.getSchema(second.dataMartId);
    const fields = [second.revenueField, second.spendField].map(f => (f ? need(s, f, 'platform') : null));
    const used = fields.filter((f): f is MartField => f !== null);
    if (used.length) {
      const read = await gateway.read({ dataMartId: second.dataMartId, dateField: need(s, second.dateField, 'platform date'), dimensions: [], metrics: used, days: 60, timeZone: config.timeZone });
      platform = read.map(r => ({ day: r.day, revenue: fields[0] ? r.metrics[0]! : null, spend: fields[1] ? r.metrics[fields[0] ? 1 : 0]! : null }));
    }
  }
  return analyze({ config, channelRows, entityRows, platform, now });
}
