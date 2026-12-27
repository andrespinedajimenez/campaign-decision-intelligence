import type { Mapping } from '../engine/types';
import type { MartField, MartSchema } from './gateway';

const score = (f: MartField, patterns: RegExp[]): number => {
  const words = `${f.name.replace(/([a-z])([A-Z])/g, '$1_$2')} ${f.alias ?? ''}`.toLowerCase();
  const i = patterns.findIndex(p => p.test(words));
  return i < 0 ? -1 : patterns.length - i;
};
const best = (fields: MartField[], patterns: RegExp[]): string | null =>
  fields.map(f => ({ f, s: score(f, patterns) })).filter(x => x.s > 0).sort((a, b) => b.s - a.s)[0]?.f.name ?? null;

/** Proposes roles from field names. Always shown to the customer for confirmation, never applied silently. */
export function suggestMapping(schema: MartSchema): Mapping {
  const additive = schema.fields.filter(f => f.additive);
  const plain = additive.filter(f => !f.precomputed);
  const pool = plain.length >= 2 ? plain : additive;
  const words = schema.fields.filter(f => f.kind === 'text');
  const dates = schema.fields.filter(f => f.kind === 'date' && !f.precomputed);
  const source = best(words, [/^source\b/, /utm_source/, /(ad_)?platform|publisher/, /^channel\b/, /channel/]);
  const medium = source && /source/i.test(source) ? best(words, [/^medium\b/, /utm_medium/]) : null;
  return {
    dataMartId: schema.id,
    dataMartTitle: schema.title,
    dateField: best(dates, [/^date\b/, /order_date|transaction_date|report_date/, /day|date/, /./]) ?? '',
    revenueField: best(pool, [/^revenue\b|net_(sales|revenue)/, /net sales|net revenue/, /purchase_value|conversion(s)?_value/, /revenue|sales/]) ?? '',
    spendField: best(pool, [/^(ad_?cost|ad_?spend|spend|cost)\b/, /total_spend|total_cost/, /spend|cost/]) ?? '',
    conversionsField: best(pool, [/^(orders|purchases|conversions|transactions)\b/, /purchase_count|order_count|orders|transactions/, /conversions/]),
    channelFields: [source, medium].filter((f): f is string => f !== null),
    campaignField: best(words, [/^campaign(_name)?\b/, /campaign/]),
    adSetField: best(words, [/ad_?set_name|ad_?group_name/, /ad_?set|ad_?group/]),
    adField: best(words, [/^ad_name\b/, /ad_content|creative/]),
  };
}

export type Readiness = { status: 'ready' | 'incomplete' | 'incompatible'; missing: string[] };

export function readiness(schema: MartSchema): Readiness {
  const additive = schema.fields.filter(f => f.additive).length;
  const m = suggestMapping(schema);
  const missing = [
    !schema.fields.some(f => f.kind === 'date') ? 'a date' : null,
    !m.revenueField ? 'revenue' : null,
    !m.spendField ? 'ad spend' : null,
    !schema.fields.some(f => f.kind === 'text') ? 'a channel name' : null,
  ].filter((x): x is string => x !== null);
  if (!schema.fields.some(f => f.kind === 'date') || additive < 2) return { status: 'incompatible', missing };
  return { status: missing.length ? 'incomplete' : 'ready', missing };
}
