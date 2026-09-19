// 분석 계산 — 표본이 작은 사무소 자료에서도 거짓말하지 않게 한다.
//
// 이 파일은 금고·화면을 모른다. 숫자 배열만 받아 숫자를 돌려준다. 그래서
// 같은 자료면 같은 답이 나오고, 시험으로 값을 잠글 수 있다.
//
// 원칙
//   · 분모가 0 이면 비율을 만들지 않는다(null). 0% 로 적으면 「해 봤는데 0」으로 읽힌다.
//   · 비율에는 구간을 붙인다. 2건 중 2건은 100% 가 아니라 「34~100%」다(Wilson).
//   · 여러 묶음의 비율을 비교할 때는 전체 쪽으로 당겨 잡는다(베타-이항 수축).
//     표본이 적은 묶음일수록 많이 당긴다 — 우연히 나온 100% 가 1등이 되지 않게.
//   · 회귀는 표본이 모자라면 식을 내지 않는다(null). 두 점으로 그은 직선은 식이 아니다.

export type Rate = { k: number; n: number; rate: number | null; low: number | null; high: number | null };

/** Wilson 점수 구간. 표본이 작거나 비율이 0·1 근처여도 0~1 밖으로 나가지 않는다. */
export function wilson(k: number, n: number, z = 1.96): Rate {
  if (!Number.isFinite(n) || n <= 0) return { k: 0, n: 0, rate: null, low: null, high: null };
  const hits = Math.min(Math.max(k, 0), n);
  const p = hits / n;
  const z2 = z * z;
  const denominator = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denominator;
  const half = (z * Math.sqrt(p * (1 - p) / n + z2 / (4 * n * n))) / denominator;
  return { k: hits, n, rate: p, low: Math.max(0, center - half), high: Math.min(1, center + half) };
}

/** 구간 폭이 이보다 넓으면 「판단 보류」로 읽는다. 기본은 ±25%p(폭 0.5). */
export function undecided(rate: Rate, width = 0.5): boolean {
  return rate.low === null || rate.high === null || rate.high - rate.low > width;
}

/**
 * 구간 폭을 목표 이하로 줄이는 데 필요한 대략의 표본 수. 관측 비율(없으면 0.5)을 쓴다.
 * 「몇 건 더 모이면 판단할 수 있나」를 화면에 적기 위한 값이다.
 */
export function samplesForWidth(rate: number | null, width = 0.5, z = 1.96): number {
  const p = rate === null ? 0.5 : Math.min(Math.max(rate, 0.05), 0.95);
  return Math.ceil((4 * z * z * p * (1 - p)) / (width * width));
}

export type BetaPrior = { alpha: number; beta: number; mean: number; strength: number; fitted: boolean };

/**
 * 묶음들(경로·검색어별 k/n)에서 베타 사전분포를 적률법으로 잡는다.
 * 묶음이 셋 미만이거나 흩어짐을 잴 수 없으면 fallback(전체 평균·강도)을 쓴다.
 * strength = alpha+beta — 「가상의 표본 몇 건만큼 믿나」.
 */
export function fitBetaPrior(groups: Array<{ k: number; n: number }>, fallback: { mean: number; strength: number }): BetaPrior {
  const usable = groups.filter((group) => group.n > 0);
  const byFallback = (): BetaPrior => {
    const mean = Math.min(Math.max(fallback.mean, 0.001), 0.999);
    return { alpha: mean * fallback.strength, beta: (1 - mean) * fallback.strength, mean, strength: fallback.strength, fitted: false };
  };
  if (usable.length < 3) return byFallback();
  const totalN = usable.reduce((sum, group) => sum + group.n, 0);
  const mean = usable.reduce((sum, group) => sum + group.k, 0) / totalN;
  if (mean <= 0 || mean >= 1) return byFallback();
  // 표본 크기로 가중한 비율의 분산에서 이항 잡음을 뺀 것이 묶음 간 진짜 흩어짐이다.
  const weighted = usable.reduce((sum, group) => sum + group.n * (group.k / group.n - mean) ** 2, 0) / totalN;
  const meanN = totalN / usable.length;
  const binomialNoise = (mean * (1 - mean)) / meanN;
  const between = weighted - binomialNoise;
  if (between <= 0) {
    // 흩어짐이 잡음 수준이면 묶음 차이가 없다고 보고 강하게 당긴다.
    const strength = Math.max(fallback.strength, meanN * 4);
    return { alpha: mean * strength, beta: (1 - mean) * strength, mean, strength, fitted: true };
  }
  const strength = Math.min(Math.max((mean * (1 - mean)) / between - 1, 1), 1000);
  return { alpha: mean * strength, beta: (1 - mean) * strength, mean, strength, fitted: true };
}

/** 사후 평균. 표본이 적을수록 사전 평균 쪽으로 간다. */
export function shrink(k: number, n: number, prior: BetaPrior): number {
  return (k + prior.alpha) / (n + prior.alpha + prior.beta);
}

// ── 분포 함수 ────────────────────────────────────────────────────
// 회귀 기울기의 유의성(p값)을 적으려면 t분포가 필요하다. 의존성을 들이지 않고
// 정칙화 불완전 베타 함수로 계산한다(연분수 전개).

function logGamma(x: number): number {
  const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let y = x; const tmp = x + 5.5 - (x + 0.5) * Math.log(x + 5.5);
  let series = 1.000000000190015;
  for (const value of c) series += value / ++y;
  return -tmp + Math.log((2.5066282746310005 * series) / x);
}

function betaContinuedFraction(a: number, b: number, x: number): number {
  const tiny = 1e-30; let c = 1; let d = 1 - ((a + b) * x) / (a + 1);
  if (Math.abs(d) < tiny) d = tiny;
  d = 1 / d; let h = d;
  for (let m = 1; m <= 200; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((a + m2 - 1) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < tiny) d = tiny; c = 1 + aa / c; if (Math.abs(c) < tiny) c = tiny; d = 1 / d; h *= d * c;
    aa = (-(a + m) * (a + b + m) * x) / ((a + m2) * (a + m2 + 1));
    d = 1 + aa * d; if (Math.abs(d) < tiny) d = tiny; c = 1 + aa / c; if (Math.abs(c) < tiny) c = tiny; d = 1 / d;
    const delta = d * c; h *= delta;
    if (Math.abs(delta - 1) < 3e-12) break;
  }
  return h;
}

function regularizedBeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0; if (x >= 1) return 1;
  const front = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? (front * betaContinuedFraction(a, b, x)) / a : 1 - (front * betaContinuedFraction(b, a, 1 - x)) / b;
}

/** t 통계량의 양측 p값. */
export function tTwoSidedP(t: number, df: number): number {
  if (!Number.isFinite(t) || df <= 0) return 1;
  return regularizedBeta(df / (df + t * t), df / 2, 0.5);
}

/** 정규분포 양측 p값(로지스틱 회귀의 Wald 검정용). */
export function zTwoSidedP(z: number): number {
  // Abramowitz-Stegun 7.1.26 근사. 오차 1.5e-7 이하.
  const x = Math.abs(z) / Math.SQRT2; const t = 1 / (1 + 0.3275911 * x);
  const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return Math.max(0, Math.min(1, 1 - erf));
}

// ── 선형 회귀 ───────────────────────────────────────────────────

export type LinearFit = {
  n: number; slope: number; intercept: number; r2: number; residualSe: number;
  slopeSe: number; slopeT: number; slopeP: number; xMean: number; sxx: number;
};

/** 최소제곱 직선. 서로 다른 x 가 셋 미만이면 식을 내지 않는다. */
export function linearFit(points: Array<readonly [number, number]>): LinearFit | null {
  const clean = points.filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
  const n = clean.length;
  if (n < 3 || new Set(clean.map(([x]) => x)).size < 3) return null;
  const xMean = clean.reduce((sum, [x]) => sum + x, 0) / n;
  const yMean = clean.reduce((sum, [, y]) => sum + y, 0) / n;
  let sxx = 0; let sxy = 0; let syy = 0;
  for (const [x, y] of clean) { sxx += (x - xMean) ** 2; sxy += (x - xMean) * (y - yMean); syy += (y - yMean) ** 2; }
  if (sxx === 0) return null;
  const slope = sxy / sxx; const intercept = yMean - slope * xMean;
  const sse = clean.reduce((sum, [x, y]) => sum + (y - (intercept + slope * x)) ** 2, 0);
  const r2 = syy === 0 ? 1 : 1 - sse / syy;
  const residualSe = Math.sqrt(sse / (n - 2));
  const slopeSe = residualSe / Math.sqrt(sxx);
  const slopeT = slopeSe === 0 ? Infinity : slope / slopeSe;
  return { n, slope, intercept, r2, residualSe, slopeSe, slopeT, slopeP: slopeSe === 0 ? 0 : tTwoSidedP(slopeT, n - 2), xMean, sxx };
}

/** 회귀선의 평균 신뢰대(95%). 화면이 선 둘레에 옅은 띠로 그린다. */
export function linearBand(fit: LinearFit, xs: number[], z = 1.96): Array<{ x: number; y: number; low: number; high: number }> {
  return xs.map((x) => {
    const y = fit.intercept + fit.slope * x;
    const se = fit.residualSe * Math.sqrt(1 / fit.n + (x - fit.xMean) ** 2 / fit.sxx);
    return { x, y, low: y - z * se, high: y + z * se };
  });
}

// ── 로지스틱 회귀 (묶은 이항 자료) ─────────────────────────────────
// 공개 판례처럼 행이 많은 자료는 x 구간별 k/n 으로 묶어 넣는다. 결과는 같고 빠르다.

export type LogisticFit = {
  n: number; b0: number; b1: number; se0: number; se1: number; z1: number; p1: number;
  deviance: number; nullDeviance: number; pseudoR2: number; converged: boolean; iterations: number;
};

export const invLogit = (value: number): number => 1 / (1 + Math.exp(-value));

export function logisticFit(rows: Array<{ x: number; k: number; n: number }>, maxIterations = 60): LogisticFit | null {
  const data = rows.filter((row) => row.n > 0 && Number.isFinite(row.x));
  const total = data.reduce((sum, row) => sum + row.n, 0);
  const hits = data.reduce((sum, row) => sum + row.k, 0);
  if (data.length < 3 || total < 30 || hits === 0 || hits === total) return null;
  let b0 = Math.log(hits / (total - hits)); let b1 = 0; let converged = false; let iterations = 0;
  let a = 0; let b = 0; let c = 0;
  for (; iterations < maxIterations; iterations++) {
    // X'WX (2×2) 와 X'Wz 를 모은다.
    a = 0; b = 0; c = 0; let u0 = 0; let u1 = 0;
    for (const row of data) {
      const p = invLogit(b0 + b1 * row.x);
      const w = row.n * p * (1 - p);
      if (w <= 1e-12) continue;
      const eta = b0 + b1 * row.x;
      const z = eta + (row.k - row.n * p) / w;
      a += w; b += w * row.x; c += w * row.x * row.x; u0 += w * z; u1 += w * z * row.x;
    }
    const det = a * c - b * b;
    if (Math.abs(det) < 1e-12) return null;
    const next0 = (c * u0 - b * u1) / det; const next1 = (a * u1 - b * u0) / det;
    const change = Math.abs(next0 - b0) + Math.abs(next1 - b1);
    b0 = next0; b1 = next1;
    if (change < 1e-9) { converged = true; iterations++; break; }
  }
  const det = a * c - b * b;
  const se0 = Math.sqrt(c / det); const se1 = Math.sqrt(a / det);
  const deviance = binomialDeviance(data, (x) => invLogit(b0 + b1 * x));
  const nullDeviance = binomialDeviance(data, () => hits / total);
  const z1 = b1 / se1;
  return { n: total, b0, b1, se0, se1, z1, p1: zTwoSidedP(z1), deviance, nullDeviance, pseudoR2: nullDeviance === 0 ? 0 : 1 - deviance / nullDeviance, converged, iterations };
}

function binomialDeviance(rows: Array<{ x: number; k: number; n: number }>, predict: (x: number) => number): number {
  let sum = 0;
  for (const row of rows) {
    const p = Math.min(Math.max(predict(row.x), 1e-12), 1 - 1e-12);
    if (row.k > 0) sum += row.k * Math.log(row.k / (row.n * p));
    if (row.n - row.k > 0) sum += (row.n - row.k) * Math.log((row.n - row.k) / (row.n * (1 - p)));
  }
  return 2 * sum;
}

// ── 분포 요약 ───────────────────────────────────────────────────

/** 선형 보간 분위수. 값이 없으면 null. */
export function quantile(values: number[], q: number): number | null {
  const sorted = values.filter(Number.isFinite).sort((left, right) => left - right);
  if (!sorted.length) return null;
  const position = (sorted.length - 1) * Math.min(Math.max(q, 0), 1);
  const lower = Math.floor(position); const upper = Math.ceil(position);
  return sorted[lower]! + (sorted[upper]! - sorted[lower]!) * (position - lower);
}

export type BoxSummary = { n: number; min: number; q1: number; median: number; q3: number; max: number; mean: number } | null;

export function boxSummary(values: number[]): BoxSummary {
  const clean = values.filter(Number.isFinite);
  if (!clean.length) return null;
  return {
    n: clean.length, min: Math.min(...clean), q1: quantile(clean, 0.25)!, median: quantile(clean, 0.5)!,
    q3: quantile(clean, 0.75)!, max: Math.max(...clean), mean: clean.reduce((sum, value) => sum + value, 0) / clean.length
  };
}

/** 경계값 사이 개수. edges=[1,24] → [0,1) [1,24) [24,∞) 세 칸. */
export function histogram(values: number[], edges: number[], labels?: string[]): Array<{ from: number; to: number | null; label: string; count: number }> {
  const bounds = [0, ...edges];
  return bounds.map((from, index) => {
    const to = index + 1 < bounds.length ? bounds[index + 1]! : null;
    const count = values.filter((value) => Number.isFinite(value) && value >= from && (to === null || value < to)).length;
    return { from, to, label: labels?.[index] ?? (to === null ? `${from} 이상` : `${from}~${to}`), count };
  });
}

// ── 흐름 지표 ───────────────────────────────────────────────────

/**
 * 파이프라인 속도 = 열린 기회 × 착수율 × 평균 수임료 ÷ 주기(일). 하루에 들어올 기대 약정액.
 * 착수율·수임료·주기 중 하나라도 모르면 계산하지 않는다.
 */
export function pipelineVelocity(open: number, winRate: number | null, avgValue: number | null, cycleDays: number | null): number | null {
  if (winRate === null || avgValue === null || cycleDays === null || cycleDays <= 0) return null;
  return (open * winRate * avgValue) / cycleDays;
}

/**
 * 파레토 — 큰 순으로 늘어놓고 누적 비율을 붙인다. 「놓친 이유」처럼 몇 가지가 대부분을
 * 차지하는지 보는 그림이다.
 */
export function pareto(counts: Array<{ label: string; count: number }>): Array<{ label: string; count: number; share: number; cumulative: number }> {
  const sorted = counts.filter((row) => row.count > 0).sort((left, right) => right.count - left.count);
  const total = sorted.reduce((sum, row) => sum + row.count, 0);
  let running = 0;
  return sorted.map((row) => { running += row.count; return { ...row, share: total ? row.count / total : 0, cumulative: total ? running / total : 0 }; });
}

/** 두 시각 사이 시간(시간 단위). 하나라도 없거나 뒤집히면 null. */
export function hoursBetween(from: string | null | undefined, to: string | null | undefined): number | null {
  if (!from || !to) return null;
  const start = new Date(from).getTime(); const end = new Date(to).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  return (end - start) / 3_600_000;
}

/** 두 시각 사이 일수(소수). */
export function daysBetween(from: string | null | undefined, to: string | Date): number | null {
  if (!from) return null;
  const start = new Date(from).getTime(); const end = (to instanceof Date ? to : new Date(to)).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return Math.max(0, (end - start) / 86_400_000);
}

/** 배분 한 줄. 왜 그 금액인지를 숫자와 함께 남긴다 — 화면이 근거를 그대로 편다. */
export type Allocation = {
  name: string;
  n: number;
  converted: number;
  /** 전환율 하한(윌슨). 관측값이 아니라 구간의 아래쪽을 쓴다. */
  floor: number;
  /** 표본이 얇아 착수율로는 순위를 매기지 않는 매체 */
  undecided: boolean;
  /** 기대 효율. 무엇으로 쟀는지는 `basis` 가 말한다. 잴 수 없으면 null — 지어내지 않는다. */
  efficiency: number | null;
  /** 효율의 잣대. 상담 1건 가치를 알면 '상담가치', 모르면 '문의당비용', 둘 다 못 재면 null. */
  basis: AllocationBasis | null;
  /** 탐색 몫을 나눌 때 쓴 가중(문의 실적 × 매체 사전값). 활용 매체는 null. */
  exploreWeight: number | null;
  lastMonth: number;
  /** 계산이 낸 금액(제약 적용 전) */
  raw: number;
  /** 최소 단위·이동률까지 적용한 최종 금액 */
  amount: number;
  kind: '활용' | '탐색' | '유지' | '제외';
  why: string;
};

/** 효율을 무엇으로 쟀나. 두 잣대는 단위가 달라 한 표에서 섞어 비교하지 않는다. */
export type AllocationBasis = '상담가치' | '문의당비용';

export type BudgetPlan = {
  total: number;
  exploreBudget: number;
  useBudget: number;
  rows: Allocation[];
  leftover: number;
  notes: string[];
};

export type AllocationInput = {
  name: string;
  n: number;
  converted: number;
  /** 전환율 하한과 보류 여부는 groupConversions 가 이미 계산해 준다. */
  floor: number;
  undecided: boolean;
  /** 지난달 이 매체에 쓴 돈. 모르면 0. */
  lastMonth: number;
  /** 문의 1건당 비용. 비용이나 문의가 없으면 null. */
  cpl: number | null;
  /** 이 기간 이 매체에 들어간 돈. 적지 않았으면 null — 0원과 「안 적었다」는 다르다. */
  cost?: number | null;
  /** 매체 종류 사전값(금고의 CHANNEL_PRIOR). 없으면 1(중립). */
  prior?: number;
  /** 이 매체를 켤 수 있는 최소 금액(당근 일 500원 × 30일, 밴드 30만원 등). */
  minUnit: number;
  /** 사무소가 끈 매체는 배분하지 않는다. */
  enabled: boolean;
};

export type AllocationRules = {
  total: number;
  exploreShare: number;
  concentration: number;
  moveRate: number;
  minShare: number;
  /** 상담 1건 기대가치. 모르면 null — 그러면 문의당 비용으로 순위를 매긴다. */
  consultValue: number | null;
  /** 문의당 비용을 당겨 잡을 때 쓰는 사전값 강도(가상의 평균 매체 몇 곳만큼 믿나). 기본 10. */
  priorStrength?: number;
};

/** 탐색 매체 한 곳이 받는 탐색 몫의 바닥·천장. 밴딧의 탐색 바닥 10% 관행을 따른다. */
export const EXPLORE_FLOOR_SHARE = 0.1;
export const EXPLORE_CAP_SHARE = 0.4;

/**
 * 비중을 바닥·천장 안으로 밀어 넣는다. 한 번 고정한 쪽은 두고 나머지끼리 다시 비례로 나눈다.
 *
 * 🔴 매체 수가 적으면 천장이 성립하지 않는다(2곳이면 40%+40% < 100%). 그때는 천장을 적용하지
 *    않는다 — 억지로 맞추면 갈 데 없는 돈이 뜨고 「왜 남았나」에 답하지 못한다. 바닥도 같다
 *    (11곳이면 10%×11 > 100%).
 */
function clampShares(weights: number[], floor: number, cap: number): number[] {
  const count = weights.length;
  if (!count) return [];
  // 성립하지 않는 경계는 아예 적용하지 않는다 — 억지로 맞추면 합이 1 이 되지 않는다.
  const low = count * floor <= 1 + 1e-9 ? floor : 0;
  const high = count * cap >= 1 - 1e-9 ? cap : 1;
  const total = weights.reduce((sum, value) => sum + value, 0);
  let shares = weights.map((value) => (total > 0 ? value / total : 1 / count));
  for (let pass = 0; pass < 100; pass++) {
    shares = shares.map((share) => Math.min(Math.max(share, low), high));
    const gap = 1 - shares.reduce((sum, value) => sum + value, 0);
    if (Math.abs(gap) < 1e-12) break;
    // 남거나 모자란 몫은 아직 여유가 있는 쪽에만, 가중 비례로 돌린다.
    const room = shares.map((share) => (gap > 0 ? high - share : share - low));
    const movable = room.map((value, index) => (value > 1e-12 ? Math.max(weights[index]!, 1e-9) : 0));
    const movableSum = movable.reduce((sum, value) => sum + value, 0);
    if (movableSum <= 0) break;
    shares = shares.map((share, index) => share + (gap * movable[index]!) / movableSum);
  }
  return shares;
}

/** 비중을 원 단위 금액으로 바꾼다. 큰 나머지부터 1원씩 얹어 합계가 예산과 정확히 맞는다. */
function largestRemainder(shares: number[], pool: number): number[] {
  const shareSum = shares.reduce((sum, value) => sum + value, 0);
  const exact = shares.map((share) => (shareSum > 0 ? share / shareSum : 1 / Math.max(1, shares.length)) * pool);
  const amounts = exact.map((value) => Math.floor(value));
  const order = exact.map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((left, right) => right.fraction - left.fraction || left.index - right.index);
  let rest = Math.round(pool - amounts.reduce((sum, value) => sum + value, 0));
  for (let step = 0; rest > 0 && order.length > 0; step++, rest--) {
    const target = order[step % order.length]!.index;
    amounts[target] = amounts[target]! + 1;
  }
  return amounts;
}

/**
 * 매체별 예산을 나눈다.
 *
 * 🔴 **관측 전환율로 나누지 않는다.** 문의 2건 중 1건이 착수했다고 50%로 몰면,
 *    다음 달 0건이 나와도 되돌릴 수 없다. 그래서 **윌슨 구간의 하한**을 쓴다.
 *    표본이 얇으면 하한이 0에 가까워져 자연히 몫이 줄고, 그만큼 탐색으로 간다.
 *
 * 🔴 **상담 1건 가치를 몰라도 순위는 매긴다.** 가치를 모른다고 전부 균등(n빵)으로 나누면
 *    문의가 실제로 들어온 매체와 한 번도 안 써 본 매체가 같은 돈을 받는다. 가치가 없으면
 *    **문의당 비용의 축소추정 역수**(1원당 문의 수)로 잰다 — 표본이 얇은 매체는 전체 평균
 *    쪽으로 당겨 우연히 싸게 걸린 한 건이 1등이 되지 않게 한다.
 *
 * 🔴 **탐색 몫도 균등이 아니다.** 문의 실적(1+n)과 매체 종류 사전값의 곱으로 가중하고,
 *    한 곳당 탐색 몫의 10~40%로 막는다 — 한 매체가 탐색을 독식하지도, 굶지도 않게.
 *
 * 🔴 **한 번에 크게 옮기지 않는다.** 지난달 대비 `moveRate` 까지만 움직인다.
 *    노이즈에 예산이 출렁이면 무엇이 효과였는지 영영 모른다.
 */
export function allocateBudget(inputs: AllocationInput[], rules: AllocationRules): BudgetPlan {
  const notes: string[] = [];
  const live = inputs.filter((item) => item.enabled);
  if (!live.length || rules.total <= 0) {
    return { total: rules.total, exploreBudget: 0, useBudget: 0, rows: [], leftover: rules.total, notes: ['배분할 매체가 없습니다.'] };
  }
  const exploreBudget = Math.round(rules.total * rules.exploreShare);
  const useBudget = rules.total - exploreBudget;

  // 잣대 ② 문의당 비용의 축소추정. 매체 i 의 문의 n_i·지출 c_i 를 전체 평균 쪽으로 당긴다.
  // 경험적 베이즈: (n_i + r̄·k·c̄) / (c_i + k·c̄) — 「평균짜리 매체가 k 곳만큼 더 있었다면」이다.
  // 🔴 분자를 k·r̄ 로 두면 단위가 맞지 않는다(r̄ 는 1원당 문의 수라, 가상 지출 k·c̄ 에 대응하는
  //    가상 문의 수는 r̄·k·c̄ 다). 분모의 가상 지출과 짝을 맞춰야 비율이 평균으로 당겨진다.
  const priced = live.filter((item) => (item.cost ?? 0) > 0 && item.n > 0);
  const pricedCost = priced.reduce((sum, item) => sum + (item.cost as number), 0);
  const pricedInquiries = priced.reduce((sum, item) => sum + item.n, 0);
  const meanRate = pricedCost > 0 ? pricedInquiries / pricedCost : 0;
  const meanCost = priced.length ? pricedCost / priced.length : 0;
  const priorStrength = Math.max(0, rules.priorStrength ?? 10);
  const virtualCost = priorStrength * meanCost;

  const scored = live.map((item) => {
    const revenue = rules.consultValue === null ? null : item.floor * rules.consultValue;
    if (revenue !== null && item.cpl !== null && item.cpl > 0) {
      return { ...item, efficiency: revenue / item.cpl, basis: '상담가치' as AllocationBasis | null };
    }
    const cost = item.cost ?? 0;
    if (cost > 0 && item.n > 0 && meanRate > 0) {
      return { ...item, efficiency: (item.n + meanRate * virtualCost) / (cost + virtualCost), basis: '문의당비용' as AllocationBasis | null };
    }
    return { ...item, efficiency: null, basis: null as AllocationBasis | null };
  });
  // 착수율 보류(`undecided`)는 ① 잣대에만 건다. ② 는 착수가 아니라 문의 단가를 재기 때문이다.
  const ranked = scored.filter((item) => item.efficiency !== null && item.n > 0 && (item.basis === '문의당비용' || !item.undecided));
  const explorers = scored.filter((item) => !ranked.includes(item));
  if (!ranked.length) notes.push('성과로 순위를 매길 수 있는 매체가 아직 없습니다. 전부 탐색으로 나눕니다.');
  else if (rules.consultValue === null) notes.push('가정: 평균 성공보수 없음 → 문의당 비용 기준으로 순위를 매겼습니다. 문의가 착수까지 이어지는지는 이 순위가 보지 못합니다.');

  const rows: Allocation[] = [];
  // 활용 몫 — 효율^집중지수 비례. 잘하는 쪽에 더 주되 독식은 막는다.
  const weights = ranked.map((item) => Math.pow(item.efficiency as number, rules.concentration));
  const weightSum = weights.reduce((sum, value) => sum + value, 0);
  ranked.forEach((item, index) => {
    const share = weightSum > 0 ? weights[index]! / weightSum : 1 / ranked.length;
    const raw = Math.round((ranked.length ? useBudget : 0) * share);
    const cpl = item.cpl ?? (item.n > 0 && (item.cost ?? 0) > 0 ? (item.cost as number) / item.n : null);
    const why = item.basis === '상담가치'
      ? `문의 ${item.n}건·착수 ${item.converted}건 — 전환율 하한 ${(item.floor * 100).toFixed(1)}%에 상담 1건 가치를 곱해 효율로 순위를 매겼습니다`
      : `문의 ${item.n}건·비용 ${Math.round(item.cost ?? 0).toLocaleString('ko-KR')}원 — 문의당 ${cpl === null ? '—' : Math.round(cpl).toLocaleString('ko-KR')}원(당겨 잡으면 ${Math.round(1 / (item.efficiency as number)).toLocaleString('ko-KR')}원)이라 문의 단가 순으로 배분합니다`;
    rows.push({
      name: item.name, n: item.n, converted: item.converted, floor: item.floor, undecided: item.undecided,
      efficiency: item.efficiency, basis: item.basis, exploreWeight: null, lastMonth: item.lastMonth, raw, amount: raw, kind: '활용', why
    });
  });

  // 탐색 몫 — 균등이 아니라 가중이다. (a) 그 매체 이름으로 들어온 문의 수(1+n) × (b) 매체 종류
  // 사전값. 최소 단위를 못 채우는 매체는 빼고 남은 매체끼리 다시 나눈다 — 뺀 몫을 그냥 남기면
  // 「탐색에 넣을 수 있는데 남긴 돈」이 된다.
  const explorePool = ranked.length ? exploreBudget : rules.total;
  const exploreWeightOf = (item: { n: number; prior?: number }) => Math.max(0, (1 + item.n) * (item.prior ?? 1));
  const exploreAmount = new Map<string, number>();
  const droppedByMinUnit = new Set<string>();
  let alive = [...explorers];
  while (alive.length) {
    const shares = clampShares(alive.map(exploreWeightOf), EXPLORE_FLOOR_SHARE, EXPLORE_CAP_SHARE);
    const amounts = largestRemainder(shares, explorePool);
    const failed = alive.filter((item, index) => amounts[index]! < item.minUnit);
    if (!failed.length) {
      alive.forEach((item, index) => exploreAmount.set(item.name, amounts[index]!));
      break;
    }
    for (const item of failed) droppedByMinUnit.add(item.name);
    alive = alive.filter((item) => !failed.includes(item));
  }
  explorers.forEach((item) => {
    const raw = exploreAmount.get(item.name) ?? 0;
    const weight = exploreWeightOf(item);
    const priorText = `사전 가중 ${(item.prior ?? 1).toFixed(1)}`;
    const why = item.n === 0
      ? `아직 문의가 없습니다 — 매체 사전값으로만 잽니다(${priorText})`
      : (item.cost ?? 0) > 0
        ? `문의 ${item.n}건 — 착수 판단 보류 구간이라 탐색으로 둡니다(${priorText} · 탐색 가중 ${weight.toFixed(1)})`
        : `문의 ${item.n}건·비용 미입력 — 문의당 비용을 못 재 탐색으로 두되 문의 실적으로 가중 ${weight.toFixed(1)}(${priorText})`;
    rows.push({
      name: item.name, n: item.n, converted: item.converted, floor: item.floor, undecided: item.undecided,
      efficiency: item.efficiency, basis: item.basis, exploreWeight: weight, lastMonth: item.lastMonth, raw, amount: raw, kind: '탐색', why
    });
  });

  // 제약 ① 한 달에 옮길 수 있는 폭. ② 최소 단위에 못 미치면 켜지 않는다.
  let heldByMinUnit = 0;
  let heldByMoveRate = 0;
  for (const row of rows) {
    const limitLow = Math.round(row.lastMonth * (1 - rules.moveRate));
    const limitHigh = row.lastMonth > 0 ? Math.round(row.lastMonth * (1 + rules.moveRate)) : row.raw;
    let amount = Math.min(Math.max(row.raw, limitLow), limitHigh);
    const moveCut = Math.max(0, row.raw - amount);
    const floorShare = Math.round(rules.total * rules.minShare);
    const input = live.find((item) => item.name === row.name)!;
    if (droppedByMinUnit.has(row.name) || (amount > 0 && amount < input.minUnit)) {
      heldByMinUnit += Math.max(0, amount);
      amount = 0; row.kind = '제외';
      row.why += row.lastMonth > 0
        ? ` · 최소 단위 ${input.minUnit.toLocaleString('ko-KR')}원에 못 미쳐 이번 달은 쉽니다`
        : ` · 최소 단위 ${input.minUnit.toLocaleString('ko-KR')}원이 필요합니다`;
    } else if (amount > 0 && amount < floorShare && row.kind === '활용') {
      amount = floorShare; row.kind = '유지'; row.why += ' · 최소 잔류만 남깁니다';
    } else {
      heldByMoveRate += moveCut;
    }
    row.amount = Math.max(0, amount);
  }

  const spent = rows.reduce((sum, row) => sum + row.amount, 0);
  const leftover = rules.total - spent;
  if (leftover > 0) {
    // 「왜 남았나」를 뭉뚱그리지 않는다 — 최소 단위·이동률·나머지를 갈라 적는다.
    // 🔴 최소 단위에 걸린 매체를 뺀 몫은 남은 탐색 매체가 이미 나눠 가졌다. 그러니 그 이름을
    //    남은 돈의 사유로 적는 것은 실제로 **아무도 못 받은 몫이 있을 때뿐**이다.
    const placedExplore = [...exploreAmount.values()].reduce((sum, value) => sum + value, 0);
    const unplacedExplore = Math.max(0, explorePool - placedExplore);
    const minUnitHold = unplacedExplore + heldByMinUnit;
    const moveHold = Math.round(heldByMoveRate);
    const parts: string[] = [];
    if (minUnitHold > 0 && droppedByMinUnit.size) parts.push(`최소 단위를 못 채운 매체(${[...droppedByMinUnit].join('·')})의 몫 ${minUnitHold.toLocaleString('ko-KR')}원`);
    else if (minUnitHold > 0) parts.push(`탐색에 넣을 매체가 없어 뜬 ${minUnitHold.toLocaleString('ko-KR')}원`);
    if (moveHold > 0) parts.push(`이동률 상한에 걸린 ${moveHold.toLocaleString('ko-KR')}원`);
    const rest = leftover - minUnitHold - moveHold;
    if (Math.abs(rest) >= 1) parts.push(`나머지 ${Math.abs(rest).toLocaleString('ko-KR')}원은 최소 잔류·반올림 조정분`);
    notes.push(`${leftover.toLocaleString('ko-KR')}원이 남았습니다 — ${parts.length ? parts.join(' · ') : '제약에 걸려 더 넣을 곳이 없습니다'}.`);
  }
  if (leftover < 0) notes.push('제약을 맞추다 예산을 넘었습니다. 최소 단위가 큰 매체를 꺼 주세요.');
  rows.sort((left, right) => right.amount - left.amount || left.name.localeCompare(right.name));
  return { total: rules.total, exploreBudget, useBudget, rows, leftover, notes };
}

// ── 예산 페이스 ─────────────────────────────────────────────────
// 「이번 달 예산을 빠르게 쓰고 있나」는 남은 돈이 아니라 **오늘까지 썼어야 할 돈**과
// 비교해야 답이 나온다. 달의 며칠째인지를 같이 받는 이유다.

export type Pacing = {
  /** 오늘까지 썼어야 할 돈(예산 × 경과일/총일수). */
  idealToDate: number;
  /** 이 속도로 끝까지 갔을 때 달 전체 지출. 경과일이 0이면 계산하지 않는다(null). */
  projected: number | null;
  /** 이상선 대비 ±15% 밖이면 under·over. */
  status: 'under' | 'on' | 'over';
};

export function pacing(budget: number, spent: number, daysElapsed: number, daysInMonth: number): Pacing {
  const days = Math.max(1, Math.round(Number(daysInMonth) || 0));
  const elapsed = Math.min(Math.max(Math.round(Number(daysElapsed) || 0), 0), days);
  const total = Math.max(0, Number(budget) || 0);
  const used = Math.max(0, Number(spent) || 0);
  const idealToDate = Math.round((total * elapsed) / days);
  const projected = elapsed > 0 ? Math.round((used / elapsed) * days) : null;
  // 이상선이 0원인 구간(예산 0 또는 달 첫날)은 비율을 만들 수 없다. 쓴 돈이 있으면 over 다.
  const status: Pacing['status'] = idealToDate <= 0
    ? (used > 0 ? 'over' : 'on')
    : used < idealToDate * 0.85 ? 'under' : used > idealToDate * 1.15 ? 'over' : 'on';
  return { idealToDate, projected, status };
}

// ── 톰슨 표집 배분 ───────────────────────────────────────────────
// 「어느 매체에 더 걸까」를 관측 비율로 정하면 2건 중 1건이 100% 를 이긴다.
// 각 매체의 성공률을 Beta 사후분포에서 뽑아 **이길 확률**로 비중을 만든다.
// 표본이 얇으면 사후가 넓어 자연히 비중이 흩어진다 — 확신을 지어내지 않는다.

/** mulberry32 — 같은 씨앗이면 같은 수열. 시험에서 값을 잠글 수 있어야 한다. */
export function mulberry32(seed: number): () => number {
  let state = Math.trunc(seed) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Box-Muller. 감마 표집이 쓰는 표준정규. */
function normalSample(rand: () => number): number {
  const u = Math.max(rand(), Number.MIN_VALUE);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}

/** Marsaglia-Tsang 감마 표집. Beta 를 감마 둘로 만든다. */
function gammaSample(rand: () => number, shape: number): number {
  if (shape < 1) return gammaSample(rand, shape + 1) * Math.pow(Math.max(rand(), Number.MIN_VALUE), 1 / shape);
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (let guard = 0; guard < 1000; guard++) {
    let x = 0; let v = 0;
    do { x = normalSample(rand); v = 1 + c * x; } while (v <= 0);
    v = v * v * v;
    const u = rand();
    if (u < 1 - 0.0331 * x * x * x * x) return d * v;
    if (Math.log(Math.max(u, Number.MIN_VALUE)) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
  return d;
}

function betaSample(rand: () => number, alpha: number, beta: number): number {
  const left = gammaSample(rand, alpha);
  const right = gammaSample(rand, beta);
  const total = left + right;
  return total > 0 ? left / total : 0.5;
}

export type ThompsonArm = { label: string; successes: number; trials: number };
export type ThompsonShare = { label: string; share: number; mean: number; low: number; high: number };

/**
 * 매체별 비중. 각 회차에서 Beta(1+성공, 1+실패) 표본이 가장 큰 매체가 이기고,
 * 이긴 횟수의 비율이 그 매체의 몫이 된다.
 *
 * 🔴 바닥 `floor` 를 먼저 깔고 나머지를 나눈다. 한 번도 써 보지 않은 매체가
 *    0% 로 굳으면 영원히 표본이 쌓이지 않는다(allocateBudget 의 탐색 몫과 같은 이유).
 *    후보가 많아 바닥 합이 1을 넘으면 바닥은 동일 배분까지만 내려 쓴다.
 */
export function thompsonShare(arms: ThompsonArm[], draws = 2000, floor = 0.1, seed = 20260913): ThompsonShare[] {
  const clean = arms.filter((arm) => arm && typeof arm.label === 'string');
  if (!clean.length) return [];
  const rounds = Math.min(Math.max(Math.round(draws) || 0, 1), 20_000);
  const rand = mulberry32(seed);
  const successes = clean.map((arm) => Math.max(0, Math.min(Math.round(arm.successes) || 0, Math.max(0, Math.round(arm.trials) || 0))));
  const trials = clean.map((arm) => Math.max(0, Math.round(arm.trials) || 0));
  const alpha = successes.map((value) => 1 + value);
  const beta = trials.map((value, index) => 1 + value - successes[index]!);
  const wins = clean.map(() => 0);
  const samples = clean.map(() => [] as number[]);
  for (let round = 0; round < rounds; round++) {
    let best = 0; let bestValue = -Infinity;
    for (let index = 0; index < clean.length; index++) {
      const value = betaSample(rand, alpha[index]!, beta[index]!);
      samples[index]!.push(value);
      if (value > bestValue) { bestValue = value; best = index; }
    }
    wins[best] = wins[best]! + 1;
  }
  const base = Math.min(Math.max(floor, 0), 1 / clean.length);
  return clean.map((arm, index) => {
    const raw = wins[index]! / rounds;
    const drawn = samples[index]!;
    return {
      label: arm.label,
      share: base + (1 - base * clean.length) * raw,
      mean: drawn.reduce((sum, value) => sum + value, 0) / rounds,
      low: quantile(drawn, 0.025) ?? 0,
      high: quantile(drawn, 0.975) ?? 0
    };
  });
}

// ── 매체 반응 모델 (계약 §14.1) ─────────────────────────────────
//
// 「어느 매체에 돈을 더 넣나」에 답하려면 매체마다 **지출이 늘 때 문의가 얼마나 느는가**를
// 알아야 한다. 지출과 문의를 비례로 보면(문의당 비용) 1억을 한 매체에 몰아도 문의가 그만큼
// 는다고 말하게 된다. 실제로는 같은 매체에 돈을 더 넣을수록 한 건을 더 얻기가 비싸진다.
//
//   I_c(s) = a_c · s^b        s = 그 매체의 한 달 지출(원), I = 그 달 그 매체에서 온 문의 수
//
// b 는 체감의 세기다(1 이면 비례, 작을수록 빨리 체감). 마케팅 믹스 모델이 매체 반응을
// 멱함수·로그로 잡는 관행을 그대로 따른다. 기본값 0.65 는 관행 범위 0.5~0.8 의 가운데다 —
// **실측이 아니라 가정**이고, 그 매체의 (지출, 문의) 달이 셋 이상 쌓이면 로그-로그 회귀
// (ln I = ln a + b·ln s)로 갈아 끼운다. 회귀값도 0.3~0.95 로 묶는다: 표본 서너 달로 나온
// 기울기가 1 을 넘으면 「쓸수록 효율이 좋아진다」는 뜻이 되어 예산을 한 곳에 몰아넣는다.

/** 응답 탄력성 기본값. 마케팅 믹스 모델 관행값(0.5~0.8)의 가운데 — 실측이 아니라 가정이다. */
export const RESPONSE_ELASTICITY = 0.65;
/** 회귀로 잰 탄력성의 하한·상한. 얇은 표본이 만든 극단 기울기가 예산을 몰지 않게 묶는다. */
export const RESPONSE_ELASTICITY_MIN = 0.3;
export const RESPONSE_ELASTICITY_MAX = 0.95;
/** 로그-로그 회귀를 시작하는 최소 달 수(linearFit 도 서로 다른 x 셋을 요구한다). */
export const RESPONSE_ELASTICITY_MIN_MONTHS = 3;
/** 한계 ROI 를 보여 주는 단위 — 「1만원 더 넣으면」. */
export const RESPONSE_MARGINAL_STEP = 10_000;
/** 물 채우기 이분법 횟수. 한 회에 λ 구간이 절반이 되므로 24회면 상대오차 2e-6 이다(계약 「반복 ≤ 50」 = 24×2패스). */
export const RESPONSE_SOLVER_ITERATIONS = 24;
/** 반응 곡선 격자 점 수(0 원에서 총예산까지). */
export const RESPONSE_CURVE_POINTS = 21;

/** 한 매체의 한 달치 (지출, 문의). 지출이 0 인 달은 계수를 못 재므로 추정에서 빠진다. */
export type ResponsePoint = { month: string; spend: number; inquiries: number };

export type ResponseChannel = {
  channel: string;
  points: ResponsePoint[];
  /** 매체 종류 사전값(CHANNEL_PRIOR). 지출 기록이 아예 없는 매체의 a 를 잡을 때만 쓴다. */
  prior: number;
  /** 축소추정 착수율(groupConversions 의 shrunk). 문의 → 착수로 가는 값이다. */
  intakeRate: number;
  /** 관측 착수율의 윌슨 구간. 표시용 — 기대 착수에는 점추정 하나만 쓴다(구간을 곱하면 불확실을 두 번 센다). */
  intakeInterval: { low: number | null; high: number | null };
  /** 착수금(avgRetainer). 없으면 매출을 계산하지 않는다. */
  fee: number | null;
  /** 지난 달력 달 지출. 이동률 제약의 기준이다. */
  lastSpend: number;
  /** 이번 달 지금까지 지출. 한계 ROI 와 「현재 대비 증감」의 기준이다. */
  currentSpend: number;
  /** 이 매체를 켤 수 있는 최소 금액. */
  minUnit: number;
};

export type ResponseFit = ResponseChannel & {
  /** 반응 계수. 포트폴리오 어디에도 지출 기록이 없으면 null — 지어내지 않는다. */
  a: number | null;
  aLow: number | null;
  aHigh: number | null;
  b: number;
  /** b 를 이 매체의 자료로 쟀나(false 면 관행값 0.65). */
  bFitted: boolean;
  /** a 를 재는 데 쓴 달 수(지출 > 0 인 달). */
  n: number;
  /** 달이 2개 이하라 포트폴리오 평균 쪽으로 당겼나. */
  shrunk: boolean;
  note: string;
};

const clampElasticity = (value: number): number =>
  Math.min(Math.max(value, RESPONSE_ELASTICITY_MIN), RESPONSE_ELASTICITY_MAX);

/** 기대 문의 a·s^b. 지출이 0 이면 0 건이다. */
export function responseInquiries(a: number, b: number, spend: number): number {
  const money = Math.max(0, Number(spend) || 0);
  return money <= 0 ? 0 : a * Math.pow(money, b);
}

/**
 * 매체별 반응 계수를 잡는다.
 *
 * 🔴 **a 는 평균(I / s^b) 이다.** 총문의 ÷ 총지출^b 로 잡으면 큰 달이 작은 달을 덮는다.
 * 🔴 **달이 둘 이하면 포트폴리오 평균으로 당긴다** — (n·â + k·ā)/(n+k), k 는 착수율 수축과 같은
 *    사전값 강도. 한 달 써 보고 운 좋게 문의 3건이 온 매체가 1등이 되지 않게.
 * 🔴 **지출 기록이 없는 매체는 ā × 매체 사전값**으로만 둔다. 실측이 아니라는 사실을 note 에 적는다.
 * 🔴 **구간은 문의 수의 윌슨 구간에서 온다.** 그 매체의 문의가 전체 문의 중 몇 건인지를 윌슨으로
 *    잡고(건수가 적을수록 넓다) 그 비율을 a 에 그대로 곱한다. 전체 문의가 0 건이면 구간은 없다(null).
 */
export function fitChannelResponses(
  channels: ResponseChannel[],
  options: { defaultB?: number | undefined; priorStrength: number }
): ResponseFit[] {
  const defaultB = clampElasticity(Number(options.defaultB ?? RESPONSE_ELASTICITY) || RESPONSE_ELASTICITY);
  const strength = Math.max(0, Number(options.priorStrength) || 0);
  const staged = channels.map((channel) => {
    const usable = channel.points.filter((point) =>
      Number.isFinite(point.spend) && point.spend > 0 && Number.isFinite(point.inquiries) && point.inquiries >= 0);
    const positive = usable.filter((point) => point.inquiries > 0);
    const regression = positive.length >= RESPONSE_ELASTICITY_MIN_MONTHS
      ? linearFit(positive.map((point) => [Math.log(point.spend), Math.log(point.inquiries)] as const))
      : null;
    const b = regression ? clampElasticity(regression.slope) : defaultB;
    const denominator = usable.reduce((sum, point) => sum + Math.pow(point.spend, b), 0);
    const rawA = usable.length
      ? usable.reduce((sum, point) => sum + point.inquiries / Math.pow(point.spend, b), 0) / usable.length
      : null;
    const inquiries = usable.reduce((sum, point) => sum + point.inquiries, 0);
    return { channel, usable, positive, b, bFitted: regression !== null, rawA, denominator, inquiries };
  });
  const withData = staged.filter((row) => row.rawA !== null);
  // 포트폴리오 평균 a — 「평균짜리 매체 한 곳」이다. 수축과 사전값 경로가 모두 이 값을 쓴다.
  const portfolio = withData.length
    ? withData.reduce((sum, row) => sum + (row.rawA as number), 0) / withData.length
    : null;
  const inquiriesTotal = staged.reduce((sum, row) => sum + row.inquiries, 0);

  return staged.map((row) => {
    const n = row.usable.length;
    let a: number | null = null;
    let shrunk = false;
    if (n === 0) a = portfolio === null ? null : portfolio * row.channel.prior;
    else if (n <= 2 && portfolio !== null) { a = (n * (row.rawA as number) + strength * portfolio) / (n + strength); shrunk = true; }
    else a = row.rawA;

    let aLow: number | null = null;
    let aHigh: number | null = null;
    if (a !== null && n > 0 && inquiriesTotal > 0 && row.denominator > 0) {
      const share = wilson(row.inquiries, inquiriesTotal);
      if (row.inquiries > 0 && share.rate !== null && share.rate > 0 && share.low !== null && share.high !== null) {
        aLow = a * (share.low / share.rate);
        aHigh = a * (share.high / share.rate);
      } else if (share.high !== null) {
        // 돈은 썼는데 문의가 0 건이면 곱할 비율이 없다. 「많아야 몇 건까지 가능했나」의 윌슨
        // 상한을 지출로 되돌려 위쪽만 세운다.
        aLow = 0;
        aHigh = (share.high * inquiriesTotal) / row.denominator;
      }
    }

    const reasons: string[] = [];
    if (a === null) reasons.push('어느 매체에도 지출 기록이 없어 반응 계수를 잡지 못했습니다');
    else if (n === 0) reasons.push(`지출 기록이 없어 매체 사전값 ${row.channel.prior} 로만 잡은 값입니다(실측 아님)`);
    else if (shrunk) reasons.push(`지출 달이 ${n}개뿐이라 전체 평균 쪽으로 당겨 잡았습니다`);
    else reasons.push(`지출 달 ${n}개로 잡았습니다`);
    reasons.push(row.bFitted
      ? `체감 b=${row.b.toFixed(2)} 는 이 매체의 ${row.positive.length}개 달을 로그-로그 회귀로 잰 값입니다`
      : `체감 b=${row.b.toFixed(2)} 는 관행값입니다(문의가 있는 지출 달 ${RESPONSE_ELASTICITY_MIN_MONTHS}개가 모이면 실측으로 바꿉니다)`);
    if (n > 0 && row.inquiries === 0) {
      reasons.push('지출은 있는데 이 경로로 접수된 문의가 0건입니다 — 매체가 안 먹혔거나 문의 표에 경로를 안 적었을 수 있습니다(확인 필요)');
    }
    if (aLow === null && a !== null) {
      reasons.push(n === 0 ? '지출 점이 없어 구간은 만들지 않았습니다' : '문의 표본이 없어 구간은 만들지 않았습니다');
    }

    return {
      ...row.channel,
      a, aLow, aHigh, b: row.b, bFitted: row.bFitted, n, shrunk,
      note: `${reasons.join('. ')}.`
    };
  });
}

export type ResponseBand = { low: number | null; mid: number | null; high: number | null };
export type ResponseOutcome = {
  spend: number;
  inquiries: ResponseBand;
  intakes: ResponseBand;
  /** 착수금을 모르면 null — 매출을 0 으로 적지 않는다. */
  revenue: ResponseBand | null;
  marginal: { inquiriesPer10k: number | null; revenuePer10k: number | null };
};

/**
 * 한 매체에 s 원을 넣었을 때의 기대치.
 *
 * 🔴 한계 ROI 는 도함수가 아니라 **1만원 구간의 차이**로 잰다. s=0 에서 a·b·s^(b−1) 은
 *    무한대라 화면에 적을 수 없고, 사무소가 읽는 문장도 「1만원 더 넣으면 문의 +x」라 구간이 맞다.
 */
export function responseOutcome(fit: ResponseFit, spend: number): ResponseOutcome {
  const money = Math.max(0, Math.round(Number(spend) || 0));
  const at = (coefficient: number | null): number | null =>
    coefficient === null ? null : responseInquiries(coefficient, fit.b, money);
  const inquiries: ResponseBand = { low: at(fit.aLow), mid: at(fit.a), high: at(fit.aHigh) };
  const scale = (band: ResponseBand, factor: number): ResponseBand => ({
    low: band.low === null ? null : band.low * factor,
    mid: band.mid === null ? null : band.mid * factor,
    high: band.high === null ? null : band.high * factor
  });
  const intakes = scale(inquiries, fit.intakeRate);
  const revenue = fit.fee === null ? null : scale(intakes, fit.fee);
  const step = fit.a === null ? null
    : fit.a * (Math.pow(money + RESPONSE_MARGINAL_STEP, fit.b) - Math.pow(money, fit.b));
  return {
    spend: money, inquiries, intakes, revenue,
    marginal: {
      inquiriesPer10k: step,
      revenuePer10k: step === null || fit.fee === null ? null : step * fit.intakeRate * fit.fee
    }
  };
}

export type ResponseAllocationRules = {
  budget: number;
  /** 지난달 대비 움직일 수 있는 폭. 지난달 지출이 0 인 매체에는 걸리지 않는다. */
  moveRate: number;
  /** 탐색 몫 비율(marketingLimits.exploreShare). 기록 없는 매체의 바닥을 만드는 데 쓴다. */
  exploreShare: number;
  /** 탐색 매체 한 곳이 받는 탐색 몫의 바닥(기본 10% — allocateBudget 과 같은 관행). */
  exploreFloorShare?: number | undefined;
  /** 이 매체들은 사용자가 정한 금액으로 고정한다(슬라이더 잠금). */
  lock?: string[] | undefined;
  /** 사용자가 직접 넣은 배분. 있으면 같은 모양으로 함께 계산해 비교한다. */
  spends?: Record<string, number> | undefined;
};

export type ResponseAllocationRow = ResponseOutcome & {
  channel: string;
  locked: boolean;
  delta: { vsLast: number; vsCurrent: number };
  why: string;
};

export type ResponseTotals = {
  spend: number;
  inquiries: number | null;
  intakes: number | null;
  revenue: number | null;
  /** 매출 ÷ 지출. 착수금을 모르면 null. */
  roi: number | null;
};

export type ResponseAllocation = {
  budget: number;
  optimal: ResponseAllocationRow[];
  totals: ResponseTotals;
  custom: ResponseAllocationRow[] | null;
  customTotals: ResponseTotals | null;
  curves: Array<{ channel: string; grid: Array<{ spend: number; inquiries: number | null; revenue: number | null }> }>;
  /** 반응 계수를 하나도 못 잡았다(지출 기록 0). 화면은 배분 대신 그 사실을 말해야 한다. */
  coldStart: boolean;
  notes: string[];
};

type SolverItem = {
  key: string; weight: number; b: number; lo: number; hi: number;
  minUnit: number; snappable: boolean; fixed: boolean; why: string;
};

/**
 * 한계수익을 같게 맞추는 물 채우기.
 *
 * 체감 멱함수에서 dR/ds = w·b·s^(b−1) 이므로 「모든 매체의 한계수익이 같다(=λ)」는 조건은
 * s = (w·b/λ)^(1/(1−b)) 다. λ 를 올리면 합계가 줄어드니 λ 를 이분법으로 찾아 합계를 예산에 맞춘다.
 * 상·하한(이동률·탐색 바닥)은 그 자리에서 잘라 넣는다 — 잘린 매체는 한계수익이 같지 않아도
 * 제약이 이긴 것이라 최적이다(KKT 조건).
 */
function waterFill(items: SolverItem[], budget: number, iterations: number): number[] {
  // 🔴 가중을 가장 큰 값으로 나눠 단위를 없앤다. 최적해는 가중에 같은 수를 곱해도 그대로지만
  //    (λ 도 같이 곱해진다), 정규화하지 않으면 착수금 유무처럼 **전 매체에 같은 상수**가 곱해질 때
  //    이분 구간이 달라져 답이 몇 원씩 흔들린다. 같은 자료는 같은 답이어야 한다.
  const scale = Math.max(...items.map((item) => item.weight), 0);
  const weightOf = (item: SolverItem): number => (scale > 0 ? item.weight / scale : 0);
  const spendAt = (lambda: number): number[] => items.map((item) => {
    if (item.fixed || !(weightOf(item) > 0) || !(item.hi > item.lo)) return item.lo;
    const ideal = Math.pow((weightOf(item) * item.b) / lambda, 1 / (1 - item.b));
    return Math.min(Math.max(ideal, item.lo), item.hi);
  });
  const sum = (values: number[]): number => values.reduce((total, value) => total + value, 0);
  const floorTotal = sum(items.map((item) => item.lo));
  const capTotal = sum(items.map((item) => (item.fixed ? item.lo : item.hi)));
  if (budget <= floorTotal || capTotal <= floorTotal) return items.map((item) => item.lo);
  if (budget >= capTotal) return items.map((item) => (item.fixed ? item.lo : item.hi));
  let low = 1e-12;
  let high = Math.max(...items.map((item) => weightOf(item) * item.b), 1) * 10;
  for (let step = 0; step < iterations; step++) {
    // λ 는 자릿수가 크게 벌어져 로그 축에서 반씩 좁힌다.
    const middle = Math.exp((Math.log(low) + Math.log(high)) / 2);
    if (sum(spendAt(middle)) > budget) low = middle; else high = middle;
  }
  return spendAt(Math.exp((Math.log(low) + Math.log(high)) / 2));
}

/** 원 단위로 떨어뜨리고 합계를 예산에 정확히 맞춘다. 상·하한을 넘기지 않는다. */
function settleWon(values: number[], items: SolverItem[], budget: number): number[] {
  const amounts = values.map((value) => Math.floor(Math.max(0, value)));
  let rest = Math.round(budget - amounts.reduce((sum, value) => sum + value, 0));
  const order = values
    .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((left, right) => right.fraction - left.fraction || left.index - right.index);
  const rotate = (entry: { index: number; fraction: number }): void => { order.splice(order.indexOf(entry), 1); order.push(entry); };
  while (rest > 0) {
    const target = order.find(({ index }) => !items[index]!.fixed && amounts[index]! + 1 <= items[index]!.hi);
    if (!target) break;
    amounts[target.index] = amounts[target.index]! + 1; rotate(target); rest -= 1;
  }
  while (rest < 0) {
    const target = order.find(({ index }) => !items[index]!.fixed && amounts[index]! - 1 >= items[index]!.lo);
    if (!target) break;
    amounts[target.index] = amounts[target.index]! - 1; rotate(target); rest += 1;
  }
  return amounts;
}

function totalsOf(rows: ResponseAllocationRow[]): ResponseTotals {
  const add = (pick: (row: ResponseAllocationRow) => number | null): number | null => {
    if (!rows.length) return null;
    let sum = 0;
    for (const row of rows) { const value = pick(row); if (value === null) return null; sum += value; }
    return sum;
  };
  const spend = rows.reduce((sum, row) => sum + row.spend, 0);
  const revenue = add((row) => row.revenue?.mid ?? null);
  return {
    spend,
    inquiries: add((row) => row.inquiries.mid),
    intakes: add((row) => row.intakes.mid),
    revenue,
    roi: revenue === null || spend <= 0 ? null : revenue / spend
  };
}

/** 사용자가 직접 민 슬라이더 값을 그대로 평가한다(최적화하지 않는다). */
function evaluateSpends(fits: ResponseFit[], spends: Record<string, number>, locked: Set<string>): ResponseAllocationRow[] {
  return fits.filter((fit) => fit.a !== null).map((fit) => {
    const spend = Math.max(0, Math.round(Number(spends[fit.channel] ?? 0) || 0));
    return {
      ...responseOutcome(fit, spend),
      channel: fit.channel,
      locked: locked.has(fit.channel),
      delta: { vsLast: spend - fit.lastSpend, vsCurrent: spend - fit.currentSpend },
      why: fit.channel in spends ? '적어 넣은 금액입니다.' : '적어 넣지 않아 0원으로 두었습니다.'
    };
  });
}

/**
 * 예산 B 를 매체별로 나눈다. 최대화 대상은 기대 매출 Σ a_c·r_c·fee·s_c^b 이고,
 * 착수금을 모르면 fee 를 빼고 **기대 착수**를 최대화한다 — fee 는 모든 매체에 같은 상수라
 * 배분 자체는 바뀌지 않는다(그래서 착수금이 없어도 「어디에 넣나」의 답은 나온다).
 *
 * 제약
 *   · Σ s_c = B
 *   · s_c ∈ {0} ∪ [minUnit_c, ∞)                — 켤 수 없는 금액을 배분하지 않는다
 *   · |s_c − last_c| ≤ moveRate·last_c(기록 있을 때) — 노이즈에 예산이 출렁이지 않게
 *   · 기록 없는 매체 ≥ 탐색몫 × 10%               — 안 써 본 매체가 영영 0 이 되지 않게
 */
export function simulateResponseAllocation(fits: ResponseFit[], rules: ResponseAllocationRules): ResponseAllocation {
  const notes: string[] = [];
  const budget = Math.max(0, Math.round(Number(rules.budget) || 0));
  const moveRate = Math.min(Math.max(Number(rules.moveRate) || 0, 0), 1);
  const exploreShare = Math.min(Math.max(Number(rules.exploreShare) || 0, 0), 1);
  const exploreFloorShare = Math.min(Math.max(Number(rules.exploreFloorShare ?? EXPLORE_FLOOR_SHARE) || 0, 0), 1);
  const locked = new Set(rules.lock ?? []);
  const modelled = fits.filter((fit) => fit.a !== null);
  const curves = modelled.map((fit) => ({
    channel: fit.channel,
    grid: Array.from({ length: RESPONSE_CURVE_POINTS }, (_unused, index) => {
      const spend = Math.round((budget * index) / (RESPONSE_CURVE_POINTS - 1));
      const outcome = responseOutcome(fit, spend);
      return { spend, inquiries: outcome.inquiries.mid, revenue: outcome.revenue?.mid ?? null };
    })
  }));
  const custom = rules.spends ? evaluateSpends(fits, rules.spends, locked) : null;

  if (!modelled.length) {
    notes.push('매체별 지출 기록이 하나도 없어 반응 곡선을 만들지 못했습니다. 먼저 「채널 비용」에 달마다 쓴 돈을 적어 주세요.');
    return {
      budget, optimal: [], totals: totalsOf([]), custom, customTotals: custom ? totalsOf(custom) : null,
      curves, coldStart: true, notes
    };
  }
  if (budget <= 0) notes.push('총예산이 0원이라 나눌 돈이 없습니다. 기준값 화면에서 월 예산을 적어 주세요.');

  const exploreFloor = Math.round(budget * exploreShare * exploreFloorShare);
  const items: SolverItem[] = modelled.map((fit) => {
    if (locked.has(fit.channel)) {
      const pinned = Math.max(0, Math.round(Number(rules.spends?.[fit.channel] ?? fit.currentSpend) || 0));
      return { key: fit.channel, weight: 0, b: fit.b, lo: pinned, hi: pinned, minUnit: fit.minUnit, snappable: false, fixed: true, why: '잠가 둔 금액 그대로입니다.' };
    }
    const weight = (fit.a as number) * fit.intakeRate * (fit.fee ?? 1);
    if (fit.lastSpend > 0) {
      const lo = Math.max(0, Math.round(fit.lastSpend * (1 - moveRate)));
      const hi = Math.max(lo, Math.round(fit.lastSpend * (1 + moveRate)));
      return { key: fit.channel, weight, b: fit.b, lo, hi, minUnit: fit.minUnit, snappable: false, fixed: false, why: `지난달 ${fit.lastSpend.toLocaleString('ko-KR')}원 대비 ±${Math.round(moveRate * 100)}% 안에서 움직였습니다.` };
    }
    if (fit.n === 0) {
      // 안 써 본 매체. 탐색 바닥을 깔되, 그 바닥이 매체의 최소 집행 단위에 못 미치면 켤 수가 없다.
      if (exploreFloor >= fit.minUnit && exploreFloor > 0) {
        return { key: fit.channel, weight, b: fit.b, lo: Math.min(exploreFloor, budget), hi: budget, minUnit: fit.minUnit, snappable: false, fixed: false, why: `기록이 없어 탐색 바닥 ${exploreFloor.toLocaleString('ko-KR')}원 이상으로 두었습니다.` };
      }
      notes.push(`${fit.channel}: 최소 집행 ${fit.minUnit.toLocaleString('ko-KR')}원이라 탐색 바닥 ${exploreFloor.toLocaleString('ko-KR')}원으로는 켤 수 없습니다 — 예산이나 탐색 비율을 올려야 시험해 볼 수 있습니다.`);
      return { key: fit.channel, weight, b: fit.b, lo: 0, hi: budget, minUnit: fit.minUnit, snappable: true, fixed: false, why: '기록이 없고 탐색 바닥이 최소 집행 단위에 못 미칩니다.' };
    }
    return { key: fit.channel, weight, b: fit.b, lo: 0, hi: budget, minUnit: fit.minUnit, snappable: true, fixed: false, why: '한계수익이 같아지는 지점까지 넣었습니다.' };
  });

  const lockedTotal = items.filter((item) => item.fixed).reduce((sum, item) => sum + item.lo, 0);
  if (lockedTotal > budget) notes.push(`잠근 금액 합(${lockedTotal.toLocaleString('ko-KR')}원)이 총예산을 넘어 나머지 매체에 줄 돈이 없습니다.`);
  const floorTotal = items.reduce((sum, item) => sum + item.lo, 0);
  if (floorTotal > budget) {
    // 바닥 합이 예산을 넘으면 규칙대로 되는 답이 없다. 고정분을 뺀 나머지 바닥을 비례로 줄여 답을 만들고 그 사실을 적는다.
    const free = items.filter((item) => !item.fixed);
    const freeFloor = free.reduce((sum, item) => sum + item.lo, 0);
    const room = Math.max(0, budget - lockedTotal);
    const ratio = freeFloor > 0 ? room / freeFloor : 0;
    for (const item of free) { item.lo = Math.floor(item.lo * ratio); item.hi = Math.max(item.lo, Math.min(item.hi, room)); }
    notes.push('매체별 최소 금액의 합이 총예산보다 커서 하한을 비율대로 줄였습니다. 예산을 올리거나 매체를 줄여야 규칙대로 집행할 수 있습니다.');
  }

  let spends = waterFill(items, budget, RESPONSE_SOLVER_ITERATIONS);
  // 최소 집행 단위에 못 미치는 금액은 켤 수 없는 돈이다. 끄거나(0) 올리고(minUnit) 한 번 더 나눈다.
  let snapped = false;
  items.forEach((item, index) => {
    if (item.fixed || !item.snappable) return;
    const value = spends[index]!;
    if (value <= 0 || value >= item.minUnit) return;
    const target = value >= item.minUnit / 2 ? item.minUnit : 0;
    item.fixed = true; item.lo = target; item.hi = target; snapped = true;
    item.why = target === 0
      ? `최소 집행 ${item.minUnit.toLocaleString('ko-KR')}원에 못 미쳐 이번 달은 끕니다.`
      : `계산값이 최소 집행 ${item.minUnit.toLocaleString('ko-KR')}원에 못 미쳐 최소 단위로 올렸습니다.`;
  });
  if (snapped) spends = waterFill(items, budget, RESPONSE_SOLVER_ITERATIONS);
  // 두 번째 배분에서 다시 최소 단위 아래로 떨어진 매체는 더 돌리지 않고 그 자리에서 끈다(반복 ≤ 50).
  items.forEach((item, index) => {
    if (item.fixed || !item.snappable) return;
    const value = spends[index]!;
    if (value > 0 && value < item.minUnit) {
      item.fixed = true; item.lo = 0; item.hi = 0; spends[index] = 0;
      item.why = `최소 집행 ${item.minUnit.toLocaleString('ko-KR')}원에 못 미쳐 끕니다.`;
    }
  });
  const amounts = settleWon(spends, items, budget);
  const leftover = budget - amounts.reduce((sum, value) => sum + value, 0);
  if (leftover !== 0) {
    notes.push(`제약(최소 집행 단위·이동률) 때문에 ${Math.abs(leftover).toLocaleString('ko-KR')}원이 ${leftover > 0 ? '남았습니다' : '넘었습니다'}.`);
  }

  const optimal = modelled.map((fit, index) => {
    const item = items[index]!;
    const spend = amounts[index]!;
    return {
      ...responseOutcome(fit, spend),
      channel: fit.channel,
      locked: locked.has(fit.channel),
      delta: { vsLast: spend - fit.lastSpend, vsCurrent: spend - fit.currentSpend },
      why: item.why
    };
  });
  return {
    budget, optimal, totals: totalsOf(optimal), custom, customTotals: custom ? totalsOf(custom) : null,
    curves, coldStart: false, notes
  };
}
