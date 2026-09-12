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
