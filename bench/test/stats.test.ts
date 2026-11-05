import { describe, expect, it } from 'vitest';
import { bootstrapCI, ecdf, meanCI, mulberry32, quantile, summarizeLatency, wilson } from '../src/stats.js';
import { niceTicks } from '../src/charts.js';
import { tokensIn } from '../src/workload.js';

describe('stats', () => {
  it('quantile matches NumPy linear interpolation', () => {
    const xs = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    expect(quantile(xs, 0.5)).toBe(5.5);
    expect(quantile(xs, 0.95)).toBeCloseTo(9.55, 10);
    expect(quantile(xs, 0)).toBe(1);
    expect(quantile(xs, 1)).toBe(10);
    expect(quantile([7], 0.3)).toBe(7);
  });

  it('PRNG is deterministic per seed', () => {
    const a = mulberry32(42);
    const b = mulberry32(42);
    const c = mulberry32(43);
    const sa = [a(), a(), a()];
    expect([b(), b(), b()]).toEqual(sa);
    expect(c()).not.toBe(sa[0]);
    for (let i = 0; i < 1000; i++) {
      const v = a();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it('Wilson interval behaves at the edges and matches a reference value', () => {
    const all = wilson(10, 10);
    expect(all.p).toBe(1);
    expect(all.hi).toBe(1);
    expect(all.lo).toBeCloseTo(0.7225, 3); // standard textbook value for 10/10
    const none = wilson(0, 20);
    expect(none.lo).toBe(0);
    expect(none.hi).toBeCloseTo(0.1611, 3);
    const half = wilson(50, 100);
    expect(half.lo).toBeCloseTo(0.4038, 3);
    expect(half.hi).toBeCloseTo(0.5962, 3);
  });

  it('bootstrap CI of the median brackets the true median of a known distribution', () => {
    const rand = mulberry32(7);
    const xs = Array.from({ length: 2000 }, () => rand() * 10); // uniform(0,10): median 5
    const ci = bootstrapCI(xs, (s) => quantile(s, 0.5), { iters: 500 });
    expect(ci.lo).toBeLessThan(5);
    expect(ci.hi).toBeGreaterThan(5);
    expect(ci.hi - ci.lo).toBeLessThan(1);
    // Same seed -> same interval
    expect(bootstrapCI(xs, (s) => quantile(s, 0.5), { iters: 500 })).toEqual(ci);
  });

  it('meanCI uses t critical values for small n', () => {
    const r = meanCI([10, 12, 14]);
    expect(r.mean).toBe(12);
    // s = 2, t(2) = 4.303, half = 4.303 * 2 / sqrt(3)
    expect(r.hi - r.mean).toBeCloseTo((4.303 * 2) / Math.sqrt(3), 6);
  });

  it('summarizeLatency and ecdf are consistent', () => {
    const xs = Array.from({ length: 100 }, (_, i) => i + 1);
    const s = summarizeLatency(xs);
    expect(s.n).toBe(100);
    expect(s.p50).toBe(50.5);
    expect(s.p50CI.lo).toBeLessThanOrEqual(s.p50);
    expect(s.p50CI.hi).toBeGreaterThanOrEqual(s.p50);
    const pts = ecdf(xs, 10);
    expect(pts.at(-1)).toEqual({ x: 100, y: 1 });
    expect(pts.every((p, i) => i === 0 || p.y >= pts[i - 1]!.y)).toBe(true);
  });
});

describe('charts & workload helpers', () => {
  it('niceTicks produces round steps covering the range', () => {
    expect(niceTicks(0, 1)).toEqual([0, 0.2, 0.4, 0.6, 0.8, 1]);
    const t = niceTicks(0, 37);
    expect(t[0]).toBe(0);
    expect(t.at(-1)!).toBeGreaterThanOrEqual(37);
  });

  it('tokensIn finds whole tokens only', () => {
    expect(tokensIn('a<c1.2>b<c10.0><c3.x>')).toEqual(['<c1.2>', '<c10.0>']);
  });
});
