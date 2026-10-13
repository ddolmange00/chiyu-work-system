// 매체 반응 모델(계약 §14.1) — 곡선·최적 배분·제약을 숫자로 잠근다.
//
// 자료는 멱함수 I = a·s^b 에서 그대로 만든 값이다(정수 문의가 아니다). 그래야 회귀가
// 되찾아야 할 참값을 알고, 배분이 틀렸을 때 「자료가 지저분해서」라고 넘길 수 없다.
import { describe, expect, it } from 'vitest';
import {
  fitChannelResponses, responseOutcome, simulateResponseAllocation,
  RESPONSE_ELASTICITY, RESPONSE_MARGINAL_STEP,
  type ResponseChannel, type ResponseFit, type ResponsePoint
} from '../src/main/analytics.js';

const TRUE_B = 0.65;
const SPENDS = [100_000, 200_000, 400_000];

/** 참값 a·s^b 로 만든 달별 점. 회귀가 b 를 되찾는지 볼 수 있다. */
function powerPoints(a: number, b = TRUE_B, spends = SPENDS): ResponsePoint[] {
  return spends.map((spend, index) => ({ month: `2026-0${index + 1}`, spend, inquiries: a * Math.pow(spend, b) }));
}

function channel(name: string, points: ResponsePoint[], extra: Partial<ResponseChannel> = {}): ResponseChannel {
  return {
    channel: name, points, prior: 1, intakeRate: 0.3, intakeInterval: { low: null, high: null },
    fee: 1_000_000, lastSpend: 0, currentSpend: 0, minUnit: 10_000, ...extra
  };
}

/** 한계수익 dR/ds = w·b·s^(b−1). 배분이 옳다면 안쪽 해들끼리 이 값이 같아야 한다. */
function marginalOf(fit: ResponseFit, spend: number): number {
  const weight = (fit.a as number) * fit.intakeRate * (fit.fee ?? 1);
  return weight * fit.b * Math.pow(spend, fit.b - 1);
}

// 실제 금고의 배분 매체는 온라인·플레이스 둘뿐이다(2026-10). 계산은 매체 수와 무관해야 하므로
// 셋 이상이 필요한 시험에는 이름 없는 「시험매체」를 더한다.
const threeChannels = (): ResponseFit[] => fitChannelResponses([
  channel('온라인', powerPoints(0.004)),
  channel('플레이스', powerPoints(0.002)),
  channel('시험매체', powerPoints(0.0015), { minUnit: 15_000 })
], { priorStrength: 10 });

describe('매체 반응 곡선', () => {
  it('지출이 늘면 문의도 늘지만 증가폭은 줄어든다(단조·체감)', () => {
    const [online] = threeChannels();
    expect(online).toBeDefined();
    const grid = [0, 50_000, 100_000, 200_000, 400_000, 800_000].map((spend) => responseOutcome(online!, spend).inquiries.mid as number);
    for (let index = 1; index < grid.length; index++) expect(grid[index]!).toBeGreaterThan(grid[index - 1]!);
    // 같은 폭(2배)으로 늘릴 때마다 늘어나는 문의 수가 줄어든다.
    const steps = [grid[3]! - grid[2]!, grid[4]! - grid[3]!, grid[5]! - grid[4]!];
    expect(steps[1]! / steps[0]!).toBeCloseTo(Math.pow(2, TRUE_B - 1) * 2, 6);
    const outcome = responseOutcome(online!, 100_000);
    expect(outcome.inquiries.mid).toBeCloseTo(0.004 * Math.pow(100_000, TRUE_B), 6);
    // 1만원 더 넣었을 때의 문의 증가는 도함수가 아니라 구간 차이다(0원에서도 답이 나온다).
    expect(responseOutcome(online!, 0).marginal.inquiriesPer10k)
      .toBeCloseTo(0.004 * Math.pow(RESPONSE_MARGINAL_STEP, TRUE_B), 9);
  });

  it('지출 달이 셋이면 로그-로그 회귀로 b 를 되찾고, 둘 이하면 관행값을 쓴다', () => {
    const fits = threeChannels();
    for (const fit of fits) {
      expect(fit.bFitted).toBe(true);
      expect(fit.b).toBeCloseTo(TRUE_B, 6);
      expect(fit.a).toBeCloseTo([0.004, 0.002, 0.0015][fits.indexOf(fit)]!, 9);
      expect(fit.note).toContain('로그-로그 회귀');
    }
    const thin = fitChannelResponses([
      channel('온라인', powerPoints(0.004, TRUE_B, [100_000])),
      channel('플레이스', powerPoints(0.002))
    ], { priorStrength: 10 });
    expect(thin[0]!.bFitted).toBe(false);
    expect(thin[0]!.b).toBe(RESPONSE_ELASTICITY);
    expect(thin[0]!.shrunk).toBe(true);
    expect(thin[0]!.note).toContain('전체 평균 쪽으로 당겨');
    // 한 달짜리 매체는 전체 평균(포트폴리오 a) 과 자기 값 사이에 선다.
    expect(thin[0]!.a!).toBeLessThan(0.004);
    expect(thin[0]!.a!).toBeGreaterThan(0.002);
  });

  it('구간은 문의 수의 윌슨 구간에서 오고, 표본이 얇을수록 넓다', () => {
    const [wide, narrow] = fitChannelResponses([
      channel('온라인', [{ month: '2026-01', spend: 100_000, inquiries: 2 }]),
      channel('플레이스', [{ month: '2026-01', spend: 100_000, inquiries: 200 }])
    ], { priorStrength: 10 });
    const width = (fit: ResponseFit): number => (fit.aHigh! - fit.aLow!) / fit.a!;
    expect(width(wide!)).toBeGreaterThan(width(narrow!));
    expect(wide!.aLow!).toBeLessThan(wide!.a!);
    expect(wide!.aHigh!).toBeGreaterThan(wide!.a!);
  });

  it('지출은 있는데 문의가 0건이면 아래는 0, 위는 윌슨 상한으로만 세운다', () => {
    const [empty] = fitChannelResponses([
      channel('플레이스', [{ month: '2026-01', spend: 100_000, inquiries: 0 }]),
      channel('온라인', powerPoints(0.004))
    ], { priorStrength: 10 });
    expect(empty!.aLow).toBe(0);
    expect(empty!.aHigh).toBeGreaterThan(0);
    expect(empty!.note).toContain('문의가 0건');
  });
});

describe('모르는 매체 이름', () => {
  // 「기타」 탭에 적은 집행 결과는 금고가 이 계산에 넘기지 않는다. 그래도 계산 쪽은 처음 보는 이름·빈 이름이
  // 와도 던지지 않아야 한다 — 이름은 라벨일 뿐 규칙 표를 찾는 열쇠가 아니다.
  it('처음 보는 이름과 빈 이름도 던지지 않고 곡선·배분에 섞이지 않는다', () => {
    const fits = fitChannelResponses([
      channel('온라인', powerPoints(0.004)),
      channel('처음 보는 매체', powerPoints(0.001)),
      channel('', [], { prior: 0.3 }),
      channel('당근', powerPoints(0.001))
    ], { priorStrength: 10 });
    expect(fits.map((fit) => fit.channel)).toEqual(['온라인', '처음 보는 매체', '', '당근']);
    const result = simulateResponseAllocation(fits, { budget: 1_000_000, moveRate: 0.3, exploreShare: 0.35 });
    expect(result.optimal.reduce((sum, row) => sum + row.spend, 0)).toBe(1_000_000);
    // 모델에 넣지 않은 이름은 결과에 나오지 않는다.
    const model = fitChannelResponses([channel('온라인', powerPoints(0.004)), channel('플레이스', powerPoints(0.002))], { priorStrength: 10 });
    const only = simulateResponseAllocation(model, { budget: 1_000_000, moveRate: 0.3, exploreShare: 0.35 });
    expect(only.optimal.map((row) => row.channel).sort()).toEqual(['온라인', '플레이스']);
  });
});

describe('예산 배분', () => {
  it('최적해는 매체별 한계수익을 ±1% 안에서 같게 만든다', () => {
    const fits = threeChannels();
    const result = simulateResponseAllocation(fits, { budget: 3_000_000, moveRate: 0.3, exploreShare: 0.35 });
    const marginals = result.optimal.map((row) => marginalOf(fits.find((fit) => fit.channel === row.channel)!, row.spend));
    for (const value of marginals) expect(value).toBeGreaterThan(0);
    expect(Math.max(...marginals) / Math.min(...marginals)).toBeLessThan(1.01);
    // 효율이 좋은 매체가 더 받는다 — 몫의 비는 (a·r·fee)^(1/(1−b)) 를 따른다.
    const online = result.optimal.find((row) => row.channel === '온라인')!;
    const place = result.optimal.find((row) => row.channel === '플레이스')!;
    expect(online.spend / place.spend).toBeCloseTo(Math.pow(0.004 / 0.002, 1 / (1 - TRUE_B)), 2);
  });

  it('합계·최소 집행 단위·이동률 제약을 지킨다', () => {
    const fits = fitChannelResponses([
      channel('온라인', powerPoints(0.004), { lastSpend: 200_000 }),
      channel('플레이스', powerPoints(0.002)),
      // 최소 집행 단위가 30만원인 매체는 조금씩 넣을 수 없다.
      channel('시험매체', powerPoints(0.0002), { minUnit: 300_000 })
    ], { priorStrength: 10 });
    const budget = 800_000;
    const result = simulateResponseAllocation(fits, { budget, moveRate: 0.3, exploreShare: 0.35 });
    expect(result.optimal.reduce((sum, row) => sum + row.spend, 0)).toBe(budget);
    for (const row of result.optimal) {
      const fit = fits.find((item) => item.channel === row.channel)!;
      if (row.spend > 0) expect(row.spend).toBeGreaterThanOrEqual(fit.minUnit);
      expect(Number.isInteger(row.spend)).toBe(true);
    }
    const online = result.optimal.find((row) => row.channel === '온라인')!;
    expect(online.spend).toBeGreaterThanOrEqual(Math.round(200_000 * 0.7));
    expect(online.spend).toBeLessThanOrEqual(Math.round(200_000 * 1.3));
    expect(online.delta.vsLast).toBe(online.spend - 200_000);
    // 효율이 나쁜 매체는 최소 단위(30만원)를 넘길 값이 아니면 켜지 않는다.
    expect(result.optimal.find((row) => row.channel === '시험매체')!.spend).toBe(0);
  });

  it('지출 기록이 없는 매체는 사전값으로 서고 탐색 바닥을 받는다', () => {
    const fits = fitChannelResponses([
      channel('온라인', powerPoints(0.004)),
      channel('플레이스', [], { prior: 0.8, minUnit: 10_000 })
    ], { priorStrength: 10 });
    const place = fits.find((fit) => fit.channel === '플레이스')!;
    expect(place.n).toBe(0);
    expect(place.a).toBeCloseTo(0.004 * 0.8, 9);
    expect(place.aLow).toBeNull();
    expect(place.aHigh).toBeNull();
    expect(place.note).toContain('사전값');
    // 탐색 바닥 = 예산 × 탐색몫 × 10% = 1,000,000 × 0.35 × 0.1 = 35,000원.
    const result = simulateResponseAllocation(fits, { budget: 1_000_000, moveRate: 0.3, exploreShare: 0.35 });
    const row = result.optimal.find((item) => item.channel === '플레이스')!;
    expect(row.spend).toBeGreaterThanOrEqual(35_000);
    expect(row.inquiries.low).toBeNull();
    expect(row.inquiries.mid).toBeGreaterThan(0);
  });

  it('탐색 바닥이 최소 집행 단위에 못 미치면 켤 수 없다고 말한다', () => {
    const fits = fitChannelResponses([
      channel('온라인', powerPoints(0.004)),
      channel('시험매체', [], { prior: 0.4, minUnit: 300_000 })
    ], { priorStrength: 10 });
    const result = simulateResponseAllocation(fits, { budget: 400_000, moveRate: 0.3, exploreShare: 0.35 });
    expect(result.notes.some((note) => note.includes('시험매체') && note.includes('탐색 바닥'))).toBe(true);
  });

  it('착수금이 없으면 매출을 계산하지 않지만 배분은 그대로다', () => {
    const withFee = threeChannels();
    const withoutFee = fitChannelResponses([
      channel('온라인', powerPoints(0.004), { fee: null }),
      channel('플레이스', powerPoints(0.002), { fee: null }),
      channel('시험매체', powerPoints(0.0015), { fee: null, minUnit: 15_000 })
    ], { priorStrength: 10 });
    const rules = { budget: 3_000_000, moveRate: 0.3, exploreShare: 0.35 };
    const paid = simulateResponseAllocation(withFee, rules);
    const free = simulateResponseAllocation(withoutFee, rules);
    expect(free.optimal.map((row) => row.spend)).toEqual(paid.optimal.map((row) => row.spend));
    for (const row of free.optimal) {
      expect(row.revenue).toBeNull();
      expect(row.marginal.revenuePer10k).toBeNull();
      expect(row.intakes.mid).toBeGreaterThan(0);
    }
    expect(free.totals.revenue).toBeNull();
    expect(free.totals.roi).toBeNull();
    expect(paid.totals.revenue).toBeGreaterThan(0);
    expect(paid.totals.roi).toBeGreaterThan(0);
  });

  it('사용자가 민 슬라이더 값도 같은 모양으로 함께 계산한다', () => {
    const fits = threeChannels();
    const result = simulateResponseAllocation(fits, {
      budget: 3_000_000, moveRate: 0.3, exploreShare: 0.35,
      spends: { 온라인: 3_000_000 }, lock: ['온라인']
    });
    expect(result.custom).not.toBeNull();
    expect(result.custom!.find((row) => row.channel === '온라인')!.spend).toBe(3_000_000);
    expect(result.custom!.find((row) => row.channel === '플레이스')!.spend).toBe(0);
    // 잠근 매체는 적어 넣은 금액 그대로 두고 나머지에 남은 돈이 없다.
    expect(result.optimal.find((row) => row.channel === '온라인')!.spend).toBe(3_000_000);
    expect(result.optimal.reduce((sum, row) => sum + row.spend, 0)).toBe(3_000_000);
    expect(result.customTotals!.inquiries).toBeGreaterThan(0);
  });

  it('지출 기록이 하나도 없으면 곡선 대신 그 사실을 말한다', () => {
    const fits = fitChannelResponses([channel('온라인', []), channel('플레이스', [], { minUnit: 10_000 })], { priorStrength: 10 });
    const result = simulateResponseAllocation(fits, { budget: 400_000, moveRate: 0.3, exploreShare: 0.35 });
    expect(result.coldStart).toBe(true);
    expect(result.optimal).toEqual([]);
    expect(result.notes[0]).toContain('지출 기록이 하나도 없어');
  });

  it('매체 6개를 1,000번 돌려도 한 번에 1ms 급이다', () => {
    const fits = fitChannelResponses([
      channel('온라인', powerPoints(0.004), { lastSpend: 200_000 }),
      channel('플레이스', powerPoints(0.002)),
      channel('시험매체A', powerPoints(0.0015), { minUnit: 15_000 }),
      channel('시험매체B', powerPoints(0.0008), { minUnit: 300_000 }),
      channel('시험매체C', powerPoints(0.0005), { minUnit: 30_000 }),
      channel('시험매체D', [], { prior: 0.3, minUnit: 30_000 })
    ], { priorStrength: 10 });
    const rounds = 1_000;
    const started = performance.now();
    for (let round = 0; round < rounds; round++) {
      simulateResponseAllocation(fits, { budget: 400_000 + round, moveRate: 0.3, exploreShare: 0.35 });
    }
    const elapsed = performance.now() - started;
    // eslint-disable-next-line no-console -- 성능 수치는 검증 출력으로 인용한다(계약 §14.1 「1ms 급」).
    console.log(`매체 6개 시뮬레이션 ${rounds}회: ${elapsed.toFixed(1)}ms (1회 ${(elapsed / rounds).toFixed(3)}ms)`);
    expect(elapsed / rounds).toBeLessThan(5);
  });
});
