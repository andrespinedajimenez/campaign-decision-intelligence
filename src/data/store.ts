import { addDays } from '../engine/dates';
import { CONFIG_SCHEMA_VERSION, type Analysis, type CustomerConfig, type EntityDecision } from '../engine/types';

/** The part of an OWOX collection used here; the page and the backend both provide it. */
export interface Collection<T> {
  list(options?: { limit?: number; cursor?: string }): Promise<{ items: { id: string; document: T; updatedAt: string }[]; nextCursor: string | null }>;
  get(id: string): Promise<{ id: string; document: T; updatedAt: string } | null>;
  put(id: string, document: T, options?: { parentId?: string }): Promise<unknown>;
}

export interface Review {
  verdict: 'approved' | 'overridden';
  note: string;
  by: string;
  at: string;
}

export interface DecisionRecord {
  scope: { level: EntityDecision['level'] | 'business'; path: string[] };
  state: EntityDecision['state'];
  recommendation: string;
  why: string;
  evidence: { spend: number; revenue: number; roas: number | null; recentRoas: number | null; probabilityMeetsTarget: number | null; window: string } | null;
  review: Review | null;
}

/** Everything decided for one day of data, with the settings that produced it. */
export interface DecisionDay {
  asOf: string;
  recordedAt: string;
  trigger: 'schedule' | 'manual';
  dataMartId: string;
  engineVersion: string;
  goalLabel: string;
  probability: number | null;
  settings: Pick<CustomerConfig, 'strategy' | 'goal' | 'exploration' | 'hardStops' | 'evidence'>;
  records: DecisionRecord[];
}

export interface Preferences {
  tab: string;
}

export interface Stores {
  config: Collection<CustomerConfig>;
  snapshots: Collection<Analysis>;
  decisions: Collection<DecisionDay>;
}

export const COLLECTIONS = { config: 'customer_config', snapshots: 'forecast_snapshots', decisions: 'decision_history', preferences: 'preferences' } as const;

async function all<T>(c: Collection<T>): Promise<{ id: string; document: T; updatedAt: string }[]> {
  const out = [];
  let cursor: string | undefined;
  do {
    const page = await c.list({ limit: 100, ...(cursor ? { cursor } : {}) });
    out.push(...page.items);
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return out;
}

/**
 * One settings document per primary Data Mart, because OWOX ties each document to a Data Mart for
 * access control and that tie is permanent. The most recently saved one is active.
 */
export async function loadConfig(stores: Pick<Stores, 'config'>): Promise<CustomerConfig | null> {
  const docs = (await all(stores.config)).filter(d => d.document?.schemaVersion === CONFIG_SCHEMA_VERSION);
  docs.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return docs[0]?.document ?? null;
}

export const saveConfig = (stores: Pick<Stores, 'config'>, config: CustomerConfig): Promise<unknown> =>
  stores.config.put(config.mapping.dataMartId, config, { parentId: config.mapping.dataMartId });

export const loadSnapshot = async (stores: Pick<Stores, 'snapshots'>, dataMartId: string): Promise<Analysis | null> =>
  (await stores.snapshots.get(`latest-${dataMartId}`))?.document ?? null;

export const dayId = (dataMartId: string, asOf: string): string => `${dataMartId}-${asOf}`;

/** Newest first. Reads by known id: listing an access-controlled collection inspects only 10 per call. */
export async function loadDecisionDays(stores: Pick<Stores, 'decisions'>, dataMartId: string, lastDay: string, count: number): Promise<DecisionDay[]> {
  const out: DecisionDay[] = [];
  for (let i = 0; i < count; i += 10) {
    const batch = Array.from({ length: Math.min(10, count - i) }, (_, k) => stores.decisions.get(dayId(dataMartId, addDays(lastDay, -i - k))));
    for (const doc of await Promise.all(batch)) if (doc) out.push(doc.document);
  }
  return out;
}

export function toDecisionDay(a: Analysis, config: CustomerConfig, trigger: DecisionDay['trigger']): DecisionDay {
  const { strategy, goal, exploration, hardStops, evidence } = config;
  const records: DecisionRecord[] = [];
  if (a.businessStop) records.push({ scope: { level: 'business', path: [] }, state: 'STOP', recommendation: a.recommendation.headline, why: a.businessStop, evidence: null, review: null });
  // Channels every day; campaigns only when they ask for something.
  const campaigns = a.businessStop ? [] : a.entities.filter(d => d.level === 'campaign' && d.state !== 'EXPLOIT').slice(0, 30);
  for (const d of [...a.channels, ...campaigns])
    records.push({
      scope: { level: d.level, path: d.path },
      state: d.state,
      recommendation: d.explanation.nextAction,
      why: d.explanation.why,
      evidence: { spend: d.cumulative.spend, revenue: d.cumulative.revenue, roas: d.cumulative.roas, recentRoas: d.recent.roas, probabilityMeetsTarget: d.opportunity.probabilityMeetsTarget, window: `${d.cumulative.days} mature days` },
      review: null,
    });
  return {
    asOf: a.health.asOf,
    recordedAt: a.generatedAt,
    trigger,
    dataMartId: a.source.dataMartId,
    engineVersion: a.engineVersion,
    goalLabel: a.outlook.goalLabel,
    probability: a.outlook.probability,
    settings: { strategy, goal, exploration, hardStops, evidence },
    records,
  };
}

export const sameScope = (a: DecisionRecord['scope'], b: DecisionRecord['scope']): boolean => a.level === b.level && JSON.stringify(a.path) === JSON.stringify(b.path);

/** A document may hold 1 MiB: keep every campaign and the ad sets and ads with the most spend. */
export const SNAPSHOT_ENTITIES = 250;
export function trimSnapshot(a: Analysis): Analysis {
  if (a.entities.length <= SNAPSHOT_ENTITIES) return a;
  const campaigns = a.entities.filter(e => e.level === 'campaign');
  const rest = a.entities.filter(e => e.level !== 'campaign');
  const keep = new Set([...campaigns, ...rest].map((e, i) => ({ e, i })).sort((x, y) => Number(y.e.level === 'campaign') - Number(x.e.level === 'campaign') || y.e.period.spend - x.e.period.spend || x.i - y.i).slice(0, SNAPSHOT_ENTITIES).map(x => x.e));
  return { ...a, entities: a.entities.filter(e => keep.has(e)), omittedEntities: a.entities.length - keep.size };
}

/** Safe to run twice for the same day: the id repeats, and a human review is carried over. */
export async function saveRun(stores: Pick<Stores, 'snapshots' | 'decisions'>, a: Analysis, config: CustomerConfig, trigger: DecisionDay['trigger']): Promise<number> {
  const parentId = config.mapping.dataMartId;
  const id = dayId(parentId, a.health.asOf);
  const day = toDecisionDay(a, config, trigger);
  // What a person reviewed stays exactly as they saw it, even if a rerun would now say otherwise.
  const reviewed = (await stores.decisions.get(id))?.document.records.filter(r => r.review) ?? [];
  day.records = [...reviewed, ...day.records.filter(r => !reviewed.some(o => sameScope(o.scope, r.scope)))];
  await stores.snapshots.put(`latest-${parentId}`, trimSnapshot(a), { parentId });
  await stores.decisions.put(id, day, { parentId });
  return day.records.length;
}

export async function saveReview(stores: Pick<Stores, 'decisions'>, dataMartId: string, asOf: string, scope: DecisionRecord['scope'], review: Review): Promise<DecisionDay> {
  const id = dayId(dataMartId, asOf);
  // Read again right before writing, so a colleague's review from a minute ago is kept.
  const current = (await stores.decisions.get(id))?.document;
  if (!current) throw new Error('This decision is not saved yet. Run the forecast first.');
  const next = { ...current, records: current.records.map(r => (sameScope(r.scope, scope) ? { ...r, review } : r)) };
  await stores.decisions.put(id, next, { parentId: dataMartId });
  return next;
}
