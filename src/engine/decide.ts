import { gammaCdf, normalCdf, sum } from './stats';
import { LEVELS, type CustomerConfig, type EntityDecision, type Level, type Row, type Tranche } from './types';

const PRIOR_CONVERSIONS = 2;
/** Orders differ in size, so n orders carry less information about revenue than n identical ones. */
const VALUE_NOISE = 0.7;
const STOP_BELOW = 0.1;
const PROVEN_ABOVE = 0.7;
export const SCALE_STEP = 0.2;
/** Added spend is assumed to earn this share of current ROAS. */
export const MARGINAL_EFFICIENCY = 0.6;

export const money = (n: number, currency: string): string =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: Math.abs(n) < 10 ? 2 : 0 }).format(n);
export const pct = (n: number): string => `${Math.round(n * 100)}%`;
export const chance = (p: number): string => (p < 0.01 ? 'under 1%' : p > 0.99 ? 'over 99%' : pct(p));
/** With its article, for use inside a sentence. */
export const aChance = (p: number): string =>
  p < 0.01 ? 'a less than 1%' : p > 0.99 ? 'a more than 99%' : `${/^(8|11%|18%)/.test(pct(p)) ? 'an' : 'a'} ${pct(p)}`;

interface Totals {
  revenue: number;
  spend: number;
  conversions: number;
  days: number;
}

export interface DecideInput {
  rows: Row[];
  config: CustomerConfig;
  /** Day numbers. `evidenceStart` opens the judgment window, `matureEnd` closes it. */
  evidenceStart: number;
  matureEnd: number;
  asOf: number;
  periodStart: number;
  horizon: number;
  stale: boolean;
  businessStop: string | null;
  mismatchedChannels: ReadonlySet<string>;
  explorationPool: number;
  hasConversions: boolean;
  /** Day number for each row's `day`. */
  index: (day: string) => number;
}

interface Node {
  path: string[];
  days: Map<number, { revenue: number; spend: number; conversions: number }>;
  children: Set<string>;
}

const keyOf = (path: readonly string[]): string => JSON.stringify(path);

function buildTree(input: DecideInput): Map<string, Node> {
  const nodes = new Map<string, Node>();
  for (const row of input.rows) {
    const i = input.index(row.day);
    for (let depth = 1; depth <= row.path.length; depth++) {
      const path = row.path.slice(0, depth);
      const key = keyOf(path);
      let node = nodes.get(key);
      if (!node) {
        node = { path, days: new Map(), children: new Set() };
        nodes.set(key, node);
        if (depth > 1) nodes.get(keyOf(path.slice(0, -1)))!.children.add(key);
      }
      const day = node.days.get(i) ?? { revenue: 0, spend: 0, conversions: 0 };
      day.revenue += row.revenue;
      day.spend += row.spend;
      day.conversions += row.conversions ?? 0;
      node.days.set(i, day);
    }
  }
  return nodes;
}

function totals(node: Node, from: number, to: number, hasConversions: boolean): Totals {
  const t: Totals = { revenue: 0, spend: 0, conversions: 0, days: Math.max(0, to - from + 1) };
  for (const [i, d] of node.days) {
    if (i < from || i > to) continue;
    t.revenue += d.revenue;
    t.spend += d.spend;
    // Without an order count, a day with revenue is the smallest unit of evidence available.
    t.conversions += hasConversions ? d.conversions : d.revenue > 0 ? 1 : 0;
  }
  return t;
}

const ratio = (a: number, b: number): number | null => (b > 0 ? a / b : null);

interface Posterior {
  shape: number;
  mean: number;
}

/** Gamma belief about ROAS, starting from the parent's performance worth two conversions. */
export function roasPosterior(t: Totals, priorRoas: number, priorValue: number): Posterior {
  const revenue = Math.max(0, t.revenue);
  return {
    shape: t.conversions * VALUE_NOISE + PRIOR_CONVERSIONS,
    mean: (revenue + PRIOR_CONVERSIONS * priorValue) / (t.spend + (PRIOR_CONVERSIONS * priorValue) / priorRoas),
  };
}

export const chanceAbove = (p: Posterior, threshold: number): number => 1 - gammaCdf(p.shape, (p.shape * threshold) / p.mean);

function chanceDeteriorated(recent: Posterior, baseline: Posterior, drop: number): number {
  const z = (Math.log(baseline.mean * (1 - drop)) - Math.log(recent.mean)) / Math.sqrt(1 / recent.shape + 1 / baseline.shape);
  return normalCdf(z); // Normal approximation on the log scale.
}

/** The ROAS each channel, campaign or ad is held to, and the customer rule it comes from. */
export function entityTarget(c: CustomerConfig): { label: string; value: number } | null {
  const options: { label: string; value: number }[] = [];
  if (c.hardStops.minimumRoas !== null) options.push({ label: 'Minimum ROAS (hard stop)', value: c.hardStops.minimumRoas });
  // A goal set on total store revenue says nothing about what a single channel must return.
  if (c.goal.revenueScope === 'paid') {
    if (c.strategy === 'maximize_revenue_efficiency' && c.goal.minimumRoas !== null) options.push({ label: 'Minimum ROAS', value: c.goal.minimumRoas });
    if (c.strategy === 'maximize_revenue_fixed_budget' && c.goal.maximumSpendToRevenue !== null)
      options.push({ label: 'Spend-to-revenue limit, as ROAS', value: 1 / c.goal.maximumSpendToRevenue });
    if (c.strategy === 'reach_revenue_target' && c.goal.revenueTarget && c.goal.maximumSpend)
      options.push({ label: 'ROAS needed to reach the target within the spend ceiling', value: c.goal.revenueTarget / c.goal.maximumSpend });
  }
  return options.sort((a, b) => b.value - a.value)[0] ?? null;
}

const cpaLimit = (c: CustomerConfig): number | null => {
  const values = [c.hardStops.maximumCpa, c.strategy === 'maximize_revenue_efficiency' && c.goal.revenueScope === 'paid' ? c.goal.maximumCpa : null].filter(
    (v): v is number => v !== null
  );
  return values.length ? Math.min(...values) : null;
};

export function decide(input: DecideInput): EntityDecision[] {
  const { config: c, asOf, matureEnd, evidenceStart, periodStart, hasConversions } = input;
  const nodes = buildTree(input);
  const fmt = (n: number) => money(n, c.currency);
  const unit = hasConversions ? 'conversions' : 'days with revenue';
  const target = entityTarget(c);
  const maxCpa = hasConversions ? cpaLimit(c) : null;

  const account: Totals = { revenue: 0, spend: 0, conversions: 0, days: 0 };
  for (const n of nodes.values()) {
    if (n.path.length !== 1) continue;
    const t = totals(n, evidenceStart, matureEnd, hasConversions);
    account.revenue += t.revenue;
    account.spend += t.spend;
    account.conversions += t.conversions;
  }
  const accountRoas = Math.max(0.05, ratio(account.revenue, account.spend) ?? target?.value ?? 1);
  const accountValue = account.conversions > 0 && account.revenue > 0 ? account.revenue / account.conversions : 50;

  const results = new Map<string, EntityDecision>();
  // Deepest first: a parent must know whether the problem is isolated to one of its children.
  const ordered = [...nodes.values()].sort((a, b) => b.path.length - a.path.length);

  for (const node of ordered) {
    const recentSpend = totals(node, asOf - 6, asOf, hasConversions).spend;
    if (recentSpend <= 0) continue; // Not running: nothing to decide.

    const level = LEVELS[node.path.length - 1]!;
    const cumulative = totals(node, evidenceStart, matureEnd, hasConversions);
    const recent = totals(node, matureEnd - 13, matureEnd, hasConversions);
    const lastWeek = totals(node, matureEnd - 6, matureEnd, hasConversions);
    const weekBefore = totals(node, matureEnd - 13, matureEnd - 7, hasConversions);
    const baseline = totals(node, evidenceStart, matureEnd - 14, hasConversions);
    const period = totals(node, periodStart, asOf, hasConversions);

    const parentNode = nodes.get(keyOf(node.path.slice(0, -1)));
    const parent = parentNode ? totals(parentNode, evidenceStart, matureEnd, hasConversions) : account;
    const priorRoas = Math.max(0.05, ratio(parent.revenue, parent.spend) ?? accountRoas);
    const priorValue = parent.conversions > 0 && parent.revenue > 0 ? parent.revenue / parent.conversions : accountValue;

    const belief = roasPosterior(cumulative, priorRoas, priorValue);
    const reference = target?.value ?? accountRoas;
    let probability = chanceAbove(belief, reference);
    if (maxCpa !== null) {
      const shape = cumulative.conversions + PRIOR_CONVERSIONS;
      const priorCpa = parent.conversions > 0 ? parent.spend / parent.conversions : maxCpa;
      const rate = shape / (cumulative.spend + PRIOR_CONVERSIONS * priorCpa);
      const pCpa = 1 - gammaCdf(shape, shape / (maxCpa * rate));
      probability = target ? Math.min(probability, pCpa) : pCpa;
    }

    // Enough conversions, or enough spend that conversions should have appeared by now.
    const expectedAtTarget = (cumulative.spend * reference) / Math.max(1e-9, cumulative.conversions > 0 && cumulative.revenue > 0 ? cumulative.revenue / cumulative.conversions : priorValue);
    const mature = cumulative.conversions >= c.evidence.minimumConversions || (expectedAtTarget >= c.evidence.minimumConversions && probability < STOP_BELOW);

    const recentRoas = ratio(recent.revenue, recent.spend);
    const baselineRoas = ratio(baseline.revenue, baseline.spend);
    const change = recentRoas !== null && baselineRoas ? recentRoas / baselineRoas - 1 : null;
    const baselineBelief = roasPosterior(baseline, priorRoas, priorValue);
    const pDrop = change === null ? 0 : chanceDeteriorated(roasPosterior(recent, Math.max(0.05, baselineBelief.mean), priorValue), baselineBelief, 0);
    const persistent = [lastWeek, weekBefore].every(w => w.spend > 0 && baselineRoas !== null && w.revenue / w.spend < baselineRoas);
    const deteriorated = mature && change !== null && change <= -c.evidence.maximumDeterioration && pDrop >= 0.8 && persistent;

    const exposure = level === 'campaign' ? c.hardStops.campaignExposure : level === 'adset' ? c.hardStops.adSetExposure : level === 'ad' ? c.hardStops.adExposure : null;
    const learningCap = level === 'campaign' ? c.exploration.campaignCap : level === 'adset' ? c.exploration.adSetCap : level === 'ad' ? c.exploration.adCap : null;
    const dailySpend = recentSpend / 7;
    const expectedSpend = dailySpend * input.horizon;

    const limitations: string[] = [];
    if (!hasConversions) limitations.push('No order count is mapped, so evidence is counted in days with revenue. This is a weaker measure.');
    if (c.evidence.conversionLagDays > 0) limitations.push(`The last ${c.evidence.conversionLagDays} days are left out of efficiency because conversions may still arrive.`);
    if (cumulative.conversions < c.evidence.minimumConversions) limitations.push(`${cumulative.conversions} ${unit} so far; ${c.evidence.minimumConversions} are needed before performance counts as proven.`);

    const roasText = (t: Totals) => (t.spend > 0 ? `ROAS ${(t.revenue / t.spend).toFixed(2)}` : 'no spend');
    const targetText = target ? `${target.label.replace(/^[A-Z](?=[a-z])/, l => l.toLowerCase())} of ${target.value.toFixed(2)}` : `account average of ${accountRoas.toFixed(2)} (no minimum is set)`;
    const whatHappened =
      `${fmt(cumulative.spend)} spent and ${fmt(cumulative.revenue)} earned over ${cumulative.days} mature days (${roasText(cumulative)}). ` +
      `Last 14 of those days: ${roasText(recent)}${baselineRoas !== null ? `, against its own baseline of ${baselineRoas.toFixed(2)}` : ''}.`;

    const failing = [...node.children].map(k => results.get(k)).filter((d): d is EntityDecision => d?.state === 'STOP');

    let state: EntityDecision['state'];
    let hardStop = false;
    let why: string;
    let nextAction: string;
    let rule = target ? `${target.label}: ${target.value.toFixed(2)}` : 'No efficiency minimum is set';
    if (maxCpa !== null) rule += `; maximum CPA: ${fmt(maxCpa)}`;
    let tranche: Tranche | null = null;

    if (input.businessStop) {
      state = 'STOP';
      hardStop = true;
      why = `A limit for the whole business applies: ${input.businessStop}`;
      nextAction = 'Hold spend here until the business limit is changed or a new period starts.';
      rule = 'Business-level limit';
    } else if (exposure !== null && period.spend >= exposure) {
      state = 'STOP';
      hardStop = true;
      why = `It has used its full spend limit of ${fmt(exposure)} for this period.`;
      nextAction = `Stop spend on this ${labelOf(level)} for the rest of the period, or approve a higher limit.`;
      rule = `Maximum ${labelOf(level)} spend: ${fmt(exposure)}`;
    } else if (input.stale) {
      state = 'INVESTIGATE';
      why = 'The data is out of date, so performance cannot be judged.';
      nextAction = 'Fix the data refresh first. Do not scale or stop on old numbers.';
      rule = 'Data freshness';
    } else if (mature && probability < STOP_BELOW && (target || maxCpa !== null)) {
      const rest = isolate(node, failing, nodes, input, priorRoas, priorValue, reference);
      if (failing.length && rest !== null && rest >= 0.4) {
        state = 'INVESTIGATE';
        why = `The problem is isolated: without ${failing.map(f => `“${f.name}”`).slice(0, 3).join(', ')}, the rest has ${aChance(rest)} chance of meeting your ${targetText}.`;
        nextAction = `Stop only ${failing.length === 1 ? 'that' : 'those'} ${labelOf(failing[0]!.level)}${failing.length === 1 ? '' : 's'} and keep the rest running.`;
      } else if (level === 'channel' && input.mismatchedChannels.has(node.path[0]!)) {
        state = 'INVESTIGATE';
        why = 'It looks unprofitable, but the platform and the store disagree on the numbers. Tracking may be hiding revenue.';
        nextAction = 'Check tracking and attribution before stopping spend.';
      } else {
        state = 'STOP';
        hardStop = c.hardStops.minimumRoas !== null || c.hardStops.maximumCpa !== null;
        why = `There is ${aChance(probability)} chance that its true performance meets your ${targetText}.`;
        nextAction = `Stop spend on this ${labelOf(level)}. Leave the others running.`;
      }
    } else if (!mature) {
      const noSignal = cumulative.conversions === 0 && expectedAtTarget >= 3;
      if (noSignal) {
        state = 'INVESTIGATE';
        why = `At target performance, about ${Math.round(expectedAtTarget)} ${unit} should have appeared by now, and there are none. No data is not a sign of potential.`;
        nextAction = 'Check tracking and the landing page before spending more.';
      } else if (learningCap !== null && period.spend >= learningCap) {
        state = probability < 0.5 ? 'STOP' : 'INVESTIGATE';
        hardStop = state === 'STOP';
        why = `It has used its learning cap of ${fmt(learningCap)} without proving performance (${aChance(probability)} chance of meeting your ${targetText}).`;
        nextAction = state === 'STOP' ? `Stop the test on this ${labelOf(level)}.` : 'Early signs are good. Decide whether to approve a higher learning cap; no further spend is released until then.';
        rule = `Learning cap per ${labelOf(level)}: ${fmt(learningCap)}`;
      } else {
        state = 'EXPLORE';
        why = `Evidence is still thin, with ${aChance(probability)} chance of meeting your ${targetText}. A small, capped test can settle it.`;
        nextAction = 'Continue only within the next learning tranche.';
      }
    } else if (deteriorated) {
      state = 'INVESTIGATE';
      why = `Recent performance is ${pct(-change!)} below its own baseline in both of the last two weeks${probability >= PROVEN_ABOVE ? ', even though the longer-term result still looks healthy' : ''}.`;
      nextAction = 'Hold spend at the current level and find what changed: creative, audience, offer or tracking.';
    } else if (level === 'channel' && input.mismatchedChannels.has(node.path[0]!)) {
      state = 'INVESTIGATE';
      why = 'The platform and the store disagree materially on this channel, so its results cannot be trusted enough to scale.';
      nextAction = 'Agree which numbers to use, then reassess. Keep spend steady meanwhile.';
    } else if (probability >= (target || maxCpa !== null ? PROVEN_ABOVE : 0.25)) {
      state = 'EXPLOIT';
      why = `There is ${aChance(probability)} chance that its true performance meets your ${targetText}, and no limit has been reached.`;
      nextAction = 'Protect this spend.';
    } else {
      state = 'INVESTIGATE';
      why = `Performance is borderline: ${aChance(probability)} chance of meeting your ${targetText}.`;
      nextAction = 'Do not scale. Look one level down for what is dragging results.';
    }

    const cap = exposure ?? (state === 'EXPLORE' ? learningCap : null);
    const capUsed = cap ? period.spend / cap : null;
    // Once results have clearly dropped, the 90-day average would describe a past that is over.
    const outlookRoas = deteriorated && recentRoas !== null ? recentRoas : belief.mean;
    const shortfall = Math.max(0, reference - outlookRoas) * expectedSpend;
    results.set(keyOf(node.path), {
      id: keyOf(node.path),
      level,
      path: node.path,
      name: node.path[node.path.length - 1]!,
      state,
      hardStop,
      opportunity: { level: probability >= 0.6 ? 'high' : probability >= 0.3 ? 'medium' : 'low', probabilityMeetsTarget: probability },
      risk: {
        level: probability < 0.3 || (capUsed ?? 0) >= 0.9 ? 'high' : probability < 0.6 || deteriorated || (capUsed ?? 0) >= 0.7 ? 'medium' : 'low',
        expectedSpendRemaining: expectedSpend,
        capUsed,
      },
      period: { spend: period.spend, revenue: period.revenue, roas: ratio(period.revenue, period.spend) },
      cumulative: { ...cumulative, roas: ratio(cumulative.revenue, cumulative.spend) },
      recent: { spend: recent.spend, revenue: recent.revenue, roas: recentRoas, days: recent.days },
      baseline: { spend: baseline.spend, revenue: baseline.revenue, roas: baselineRoas, days: baseline.days },
      deterioration: { change, probability: pDrop, flagged: deteriorated },
      evidence: mature ? 'mature' : 'immature',
      target,
      cap: cap ? { amount: cap, remaining: Math.max(0, cap - period.spend) } : null,
      tranche,
      explanation: {
        whatHappened,
        why,
        ifNothingChanges:
          input.horizon > 0
            ? `About ${fmt(expectedSpend)} more will be spent by the end of the period, returning about ${fmt(expectedSpend * outlookRoas)} at its ${deteriorated ? 'recent' : 'estimated'} ROAS of ${outlookRoas.toFixed(2)}${shortfall > 1 ? `, roughly ${fmt(shortfall)} short of target` : ''}.`
            : 'The period is over.',
        nextAction,
        rule,
        limitations,
      },
      hasChildren: node.children.size > 0,
    });
  }

  allocateExploration([...results.values()], input, unit, priceOf(accountValue, accountRoas));
  const order = { STOP: 0, INVESTIGATE: 1, EXPLORE: 2, EXPLOIT: 3 } as const;
  return [...results.values()].sort((a, b) => a.path.length - b.path.length || order[a.state] - order[b.state] || b.period.spend - a.period.spend);
}

export const labelOf = (level: Level): string => (level === 'adset' ? 'ad set' : level);
/** Spend that buys one unit of evidence at average performance. */
const priceOf = (value: number, roas: number): number => value / roas;

/** Chance that a node meets the reference once its failing children are removed. */
function isolate(node: Node, failing: EntityDecision[], nodes: Map<string, Node>, input: DecideInput, priorRoas: number, priorValue: number, reference: number): number | null {
  if (!failing.length || failing.length === node.children.size) return null;
  const rest = totals(node, input.evidenceStart, input.matureEnd, input.hasConversions);
  let orders = 0;
  for (const key of node.children) {
    if (failing.some(f => f.id === key)) {
      const t = totals(nodes.get(key)!, input.evidenceStart, input.matureEnd, input.hasConversions);
      rest.revenue -= t.revenue;
      rest.spend -= t.spend;
      if (input.hasConversions) rest.conversions -= t.conversions;
    } else {
      orders += totals(nodes.get(key)!, input.evidenceStart, input.matureEnd, input.hasConversions).conversions;
    }
  }
  if (!input.hasConversions) rest.conversions = Math.min(rest.conversions, orders);
  if (rest.spend <= 0) return null;
  return chanceAbove(roasPosterior(rest, priorRoas, priorValue), reference);
}

const isAncestor = (a: EntityDecision, b: EntityDecision): boolean => a.path.length < b.path.length && a.path.every((p, i) => p === b.path[i]);

/** Tests that draw on the pool: exploring, below channel level, not inside another test. */
export function explorationRoots(all: readonly EntityDecision[]): EntityDecision[] {
  const exploring = all.filter(d => d.state === 'EXPLORE' && (d.level !== 'channel' || !d.hasChildren));
  return exploring.filter(d => !exploring.some(o => isAncestor(o, d)));
}

/** Enforces the business pool and the local caps together; the most promising tests go first. */
function allocateExploration(all: EntityDecision[], input: DecideInput, unit: string, evidencePrice: number): void {
  const c = input.config;
  const fmt = (n: number) => money(n, c.currency);
  const roots = explorationRoots(all);
  let pool = Math.max(0, input.explorationPool - sum(roots.map(r => r.period.spend)));

  const release = (d: EntityDecision, available: number): number => {
    const needed = Math.max(1, c.evidence.minimumConversions - d.cumulative.conversions) * evidencePrice;
    const step = c.exploration.incrementalRelease ? (c.exploration.trancheAmount ?? (d.cap ? d.cap.amount / 5 : needed)) : (d.cap?.remaining ?? needed);
    return Math.min(step, d.cap?.remaining ?? Infinity, available);
  };
  const attach = (d: EntityDecision, amount: number, poolAfter: number) => {
    const evidence = Math.max(1, Math.round(amount / evidencePrice));
    const goal = d.target ? `a ROAS of ${d.target.value.toFixed(2)}` : 'the account average';
    d.tranche = {
      amount,
      spentThisPeriod: d.period.spend,
      capRemaining: d.cap?.remaining ?? null,
      poolRemainingAfter: poolAfter,
      hypothesis: `“${d.name}” can reach ${goal}: current evidence gives it ${aChance(d.opportunity.probabilityMeetsTarget ?? 0)} chance.`,
      expectedEvidence: `About ${evidence} more ${unit}, bringing the total to ${d.cumulative.conversions + evidence} of the ${c.evidence.minimumConversions} needed.`,
      success: `Its chance of reaching ${goal} rises above ${pct(PROVEN_ABOVE)}: move it to normal budget.`,
      stop: `The chance falls below ${pct(STOP_BELOW)}, or the learning cap is used: stop.`,
      review: `Review when ${fmt(amount)} is spent, or after 7 days plus ${c.evidence.conversionLagDays} days for late conversions, whichever comes first.`,
    };
    d.explanation.nextAction = `Release ${fmt(amount)} more, then reassess before spending further.`;
  };

  for (const d of [...roots].sort((a, b) => (b.opportunity.probabilityMeetsTarget ?? 0) - (a.opportunity.probabilityMeetsTarget ?? 0))) {
    const amount = release(d, pool);
    if (amount < 1) {
      d.state = 'INVESTIGATE';
      d.explanation.why = `Evidence is still thin, and the exploration pool of ${fmt(input.explorationPool)} is fully used this period.`;
      d.explanation.nextAction = 'Release no more test spend. Finish or stop another test first, or approve a larger pool.';
      d.explanation.rule = `Exploration pool: ${fmt(input.explorationPool)}`;
      continue;
    }
    pool -= amount;
    attach(d, amount, pool);
  }
  // Tests nested inside another test share its tranche; they never add to the pool's bill.
  for (const d of all) {
    if (d.state !== 'EXPLORE' || d.tranche) continue;
    const parent = roots.find(r => isAncestor(r, d));
    if (parent && !parent.tranche) {
      d.state = 'INVESTIGATE';
      d.explanation.nextAction = 'Release no more test spend here: the exploration pool is used.';
    } else if (parent?.tranche) {
      const amount = release(d, parent.tranche.amount);
      if (amount >= 1) attach(d, amount, parent.tranche.poolRemainingAfter);
      d.explanation.nextAction = `Spend at most ${fmt(amount)} here, inside the tranche released for “${parent.name}”.`;
    } else {
      d.explanation.nextAction = 'Tests are funded campaign by campaign: open this channel to see each one.';
    }
  }
}
