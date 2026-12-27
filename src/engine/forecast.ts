import { weekday } from './dates';
import { cholesky, chiSquare, mean, mulberry32, normal, normalCdf, quantile, sum } from './stats';
import type { Calibration, Range } from './types';

/**
 * Forecast method
 * ---------------
 * 1. Point forecast: recency-weighted daily level × day-of-week pattern.
 * 2. Uncertainty: the same point forecast is replayed from every past day over the same number
 *    of remaining days. The spread of (actual ÷ forecast) IS the uncertainty, so level drift,
 *    promotions and noise are priced in from the customer's own history, not assumed.
 * 3. Check: walk forward again, building each past range only from errors known at that time,
 *    and count how often the outcome landed inside. A probability is shown only if this passes.
 */

const LEVEL_WINDOW = 56;
const HALF_LIFE = 21;
const DOW_WINDOW = 112;
const WARMUP = 70;
export const MIN_WINDOWS = 5;
const MIN_COVERAGE = 0.6;

/** Forecast of the sum over `horizon` days after position `end` (inclusive), ignoring the last `lag` days. */
export function pointForecast(y: readonly number[], firstIndex: number, end: number, horizon: number, lag: number): number {
  const last = end - lag;
  const from = Math.max(0, last - DOW_WINDOW + 1);
  const total = new Array<number>(7).fill(0);
  const count = new Array<number>(7).fill(0);
  let all = 0;
  for (let i = from; i <= last; i++) {
    const d = weekday(firstIndex + i);
    total[d]! += y[i]!;
    count[d]! += 1;
    all += y[i]!;
  }
  const overall = all / Math.max(1, last - from + 1);
  if (overall <= 0) return 0;
  // Shrink each weekday toward "no pattern": few weeks of data should not invent one.
  const dow = total.map((t, d) => 1 + ((count[d]! ? t / count[d]! : overall) / overall - 1) * (count[d]! / (count[d]! + 6)));
  let num = 0;
  let den = 0;
  for (let i = Math.max(0, last - LEVEL_WINDOW + 1); i <= last; i++) {
    const w = 0.5 ** ((last - i) / HALF_LIFE);
    num += w * y[i]!;
    den += w * dow[weekday(firstIndex + i)]!;
  }
  const level = den > 0 ? num / den : 0;
  let out = 0;
  for (let h = 1; h <= horizon; h++) out += level * dow[weekday(firstIndex + end + h)]!;
  return out;
}

/** log(actual ÷ forecast) from every past origin; index = origin position, NaN where not available. */
function pastErrors(y: readonly number[], firstIndex: number, horizon: number, lag: number): number[] {
  const floor = Math.max(1e-9, mean(y) * 0.25);
  const cumulative = [0];
  for (const v of y) cumulative.push(cumulative[cumulative.length - 1]! + v);
  const out: number[] = [];
  for (let end = WARMUP + lag; end + horizon < y.length; end++) {
    const actual = cumulative[end + horizon + 1]! - cumulative[end + 1]!;
    out.push(Math.log((actual + floor) / (pointForecast(y, firstIndex, end, horizon, lag) + floor)));
  }
  return out;
}

interface Spread {
  bias: number[];
  chol: number[][];
  df: number;
  windows: number;
}

function spread(errors: number[][], horizon: number): Spread | null {
  const n = errors[0]?.length ?? 0;
  // Overlapping windows are not independent evidence.
  const windows = n > 0 ? (n - 1) / horizon + 1 : 0;
  if (windows < 3 || n < 8) return null;
  const means = errors.map(mean);
  const scale = (windows / (windows - 1)) * (1 + 1 / windows);
  const cov = errors.map((a, i) =>
    errors.map((b, j) => (sum(a.map((v, k) => (v - means[i]!) * (b[k]! - means[j]!))) / n) * scale + (i === j ? 1e-6 : 0))
  );
  return {
    bias: means.map(m => m * (windows / (windows + 6))),
    chol: cholesky(cov),
    df: Math.min(30, Math.max(4, Math.round(windows - 1))),
    windows,
  };
}

function drawMultipliers(s: Spread, draws: number, seed: number, widen = 1): number[][] {
  const rand = mulberry32(seed);
  const k = s.bias.length;
  const out: number[][] = Array.from({ length: k }, () => new Array<number>(draws));
  for (let d = 0; d < draws; d++) {
    const heavy = widen * Math.sqrt(s.df / Math.max(1e-6, chiSquare(rand, s.df)));
    const z = Array.from({ length: k }, () => normal(rand) * heavy);
    for (let i = 0; i < k; i++) {
      let v = s.bias[i]!;
      for (let j = 0; j <= i; j++) v += s.chol[i]![j]! * z[j]!;
      out[i]![d] = Math.exp(Math.min(3, Math.max(-3, v)));
    }
  }
  return out;
}

export interface JointForecast {
  /** Point forecast of the remaining sum, one per series. */
  remaining: number[];
  /** Simulated remaining sums, [series][draw]. Null when history cannot support a spread. */
  draws: number[][] | null;
  calibration: Calibration;
}

export function calibrate(series: readonly number[][], firstIndex: number, horizon: number, lag: number): Calibration {
  const errors = series.map(y => pastErrors(y, firstIndex, horizon, lag));
  const n = errors[0]?.length ?? 0;
  const windows = n > 0 ? (n - 1) / horizon + 1 : 0;
  let checks = 0;
  const hits = series.map(() => 0);
  const step = Math.max(1, Math.floor(horizon / 3));
  for (let t = 0; t < n; t += step) {
    // Outcomes known at origin t are those whose window had already ended.
    const known = errors.map(e => e.slice(0, Math.max(0, t - horizon + 1)));
    const s = spread(known, horizon);
    if (!s) continue;
    const multipliers = drawMultipliers(s, 400, 1000 + t);
    checks++;
    series.forEach((_, i) => {
      const sorted = [...multipliers[i]!].sort((a, b) => a - b);
      const actual = Math.exp(errors[i]![t]!);
      if (actual >= quantile(sorted, 0.1) && actual <= quantile(sorted, 0.9)) hits[i]!++;
    });
  }
  const coverage = checks ? Math.min(...hits) / checks : null;
  return {
    checks,
    coverage,
    independentWindows: Math.round(windows * 10) / 10,
    passed: windows >= MIN_WINDOWS && checks >= 4 && coverage !== null && coverage >= MIN_COVERAGE,
  };
}

export function forecastRemaining(
  series: readonly number[][],
  firstIndex: number,
  horizon: number,
  lag: number,
  seed: number,
  draws = 4000
): JointForecast {
  if (horizon <= 0) {
    return {
      remaining: series.map(() => 0),
      draws: series.map(() => new Array<number>(draws).fill(0)),
      calibration: { checks: 0, coverage: null, independentWindows: 0, passed: true },
    };
  }
  const end = (series[0]?.length ?? 0) - 1;
  const remaining = series.map(y => (end - lag < 7 ? 0 : pointForecast(y, firstIndex, end, horizon, lag)));
  const s = spread(series.map(y => pastErrors(y, firstIndex, horizon, lag)), horizon);
  const calibration = calibrate(series, firstIndex, horizon, lag);
  return {
    remaining,
    draws: s ? drawMultipliers(s, draws, seed, widening(calibration.coverage)).map((m, i) => m.map(v => v * remaining[i]!)) : null,
    calibration,
  };
}

/** Stretch the range when past checks show it was too narrow: 1 at 80% coverage, more below. */
export function widening(coverage: number | null): number {
  if (coverage === null || coverage >= 0.8) return 1;
  let lo = 0;
  let hi = 4;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (2 * normalCdf(mid) - 1 < coverage) lo = mid;
    else hi = mid;
  }
  return Math.min(1.6, 1.2816 / Math.max(0.5, lo));
}

export function rangeOf(values: readonly number[]): Range {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  return { low: quantile(sorted, 0.1), mid: quantile(sorted, 0.5), high: quantile(sorted, 0.9) };
}
