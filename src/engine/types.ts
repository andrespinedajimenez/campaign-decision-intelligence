export const ENGINE_VERSION = '1.0.0';
export const CONFIG_SCHEMA_VERSION = 1;

export type Strategy =
  | 'maximize_revenue_efficiency'
  | 'maximize_revenue_fixed_budget'
  | 'reach_revenue_target';

export type Level = 'channel' | 'campaign' | 'adset' | 'ad';
export const LEVELS: readonly Level[] = ['channel', 'campaign', 'adset', 'ad'];

/** Which Data Mart columns play which role. Everything here is chosen by the customer. */
export interface Mapping {
  dataMartId: string;
  dataMartTitle: string;
  dateField: string;
  revenueField: string;
  spendField: string;
  conversionsField: string | null;
  /** One or two columns that together name a channel, e.g. source + medium. */
  channelFields: string[];
  campaignField: string | null;
  adSetField: string | null;
  adField: string | null;
}

/** A second Data Mart holding one platform's own numbers, compared and never added. */
export interface Reconciliation {
  dataMartId: string;
  dataMartTitle: string;
  dateField: string;
  revenueField: string | null;
  spendField: string | null;
  /** Channel key in the primary mapping that this platform reports on. */
  channel: string;
}

export interface CustomerConfig {
  schemaVersion: number;
  businessType: 'ecommerce';
  currency: string;
  timeZone: string;
  strategy: Strategy;
  mapping: Mapping;
  reconciliation: Reconciliation | null;
  goal: {
    /** `paid`: revenue attributed to channels with ad spend. `all`: every row in the mart. */
    revenueScope: 'paid' | 'all';
    minimumRoas: number | null;
    maximumCpa: number | null;
    revenueTarget: number | null;
    approvedBudget: number | null;
    maximumSpend: number | null;
    /** Highest allowed spend ÷ revenue over the period, e.g. 1 = never spend more than earned. */
    maximumSpendToRevenue: number | null;
  };
  period: { type: 'month' | 'quarter' | 'custom'; start: string | null; end: string | null };
  exploration: {
    percent: number | null;
    amount: number | null;
    incrementalRelease: boolean;
    trancheAmount: number | null;
    campaignCap: number | null;
    adSetCap: number | null;
    adCap: number | null;
  };
  hardStops: {
    dailySpend: number | null;
    periodSpend: number | null;
    campaignExposure: number | null;
    adSetExposure: number | null;
    adExposure: number | null;
    minimumRoas: number | null;
    maximumCpa: number | null;
  };
  evidence: {
    /** Most recent days left out of efficiency judgments: conversions may still arrive. */
    conversionLagDays: number;
    /** Conversions needed before performance counts as proven. */
    minimumConversions: number;
    /** Drop versus own baseline that raises an early warning, 0.3 = 30%. */
    maximumDeterioration: number;
    /** Platform-vs-store difference that counts as a measurement problem. */
    maximumDiscrepancy: number;
  };
  decisionMode: 'recommend_only';
}

/** One day of one entity. `path` is [channel, campaign, ad set, ad], as deep as mapped. */
export interface Row {
  day: string;
  path: string[];
  revenue: number;
  spend: number;
  conversions: number | null;
}

export type DecisionState = 'EXPLORE' | 'EXPLOIT' | 'INVESTIGATE' | 'STOP';
export type Confidence = 'high' | 'moderate' | 'low' | 'insufficient';

export interface Range {
  low: number;
  mid: number;
  high: number;
}

export interface Tranche {
  amount: number;
  spentThisPeriod: number;
  capRemaining: number | null;
  poolRemainingAfter: number;
  hypothesis: string;
  expectedEvidence: string;
  success: string;
  stop: string;
  review: string;
}

export interface Explanation {
  whatHappened: string;
  why: string;
  ifNothingChanges: string;
  nextAction: string;
  rule: string;
  limitations: string[];
}

export interface EntityDecision {
  id: string;
  level: Level;
  path: string[];
  name: string;
  state: DecisionState;
  /** True when a customer limit, not a judgment about performance, forced the state. */
  hardStop: boolean;
  opportunity: { level: 'low' | 'medium' | 'high'; probabilityMeetsTarget: number | null };
  risk: { level: 'low' | 'medium' | 'high'; expectedSpendRemaining: number; capUsed: number | null };
  period: { spend: number; revenue: number; roas: number | null };
  cumulative: { spend: number; revenue: number; roas: number | null; conversions: number; days: number };
  recent: { spend: number; revenue: number; roas: number | null; days: number };
  baseline: { spend: number; revenue: number; roas: number | null; days: number };
  deterioration: { change: number | null; probability: number; flagged: boolean };
  evidence: 'mature' | 'immature';
  target: { label: string; value: number } | null;
  cap: { amount: number; remaining: number } | null;
  tranche: Tranche | null;
  explanation: Explanation;
  hasChildren: boolean;
}

export interface LimitStatus {
  id: string;
  label: string;
  limit: number;
  current: number;
  unit: 'money' | 'ratio';
  direction: 'max' | 'min';
  breached: boolean;
  /** Chance of ending the period outside the limit; null when it cannot be supported. */
  breachProbability: number | null;
}

export interface Calibration {
  checks: number;
  /** Share of past outcomes that landed inside the 80% range. */
  coverage: number | null;
  independentWindows: number;
  passed: boolean;
}

export interface Outlook {
  probability: number | null;
  confidence: Confidence;
  reasons: string[];
  goalLabel: string;
  outcomeLabel: string;
  outcomeUnit: 'money' | 'ratio';
  target: number | null;
  current: number | null;
  expected: Range | null;
  gap: number | null;
  revenue: { toDate: number; final: Range | null };
  spend: { toDate: number; final: Range | null };
  calibration: Calibration;
}

export interface Scenario {
  probability: number | null;
  expected: Range | null;
  spendChange: number;
  revenueChange: number;
  actions: string[];
  assumptions: string[];
}

export interface DataHealth {
  asOf: string;
  lastDataDay: string | null;
  lagDays: number | null;
  stale: boolean;
  historyDays: number;
  issues: string[];
  reconciliation:
    | null
    | { channel: string; days: number; storeRevenue: number; platformRevenue: number | null; storeSpend: number; platformSpend: number | null; revenueGap: number | null; spendGap: number | null; material: boolean };
}

export interface Analysis {
  engineVersion: string;
  generatedAt: string;
  strategy: Strategy;
  currency: string;
  period: { start: string; end: string; daysElapsed: number; daysRemaining: number };
  source: { dataMartId: string; dataMartTitle: string; revenueBasis: string; evidenceUnit: string };
  health: DataHealth;
  outlook: Outlook;
  scenario: Scenario | null;
  businessStop: string | null;
  limits: LimitStatus[];
  exploration: { pool: number; used: number; proposed: number; remaining: number };
  budget: { limit: number | null; spent: number; remaining: number | null };
  channels: EntityDecision[];
  /** Every level below channel, for drill-down. */
  entities: EntityDecision[];
  /** Set on saved copies when small ad sets and ads were left out to fit. */
  omittedEntities?: number;
  history: { day: string; revenue: number; spend: number }[];
  recommendation: { headline: string; steps: string[] };
}
