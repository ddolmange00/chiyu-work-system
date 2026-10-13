// 매체 배분 — 관측값이 아니라 하한으로 나누고, 안 써 본 매체를 굶기지 않는다.
import { describe, expect, it } from 'vitest';
import { allocateBudget, type AllocationInput, type AllocationRules } from '../src/main/analytics.js';

const RULES: AllocationRules = {
  total: 400_000, exploreShare: 0.35, concentration: 1.5, moveRate: 0.3, minShare: 0.05, consultValue: 900_000
};

/**
 * 기본 매체 네 개. 계산 시험이라 후보가 여럿일 때를 채워야 해서 「시험매체」를 섞는다 —
 * 금고의 실제 배분 후보는 온라인·플레이스 둘뿐이다(2026-10, 당근·밴드·지하철·홍보는 광고 매체에서 뺐다).
 */
function base(): AllocationInput[] {
  return [
    { name: '온라인', n: 20, converted: 8, floor: 0.22, undecided: false, lastMonth: 200_000, cpl: 5_000, minUnit: 10_000, enabled: true },
    { name: '플레이스', n: 12, converted: 2, floor: 0.05, undecided: false, lastMonth: 120_000, cpl: 20_000, minUnit: 10_000, enabled: true },
    { name: '시험매체1', n: 0, converted: 0, floor: 0, undecided: true, lastMonth: 0, cpl: null, minUnit: 10_000, enabled: true },
    { name: '시험매체2', n: 0, converted: 0, floor: 0, undecided: true, lastMonth: 0, cpl: null, minUnit: 10_000, enabled: true }
  ];
}

describe('매체 배분', () => {
  it('탐색 몫을 먼저 떼고 나머지를 성과로 나눈다', () => {
    const plan = allocateBudget(base(), RULES);
    expect(plan.exploreBudget).toBe(140_000);
    expect(plan.useBudget).toBe(260_000);
    // 안 써 본 매체도 0원이 되지 않는다 — 모르는 것을 알아보는 값은 따로 둔다.
    const untried = plan.rows.find((row) => row.name === '시험매체1')!;
    expect(untried.kind).toBe('탐색');
    expect(untried.amount).toBeGreaterThan(0);
  });

  it('효율이 높은 매체가 더 받되 독식하지 않는다', () => {
    const plan = allocateBudget(base(), RULES);
    const online = plan.rows.find((row) => row.name === '온라인')!;
    const place = plan.rows.find((row) => row.name === '플레이스')!;
    expect(online.amount).toBeGreaterThan(place.amount);
    // 이동률 30%가 막아 지난달(20만)의 1.3배를 넘지 못한다.
    expect(online.amount).toBeLessThanOrEqual(260_000);
  });

  it('한 달에 옮길 수 있는 폭을 지킨다', () => {
    const inputs = base();
    // 플레이스를 끊고 싶어도 한 번에 0으로 내리지 않는다.
    inputs[1]!.floor = 0; inputs[1]!.cpl = 200_000;
    const plan = allocateBudget(inputs, RULES);
    const place = plan.rows.find((row) => row.name === '플레이스')!;
    expect(place.amount).toBeGreaterThanOrEqual(Math.round(120_000 * 0.7));
  });

  it('최소 단위에 못 미치면 켜지 않고 이유를 적는다', () => {
    const inputs = base();
    // 최소 집행 단위가 30만원인 매체는 40만원 예산의 탐색 몫으로는 켤 수 없다.
    inputs.push({ name: '시험매체3', n: 0, converted: 0, floor: 0, undecided: true, lastMonth: 0, cpl: null, minUnit: 300_000, enabled: true });
    const plan = allocateBudget(inputs, RULES);
    const big = plan.rows.find((row) => row.name === '시험매체3')!;
    expect(big.amount).toBe(0);
    expect(big.kind).toBe('제외');
    expect(big.why).toContain('최소 단위');
  });

  it('성과로 순위를 매길 수 없으면 전부 탐색으로 나누고 그렇다고 말한다', () => {
    const inputs = base().map((item) => ({ ...item, n: 0, converted: 0, floor: 0, undecided: true, cpl: null }));
    const plan = allocateBudget(inputs, RULES);
    expect(plan.notes.join(' ')).toContain('순위를 매길 수 있는 매체가 아직 없습니다');
    expect(plan.rows.every((row) => row.kind === '탐색')).toBe(true);
    // 지금 사무소가 이 상태다 — 문의 2건이라 전부 보류다.
    expect(plan.rows.reduce((sum, row) => sum + row.amount, 0)).toBeGreaterThan(0);
  });

  it('끈 매체에는 배분하지 않는다', () => {
    const inputs = base();
    inputs[1]!.enabled = false;
    const plan = allocateBudget(inputs, RULES);
    expect(plan.rows.find((row) => row.name === '플레이스')).toBeUndefined();
  });

  it('상담 1건 가치를 모르면 효율을 지어내지 않는다', () => {
    const plan = allocateBudget(base(), { ...RULES, consultValue: null });
    expect(plan.rows.every((row) => row.efficiency === null)).toBe(true);
    expect(plan.notes.join(' ')).toContain('순위를 매길 수 있는 매체가 아직 없습니다');
  });

  it('남은 돈을 조용히 삼키지 않는다', () => {
    const inputs = base();
    inputs.push({ name: '시험매체3', n: 0, converted: 0, floor: 0, undecided: true, lastMonth: 0, cpl: null, minUnit: 300_000, enabled: true });
    const plan = allocateBudget(inputs, RULES);
    const spent = plan.rows.reduce((sum, row) => sum + row.amount, 0);
    expect(spent + plan.leftover).toBe(400_000);
    if (plan.leftover > 0) expect(plan.notes.join(' ')).toContain('남았습니다');
  });
});

// ── 상담 1건 가치가 없을 때 ────────────────────────────────────
// 지금 사무소가 이 상태다(평균 성공보수 미입력). 예전에는 여기서 전부 균등(n빵)이 나왔다 —
// 문의 4건이 들어온 매체와 한 번도 안 써 본 매체가 같은 돈을 받았다.
const NO_VALUE: AllocationRules = { ...RULES, consultValue: null, priorStrength: 10 };

/**
 * 후보 매체 여섯. 온라인·플레이스는 금고의 실제 후보(사전값 = CHANNEL_PRIOR)이고 나머지는 후보가 여럿일 때를 시험하는
 * 「시험매체」다 — 실제 후보는 둘뿐이지만 균등·최소 단위·탐색 몫의 계산은 후보 수와 무관하게 같아야 한다.
 */
function candidates(): AllocationInput[] {
  return [
    { name: '온라인', n: 4, converted: 0, floor: 0, undecided: true, lastMonth: 0, cpl: null, cost: null, prior: 1.0, minUnit: 10_000, enabled: true },
    { name: '플레이스', n: 3, converted: 0, floor: 0, undecided: true, lastMonth: 0, cpl: 50_000, cost: 150_000, prior: 0.8, minUnit: 10_000, enabled: true },
    { name: '시험매체A', n: 0, converted: 0, floor: 0, undecided: true, lastMonth: 0, cpl: null, cost: null, prior: 0.8, minUnit: 10_000, enabled: true },
    { name: '시험매체B', n: 0, converted: 0, floor: 0, undecided: true, lastMonth: 0, cpl: null, cost: null, prior: 0.4, minUnit: 300_000, enabled: true },
    { name: '시험매체C', n: 0, converted: 0, floor: 0, undecided: true, lastMonth: 0, cpl: null, cost: null, prior: 0.3, minUnit: 30_000, enabled: true },
    { name: '시험매체D', n: 0, converted: 0, floor: 0, undecided: true, lastMonth: 0, cpl: null, cost: null, prior: 0.3, minUnit: 30_000, enabled: true }
  ];
}

describe('상담 1건 가치가 없을 때', () => {
  it('문의당 비용으로 순위를 매기고 무엇을 가정했는지 적는다', () => {
    const plan = allocateBudget(candidates(), NO_VALUE);
    const place = plan.rows.find((row) => row.name === '플레이스')!;
    expect(place.kind).toBe('활용');
    expect(place.basis).toBe('문의당비용');
    // 균등이면 400,000 ÷ 6 = 66,667원이다. 성과를 잰 매체가 그보다 적게 받으면 안 된다.
    expect(place.amount).toBeGreaterThan(66_667);
    expect(plan.notes.join(' ')).toContain('가정: 평균 성공보수 없음 → 문의당 비용 기준');
  });

  it('비용을 안 적은 매체는 순위를 못 매기되 문의 실적으로 탐색 안에서 더 받는다', () => {
    const plan = allocateBudget(candidates(), NO_VALUE);
    const online = plan.rows.find((row) => row.name === '온라인')!;
    const untried = plan.rows.find((row) => row.name === '시험매체A')!;
    expect(online.kind).toBe('탐색');
    expect(online.why).toContain('비용 미입력');
    // 문의 4건이 들어온 매체가 한 번도 안 써 본 매체와 같은 돈을 받지 않는다.
    expect(online.amount).toBeGreaterThan(untried.amount);
    expect(online.amount).toBeGreaterThan(66_667);
    expect(online.exploreWeight).toBeCloseTo(5, 5);
  });

  it('최소 단위를 못 채운 매체의 몫은 남은 탐색 매체가 나눠 가진다', () => {
    const plan = allocateBudget(candidates(), NO_VALUE);
    const big = plan.rows.find((row) => row.name === '시험매체B')!;
    expect(big.amount).toBe(0);
    expect(big.kind).toBe('제외');
    // 예전에는 최소 단위에 걸린 매체의 몫 66,667원이 그대로 남았다. 탐색에 넣을 수 있으면 남기지 않는다.
    expect(plan.leftover).toBe(0);
    expect(plan.rows.reduce((sum, row) => sum + row.amount, 0)).toBe(400_000);
  });

  it('탐색 몫은 한 곳당 10~40% 안에서 나뉜다', () => {
    const inputs: AllocationInput[] = ['가', '나', '다', '라'].map((name, index) => ({
      name, n: index === 0 ? 30 : 0, converted: 0, floor: 0, undecided: true,
      lastMonth: 0, cpl: null, cost: null, prior: 1, minUnit: 10_000, enabled: true
    }));
    const plan = allocateBudget(inputs, NO_VALUE);
    // 가중만 따르면 31/34 = 91% 를 한 곳이 가져간다. 천장 40%·바닥 10% 로 막는다.
    for (const row of plan.rows) {
      expect(row.amount).toBeLessThanOrEqual(Math.round(400_000 * 0.4) + 1);
      expect(row.amount).toBeGreaterThanOrEqual(Math.round(400_000 * 0.1) - 1);
    }
    expect(plan.rows.find((row) => row.name === '가')!.amount).toBe(160_000);
    expect(plan.leftover).toBe(0);
  });

  it('표본이 얇아 싸게 걸린 한 건이 1등을 독식하지 않는다', () => {
    const inputs: AllocationInput[] = [
      { name: '플레이스', n: 1, converted: 0, floor: 0, undecided: true, lastMonth: 0, cpl: 1_000, cost: 1_000, prior: 0.8, minUnit: 10_000, enabled: true },
      { name: '온라인', n: 20, converted: 0, floor: 0, undecided: true, lastMonth: 0, cpl: 10_000, cost: 200_000, prior: 1.0, minUnit: 10_000, enabled: true }
    ];
    const plan = allocateBudget(inputs, NO_VALUE);
    const place = plan.rows.find((row) => row.name === '플레이스')!;
    const online = plan.rows.find((row) => row.name === '온라인')!;
    // 문의당 비용만 보면 플레이스가 10배 싸다. 당겨 잡으면 그 차이가 거의 사라진다.
    expect(place.amount / online.amount).toBeLessThan(2);
    expect(place.efficiency! / online.efficiency!).toBeLessThan(1.2);
  });

  it('상담 1건 가치를 알면 예전 결과가 그대로다(회귀)', () => {
    const plan = allocateBudget(base(), RULES);
    const amounts = Object.fromEntries(plan.rows.map((row) => [row.name, row.amount]));
    // 새 규칙은 「가치가 없을 때」만 건드린다. 가치가 있으면 효율·이동률 결과가 변하지 않는다.
    expect(amounts).toEqual({ 온라인: 256_526, 플레이스: 84_000, 시험매체1: 70_000, 시험매체2: 70_000 });
    expect(plan.rows.find((row) => row.name === '온라인')!.basis).toBe('상담가치');
    expect(plan.leftover).toBe(-80_526);
  });
});
