/**
 * Small, dependency-free statistics toolkit for the benchmarks.
 *
 * Every confidence interval here is a 95% interval. Bootstrap resampling uses a seeded RNG,
 * so re-running the analysis on the same samples gives the same interval.
 */

/** Deterministic PRNG (mulberry32). Same seed -> same sequence, on every machine. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Quantile with linear interpolation between order statistics (R type 7 / NumPy default). */
export function quantile(sortedAsc: readonly number[], p: number): number {
  const n = sortedAsc.length;
  if (n === 0) return NaN;
  if (n === 1) return sortedAsc[0]!;
  const h = (n - 1) * p;
  const lo = Math.floor(h);
  const hi = Math.ceil(h);
  return sortedAsc[lo]! + (h - lo) * (sortedAsc[hi]! - sortedAsc[lo]!);
}

export function mean(xs: readonly number[]): number {
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

export function stdev(xs: readonly number[]): number {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1));
}

export interface Interval {
  lo: number;
  hi: number;
}

/**
 * Percentile bootstrap CI for any statistic.
 * Resample the data with replacement `iters` times, compute the statistic each time,
 * and take the 2.5th and 97.5th percentiles of those results.
 */
export function bootstrapCI(
  xs: readonly number[],
  stat: (sorted: number[]) => number,
  { iters = 2000, seed = 12345 }: { iters?: number; seed?: number } = {},
): Interval {
  if (xs.length === 0) return { lo: NaN, hi: NaN };
  const rand = mulberry32(seed);
  const n = xs.length;
  const stats = new Float64Array(iters);
  const buf = new Array<number>(n);
  for (let i = 0; i < iters; i++) {
    for (let j = 0; j < n; j++) buf[j] = xs[Math.floor(rand() * n)]!;
    buf.sort((a, b) => a - b);
    stats[i] = stat(buf);
  }
  const sorted = Array.from(stats).sort((a, b) => a - b);
  return { lo: quantile(sorted, 0.025), hi: quantile(sorted, 0.975) };
}

/**
 * Wilson score interval for a proportion (successes / n).
 * Unlike the textbook "p ± 1.96·sqrt(p(1-p)/n)", it behaves sensibly at 0% and 100%:
 * 10/10 successes gives [72%, 100%], an honest statement of what 10 trials can show.
 */
export function wilson(successes: number, n: number, z = 1.96): Interval & { p: number } {
  if (n === 0) return { p: NaN, lo: NaN, hi: NaN };
  const p = successes / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return { p, lo: Math.max(0, center - half), hi: Math.min(1, center + half) };
}

// Two-sided 95% Student-t critical values for df = 1..30; beyond that 1.96 is close enough.
const T95 = [
  12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145, 2.131, 2.12, 2.11,
  2.101, 2.093, 2.086, 2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048, 2.045, 2.042,
];

/** Mean ± t·s/√n. Fine for means of roughly symmetric data (e.g. startup times). */
export function meanCI(xs: readonly number[]): Interval & { mean: number } {
  const m = mean(xs);
  if (xs.length < 2) return { mean: m, lo: NaN, hi: NaN };
  const t = T95[xs.length - 2] ?? 1.96;
  const half = (t * stdev(xs)) / Math.sqrt(xs.length);
  return { mean: m, lo: m - half, hi: m + half };
}

export interface LatencySummary {
  n: number;
  mean: number;
  min: number;
  max: number;
  p50: number;
  p95: number;
  p99: number;
  p50CI: Interval;
  p95CI: Interval;
}

/** The standard latency summary used across all reports (milliseconds in, milliseconds out). */
export function summarizeLatency(samples: readonly number[], seed = 12345): LatencySummary {
  const s = [...samples].sort((a, b) => a - b);
  return {
    n: s.length,
    mean: mean(s),
    min: s[0] ?? NaN,
    max: s[s.length - 1] ?? NaN,
    p50: quantile(s, 0.5),
    p95: quantile(s, 0.95),
    p99: quantile(s, 0.99),
    p50CI: bootstrapCI(s, (x) => quantile(x, 0.5), { seed }),
    p95CI: bootstrapCI(s, (x) => quantile(x, 0.95), { seed: seed + 1 }),
  };
}

/** Empirical CDF points for plotting, thinned to at most `maxPoints`. */
export function ecdf(samples: readonly number[], maxPoints = 200): { x: number; y: number }[] {
  const s = [...samples].sort((a, b) => a - b);
  const n = s.length;
  if (n === 0) return [];
  const step = Math.max(1, Math.floor(n / maxPoints));
  const pts: { x: number; y: number }[] = [];
  for (let i = 0; i < n; i += step) pts.push({ x: s[i]!, y: (i + 1) / n });
  if (pts[pts.length - 1]!.y !== 1) pts.push({ x: s[n - 1]!, y: 1 });
  return pts;
}

export const fmt = (x: number, digits = 2): string => (Number.isFinite(x) ? x.toFixed(digits) : '—');
export const fmtCI = (ci: Interval, digits = 2): string => `[${fmt(ci.lo, digits)}, ${fmt(ci.hi, digits)}]`;
export const pct = (x: number, digits = 1): string => (Number.isFinite(x) ? `${(x * 100).toFixed(digits)}%` : '—');
