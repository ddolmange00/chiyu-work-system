import { describe, expect, it } from 'vitest';
import {
  boxSummary, fitBetaPrior, histogram, invLogit, linearBand, linearFit, logisticFit, mulberry32, pacing, pareto,
  pipelineVelocity, quantile, samplesForWidth, shrink, thompsonShare, tTwoSidedP, undecided, wilson, zTwoSidedP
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

describe('예산 페이스', () => {
  it('오늘까지 썼어야 할 돈과 견주고, 이 속도의 착지를 낸다', () => {
    // 30일 달의 10일째 · 예산 40만원이면 이상선은 13만 3천원 언저리다.
    const onTrack = pacing(400_000, 133_000, 10, 30);
    expect(onTrack.idealToDate).toBe(133_333);
    expect(onTrack.projected).toBe(399_000);
    expect(onTrack.status).toBe('on');
    // ±15% 밖이면 under·over 로 말한다.
    expect(pacing(400_000, 100_000, 10, 30).status).toBe('under');
    expect(pacing(400_000, 200_000, 10, 30).status).toBe('over');
  });
  it('경과일이 0이면 착지를 지어내지 않는다', () => {
    const first = pacing(400_000, 0, 0, 31);
    expect(first.projected).toBeNull();
    expect(first.idealToDate).toBe(0);
    expect(first.status).toBe('on');
    // 이상선이 0인데 돈이 나갔으면 그것은 초과다.
    expect(pacing(400_000, 50_000, 0, 31).status).toBe('over');
    // 예산을 아직 안 정했으면(0원) 기준선이 없다 — 쓴 돈이 있으면 초과로 본다.
    expect(pacing(0, 10_000, 15, 30).status).toBe('over');
  });
});

describe('톰슨 표집 배분', () => {
  const arms = [
    { label: '온라인', successes: 8, trials: 20 },
    { label: '플레이스', successes: 1, trials: 10 },
    { label: '써 본 적 없는 매체', successes: 0, trials: 0 }
  ];
  it('같은 씨앗이면 같은 답이 나온다', () => {
    const first = thompsonShare(arms, 500, 0.1, 7);
    const second = thompsonShare(arms, 500, 0.1, 7);
    expect(first).toEqual(second);
    expect(mulberry32(7)()).toBe(mulberry32(7)());
  });
  it('몫의 합은 1이고 바닥 아래로는 내려가지 않는다', () => {
    const rows = thompsonShare(arms, 2000, 0.1, 20260913);
    expect(rows.map((row) => row.label)).toEqual(['온라인', '플레이스', '써 본 적 없는 매체']);
    expect(rows.reduce((sum, row) => sum + row.share, 0)).toBeCloseTo(1, 10);
    for (const row of rows) expect(row.share).toBeGreaterThanOrEqual(0.1 - 1e-12);
    // 20건 중 8건이 가장 잘한 매체다 — 몫이 가장 커야 한다.
    expect(rows[0]!.share).toBeGreaterThan(rows[1]!.share);
    // 써 본 적 없는 매체는 사후가 넓다(0~1 에 가깝게 퍼진다).
    expect(rows[2]!.mean).toBeCloseTo(0.5, 1);
    expect(rows[2]!.high - rows[2]!.low).toBeGreaterThan(0.8);
    // 20건짜리 매체는 그보다 훨씬 좁다.
    expect(rows[0]!.high - rows[0]!.low).toBeLessThan(0.5);
    expect(rows[0]!.mean).toBeCloseTo(9 / 22, 1);
  });
  it('후보가 없으면 빈 배열이고, 바닥이 동일 배분보다 크면 동일 배분까지만 쓴다', () => {
    expect(thompsonShare([], 100, 0.1, 1)).toEqual([]);
    const many = thompsonShare(
      Array.from({ length: 20 }, (_, index) => ({ label: `m${index}`, successes: 0, trials: 0 })), 200, 0.1, 3);
    expect(many.reduce((sum, row) => sum + row.share, 0)).toBeCloseTo(1, 10);
    for (const row of many) expect(row.share).toBeGreaterThanOrEqual(0.05 - 1e-12);
  });
});
