import type { OWOXApiClient } from './owox-types';

export interface MartSummary {
  id: string;
  title: string;
  description: string | null;
  canQuery: boolean;
}

export interface MartField {
  name: string;
  alias: string | null;
  description: string | null;
  type: string;
  kind: 'date' | 'number' | 'text' | 'other';
  /** Can be summed across days and campaigns. Ratios such as ROAS cannot. */
  additive: boolean;
  /** A calculated metric that OWOX aggregates itself: select it, never SUM it. */
  precomputed: boolean;
}

export interface MartSchema {
  id: string;
  title: string;
  description: string | null;
  fields: MartField[];
}

export interface ReadRequest {
  dataMartId: string;
  dateField: MartField;
  dimensions: string[];
  metrics: MartField[];
  days: number;
  timeZone: string;
  /** Restrict one dimension to these values. */
  only?: { field: string; values: string[] };
}

export interface ReadRow {
  day: string;
  dimensions: string[];
  metrics: number[];
}

export interface Gateway {
  listMarts(): Promise<MartSummary[]>;
  getSchema(id: string): Promise<MartSchema>;
  read(request: ReadRequest): Promise<ReadRow[]>;
}

export const MAX_ROWS = 250_000;
const NOT_SET = '(not set)';

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);

function kindOf(type: string): MartField['kind'] {
  const t = type.toUpperCase();
  if (/^(ARRAY|STRUCT|RECORD|JSON|MAP|OBJECT|VARIANT)/.test(t)) return 'other';
  if (/^(DATE|DATETIME|TIMESTAMP)/.test(t)) return 'date';
  if (/^(INT|BIGINT|SMALLINT|TINYINT|HUGEINT|FLOAT|DOUBLE|REAL|NUMERIC|DECIMAL|NUMBER|BIGNUMERIC)/.test(t)) return 'number';
  if (/^(STRING|VARCHAR|CHAR|TEXT|UUID)/.test(t)) return 'text';
  return 'other';
}

/** Names that mark a ratio or an average. Summing one of these gives a meaningless number. */
const RATIO = /(^|[_\s-])(roas|roi|romi|rate|ratio|ctr|cpc|cpm|cpa|cac|aov|avg|average|share|percent|pct|frequency)([_\s-]|$)/i;

export function parseFields(schema: unknown): MartField[] {
  if (!isRecord(schema) || !Array.isArray(schema.fields)) return [];
  const out: MartField[] = [];
  for (const f of schema.fields) {
    if (!isRecord(f) || typeof f.name !== 'string' || typeof f.type !== 'string') continue;
    if (f.isHiddenForReporting === true || f.status === 'DISCONNECTED' || f.mode === 'REPEATED') continue;
    const calculated = isRecord(f.calculated) ? f.calculated : null;
    const precomputed = calculated?.level === 'metric';
    const allowed = Array.isArray(f.allowedAggregations) ? f.allowedAggregations : null;
    const rollup = Array.isArray(calculated?.rollupAggregations) ? calculated.rollupAggregations : [];
    const kind = kindOf(f.type);
    const alias = text(f.alias) ?? text(f.businessName);
    const words = `${f.name.replace(/([a-z])([A-Z])/g, '$1_$2')} ${alias ?? ''}`;
    out.push({
      name: f.name,
      alias,
      description: text(f.description),
      type: f.type,
      kind,
      additive: kind === 'number' && (precomputed ? rollup.includes('SUM') : (!allowed?.length || allowed.includes('SUM')) && !RATIO.test(words)),
      precomputed,
    });
  }
  return out;
}

/** Row keys are `<column>` for dimensions and `<column> | <TOKEN>` for aggregated columns. */
export function pick(row: Record<string, unknown>, column: string): unknown {
  if (column in row) return row[column];
  const prefix = `${column} | `;
  for (const key in row) if (key.startsWith(prefix)) return row[key];
  return undefined;
}

export function toDay(v: unknown): string | null {
  const raw = isRecord(v) ? v.value : v;
  const m = typeof raw === 'string' ? /^\d{4}-\d{2}-\d{2}/.exec(raw) : null;
  return m ? m[0] : null;
}

export function toNumber(v: unknown): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : 0;
  return Number.isFinite(n) ? n : 0;
}

export class DataError extends Error {}

/** The same gateway serves the plugin page and the scheduled backend: both hold an OWOX client. */
export function owoxGateway(client: OWOXApiClient, signal?: AbortSignal): Gateway {
  return {
    async listMarts() {
      const marts = await client.dataMarts.list();
      return marts
        .filter(m => m.status === 'PUBLISHED')
        .map(m => ({ id: m.id, title: m.title, description: m.description, canQuery: m.availableForReporting }))
        .sort((a, b) => a.title.localeCompare(b.title));
    },

    async getSchema(id) {
      const mart = await client.getJson<unknown>(`/api/data-marts/${encodeURIComponent(id)}`);
      if (!isRecord(mart)) throw new DataError('OWOX returned an unexpected Data Mart description.');
      return { id, title: text(mart.title) ?? id, description: text(mart.description), fields: parseFields(mart.schema) };
    },

    async read(q) {
      const summed = q.metrics.filter(m => !m.precomputed);
      const timed = !/^DATE$/i.test(q.dateField.type);
      const data = await client.dataMarts.traverseData(q.dataMartId, {
        column: [...new Set([q.dateField.name, ...q.dimensions, ...q.metrics.map(m => m.name)])],
        filter: [
          { column: q.dateField.name, operator: 'relative_date', value: { kind: 'last_n_days', n: q.days } },
          ...(q.only && q.only.values.length <= 500 ? [{ column: q.only.field, operator: 'in' as const, value: q.only.values }] : []),
        ],
        aggregation: summed.map(m => ({ column: m.name, function: 'SUM' as const })),
        ...(timed ? { dateTrunc: [{ column: q.dateField.name, unit: 'DAY' as const, timeZone: q.timeZone }] } : {}),
        limit: MAX_ROWS,
      });
      const out: ReadRow[] = [];
      for await (const chunk of data.rowChunks()) {
        if (signal?.aborted) {
          await data.cancel();
          throw new DataError('The read was cancelled.');
        }
        for (const row of chunk) {
          const day = toDay(pick(row, q.dateField.name));
          if (!day) continue;
          out.push({
            day,
            dimensions: q.dimensions.map(d => {
              const v = pick(row, d);
              return v === null || v === undefined || String(v).trim() === '' ? NOT_SET : String(v);
            }),
            metrics: q.metrics.map(m => toNumber(pick(row, m.name))),
          });
        }
      }
      // A cut-off read would silently understate spend, so it is an error and not a warning.
      if (out.length >= MAX_ROWS) throw new DataError(`This Data Mart returns more than ${MAX_ROWS.toLocaleString('en-US')} rows for the period. Leave the ad field unmapped, or use a more aggregated Data Mart.`);
      return out;
    },
  };
}
