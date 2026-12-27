import { addDays, daysBetween, fromIndex, resolvePeriod, todayIn, toIndex, readable, touchesPeakSeason } from './dates';
import { MARGINAL_EFFICIENCY, SCALE_STEP, chance, decide, explorationRoots, labelOf, money } from './decide';
import { forecastRemaining, MIN_WINDOWS, rangeOf } from './forecast';
import { hashSeed, sum } from './stats';
import { ENGINE_VERSION, type Analysis, type Confidence, type CustomerConfig, type DataHealth, type EntityDecision, type LimitStatus, type Outlook, type Row, type Scenario } from './types';

export const HISTORY_DAYS = 420;
export const EVIDENCE_DAYS = 90;
const STALE_AFTER = 2;

export interface AnalyzeInput {
  config: CustomerConfig;
  /** Daily rows per channel over the history window; path = [channel]. */
  channelRows: Row[];
  /** Daily rows at the deepest mapped level over the evidence window. */
  entityRows: Row[];
  /** The platform's own daily totals, when a second Data Mart is connected. */
  platform: { day: string; revenue: number | null; spend: number | null }[] | null;
  now: Date;
}

export function analyze({ config: c, channelRows, entityRows, platform, now }: AnalyzeInput): Analysis {
  const fmt = (n: number) => money(n, c.currency);
  const today = todayIn(c.timeZone, now);
  const yesterday = addDays(today, -1);
  const { start, end } = resolvePeriod(c.period, today);
  const hasConversions = c.mapping.conversionsField !== null;

  // Paid channels are the ones that ever cost money. Nothing is inferred from channel names.
  const rows = channelRows.filter(r => r.day <= yesterday);
  const paid = new Set(rows.filter(r => r.spend > 0).map(r => r.path[0]!));
  const inScope = (r: Row) => c.goal.revenueScope === 'all' || paid.has(r.path[0]!);

  // The last day with spend marks how far the data really reaches; revenue rows can arrive earlier.
  let lastDataDay: string | null = null;
  let firstDay: string | null = null;
  for (const r of rows) {
    if (r.spend > 0 && (!lastDataDay || r.day > lastDataDay)) lastDataDay = r.day;
    if (!firstDay || r.day < firstDay) firstDay = r.day;
  }
  const lagDays = lastDataDay ? daysBetween(lastDataDay, yesterday) : null;
  const stale = lagDays === null || lagDays > STALE_AFTER;
  // A short gap is a late load: forecast from the last complete day instead of counting zeros.
  const asOf = lastDataDay && lagDays! <= 14 ? lastDataDay : yesterday;
  const first = toIndex(firstDay ?? asOf);
  const n = Math.max(1, toIndex(asOf) - first + 1);
  const revenue = new Array<number>(n).fill(0);
  const spend = new Array<number>(n).fill(0);
  const conversions = new Array<number>(n).fill(0);
  for (const r of rows) {
    const i = toIndex(r.day) - first;
    if (i < 0 || i >= n) continue;
    spend[i]! += r.spend;
    if (!inScope(r)) continue;
    revenue[i]! += r.revenue;
    conversions[i]! += r.conversions ?? 0;
  }

  const issues: string[] = [];
  if (!lastDataDay) issues.push('No ad spend was found in the selected Data Mart.');
  else if (stale) issues.push(`Spend data stops at ${lastDataDay}, ${lagDays} days behind.`);

  const reconciliation = reconcile(c, rows, platform, asOf);
  if (reconciliation?.material) {
    const parts = [
      reconciliation.revenueGap !== null && Math.abs(reconciliation.revenueGap) > c.evidence.maximumDiscrepancy
        ? `revenue (${fmt(reconciliation.platformRevenue!)} reported by the platform, ${fmt(reconciliation.storeRevenue)} in your main data)`
        : null,
      reconciliation.spendGap !== null && Math.abs(reconciliation.spendGap) > c.evidence.maximumDiscrepancy
        ? `spend (${fmt(reconciliation.platformSpend!)} against ${fmt(reconciliation.storeSpend)})`
        : null,
    ].filter(Boolean);
    issues.push(`${reconciliation.channel}: sources disagree on ${parts.join(' and ')} over the last ${reconciliation.days} mature days.`);
  }

  const health: DataHealth = { asOf, lastDataDay, lagDays, stale, historyDays: firstDay ? n : 0, issues, reconciliation };

  // ---- Forecast -----------------------------------------------------------------------------
  const horizonAll = Math.max(0, daysBetween(asOf, end));
  const daysRemaining = Math.max(0, daysBetween(asOf > addDays(start, -1) ? asOf : addDays(start, -1), end));
  const share = horizonAll > 0 ? daysRemaining / horizonAll : 1; // <1 only when the period has not started
  const inPeriod = (ys: number[]) => sum(ys.filter((_, i) => first + i >= toIndex(start) && first + i <= toIndex(end)));
  const revenueToDate = inPeriod(revenue);
  const spendToDate = inPeriod(spend);
  const conversionsToDate = inPeriod(conversions);
  const needsCpa = hasConversions && c.strategy === 'maximize_revenue_efficiency' && c.goal.maximumCpa !== null;
  const series = needsCpa ? [revenue, spend, conversions] : [revenue, spend];
  const f = forecastRemaining(series, first, horizonAll, c.evidence.conversionLagDays, hashSeed(`${c.mapping.dataMartId}|${asOf}|${end}`));

  const reasons: string[] = [];
  if (f.calibration.independentWindows < MIN_WINDOWS && horizonAll > 0)
    reasons.push(`The history covers ${f.calibration.independentWindows} separate stretches as long as the ${horizonAll} days left; at least ${MIN_WINDOWS} are needed.`);
  else if (!f.calibration.passed)
    reasons.push(
      f.calibration.coverage === null || f.calibration.checks < 4
        ? 'There are too few past forecasts to check the method against.'
        : `Replayed on your past data, the forecast range held the real result only ${chance(f.calibration.coverage)} of the time, too rarely to trust.`
    );
  if (lagDays === null || lagDays > 7) reasons.push('The data is too old to forecast from.');
  const supported = f.draws !== null && reasons.length === 0;

  const finals = supported ? f.draws!.map((d, k) => d.map(v => v * share + [revenueToDate, spendToDate, conversionsToDate][k]!)) : null;
  const met = goalTest(c);
  const probability = finals ? shareOf(finals, met) : null;

  const { outcome, unit, outcomeLabel, target, goalLabel } = describeGoal(c, fmt, end);
  const values = finals ? finals[0]!.map((r, d) => outcome(r, finals[1]![d]!, finals[2]?.[d] ?? 0)) : null;
  const expected = values ? rangeOf(values) : null;

  let confidence: Confidence = 'insufficient';
  if (supported) {
    const k = f.calibration;
    confidence = horizonAll === 0 ? 'high' : k.independentWindows >= 10 && k.checks >= 8 && (k.coverage ?? 0) >= 0.7 ? 'high' : 'moderate';
    const season =
      horizonAll > 0 && touchesPeakSeason(addDays(asOf, 1), end)
        ? 'The remaining days include Black Friday / Cyber Week. This method does not anticipate that peak, so treat the forecast as low.'
        : horizonAll > 0 && touchesPeakSeason(addDays(asOf, -27), asOf)
          ? 'The recent weeks include Black Friday / Cyber Week, which can push the forecast too high.'
          : null;
    if (season) {
      confidence = 'low';
      reasons.push(season);
    }
    if (issues.length) {
      confidence = confidence === 'high' ? 'moderate' : 'low';
      reasons.push(...issues);
    }
    if (horizonAll > 0)
      reasons.unshift(`Replayed on ${k.checks} past dates, the 80% range held the real result ${chance(k.coverage ?? 0)} of the time${(k.coverage ?? 1) < 0.8 ? ', so it has been widened to match' : ''}.`);
  }

  const outlook: Outlook = {
    probability,
    confidence,
    reasons,
    goalLabel,
    outcomeLabel,
    outcomeUnit: unit,
    target,
    current: finite(outcome(revenueToDate, spendToDate, conversionsToDate)),
    expected,
    gap: expected && target !== null ? expected.mid - target : null,
    revenue: { toDate: revenueToDate, final: finals ? rangeOf(finals[0]!) : null },
    spend: { toDate: spendToDate, final: finals ? rangeOf(finals[1]!) : null },
    calibration: f.calibration,
  };

  // ---- Limits -------------------------------------------------------------------------------
  const limits = buildLimits(c, finals, { revenueToDate, spendToDate, conversionsToDate, lastDay: spend[n - 1] ?? 0 });
  const budgetLimit = minOf(c.strategy === 'maximize_revenue_fixed_budget' ? c.goal.approvedBudget : null, c.strategy === 'reach_revenue_target' ? c.goal.maximumSpend : null, c.hardStops.periodSpend);
  let businessStop: string | null = null;
  if (budgetLimit !== null && spendToDate >= budgetLimit) businessStop = `spend this period (${fmt(spendToDate)}) has reached the limit of ${fmt(budgetLimit)}.`;
  else if (c.strategy === 'reach_revenue_target' && c.goal.revenueTarget !== null && revenueToDate >= c.goal.revenueTarget)
    businessStop = `the revenue target of ${fmt(c.goal.revenueTarget)} is reached, so no further acquisition spend is needed.`;

  // ---- Decisions ----------------------------------------------------------------------------
  const projectedSpend = finals ? rangeOf(finals[1]!).mid : spendToDate + f.remaining[1]! * share;
  const pool = c.exploration.amount ?? ((c.exploration.percent ?? 0) / 100) * (budgetLimit ?? projectedSpend);
  const matureEnd = toIndex(asOf) - c.evidence.conversionLagDays;
  const decisions = decide({
    rows: entityRows.filter(r => r.day <= asOf && paid.has(r.path[0]!)),
    config: c,
    evidenceStart: matureEnd - EVIDENCE_DAYS + 1,
    matureEnd,
    asOf: toIndex(asOf),
    periodStart: toIndex(start),
    horizon: daysRemaining,
    stale,
    businessStop,
    mismatchedChannels: new Set(reconciliation?.material ? [reconciliation.channel] : []),
    explorationPool: pool,
    hasConversions,
    index: toIndex,
  });
  const roots = explorationRoots(decisions);
  const used = sum(roots.map(r => r.period.spend));
  const proposed = sum(roots.map(r => r.tranche?.amount ?? 0));

  // Room for scaling: what the budget leaves after the current pace, capped at one step.
  const headroom = budgetLimit === null ? Infinity : Math.max(0, budgetLimit - projectedSpend);
  addScaling(decisions, headroom, daysRemaining, fmt);

  const scenario = supported && !businessStop ? buildScenario(c, decisions, finals!, { revenueToDate, spendToDate }, met, outcome, headroom, fmt) : null;

  const channels = decisions.filter(d => d.level === 'channel');
  return {
    engineVersion: ENGINE_VERSION,
    generatedAt: now.toISOString(),
    strategy: c.strategy,
    currency: c.currency,
    period: { start, end, daysElapsed: Math.max(0, Math.min(daysBetween(start, end), daysBetween(start, asOf)) + 1), daysRemaining },
    source: {
      dataMartId: c.mapping.dataMartId,
      dataMartTitle: c.mapping.dataMartTitle,
      revenueBasis: c.goal.revenueScope === 'paid' ? `“${c.mapping.revenueField}” attributed to channels with ad spend` : `“${c.mapping.revenueField}”, all channels`,
      evidenceUnit: hasConversions ? c.mapping.conversionsField! : 'days with revenue',
    },
    health,
    outlook,
    scenario,
    businessStop,
    limits,
    exploration: { pool, used, proposed, remaining: Math.max(0, pool - used - proposed) },
    budget: { limit: budgetLimit, spent: spendToDate, remaining: budgetLimit === null ? null : Math.max(0, budgetLimit - spendToDate) },
    channels,
    entities: decisions.filter(d => d.level !== 'channel'),
    history: revenue.map((r, i) => ({ day: fromIndex(first + i), revenue: r, spend: spend[i]! })).slice(-120),
    recommendation: recommend(businessStop, decisions, limits, stale),
  };
}

const finite = (v: number): number | null => (Number.isFinite(v) ? v : null);
const minOf = (...xs: (number | null)[]): number | null => {
  const v = xs.filter((x): x is number => x !== null);
  return v.length ? Math.min(...v) : null;
};
const shareOf = (finals: number[][], test: (r: number, s: number, k: number) => boolean): number => {
  let hits = 0;
  const n = finals[0]!.length;
  for (let d = 0; d < n; d++) if (test(finals[0]![d]!, finals[1]![d]!, finals[2]?.[d] ?? 0)) hits++;
  return hits / n;
};

/** Does one simulated period end meet the selected goal, with all of its own constraints? */
function goalTest(c: CustomerConfig): (revenue: number, spend: number, conversions: number) => boolean {
  const g = c.goal;
  if (c.strategy === 'maximize_revenue_efficiency')
    return (r, s, k) => (g.minimumRoas === null || r >= g.minimumRoas * s) && (g.maximumCpa === null || s <= g.maximumCpa * k);
  if (c.strategy === 'maximize_revenue_fixed_budget')
    return (r, s) => s <= g.approvedBudget! && (g.maximumSpendToRevenue === null || s <= g.maximumSpendToRevenue * r) && (g.revenueTarget === null || r >= g.revenueTarget);
  return (r, s) => r >= g.revenueTarget! && s <= g.maximumSpend!;
}

function describeGoal(c: CustomerConfig, fmt: (n: number) => string, end: string) {
  const g = c.goal;
  const basis = g.revenueScope === 'paid' ? 'paid-channel revenue' : 'total revenue';
  if (c.strategy === 'maximize_revenue_efficiency') {
    const parts = [g.minimumRoas !== null ? `ROAS of at least ${g.minimumRoas.toFixed(2)}` : null, g.maximumCpa !== null ? `CPA of at most ${fmt(g.maximumCpa)}` : null].filter(Boolean);
    const byRoas = g.minimumRoas !== null;
    return {
      goalLabel: `Finish the period to ${readable(end)} at a ${parts.join(' and a ')}`,
      outcomeLabel: byRoas ? 'ROAS' : 'CPA',
      unit: byRoas ? ('ratio' as const) : ('money' as const),
      target: byRoas ? g.minimumRoas : g.maximumCpa,
      outcome: (r: number, s: number, k: number) => (byRoas ? r / s : s / k),
    };
  }
  const outcome = (r: number, _s: number, _k: number) => r;
  if (c.strategy === 'maximize_revenue_fixed_budget') {
    const goal = g.revenueTarget !== null ? `Earn ${fmt(g.revenueTarget)} in ${basis}` : `Earn the most ${basis}`;
    const limit = g.maximumSpendToRevenue !== null ? `, keeping spend at or below ${Math.round(g.maximumSpendToRevenue * 100)}% of revenue` : '';
    return { goalLabel: `${goal} by ${readable(end)} within a ${fmt(g.approvedBudget!)} budget${limit}`, outcomeLabel: 'Revenue', unit: 'money' as const, target: g.revenueTarget, outcome };
  }
  return { goalLabel: `Reach ${fmt(g.revenueTarget!)} in ${basis} by ${readable(end)}, spending at most ${fmt(g.maximumSpend!)}`, outcomeLabel: 'Revenue', unit: 'money' as const, target: g.revenueTarget, outcome };
}

function buildLimits(c: CustomerConfig, finals: number[][] | null, now: { revenueToDate: number; spendToDate: number; conversionsToDate: number; lastDay: number }): LimitStatus[] {
  const out: LimitStatus[] = [];
  const p = (test: (r: number, s: number, k: number) => boolean) => (finals ? shareOf(finals, test) : null);
  const spendLimit = (id: string, label: string, limit: number | null) => {
    if (limit !== null) out.push({ id, label, limit, current: now.spendToDate, unit: 'money', direction: 'max', breached: now.spendToDate >= limit, breachProbability: p((_, s) => s > limit) });
  };
  if (c.strategy === 'maximize_revenue_fixed_budget') spendLimit('budget', 'Approved budget', c.goal.approvedBudget);
  if (c.strategy === 'reach_revenue_target') spendLimit('ceiling', 'Spend ceiling', c.goal.maximumSpend);
  spendLimit('period', 'Period spend stop', c.hardStops.periodSpend);
  const daily = c.hardStops.dailySpend;
  if (daily !== null) out.push({ id: 'daily', label: 'Daily spend stop (latest day)', limit: daily, current: now.lastDay, unit: 'money', direction: 'max', breached: now.lastDay > daily, breachProbability: null });
  const roas = c.hardStops.minimumRoas;
  if (roas !== null && now.spendToDate > 0) {
    const current = now.revenueToDate / now.spendToDate;
    out.push({ id: 'roas', label: 'Minimum ROAS', limit: roas, current, unit: 'ratio', direction: 'min', breached: current < roas, breachProbability: p((r, s) => r < roas * s) });
  }
  const str = c.strategy === 'maximize_revenue_fixed_budget' ? c.goal.maximumSpendToRevenue : null;
  if (str !== null && now.revenueToDate > 0) {
    const current = now.spendToDate / now.revenueToDate;
    out.push({ id: 'str', label: 'Spend as a share of revenue', limit: str, current, unit: 'ratio', direction: 'max', breached: current > str, breachProbability: p((r, s) => s > str * r) });
  }
  return out;
}

function reconcile(c: CustomerConfig, rows: Row[], platform: AnalyzeInput['platform'], asOf: string): DataHealth['reconciliation'] {
  if (!c.reconciliation || !platform?.length) return null;
  const days = 28;
  const to = addDays(asOf, -c.evidence.conversionLagDays);
  const from = addDays(to, -days + 1);
  const within = (d: string) => d >= from && d <= to;
  const own = rows.filter(r => r.path[0] === c.reconciliation!.channel && within(r.day));
  const theirs = platform.filter(r => within(r.day));
  const storeRevenue = sum(own.map(r => r.revenue));
  const storeSpend = sum(own.map(r => r.spend));
  const platformRevenue = c.reconciliation.revenueField ? sum(theirs.map(r => r.revenue ?? 0)) : null;
  const platformSpend = c.reconciliation.spendField ? sum(theirs.map(r => r.spend ?? 0)) : null;
  const gap = (a: number | null, b: number) => (a === null ? null : b > 0 ? a / b - 1 : a > 0 ? 1 : 0);
  const revenueGap = gap(platformRevenue, storeRevenue);
  const spendGap = gap(platformSpend, storeSpend);
  const material = [revenueGap, spendGap].some(g => g !== null && Math.abs(g) > c.evidence.maximumDiscrepancy);
  return { channel: c.reconciliation.channel, days, storeRevenue, platformRevenue, storeSpend, platformSpend, revenueGap, spendGap, material };
}

/** The deepest level that is safe to act on without double-counting: campaigns, or channels if unmapped. */
const actionable = (all: EntityDecision[]) => all.filter(d => (d.level === 'channel' && !d.hasChildren) || d.level === 'campaign');

function scaleTargets(all: EntityDecision[], headroom: number): { d: EntityDecision; add: number }[] {
  const winners = actionable(all).filter(d => d.state === 'EXPLOIT' && channelAllowsScaling(all, d));
  const wanted = winners.map(d => {
    const step = d.risk.expectedSpendRemaining * SCALE_STEP;
    return { d, add: Math.min(step, d.cap ? Math.max(0, d.cap.remaining - d.risk.expectedSpendRemaining) : Infinity) };
  });
  const total = sum(wanted.map(w => w.add));
  const k = total > headroom ? headroom / total : 1;
  return wanted.map(w => ({ d: w.d, add: w.add * k })).filter(w => w.add >= 1);
}

/** A campaign is not scaled inside a channel that is itself in question. */
const channelAllowsScaling = (all: EntityDecision[], d: EntityDecision): boolean =>
  d.level === 'channel' || all.some(x => x.level === 'channel' && x.path[0] === d.path[0] && x.state !== 'STOP' && !x.explanation.why.includes('disagree') && !x.deterioration.flagged);

function addScaling(all: EntityDecision[], headroom: number, days: number, fmt: (n: number) => string): void {
  if (days <= 0) return;
  const targets = new Map(scaleTargets(all, headroom).map(t => [t.d.id, t.add]));
  for (const d of all) {
    if (d.state !== 'EXPLOIT') continue;
    const add = targets.get(d.id);
    if (add !== undefined) d.explanation.nextAction = `Protect this spend. Up to ${fmt(add)} more is justified for the rest of the period (${fmt(add / days)} a day); reassess before the next step.`;
    else if (headroom <= 0) d.explanation.nextAction = 'Protect this spend. The budget leaves no room to scale at the current pace.';
  }
}

function buildScenario(
  c: CustomerConfig,
  all: EntityDecision[],
  finals: number[][],
  toDate: { revenueToDate: number; spendToDate: number },
  met: ReturnType<typeof goalTest>,
  outcome: (r: number, s: number, k: number) => number,
  headroom: number,
  fmt: (n: number) => string
): Scenario | null {
  // CPA goals would need a conversion response too; no scenario is better than a guessed one.
  if (finals.length > 2) return null;
  const actions: string[] = [];
  let spendChange = 0;
  let revenueChange = 0;
  const cuts = all.filter(d => d.state === 'STOP' && !all.some(o => o.state === 'STOP' && o.path.length < d.path.length && o.path.every((p, i) => p === d.path[i])));
  for (const d of cuts) {
    const s = d.risk.expectedSpendRemaining;
    if (s < 1) continue;
    spendChange -= s;
    revenueChange -= s * (d.cumulative.roas ?? 0);
    actions.push(`Stop ${labelOf(d.level)} “${d.name}” (${fmt(s)} of planned spend).`);
  }
  for (const { d, add } of scaleTargets(all, headroom - spendChange)) {
    spendChange += add;
    revenueChange += add * (d.cumulative.roas ?? 0) * MARGINAL_EFFICIENCY;
    actions.push(`Add ${fmt(add)} to “${d.name}”.`);
  }
  if (!actions.length) return null;

  const base = { r: rangeOf(finals[0]!).mid - toDate.revenueToDate, s: rangeOf(finals[1]!).mid - toDate.spendToDate };
  // The change itself is uncertain: vary its revenue effect between nothing and double, evenly.
  const n = finals[0]!.length;
  const r = finals[0]!.map((v, d) => toDate.revenueToDate + Math.max(0, v - toDate.revenueToDate + revenueChange * ((2 * ((d * 7919) % n)) / n)));
  const sFactor = base.s > 0 ? Math.max(0, (base.s + spendChange) / base.s) : 1;
  const s = finals[1]!.map(v => toDate.spendToDate + (v - toDate.spendToDate) * sFactor);
  return {
    probability: shareOf([r, s], met),
    expected: rangeOf(r.map((v, d) => outcome(v, s[d]!, 0))),
    spendChange,
    revenueChange,
    actions,
    assumptions: [
      'Stopped spend loses all the revenue attributed to it. This is cautious: some of those orders might have come anyway.',
      `Added spend earns ${Math.round(MARGINAL_EFFICIENCY * 100)}% of current ROAS, because results usually weaken as spend grows. This is an assumption, not a measurement.`,
      'The revenue effect of the change is varied between nothing and double the estimate.',
      'This is an estimate, not a promise.',
    ],
  };
}

function recommend(businessStop: string | null, all: EntityDecision[], limits: LimitStatus[], stale: boolean): Analysis['recommendation'] {
  if (businessStop) return { headline: 'Pause paid spend for the rest of this period', steps: [`A business limit applies: ${businessStop}`, 'Approve a new limit if you want to continue.'] };
  if (stale) return { headline: 'Fix the data before making any budget decision', steps: ['The latest spend data is missing. Decisions made now would rest on old numbers.'] };
  // Say each thing once, at the level where someone can act on it.
  const act = actionable(all);
  const steps: string[] = [];
  const stops = act.filter(d => d.state === 'STOP');
  const isolated = all.filter(d => d.state === 'STOP' && d.level !== 'channel' && !stops.includes(d) && !stops.some(s => s.path.every((p, i) => p === d.path[i])));
  const investigate = all.filter(d => d.level === 'channel' && d.state === 'INVESTIGATE');
  const explore = explorationRoots(all).filter(d => d.tranche);
  const exploit = all.filter(d => d.level === 'channel' && d.state === 'EXPLOIT');
  for (const d of [...stops, ...isolated].sort((a, b) => b.risk.expectedSpendRemaining - a.risk.expectedSpendRemaining).slice(0, 3)) steps.push(`Stop ${labelOf(d.level)} “${d.name}”${d.path.length > 1 ? ` in ${d.path[0]}` : ''}. ${d.explanation.why}`);
  for (const d of investigate.slice(0, 2)) steps.push(`Investigate ${d.name}. ${d.explanation.why}`);
  for (const d of explore.slice(0, 1)) steps.push(`Continue testing “${d.name}”. ${d.explanation.nextAction}`);
  if (exploit.length) steps.push(`Protect ${exploit.map(d => d.name).join(', ')}.`);
  const daily = limits.find(l => l.id === 'daily' && l.breached);
  if (daily) steps.unshift('Bring daily spend back under your daily limit: the latest day went over.');
  const lead = [...stops, ...isolated][0];
  const headline = lead
    ? `Stop ${stops.length + isolated.length === 1 ? `“${lead.name}”` : `${stops.length + isolated.length} underperformers`} and keep the rest running`
    : investigate.length
      ? `Investigate ${investigate.map(d => d.name).slice(0, 2).join(' and ')} before spending more`
      : explore.length
        ? 'Keep testing in small steps'
        : exploit.length
          ? 'Stay the course'
          : 'No active paid campaigns to decide on';
  return { headline, steps };
}
