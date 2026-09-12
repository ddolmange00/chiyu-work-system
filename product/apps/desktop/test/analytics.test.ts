import { describe, expect, it } from 'vitest';
import {
  boxSummary, fitBetaPrior, histogram, invLogit, linearBand, linearFit, logisticFit, pareto,
  pipelineVelocity, quantile, samplesForWidth, shrink, tTwoSidedP, undecided, wilson, zTwoSidedP
} from '../src/main/analytics.js';

describe('wilson interval', () => {
  it('matches the textbook value for 5 of 10', () => {
    const rate = wilson(5, 10);
    expect(rate.rate).toBe(0.5);
    expect(rate.low).toBeCloseTo(0.2366, 3);
    expect(rate.high).toBeCloseTo(0.7634, 3);
  });
  it('never leaves 0..1 at the edges and gives no rate without a denominator', () => {
    const none = wilson(0, 5);
    expect(none.low).toBe(0);
    expect(none.high).toBeCloseTo(0.4345, 3);
    const all = wilson(2, 2);
    expect(all.high).toBe(1);
    expect(all.low).toBeCloseTo(0.3424, 3);
    expect(wilson(0, 0)).toEqual({ k: 0, n: 0, rate: null, low: null, high: null });
  });
  it('flags wide intervals as undecided and says how many more are needed', () => {
    expect(undecided(wilson(2, 2))).toBe(true);
    expect(undecided(wilson(50, 100))).toBe(false);
    expect(samplesForWidth(0.5, 0.2)).toBe(97);
  });
});

describe('beta-binomial shrinkage', () => {
  it('falls back when there are fewer than three groups', () => {
    const prior = fitBetaPrior([{ k: 1, n: 1 }], { mean: 0.3, strength: 10 });
    expect(prior.fitted).toBe(false);
    expect(prior.alpha).toBeCloseTo(3);
    expect(shrink(1, 1, prior)).toBeCloseTo(4 / 11);
  });
  it('pulls small groups harder toward the pooled rate than large ones', () => {
    const groups = [{ k: 2, n: 2 }, { k: 30, n: 100 }, { k: 20, n: 100 }, { k: 10, n: 40 }];
    const prior = fitBetaPrior(groups, { mean: 0.3, strength: 10 });
    expect(prior.fitted).toBe(true);
    const small = shrink(2, 2, prior);
    const large = shrink(30, 100, prior);
    expect(small).toBeLessThan(1);
    expect(Math.abs(small - prior.mean)).toBeLessThan(Math.abs(1 - prior.mean));
    expect(Math.abs(large - 0.3)).toBeLessThan(Math.abs(small - 1));
  });
});

describe('distributions', () => {
  it('gives the two-sided t p-value', () => {
    expect(tTwoSidedP(2.228, 10)).toBeCloseTo(0.05, 3);
    expect(tTwoSidedP(0, 10)).toBeCloseTo(1, 6);
  });
  it('gives the two-sided z p-value', () => {
    expect(zTwoSidedP(1.96)).toBeCloseTo(0.05, 3);
  });
});

describe('linear regression', () => {
  it('recovers an exact line and refuses too few points', () => {
    const fit = linearFit([[1, 3], [2, 5], [3, 7], [4, 9]]);
    expect(fit?.slope).toBeCloseTo(2);
    expect(fit?.intercept).toBeCloseTo(1);
    expect(fit?.r2).toBeCloseTo(1);
    expect(linearFit([[1, 1], [2, 2]])).toBeNull();
    expect(linearFit([[1, 1], [1, 2], [1, 3]])).toBeNull();
  });
  it('widens the band away from the centre', () => {
    const fit = linearFit([[1, 2.1], [2, 3.9], [3, 6.2], [4, 7.8], [5, 10.1]])!;
    const [left, centre] = linearBand(fit, [1, 3]);
    expect(left!.high - left!.low).toBeGreaterThan(centre!.high - centre!.low);
    expect(fit.slopeP).toBeLessThan(0.001);
  });
});

describe('logistic regression on grouped binomial rows', () => {
  it('recovers known coefficients', () => {
    const rows = [-2, -1, 0, 1, 2, 3].map((x) => {
      const n = 10_000; return { x, n, k: Math.round(n * invLogit(-1 + 0.5 * x)) };
    });
    const fit = logisticFit(rows)!;
    expect(fit.converged).toBe(true);
    expect(fit.b0).toBeCloseTo(-1, 2);
    expect(fit.b1).toBeCloseTo(0.5, 2);
    expect(fit.p1).toBeLessThan(0.001);
    expect(fit.pseudoR2).toBeGreaterThan(0);
  });
  it('refuses degenerate data', () => {
    expect(logisticFit([{ x: 1, k: 5, n: 5 }, { x: 2, k: 5, n: 5 }, { x: 3, k: 5, n: 5 }])).toBeNull();
    expect(logisticFit([{ x: 1, k: 1, n: 2 }])).toBeNull();
  });
});

describe('summaries', () => {
  it('computes quantiles, box and histogram', () => {
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(quantile([], 0.5)).toBeNull();
    expect(boxSummary([1, 2, 3, 4, 5])).toMatchObject({ min: 1, q1: 2, median: 3, q3: 4, max: 5, mean: 3 });
    expect(histogram([0.5, 2, 30, 100], [1, 24], ['1시간 안', '하루 안', '하루 넘게']).map((bin) => bin.count)).toEqual([1, 1, 2]);
  });
  it('orders a pareto with cumulative share and computes pipeline velocity', () => {
    const rows = pareto([{ label: '가격', count: 1 }, { label: '연락 두절', count: 3 }, { label: '타사', count: 0 }]);
    expect(rows.map((row) => row.label)).toEqual(['연락 두절', '가격']);
    expect(rows[1]!.cumulative).toBe(1);
    expect(pipelineVelocity(10, 0.3, 1_000_000, 30)).toBe(100_000);
    expect(pipelineVelocity(10, null, 1_000_000, 30)).toBeNull();
  });
});
