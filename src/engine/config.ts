import { daysBetween, isDay, resolvePeriod } from './dates';
import { CONFIG_SCHEMA_VERSION, type CustomerConfig, type Mapping } from './types';

export interface ConfigIssue {
  field: string;
  message: string;
  severity: 'error' | 'warning';
}

export function emptyConfig(mapping: Mapping, timeZone: string): CustomerConfig {
  return {
    schemaVersion: CONFIG_SCHEMA_VERSION,
    businessType: 'ecommerce',
    currency: 'USD',
    timeZone,
    strategy: 'maximize_revenue_efficiency',
    mapping,
    reconciliation: null,
    goal: { revenueScope: 'paid', minimumRoas: null, maximumCpa: null, revenueTarget: null, approvedBudget: null, maximumSpend: null, maximumSpendToRevenue: null },
    period: { type: 'month', start: null, end: null },
    exploration: { percent: 15, amount: null, incrementalRelease: true, trancheAmount: null, campaignCap: null, adSetCap: null, adCap: null },
    hardStops: { dailySpend: null, periodSpend: null, campaignExposure: null, adSetExposure: null, adExposure: null, minimumRoas: null, maximumCpa: null },
    evidence: { conversionLagDays: 3, minimumConversions: 15, maximumDeterioration: 0.3, maximumDiscrepancy: 0.3 },
    decisionMode: 'recommend_only',
  };
}

const round = (n: number): number => {
  if (n <= 0) return 0;
  const unit = 10 ** Math.max(0, Math.floor(Math.log10(n)) - 1);
  return Math.round(n / unit) * unit;
};

/** Starting values taken from the customer's own last 90 days; every one stays editable. */
export function suggestLimits(config: CustomerConfig, last90: { revenue: number; spend: number; days: number }): CustomerConfig {
  if (last90.days < 14 || last90.spend <= 0) return config;
  const monthlySpend = round((last90.spend / last90.days) * 30.4);
  const roas = Math.round((last90.revenue / last90.spend) * 10) / 10;
  const next = structuredClone(config);
  const g = next.goal;
  if (config.strategy === 'maximize_revenue_efficiency' && g.minimumRoas === null && g.maximumCpa === null) g.minimumRoas = roas;
  if (config.strategy === 'maximize_revenue_fixed_budget') {
    g.approvedBudget ??= monthlySpend;
    g.maximumSpendToRevenue ??= 1;
  }
  if (config.strategy === 'reach_revenue_target') {
    g.revenueTarget ??= round((last90.revenue / last90.days) * 30.4);
    g.maximumSpend ??= round(monthlySpend * 1.15);
  }
  const pool = (monthlySpend * (next.exploration.percent ?? 15)) / 100;
  next.exploration.campaignCap ??= round(pool / 2);
  next.exploration.adSetCap ??= round(pool / 4);
  next.exploration.adCap ??= round(pool / 8);
  next.exploration.trancheAmount ??= round(pool / 5);
  next.hardStops.dailySpend ??= round((last90.spend / last90.days) * 2.5);
  next.hardStops.periodSpend ??= round(monthlySpend * 1.5);
  return next;
}

export function validateConfig(c: CustomerConfig, today: string): ConfigIssue[] {
  const issues: ConfigIssue[] = [];
  const error = (field: string, message: string) => issues.push({ field, message, severity: 'error' });
  const warn = (field: string, message: string) => issues.push({ field, message, severity: 'warning' });
  const g = c.goal;
  const m = c.mapping;

  if (!m.dataMartId) error('mapping.dataMartId', 'Choose a Data Mart.');
  if (!m.dateField) error('mapping.dateField', 'Choose the date field.');
  if (!m.revenueField) error('mapping.revenueField', 'Choose the revenue field.');
  if (!m.spendField) error('mapping.spendField', 'Choose the ad spend field.');
  if (m.revenueField && m.revenueField === m.spendField) error('mapping.spendField', 'Revenue and spend cannot be the same field.');
  if (!m.channelFields.length) error('mapping.channelFields', 'Choose the field that names the channel.');

  const numbers: [string, number | null][] = [
    ...Object.entries(g).filter(([k]) => k !== 'revenueScope').map(([k, v]) => [`goal.${k}`, v as number | null] as [string, number | null]),
    ...Object.entries(c.hardStops).map(([k, v]) => [`hardStops.${k}`, v] as [string, number | null]),
    ...(['amount', 'trancheAmount', 'campaignCap', 'adSetCap', 'adCap'] as const).map(k => [`exploration.${k}`, c.exploration[k]] as [string, number | null]),
  ];
  for (const [field, value] of numbers) {
    if (value !== null && !(Number.isFinite(value) && value > 0)) error(field, 'Enter a number above zero, or leave it empty.');
  }

  if (c.strategy === 'maximize_revenue_efficiency' && g.minimumRoas === null && g.maximumCpa === null)
    error('goal.minimumRoas', 'This strategy needs a minimum ROAS, a maximum CPA, or both.');
  if (c.strategy === 'maximize_revenue_fixed_budget' && g.approvedBudget === null)
    error('goal.approvedBudget', 'This strategy needs an approved budget.');
  if (c.strategy === 'reach_revenue_target') {
    if (g.revenueTarget === null) error('goal.revenueTarget', 'This strategy needs a revenue target.');
    if (g.maximumSpend === null) error('goal.maximumSpend', 'This strategy needs a spend ceiling, even when ROAS is healthy.');
  }
  if ((g.maximumCpa !== null || c.hardStops.maximumCpa !== null) && !m.conversionsField)
    error(g.maximumCpa !== null ? 'goal.maximumCpa' : 'hardStops.maximumCpa', 'A CPA limit needs a conversions or orders field in the data mapping.');

  const e = c.exploration;
  if (e.percent === null && e.amount === null) error('exploration.percent', 'Set the exploration pool as a percentage or an amount. Enter 0% for none.');
  if (e.percent !== null && !(e.percent >= 0 && e.percent <= 100)) error('exploration.percent', 'Enter a percentage from 0 to 100.');

  const v = c.evidence;
  if (!(Number.isInteger(v.conversionLagDays) && v.conversionLagDays >= 0 && v.conversionLagDays <= 28)) error('evidence.conversionLagDays', 'Enter whole days from 0 to 28.');
  if (!(v.minimumConversions >= 3)) error('evidence.minimumConversions', 'Use at least 3 conversions.');
  if (!(v.maximumDeterioration > 0 && v.maximumDeterioration < 1)) error('evidence.maximumDeterioration', 'Enter a drop between 1% and 99%.');
  if (!(v.maximumDiscrepancy > 0 && v.maximumDiscrepancy <= 5)) error('evidence.maximumDiscrepancy', 'Enter a difference above 0%.');

  try {
    new Intl.DateTimeFormat('en-US', { timeZone: c.timeZone });
  } catch {
    error('timeZone', 'Enter a time zone such as America/New_York.');
  }
  if (c.period.type === 'custom') {
    if (!isDay(c.period.start)) error('period.start', 'Choose a start date.');
    if (!isDay(c.period.end)) error('period.end', 'Choose an end date.');
    if (isDay(c.period.start) && isDay(c.period.end)) {
      const length = daysBetween(c.period.start, c.period.end) + 1;
      if (length < 7) error('period.end', 'The period needs at least 7 days.');
      if (length > 184) error('period.end', 'The period can be at most 184 days.');
      if (c.period.end < today) error('period.end', 'This period is already over.');
    }
  }
  if (issues.some(i => i.severity === 'error')) return issues;

  // Contradictions between settings that are each valid alone.
  const { start, end } = resolvePeriod(c.period, today);
  const days = daysBetween(start, end) + 1;
  const ceiling = g.maximumSpend ?? g.approvedBudget;
  const efficiency = Math.max(g.minimumRoas ?? 0, c.hardStops.minimumRoas ?? 0);
  if (c.strategy === 'reach_revenue_target' && g.revenueTarget && g.maximumSpend && c.goal.revenueScope === 'paid') {
    const implied = g.revenueTarget / g.maximumSpend;
    if (efficiency > 0 && implied < efficiency)
      warn('goal.maximumSpend', `Reaching the target at the spend ceiling would mean a ROAS of ${implied.toFixed(2)}, below your minimum of ${efficiency.toFixed(2)}. Efficiency will stop spend first.`);
  }
  if (ceiling && c.hardStops.periodSpend && c.hardStops.periodSpend < ceiling)
    warn('hardStops.periodSpend', 'The period spend stop is below the approved budget, so the full budget can never be used.');
  if (ceiling && c.hardStops.dailySpend && c.hardStops.dailySpend * days < ceiling)
    warn('hardStops.dailySpend', 'At the daily limit, the approved budget cannot be spent within the period.');
  if (g.maximumSpendToRevenue && efficiency > 0 && 1 / g.maximumSpendToRevenue > efficiency)
    warn('goal.maximumSpendToRevenue', `This spend-to-revenue limit already requires a ROAS of ${(1 / g.maximumSpendToRevenue).toFixed(2)}, stricter than your minimum ROAS.`);
  if (e.amount !== null && ceiling && e.amount > ceiling) warn('exploration.amount', 'The exploration pool is larger than the whole budget.');
  if (e.campaignCap && e.adSetCap && e.adSetCap > e.campaignCap) warn('exploration.adSetCap', 'The ad set cap is above the campaign cap, so the campaign cap always applies first.');
  if (e.adSetCap && e.adCap && e.adCap > e.adSetCap) warn('exploration.adCap', 'The ad cap is above the ad set cap, so the ad set cap always applies first.');
  return issues;
}
