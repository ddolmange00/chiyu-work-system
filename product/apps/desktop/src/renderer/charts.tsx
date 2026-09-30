// 분석 화면의 그림 — 라이브러리 없이 SVG 로 그린다.
//
// 모든 그림이 지키는 것
//   · 제목 아래에 「무엇을 어떻게 셌나(정의)」와 표본 수 n 을 적는다.
//   · 표본이 없으면 빈 그림 대신 이유를 적고, 표본이 적으면 「판단 보류」를 붙인다.
//   · 색만으로 뜻을 나르지 않는다 — 값과 이름을 글자로 함께 둔다.
//   · 「표로 보기」를 열면 같은 값을 표로 읽을 수 있다(화면 읽기 프로그램도 같다).
import { useId, useState, type ReactNode } from 'react';

export const CHART_INK = ['#218269', '#4b8d82', '#6db9a8', '#bd8a35', '#b2554c', '#9aa8a4', '#315c57'];

export type Interval = { k: number; n: number; rate: number | null; low: number | null; high: number | null };

export const fmtNum = (value: number | null | undefined, digits = 0) =>
  value === null || value === undefined || !Number.isFinite(value) ? '—' : value.toLocaleString('ko-KR', { maximumFractionDigits: digits, minimumFractionDigits: digits });
export const fmtPct = (value: number | null | undefined, digits = 0) =>
  value === null || value === undefined || !Number.isFinite(value) ? '—' : `${(value * 100).toFixed(digits)}%`;
export function fmtWon(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  if (abs >= 100_000_000) return `${(value / 100_000_000).toFixed(abs >= 1_000_000_000 ? 0 : 1)}억원`;
  if (abs >= 10_000) return `${Math.round(value / 10_000).toLocaleString('ko-KR')}만원`;
  return `${Math.round(value).toLocaleString('ko-KR')}원`;
}
/** 눈금용 짧은 수 — 1만 이상은 「16만」처럼. */
export function fmtCompact(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  if (abs >= 100_000_000) return `${fmtNum(value / 100_000_000, abs >= 1_000_000_000 ? 0 : 1)}억`;
  if (abs >= 10_000) return `${fmtNum(value / 10_000, abs >= 100_000 ? 0 : 1)}만`;
  return fmtNum(value, abs < 10 ? 1 : 0);
}
export const fmtInterval = (rate: Interval) =>
  rate.rate === null ? '—' : `${fmtPct(rate.rate)} (${fmtPct(rate.low)}~${fmtPct(rate.high)})`;

/** 구간 폭이 넓으면 판단 보류. 분석 모듈의 undecided 와 같은 기준(폭 0.5). */
export const isUndecided = (rate: Interval) => rate.low === null || rate.high === null || rate.high - rate.low > 0.5;

// ── 틀 ──────────────────────────────────────────────────────────

export function ChartFrame({ title, definition, n, badge, children, table, footnote, className }: {
  title: string; definition: string; n?: number | null; badge?: ReactNode; children: ReactNode;
  table?: { head: string[]; rows: ReactNode[][] }; footnote?: ReactNode; className?: string;
}) {
  return <figure className={`chart-frame${className ? ` ${className}` : ''}`}>
    <figcaption className="chart-head">
      <div><h3>{title}</h3><p>{definition}</p></div>
      <div className="chart-badges">{n !== undefined && n !== null && <span className="chart-n">n = {fmtNum(n)}</span>}{badge}</div>
    </figcaption>
    <div className="chart-body">{children}</div>
    {footnote && <div className="chart-foot">{footnote}</div>}
    {table && table.rows.length > 0 && <details className="chart-table"><summary>표로 보기</summary>
      <div className="table-scroll"><table><thead><tr>{table.head.map((cell) => <th key={cell}>{cell}</th>)}</tr></thead>
        <tbody>{table.rows.map((row, index) => <tr key={index}>{row.map((cell, at) => <td key={at} className={at ? 'num' : ''}>{cell}</td>)}</tr>)}</tbody></table></div>
    </details>}
  </figure>;
}

export function ChartEmpty({ title, reason }: { title: string; reason: string }) {
  return <div className="chart-empty" role="status"><strong>{title}</strong><p>{reason}</p></div>;
}

export function Undecided({ need }: { need?: number | null }) {
  return <span className="chart-undecided" title="95% 구간이 넓어 결론을 내지 않습니다">판단 보류{need ? ` · 약 ${fmtNum(need)}건 더` : ''}</span>;
}

// ── 공통 축 ─────────────────────────────────────────────────────

type Scale = (value: number) => number;
const linear = (d0: number, d1: number, r0: number, r1: number): Scale => {
  const span = d1 - d0 || 1;
  return (value) => r0 + ((value - d0) / span) * (r1 - r0);
};
function niceTicks(min: number, max: number, count = 5): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max) || min === max) return [min];
  const raw = (max - min) / count;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((mult) => mult * power).find((value) => value >= raw) ?? raw;
  const ticks: number[] = [];
  for (let value = Math.ceil(min / step) * step; value <= max + step * 1e-9; value += step) ticks.push(Number(value.toFixed(10)));
  return ticks;
}

// ── 도넛 — 구성비 ───────────────────────────────────────────────

export function Donut({ slices, center, format = fmtNum }: {
  slices: Array<{ label: string; value: number }>; center?: { value: string; label: string }; format?: (value: number) => string;
}) {
  const total = slices.reduce((sum, slice) => sum + Math.max(0, slice.value), 0);
  const titleId = useId();
  if (total <= 0) return <ChartEmpty title="나눌 값이 없습니다" reason="이 기간에 셀 값이 없습니다." />;
  const size = 160; const radius = 62; const thickness = 22; const circumference = 2 * Math.PI * radius;
  let offset = 0;
  return <div className="donut">
    <svg viewBox={`0 0 ${size} ${size}`} role="img" aria-labelledby={titleId} className="donut-svg">
      <title id={titleId}>{slices.map((slice) => `${slice.label} ${fmtPct(slice.value / total)}`).join(', ')}</title>
      <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke="var(--surface-sunk, #eef2f1)" strokeWidth={thickness} />
      {slices.map((slice, index) => {
        const length = (Math.max(0, slice.value) / total) * circumference;
        const node = <circle key={slice.label} cx={size / 2} cy={size / 2} r={radius} fill="none" stroke={CHART_INK[index % CHART_INK.length]}
          strokeWidth={thickness} strokeDasharray={`${length} ${circumference - length}`} strokeDashoffset={-offset} transform={`rotate(-90 ${size / 2} ${size / 2})`} />;
        offset += length;
        return node;
      })}
      {center && <><text x={size / 2} y={size / 2 - 2} textAnchor="middle" className="donut-value">{center.value}</text>
        <text x={size / 2} y={size / 2 + 16} textAnchor="middle" className="donut-label">{center.label}</text></>}
    </svg>
    <ul className="chart-legend">{slices.map((slice, index) => <li key={slice.label}>
      <i style={{ background: CHART_INK[index % CHART_INK.length] }} /><span>{slice.label}</span><b>{format(slice.value)}</b><em>{fmtPct(slice.value / total)}</em>
    </li>)}</ul>
  </div>;
}

// ── 산점도·거품그림 + 회귀선 ─────────────────────────────────────

export type Fit = { n: number; slope: number; intercept: number; r2: number; p?: number | null; slopeP?: number | null } | null;

export function Scatter({ points, bubbles, fit, xLabel, yLabel, xFormat = (value) => fmtNum(value, 1), yFormat = (value) => fmtNum(value, 1), height = 240, labelTop }: {
  points?: Array<[number, number]>; bubbles?: Array<{ x: number; y: number; size: number; label: string; tone?: number; detail?: string }>;
  fit?: Fit; xLabel: string; yLabel: string; xFormat?: (value: number) => string; yFormat?: (value: number) => string; height?: number;
  /** 이름을 붙일 원 수(큰 순). 나머지는 마우스를 얹으면 풀이가 뜬다. 겹쳐 읽히지 않는 이름표를 막는다. */
  labelTop?: number;
}) {
  const titleId = useId();
  const all = [...(points ?? []).map(([x, y]) => ({ x, y })), ...(bubbles ?? []).map((bubble) => ({ x: bubble.x, y: bubble.y }))].filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y));
  if (!all.length) return <ChartEmpty title="그릴 점이 없습니다" reason="값이 있는 항목이 없습니다." />;
  const width = 560; const pad = { top: 12, right: 16, bottom: 36, left: 52 };
  const xs = all.map((point) => point.x); const ys = all.map((point) => point.y);
  let [x0, x1] = [Math.min(...xs), Math.max(...xs)]; let [y0, y1] = [Math.min(...ys), Math.max(...ys)];
  if (x0 === x1) { x0 -= 1; x1 += 1; } if (y0 === y1) { y0 -= 1; y1 += 1; }
  const xPad = (x1 - x0) * 0.04; const yPad = (y1 - y0) * 0.08;
  const sx = linear(x0 - xPad, x1 + xPad, pad.left, width - pad.right); const sy = linear(y0 - yPad, y1 + yPad, height - pad.bottom, pad.top);
  const maxSize = Math.max(1, ...(bubbles ?? []).map((bubble) => bubble.size));
  // 큰 원부터 이름을 놓되, 이미 놓은 이름과 겹칠 자리면 건너뛴다(그 원은 마우스를 얹으면 풀이가 뜬다).
  const labelled = new Set<string>();
  const placed: Array<[number, number]> = [];
  for (const bubble of [...(bubbles ?? [])].sort((left, right) => right.size - left.size).slice(0, labelTop ?? (bubbles ?? []).length)) {
    const px = sx(bubble.x); const py = sy(bubble.y);
    if (placed.some(([x, y]) => Math.abs(x - px) < 56 && Math.abs(y - py) < 15)) continue;
    placed.push([px, py]); labelled.add(bubble.label);
  }
  const line = fit ? [x0 - xPad, x1 + xPad].map((x) => [sx(x), sy(fit.intercept + fit.slope * x)] as const) : null;
  return <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-labelledby={titleId} className="chart-svg">
    <title id={titleId}>{`${yLabel} 대 ${xLabel}${fit ? ` · 기울기 ${fmtNum(fit.slope, 3)}, 결정계수 ${fmtNum(fit.r2, 3)}` : ''}`}</title>
    {niceTicks(y0, y1).map((tick) => <g key={`y${tick}`}><line x1={pad.left} x2={width - pad.right} y1={sy(tick)} y2={sy(tick)} className="chart-grid" /><text x={pad.left - 6} y={sy(tick) + 4} textAnchor="end" className="chart-tick">{yFormat(tick)}</text></g>)}
    {niceTicks(x0, x1).map((tick) => <text key={`x${tick}`} x={sx(tick)} y={height - pad.bottom + 16} textAnchor="middle" className="chart-tick">{xFormat(tick)}</text>)}
    <line x1={pad.left} x2={width - pad.right} y1={height - pad.bottom} y2={height - pad.bottom} className="chart-axis" />
    <text x={(pad.left + width - pad.right) / 2} y={height - 4} textAnchor="middle" className="chart-axis-label">{xLabel}</text>
    <text x={12} y={(pad.top + height - pad.bottom) / 2} textAnchor="middle" className="chart-axis-label" transform={`rotate(-90 12 ${(pad.top + height - pad.bottom) / 2})`}>{yLabel}</text>
    {(points ?? []).map(([x, y], index) => <circle key={index} cx={sx(x)} cy={sy(y)} r={2.6} className="chart-dot" />)}
    {(bubbles ?? []).map((bubble, index) => <g key={bubble.label}>
      <circle cx={sx(bubble.x)} cy={sy(bubble.y)} r={6 + 18 * Math.sqrt(bubble.size / maxSize)} fill={CHART_INK[(bubble.tone ?? index) % CHART_INK.length]} fillOpacity={labelled.has(bubble.label) ? 0.3 : 0.16} stroke={CHART_INK[(bubble.tone ?? index) % CHART_INK.length]} strokeWidth={1.2}><title>{bubble.detail ?? bubble.label}</title></circle>
      {labelled.has(bubble.label) && <text x={sx(bubble.x)} y={sy(bubble.y) + 3} textAnchor="middle" className="chart-bubble-label">{bubble.label}</text>}
    </g>)}
    {line && <line x1={line[0]![0]} y1={line[0]![1]} x2={line[1]![0]} y2={line[1]![1]} className="chart-fit" />}
  </svg>;
}

export function FitNote({ fit, xLabel, yLabel }: { fit: Fit; xLabel: string; yLabel: string }) {
  if (!fit) return <p className="chart-note">점이 모자라 회귀식을 내지 않습니다(서로 다른 값 세 개 이상 필요).</p>;
  const p = fit.p ?? fit.slopeP ?? null;
  const weak = fit.r2 < 0.05;
  return <p className="chart-note">
    <b>{yLabel} = {fmtNum(fit.intercept, 3)} {fit.slope < 0 ? '−' : '+'} {fmtNum(Math.abs(fit.slope), 3)} × {xLabel}</b>
    {' · '}R² {fmtNum(fit.r2, 4)}{p !== null ? ` · 기울기 p ${p < 0.001 ? '< 0.001' : fmtNum(p, 3)}` : ''} · n {fmtNum(fit.n)}
    {weak && <em> — 관계가 있어도 거의 설명하지 못합니다(R² 5% 미만).</em>}
  </p>;
}

// ── 로지스틱 곡선 — 근속과 인정률 ─────────────────────────────────

export function LogitCurves({ series }: { series: Array<{ label: string; fit: { b0: number; b1: number } | null; bins: Array<{ years: number; rate: Interval }> }> }) {
  const titleId = useId();
  const usable = series.filter((item) => item.bins.length);
  if (!usable.length) return <ChartEmpty title="그릴 자료가 없습니다" reason="근속이 적힌 판정이 부족합니다." />;
  const width = 560; const height = 240; const pad = { top: 12, right: 16, bottom: 36, left: 44 };
  const xs = usable.flatMap((item) => item.bins.map((bin) => Math.log2(Math.max(bin.years, 1 / 12))));
  const x0 = Math.min(...xs) - 0.3; const x1 = Math.max(...xs) + 0.3;
  const sx = linear(x0, x1, pad.left, width - pad.right); const sy = linear(0, 1, height - pad.bottom, pad.top);
  const yearsTicks = [0.5, 1, 2, 5, 10, 20].filter((value) => Math.log2(value) >= x0 && Math.log2(value) <= x1);
  return <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-labelledby={titleId} className="chart-svg">
    <title id={titleId}>근속 연수에 따른 인정률 — {usable.map((item) => item.label).join(', ')}</title>
    {[0, 0.25, 0.5, 0.75, 1].map((tick) => <g key={tick}><line x1={pad.left} x2={width - pad.right} y1={sy(tick)} y2={sy(tick)} className="chart-grid" /><text x={pad.left - 6} y={sy(tick) + 4} textAnchor="end" className="chart-tick">{fmtPct(tick)}</text></g>)}
    {yearsTicks.map((tick) => <text key={tick} x={sx(Math.log2(tick))} y={height - pad.bottom + 16} textAnchor="middle" className="chart-tick">{tick}년</text>)}
    <text x={(pad.left + width - pad.right) / 2} y={height - 4} textAnchor="middle" className="chart-axis-label">근속 연수(로그 눈금)</text>
    {usable.map((item, index) => {
      const color = CHART_INK[index % CHART_INK.length];
      const curve = item.fit ? Array.from({ length: 40 }, (_unused, step) => { const x = x0 + ((x1 - x0) * step) / 39; return `${step ? 'L' : 'M'}${sx(x).toFixed(1)},${sy(1 / (1 + Math.exp(-(item.fit!.b0 + item.fit!.b1 * x)))).toFixed(1)}`; }).join(' ') : null;
      return <g key={item.label}>
        {curve && <path d={curve} fill="none" stroke={color} strokeWidth={2} />}
        {item.bins.map((bin) => { const x = sx(Math.log2(Math.max(bin.years, 1 / 12))); return <g key={bin.years}>
          {bin.rate.low !== null && bin.rate.high !== null && <line x1={x} x2={x} y1={sy(bin.rate.low)} y2={sy(bin.rate.high)} stroke={color} strokeWidth={1} opacity={0.6} />}
          {bin.rate.rate !== null && <circle cx={x} cy={sy(bin.rate.rate)} r={3} fill={color} />}
        </g>; })}
      </g>;
    })}
  </svg>;
}

// ── 히트맵 — 코호트 ─────────────────────────────────────────────

export function Heatmap({ rows, cols, cell }: { rows: string[]; cols: string[]; cell: (row: string, col: string) => { value: number | null; text: string } }) {
  if (!rows.length) return <ChartEmpty title="코호트가 없습니다" reason="접수된 문의가 없습니다." />;
  return <div className="heatmap" role="table" aria-label="코호트 표">
    <div className="heatmap-row heatmap-head" role="row"><span role="columnheader">접수 달</span>{cols.map((col) => <span key={col} role="columnheader">{col}</span>)}</div>
    {rows.map((row) => <div key={row} className="heatmap-row" role="row"><span role="rowheader">{row}</span>
      {cols.map((col) => { const value = cell(row, col); return <span key={col} role="cell" className="heatmap-cell"
        style={value.value === null ? undefined : { background: `color-mix(in oklab, var(--brand, #218269) ${Math.round(8 + value.value * 62)}%, white)`, color: value.value > 0.55 ? '#fff' : undefined }}>{value.text}</span>; })}
    </div>)}
  </div>;
}

// ── 막대 ────────────────────────────────────────────────────────

export function Bars({ items, format = fmtNum, max, cap }: { items: Array<{ label: string; value: number; note?: string; tone?: 'warn' | 'muted' }>; format?: (value: number) => string; max?: number; cap?: { value: number; label: string } }) {
  const capped = cap && Number.isFinite(cap.value) && cap.value > 0 ? cap : undefined;
  const top = max ?? Math.max(1, ...items.map((item) => item.value), ...(capped ? [capped.value] : []));
  if (!items.length) return <ChartEmpty title="막대가 없습니다" reason="셀 항목이 없습니다." />;
  return <div className={`bars${capped ? ' with-cap' : ''}`} role="list">{items.map((item) => <div key={item.label} className={`bar-row${item.tone ? ` ${item.tone}` : ''}`} role="listitem">
    <span className="bar-label">{item.label}</span>
    <span className="bar-track"><i style={{ width: `${Math.max(item.value > 0 ? 2 : 0, (item.value / top) * 100)}%` }} />{capped && <u className="bar-cap" style={{ left: `${Math.min(100, (capped.value / top) * 100)}%` }} />}</span>
    <b>{format(item.value)}</b>{item.note && <em>{item.note}</em>}
  </div>)}
  {capped && <p className="bar-cap-note"><u />{capped.label}</p>}</div>;
}

/**
 * 꺾은선 — 같은 간격으로 놓인 구간의 값 하나. 최고점만 점으로 짚는다.
 *
 * 그림 안 글자는 값·이름·축·범례뿐이다(해석 문장은 그림 밖에 둔다).
 */
export function Line({ points, xLabel, yLabel, yMax, yFormat = fmtNum, peak, height = 200 }: {
  points: Array<{ label: string; value: number }>;
  xLabel: string; yLabel: string; yMax?: number; yFormat?: (value: number) => string;
  peak?: { label: string; value: number } | null;
  height?: number;
}) {
  const titleId = useId();
  const usable = points.filter((point) => Number.isFinite(point.value));
  if (usable.length < 2) return <ChartEmpty title="그릴 값이 없습니다" reason="선을 그리려면 구간이 둘 이상 있어야 합니다." />;
  const width = 560; const pad = { top: 14, right: 18, bottom: 38, left: 48 };
  const top = yMax ?? Math.max(1, ...usable.map((point) => point.value));
  const sx = linear(0, usable.length - 1, pad.left, width - pad.right);
  const sy = linear(0, top, height - pad.bottom, pad.top);
  const path = usable.map((point, index) => `${index ? 'L' : 'M'}${sx(index).toFixed(1)},${sy(point.value).toFixed(1)}`).join(' ');
  const step = Math.max(1, Math.ceil(usable.length / 6));
  const peakAt = peak ? usable.findIndex((point) => point.label === peak.label) : -1;
  return <><svg viewBox={`0 0 ${width} ${height}`} role="img" aria-labelledby={titleId} className="chart-svg">
    <title id={titleId}>{usable.map((point) => `${point.label} ${yFormat(point.value)}`).join(', ')}</title>
    {niceTicks(0, top, 4).map((tick) => <g key={tick}><line x1={pad.left} x2={width - pad.right} y1={sy(tick)} y2={sy(tick)} className="chart-grid" /><text x={pad.left - 6} y={sy(tick) + 4} textAnchor="end" className="chart-tick">{yFormat(tick)}</text></g>)}
    {usable.map((point, index) => index % step === 0 ? <text key={point.label} x={sx(index)} y={height - pad.bottom + 16} textAnchor="middle" className="chart-tick">{point.label}</text> : null)}
    <line x1={pad.left} x2={width - pad.right} y1={height - pad.bottom} y2={height - pad.bottom} className="chart-axis" />
    <text x={(pad.left + width - pad.right) / 2} y={height - 4} textAnchor="middle" className="chart-axis-label">{xLabel}</text>
    <text x={12} y={(pad.top + height - pad.bottom) / 2} textAnchor="middle" className="chart-axis-label" transform={`rotate(-90 12 ${(pad.top + height - pad.bottom) / 2})`}>{yLabel}</text>
    <path d={path} fill="none" stroke={CHART_INK[0]} strokeWidth={2} />
    {peak && peakAt >= 0 && <><circle cx={sx(peakAt)} cy={sy(peak.value)} r={4} fill={CHART_INK[3]} />
      <text x={sx(peakAt)} y={sy(peak.value) - 9} textAnchor="middle" className="chart-tick">{peak.label}</text></>}
  </svg></>;
}

/**
 * 곡선 — 가로가 숫자인 꺾은선(입찰가→클릭처럼 눈금 간격이 일정하지 않은 값).
 *
 * `Line` 은 구간이 같은 간격으로 놓인 값을 그린다. 입찰가는 100·300·1000처럼 간격이 벌어져
 * 같은 간격으로 그리면 곡선의 기울기가 거짓이 된다 — 여기서는 x 를 값 그대로 놓는다.
 * `rules` 는 세로 점선(지금 값), `mark` 는 짚은 점 하나다.
 * 그림 안 글자는 값·이름·축·범례뿐이다(해석 문장은 그림 밖에 둔다).
 */
export function Curve({ points, xLabel, yLabel, xFormat = fmtCompact, yFormat = fmtNum, rules = [], mark, height = 170 }: {
  points: Array<{ x: number; y: number }>;
  xLabel: string; yLabel: string; xFormat?: (value: number) => string; yFormat?: (value: number) => string;
  rules?: Array<{ x: number; label: string }>;
  mark?: { x: number; y: number } | null;
  height?: number;
}) {
  const titleId = useId();
  const usable = points.filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y)).sort((left, right) => left.x - right.x);
  if (usable.length < 2) return <ChartEmpty title="그릴 값이 없습니다" reason="곡선을 그리려면 점이 둘 이상 있어야 합니다." />;
  const width = 560; const pad = { top: 14, right: 18, bottom: 38, left: 56 };
  const xs = usable.map((point) => point.x);
  const xMin = Math.min(...xs, ...rules.map((rule) => rule.x), ...(mark ? [mark.x] : []));
  const xMax = Math.max(...xs, ...rules.map((rule) => rule.x), ...(mark ? [mark.x] : []));
  const top = Math.max(1, ...usable.map((point) => point.y), ...(mark ? [mark.y] : []));
  const sx = linear(xMin, xMax, pad.left, width - pad.right);
  const sy = linear(0, top, height - pad.bottom, pad.top);
  const path = usable.map((point, index) => `${index ? 'L' : 'M'}${sx(point.x).toFixed(1)},${sy(point.y).toFixed(1)}`).join(' ');
  const step = Math.max(1, Math.ceil(usable.length / 6));
  return <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-labelledby={titleId} className="chart-svg">
    <title id={titleId}>{usable.map((point) => `${xFormat(point.x)} ${yFormat(point.y)}`).join(', ')}</title>
    {niceTicks(0, top, 4).map((tick) => <g key={tick}><line x1={pad.left} x2={width - pad.right} y1={sy(tick)} y2={sy(tick)} className="chart-grid" /><text x={pad.left - 6} y={sy(tick) + 4} textAnchor="end" className="chart-tick">{yFormat(tick)}</text></g>)}
    {usable.map((point, index) => index % step === 0 ? <text key={point.x} x={sx(point.x)} y={height - pad.bottom + 16} textAnchor="middle" className="chart-tick">{xFormat(point.x)}</text> : null)}
    <line x1={pad.left} x2={width - pad.right} y1={height - pad.bottom} y2={height - pad.bottom} className="chart-axis" />
    <text x={(pad.left + width - pad.right) / 2} y={height - 4} textAnchor="middle" className="chart-axis-label">{xLabel}</text>
    <text x={12} y={(pad.top + height - pad.bottom) / 2} textAnchor="middle" className="chart-axis-label" transform={`rotate(-90 12 ${(pad.top + height - pad.bottom) / 2})`}>{yLabel}</text>
    {rules.map((rule) => <g key={`${rule.label}-${rule.x}`}>
      <line x1={sx(rule.x)} x2={sx(rule.x)} y1={pad.top} y2={height - pad.bottom} stroke={CHART_INK[3]} strokeWidth={1} strokeDasharray="4 3" />
      <text x={sx(rule.x)} y={pad.top + 10} textAnchor="middle" className="chart-tick">{rule.label}</text>
    </g>)}
    <path d={path} fill="none" stroke={CHART_INK[0]} strokeWidth={2} />
    {mark && <><circle cx={sx(mark.x)} cy={sy(mark.y)} r={4} fill={CHART_INK[0]} />
      <text x={sx(mark.x)} y={sy(mark.y) - 9} textAnchor="middle" className="chart-value">{yFormat(mark.y)}</text></>}
  </svg>;
}

/**
 * 반응 곡선 여러 개 — 매체마다 「이만큼 쓰면 이만큼 온다」를 한 판에 겹친다(계약 §14.3).
 *
 * 지금 배분한 자리는 채운 점, 최적 배분 자리는 속 빈 점, 구간은 점 위아래 세로선이다.
 * 그림 안 글자는 값·이름·축·범례뿐이다 — 어느 매체가 나은지는 그림 밖에서 말한다.
 */
export function Curves({ series, xLabel, yLabel, xFormat = fmtCompact, yFormat = fmtNum, height = 220 }: {
  series: Array<{
    label: string;
    points: Array<{ x: number; y: number }>;
    at?: { x: number; y: number; low?: number | null; high?: number | null } | null;
    best?: { x: number; y: number } | null;
  }>;
  xLabel: string; yLabel: string; xFormat?: (value: number) => string; yFormat?: (value: number) => string; height?: number;
}) {
  const titleId = useId();
  const lines = series
    .map((line) => ({ ...line, points: line.points.filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y)).sort((left, right) => left.x - right.x) }))
    .filter((line) => line.points.length > 1);
  if (!lines.length) return <ChartEmpty title="곡선을 그리지 못했습니다" reason="매체마다 점이 둘 이상 있어야 곡선이 됩니다." />;
  const width = 560; const pad = { top: 14, right: 18, bottom: 38, left: 58 };
  const xs = lines.flatMap((line) => line.points.map((point) => point.x));
  const ys = lines.flatMap((line) => [
    ...line.points.map((point) => point.y),
    ...(line.at?.high !== null && line.at?.high !== undefined ? [line.at.high] : [])
  ]);
  const sx = linear(Math.min(...xs), Math.max(...xs), pad.left, width - pad.right);
  const top = Math.max(1, ...ys);
  const sy = linear(0, top, height - pad.bottom, pad.top);
  const ticks = niceTicks(Math.min(...xs), Math.max(...xs), 4);
  return <><svg viewBox={`0 0 ${width} ${height}`} role="img" aria-labelledby={titleId} className="chart-svg">
    <title id={titleId}>{lines.map((line) => `${line.label} ${line.at ? `${xFormat(line.at.x)} ${yFormat(line.at.y)}` : `${xFormat(line.points[line.points.length - 1]!.x)} ${yFormat(line.points[line.points.length - 1]!.y)}`}`).join(', ')}</title>
    {niceTicks(0, top, 4).map((tick) => <g key={tick}><line x1={pad.left} x2={width - pad.right} y1={sy(tick)} y2={sy(tick)} className="chart-grid" /><text x={pad.left - 6} y={sy(tick) + 4} textAnchor="end" className="chart-tick">{yFormat(tick)}</text></g>)}
    {ticks.map((tick) => <text key={tick} x={sx(tick)} y={height - pad.bottom + 16} textAnchor="middle" className="chart-tick">{xFormat(tick)}</text>)}
    <line x1={pad.left} x2={width - pad.right} y1={height - pad.bottom} y2={height - pad.bottom} className="chart-axis" />
    <text x={(pad.left + width - pad.right) / 2} y={height - 4} textAnchor="middle" className="chart-axis-label">{xLabel}</text>
    <text x={12} y={(pad.top + height - pad.bottom) / 2} textAnchor="middle" className="chart-axis-label" transform={`rotate(-90 12 ${(pad.top + height - pad.bottom) / 2})`}>{yLabel}</text>
    {lines.map((line, index) => {
      const ink = CHART_INK[index % CHART_INK.length];
      const path = line.points.map((point, at) => `${at ? 'L' : 'M'}${sx(point.x).toFixed(1)},${sy(point.y).toFixed(1)}`).join(' ');
      const low = line.at?.low; const high = line.at?.high;
      return <g key={line.label}>
        <path d={path} fill="none" stroke={ink} strokeWidth={2} />
        {line.at && low !== null && low !== undefined && high !== null && high !== undefined
          && <line x1={sx(line.at.x)} x2={sx(line.at.x)} y1={sy(low)} y2={sy(high)} stroke={ink} strokeWidth={1.5} />}
        {line.at && <circle cx={sx(line.at.x)} cy={sy(line.at.y)} r={4} fill={ink} />}
        {line.best && <circle cx={sx(line.best.x)} cy={sy(line.best.y)} r={5} fill="none" stroke={ink} strokeWidth={2} strokeDasharray="3 2" />}
      </g>;
    })}
  </svg>
  <div className="chart-legend inline">{lines.map((line, index) => <span key={line.label}><i style={{ background: CHART_INK[index % CHART_INK.length] }} />{line.label}</span>)}
    <span className="chart-legend-mark"><i className="dot" />지금 배분</span><span className="chart-legend-mark"><i className="ring" />최적 배분</span></div></>;
}

/** 파레토 — 큰 순 막대 + 누적선. 80% 선을 넘는 데까지가 「몇 가지가 대부분」이다. */
export function Pareto({ items }: { items: Array<{ label: string; count: number; cumulative: number }> }) {
  const titleId = useId();
  if (!items.length) return <ChartEmpty title="기록된 이유가 없습니다" reason="미착수·종료로 바꿀 때 놓친 이유를 고르면 여기에 쌓입니다." />;
  const width = 560; const height = 200; const pad = { top: 12, right: 40, bottom: 44, left: 36 };
  const band = (width - pad.left - pad.right) / items.length; const top = Math.max(...items.map((item) => item.count));
  const sy = linear(0, top, height - pad.bottom, pad.top); const sp = linear(0, 1, height - pad.bottom, pad.top);
  const path = items.map((item, index) => `${index ? 'L' : 'M'}${(pad.left + band * (index + 0.5)).toFixed(1)},${sp(item.cumulative).toFixed(1)}`).join(' ');
  return <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-labelledby={titleId} className="chart-svg">
    <title id={titleId}>{items.map((item) => `${item.label} ${item.count}건`).join(', ')}</title>
    <line x1={pad.left} x2={width - pad.right} y1={sp(0.8)} y2={sp(0.8)} className="chart-ref" /><text x={width - pad.right + 4} y={sp(0.8) + 4} className="chart-tick">80%</text>
    {items.map((item, index) => <g key={item.label}>
      <rect x={pad.left + band * index + band * 0.18} y={sy(item.count)} width={band * 0.64} height={height - pad.bottom - sy(item.count)} className="chart-bar" rx={2} />
      <text x={pad.left + band * (index + 0.5)} y={sy(item.count) - 4} textAnchor="middle" className="chart-value">{item.count}</text>
      <text x={pad.left + band * (index + 0.5)} y={height - pad.bottom + 16} textAnchor="middle" className="chart-tick">{item.label}</text>
    </g>)}
    <path d={path} fill="none" className="chart-cumulative" />
    {items.map((item, index) => <circle key={item.label} cx={pad.left + band * (index + 0.5)} cy={sp(item.cumulative)} r={2.8} className="chart-cumulative-dot" />)}
  </svg>;
}

/** 구간 비교(포리스트) — 점은 관측 비율, 막대는 95% 구간, 속 빈 점은 당겨 잡은 값. */
export function Forest({ rows, reference, referenceLabel }: { rows: Array<{ label: string; rate: Interval; shrunk?: number | null; note?: string }>; reference?: number | null; referenceLabel?: string }) {
  if (!rows.length) return <ChartEmpty title="비교할 묶음이 없습니다" reason="문의가 들어오면 경로별로 나뉩니다." />;
  const sx = (value: number) => `${Math.min(100, Math.max(0, value * 100))}%`;
  return <div className="forest" role="list">
    <div className="forest-axis" aria-hidden="true"><span>0%</span><span>50%</span><span>100%</span></div>
    {rows.map((row) => <div key={row.label} className="forest-row" role="listitem">
      <span className="forest-label">{row.label}<small>n {fmtNum(row.rate.n)}</small></span>
      <span className="forest-track">
        {reference !== undefined && reference !== null && <i className="forest-ref" style={{ left: sx(reference) }} title={referenceLabel} />}
        {row.rate.low !== null && row.rate.high !== null && <i className="forest-ci" style={{ left: sx(row.rate.low), width: `calc(${sx(row.rate.high)} - ${sx(row.rate.low)})` }} />}
        {row.rate.rate !== null && <i className="forest-point" style={{ left: sx(row.rate.rate) }} />}
        {row.shrunk !== undefined && row.shrunk !== null && <i className="forest-shrunk" style={{ left: sx(row.shrunk) }} title="당겨 잡은 값" />}
      </span>
      <span className="forest-value">{fmtInterval(row.rate)}{isUndecided(row.rate) && row.rate.n > 0 && <Undecided />}</span>
    </div>)}
  </div>;
}

/** 달별 두 값(약정·수납) 막대와 비율 선. */
export function DualBars({ months, labels }: { months: Array<{ label: string; a: number; b: number; rate?: number | null }>; labels: [string, string] }) {
  const titleId = useId();
  if (!months.length) return <ChartEmpty title="달별 기록이 없습니다" reason="약정이나 수납이 기록되면 달별로 쌓입니다." />;
  const width = 560; const height = 210; const pad = { top: 14, right: 40, bottom: 34, left: 56 };
  const top = Math.max(1, ...months.flatMap((month) => [month.a, month.b]));
  const band = (width - pad.left - pad.right) / months.length; const sy = linear(0, top, height - pad.bottom, pad.top); const sr = linear(0, 1, height - pad.bottom, pad.top);
  const ratePath = months.map((month, index) => month.rate === null || month.rate === undefined ? null : `${pad.left + band * (index + 0.5)},${sr(Math.min(1.2, month.rate))}`).filter(Boolean);
  return <><svg viewBox={`0 0 ${width} ${height}`} role="img" aria-labelledby={titleId} className="chart-svg">
    <title id={titleId}>{months.map((month) => `${month.label} ${labels[0]} ${fmtWon(month.a)}, ${labels[1]} ${fmtWon(month.b)}`).join('; ')}</title>
    {niceTicks(0, top, 4).map((tick) => <g key={tick}><line x1={pad.left} x2={width - pad.right} y1={sy(tick)} y2={sy(tick)} className="chart-grid" /><text x={pad.left - 6} y={sy(tick) + 4} textAnchor="end" className="chart-tick">{fmtWon(tick)}</text></g>)}
    {months.map((month, index) => { const x = pad.left + band * index; const w = band * 0.34; return <g key={month.label}>
      <rect x={x + band * 0.14} y={sy(month.a)} width={w} height={height - pad.bottom - sy(month.a)} fill={CHART_INK[5]} rx={2} />
      <rect x={x + band * 0.14 + w + 2} y={sy(month.b)} width={w} height={height - pad.bottom - sy(month.b)} fill={CHART_INK[0]} rx={2} />
      <text x={x + band / 2} y={height - pad.bottom + 16} textAnchor="middle" className="chart-tick">{month.label}</text>
    </g>; })}
    {ratePath.length > 1 && <polyline points={ratePath.join(' ')} fill="none" className="chart-cumulative" />}
  </svg>
  <div className="chart-legend inline"><span><i style={{ background: CHART_INK[5] }} />{labels[0]}</span><span><i style={{ background: CHART_INK[0] }} />{labels[1]}</span>{ratePath.length > 1 && <span><i className="line" />수납률</span>}</div></>;
}

/** 상자그림 한 줄 — 최소·1사분위·중앙값·3사분위·최대. */
export function BoxRows({ rows, unit, max }: { rows: Array<{ label: string; box: { n: number; min: number; q1: number; median: number; q3: number; max: number } | null; note?: string }>; unit: string; max?: number }) {
  const top = max ?? Math.max(1, ...rows.map((row) => row.box?.max ?? 0));
  const at = (value: number) => `${Math.min(100, (value / top) * 100)}%`;
  if (!rows.length) return <ChartEmpty title="잴 값이 없습니다" reason="진행 중인 항목이 없습니다." />;
  return <div className="boxrows" role="list">{rows.map((row) => <div key={row.label} className="boxrow" role="listitem">
    <span className="bar-label">{row.label}<small>{row.box ? `n ${row.box.n}` : '없음'}</small></span>
    <span className="box-track">{row.box && <>
      <i className="box-whisker" style={{ left: at(row.box.min), width: `calc(${at(row.box.max)} - ${at(row.box.min)})` }} />
      <i className="box-iqr" style={{ left: at(row.box.q1), width: `calc(${at(row.box.q3)} - ${at(row.box.q1)})` }} />
      <i className="box-median" style={{ left: at(row.box.median) }} />
    </>}</span>
    <b>{row.box ? `중앙 ${fmtNum(row.box.median, 1)}${unit}` : '—'}</b>{row.note && <em>{row.note}</em>}
  </div>)}</div>;
}

// ── 누적 곡선 — 예산 페이스 ──────────────────────────────────────
//
// 「이상선 대비 지금 어디쯤인가」 한 장. 지어내지 않기 위해 점은 받은 것만 찍는다 —
// 일별 누적을 주지 않으면 월초 0 에서 오늘까지 선분 하나다.

export function Area({ series, baseline, projection, xTicks, xLabel, yLabel, yFormat = fmtWon, legend, height = 220 }: {
  series: Array<{ x: number; y: number }>;
  baseline?: Array<{ x: number; y: number }>;
  projection?: { x: number; y: number } | null;
  xTicks?: Array<{ x: number; label: string }>;
  xLabel: string; yLabel: string; yFormat?: (value: number) => string;
  legend: Array<{ label: string; kind: 'area' | 'line' | 'dash' }>;
  height?: number;
}) {
  const titleId = useId();
  const all = [...series, ...(baseline ?? []), ...(projection ? [projection] : [])].filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y));
  if (!series.length || !all.length) return <ChartEmpty title="그릴 값이 없습니다" reason="선을 그릴 값이 아직 없습니다." />;
  const width = 560; const pad = { top: 14, right: 18, bottom: 34, left: 64 };
  const xs = all.map((point) => point.x); const ys = all.map((point) => point.y);
  const x0 = Math.min(...xs); const x1 = Math.max(...xs) === x0 ? x0 + 1 : Math.max(...xs);
  const yTop = Math.max(1, ...ys);
  const sx = linear(x0, x1, pad.left, width - pad.right); const sy = linear(0, yTop, height - pad.bottom, pad.top);
  const path = (points: Array<{ x: number; y: number }>) => points.map((point, index) => `${index ? 'L' : 'M'}${sx(point.x).toFixed(1)},${sy(point.y).toFixed(1)}`).join(' ');
  const last = series[series.length - 1]!;
  const legendInk = { area: CHART_INK[0], line: CHART_INK[5], dash: CHART_INK[3] } as const;
  return <><svg viewBox={`0 0 ${width} ${height}`} role="img" aria-labelledby={titleId} className="chart-svg">
    <title id={titleId}>{`${yLabel} — 현재 ${yFormat(last.y)}${projection ? `, 착지 ${yFormat(projection.y)}` : ''}`}</title>
    {niceTicks(0, yTop, 4).map((tick) => <g key={tick}><line x1={pad.left} x2={width - pad.right} y1={sy(tick)} y2={sy(tick)} className="chart-grid" /><text x={pad.left - 6} y={sy(tick) + 4} textAnchor="end" className="chart-tick">{yFormat(tick)}</text></g>)}
    {(xTicks ?? []).map((tick) => <text key={tick.label} x={sx(tick.x)} y={height - pad.bottom + 16} textAnchor="middle" className="chart-tick">{tick.label}</text>)}
    <line x1={pad.left} x2={width - pad.right} y1={height - pad.bottom} y2={height - pad.bottom} className="chart-axis" />
    <text x={(pad.left + width - pad.right) / 2} y={height - 4} textAnchor="middle" className="chart-axis-label">{xLabel}</text>
    <path d={`${path(series)} L${sx(last.x).toFixed(1)},${sy(0).toFixed(1)} L${sx(series[0]!.x).toFixed(1)},${sy(0).toFixed(1)} Z`} fill={CHART_INK[0]} fillOpacity={0.16} />
    <path d={path(series)} fill="none" stroke={CHART_INK[0]} strokeWidth={2} />
    {baseline && baseline.length > 1 && <path d={path(baseline)} fill="none" stroke={CHART_INK[5]} strokeWidth={1.6} />}
    {projection && <><line x1={sx(last.x)} y1={sy(last.y)} x2={sx(projection.x)} y2={sy(projection.y)} stroke={CHART_INK[3]} strokeWidth={1.6} strokeDasharray="5 4" />
      <circle cx={sx(projection.x)} cy={sy(projection.y)} r={3.4} fill={CHART_INK[3]} /></>}
    <circle cx={sx(last.x)} cy={sy(last.y)} r={3.4} fill={CHART_INK[0]} />
  </svg>
  <div className="chart-legend inline">{legend.map((item) => <span key={item.label}><i style={{ background: legendInk[item.kind] }} />{item.label}</span>)}</div></>;
}

// ── 사분면 산점 — 수요와 경쟁 ───────────────────────────────────

export function Quadrant({ points, xSplit, ySplit, xLabel, yLabel, xFormat = (value) => fmtNum(value, 1), yFormat = (value) => fmtNum(value, 1), legend, height = 280 }: {
  points: Array<{ x: number; y: number; label: string; tone: number; size?: number; detail?: string }>;
  xSplit?: number | null; ySplit?: number | null;
  xLabel: string; yLabel: string; xFormat?: (value: number) => string; yFormat?: (value: number) => string;
  legend: Array<{ label: string; tone: number }>;
  height?: number;
}) {
  const titleId = useId();
  const usable = points.filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y));
  if (!usable.length) return <ChartEmpty title="그릴 점이 없습니다" reason="검색량과 경쟁도가 함께 적힌 키워드가 없습니다." />;
  const width = 560; const pad = { top: 14, right: 18, bottom: 38, left: 56 };
  const xs = usable.map((point) => point.x); const ys = usable.map((point) => point.y);
  let x0 = Math.min(...xs); let x1 = Math.max(...xs); let y0 = Math.min(...ys); let y1 = Math.max(...ys);
  if (x0 === x1) { x0 -= 1; x1 += 1; } if (y0 === y1) { y0 -= 1; y1 += 1; }
  const xPad = (x1 - x0) * 0.06; const yPad = (y1 - y0) * 0.1;
  const sx = linear(x0 - xPad, x1 + xPad, pad.left, width - pad.right); const sy = linear(y0 - yPad, y1 + yPad, height - pad.bottom, pad.top);
  const maxSize = Math.max(1, ...usable.map((point) => point.size ?? 1));
  return <><svg viewBox={`0 0 ${width} ${height}`} role="img" aria-labelledby={titleId} className="chart-svg">
    <title id={titleId}>{`${yLabel} 대 ${xLabel} · 점 ${fmtNum(usable.length)}개`}</title>
    {niceTicks(y0, y1, 4).map((tick) => <g key={`y${tick}`}><line x1={pad.left} x2={width - pad.right} y1={sy(tick)} y2={sy(tick)} className="chart-grid" /><text x={pad.left - 6} y={sy(tick) + 4} textAnchor="end" className="chart-tick">{yFormat(tick)}</text></g>)}
    {niceTicks(x0, x1, 4).map((tick) => <text key={`x${tick}`} x={sx(tick)} y={height - pad.bottom + 16} textAnchor="middle" className="chart-tick">{xFormat(tick)}</text>)}
    {xSplit !== null && xSplit !== undefined && <line x1={sx(xSplit)} x2={sx(xSplit)} y1={pad.top} y2={height - pad.bottom} className="chart-ref" />}
    {ySplit !== null && ySplit !== undefined && <line x1={pad.left} x2={width - pad.right} y1={sy(ySplit)} y2={sy(ySplit)} className="chart-ref" />}
    <line x1={pad.left} x2={width - pad.right} y1={height - pad.bottom} y2={height - pad.bottom} className="chart-axis" />
    <text x={(pad.left + width - pad.right) / 2} y={height - 4} textAnchor="middle" className="chart-axis-label">{xLabel}</text>
    <text x={12} y={(pad.top + height - pad.bottom) / 2} textAnchor="middle" className="chart-axis-label" transform={`rotate(-90 12 ${(pad.top + height - pad.bottom) / 2})`}>{yLabel}</text>
    {usable.map((point, index) => <circle key={`${point.label}-${index}`} cx={sx(point.x)} cy={sy(point.y)} r={4 + 8 * Math.sqrt((point.size ?? 1) / maxSize)}
      fill={CHART_INK[point.tone % CHART_INK.length]} fillOpacity={0.34} stroke={CHART_INK[point.tone % CHART_INK.length]} strokeWidth={1}><title>{point.detail ?? point.label}</title></circle>)}
  </svg>
  <div className="chart-legend inline">{legend.map((item) => <span key={item.label}><i style={{ background: CHART_INK[item.tone % CHART_INK.length] }} />{item.label}</span>)}</div></>;
}

// ── 쌓은 막대 — 한 칸 안의 구성 ─────────────────────────────────

export function StackedBars({ bars, series, format = fmtNum, height = 200 }: {
  bars: Array<{ label: string; values: number[] }>; series: string[]; format?: (value: number) => string; height?: number;
}) {
  const titleId = useId();
  if (!bars.length) return <ChartEmpty title="쌓을 값이 없습니다" reason="이 기간에 셀 값이 없습니다." />;
  const width = 560; const pad = { top: 14, right: 18, bottom: 34, left: 56 };
  const totals = bars.map((bar) => bar.values.reduce((sum, value) => sum + Math.max(0, value), 0));
  const top = Math.max(1, ...totals);
  const band = (width - pad.left - pad.right) / bars.length;
  const sy = linear(0, top, height - pad.bottom, pad.top);
  const step = Math.max(1, Math.ceil(bars.length / 8));
  return <><svg viewBox={`0 0 ${width} ${height}`} role="img" aria-labelledby={titleId} className="chart-svg">
    <title id={titleId}>{bars.map((bar, index) => `${bar.label} ${format(totals[index] ?? 0)}`).join(', ')}</title>
    {niceTicks(0, top, 4).map((tick) => <g key={tick}><line x1={pad.left} x2={width - pad.right} y1={sy(tick)} y2={sy(tick)} className="chart-grid" /><text x={pad.left - 6} y={sy(tick) + 4} textAnchor="end" className="chart-tick">{format(tick)}</text></g>)}
    <line x1={pad.left} x2={width - pad.right} y1={height - pad.bottom} y2={height - pad.bottom} className="chart-axis" />
    {bars.map((bar, index) => { let base = 0; return <g key={`${bar.label}-${index}`}>
      {bar.values.map((value, at) => { const bottom = sy(base); base += Math.max(0, value); const topEdge = sy(base);
        return <rect key={series[at] ?? at} x={pad.left + band * index + band * 0.16} y={topEdge} width={band * 0.68} height={Math.max(0, bottom - topEdge)} fill={CHART_INK[at % CHART_INK.length]} />; })}
      {index % step === 0 && <text x={pad.left + band * (index + 0.5)} y={height - pad.bottom + 16} textAnchor="middle" className="chart-tick">{bar.label}</text>}
    </g>; })}
  </svg>
  <div className="chart-legend inline">{series.map((name, index) => <span key={name}><i style={{ background: CHART_INK[index % CHART_INK.length] }} />{name}</span>)}</div></>;
}

/**
 * 두 축 꺾은선 — 네이버 광고관리자 차트처럼 왼쪽 축(예: 노출)과 오른쪽 축(예: 클릭)을 한 판에.
 * 크기가 다른 두 값을 같은 축에 그리면 작은 쪽이 바닥에 깔린다 — 축을 따로 둔다.
 * 마우스를 올리면 그날의 두 값을 글자로 보인다(색만으로 뜻을 나르지 않는다).
 */
export function DualLine({ points, left, right, height = 260 }: {
  points: Array<{ label: string; a: number; b: number }>;
  left: { name: string; color: string; format?: (value: number) => string };
  right: { name: string; color: string; format?: (value: number) => string };
  height?: number;
}) {
  const titleId = useId();
  const [hover, setHover] = useState<number | null>(null);
  if (points.length < 2) return <ChartEmpty title="그릴 값이 없습니다" reason="선을 그리려면 날이 둘 이상 있어야 합니다." />;
  const fa = left.format ?? fmtNum; const fb = right.format ?? fmtNum;
  const width = 760; const pad = { top: 16, right: 56, bottom: 34, left: 56 };
  // 두 축 눈금을 같은 칸 수로 맞춘다 — 격자선 하나에 양쪽 값이 모두 «딱 떨어지는» 수로 오게.
  const maxA = Math.max(1, ...points.map((point) => point.a));
  const ticksA = niceTicks(0, maxA, 4);
  const stepA = (ticksA[1] ?? 1) - (ticksA[0] ?? 0) || 1;
  // 맨 위 눈금이 가장 큰 값보다 낮으면 한 칸 더 — 오른쪽 축 눈금이 같은 격자선에 오게.
  while ((ticksA[ticksA.length - 1] ?? 0) < maxA) ticksA.push((ticksA[ticksA.length - 1] ?? 0) + stepA);
  const intervals = Math.max(1, ticksA.length - 1);
  const topA = ticksA[ticksA.length - 1] ?? maxA;
  const rawB = Math.max(1, ...points.map((point) => point.b));
  const unitB = [1, 2, 5].flatMap((m) => [1, 10, 100, 1000, 10000, 100000].map((e) => m * e)).sort((x, y) => x - y).find((unit) => unit * intervals >= rawB) ?? rawB;
  const topB = unitB * intervals;
  const sx = linear(0, points.length - 1, pad.left, width - pad.right);
  const sa = linear(0, topA, height - pad.bottom, pad.top);
  const sb = linear(0, topB, height - pad.bottom, pad.top);
  const path = (pick: (point: { a: number; b: number }) => number, scale: Scale) =>
    points.map((point, index) => `${index ? 'L' : 'M'}${sx(index).toFixed(1)},${scale(pick(point)).toFixed(1)}`).join(' ');
  const step = Math.max(1, Math.ceil(points.length / 8));
  const tickText = (value: number) => value >= 10_000 ? fmtCompact(value) : fmtNum(value);
  const col = (width - pad.left - pad.right) / Math.max(1, points.length - 1);
  const at = hover === null ? null : points[hover];
  const tipX = hover === null ? 0 : Math.min(Math.max(sx(hover) + 10, pad.left), width - pad.right - 150);
  return <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-labelledby={titleId} className="chart-svg dual-line" onMouseLeave={() => setHover(null)}>
    <title id={titleId}>{points.map((point) => `${point.label} ${left.name} ${fa(point.a)} · ${right.name} ${fb(point.b)}`).join(', ')}</title>
    {ticksA.map((tick, index) => <g key={tick}>
      <line x1={pad.left} x2={width - pad.right} y1={sa(tick)} y2={sa(tick)} className="chart-grid" />
      <text x={pad.left - 6} y={sa(tick) + 4} textAnchor="end" className="chart-tick" fill={left.color}>{tickText(tick)}</text>
      <text x={width - pad.right + 6} y={sb(unitB * index) + 4} textAnchor="start" className="chart-tick" fill={right.color}>{tickText(unitB * index)}</text>
    </g>)}
    {points.map((point, index) => index % step === 0 || (index === points.length - 1 && index % step >= step / 2)
      ? <text key={point.label} x={sx(index)} y={height - pad.bottom + 16} textAnchor="middle" className="chart-tick">{point.label}</text> : null)}
    <line x1={pad.left} x2={width - pad.right} y1={height - pad.bottom} y2={height - pad.bottom} className="chart-axis" />
    <path d={path((point) => point.a, sa)} fill="none" stroke={left.color} strokeWidth={2.2} />
    <path d={path((point) => point.b, sb)} fill="none" stroke={right.color} strokeWidth={2.2} />
    {points.length <= 31 && points.map((point, index) => <g key={`dot-${point.label}`}>
      <circle cx={sx(index)} cy={sa(point.a)} r={3.2} fill={left.color} />
      <circle cx={sx(index)} cy={sb(point.b)} r={3.2} fill={right.color} />
    </g>)}
    {points.map((point, index) => <rect key={`hit-${point.label}`} x={sx(index) - col / 2} y={pad.top} width={col} height={height - pad.top - pad.bottom}
      fill="transparent" onMouseEnter={() => setHover(index)} />)}
    {at && hover !== null && <g pointerEvents="none">
      <line x1={sx(hover)} x2={sx(hover)} y1={pad.top} y2={height - pad.bottom} stroke="#9aa8a4" strokeDasharray="3 3" />
      <rect x={tipX} y={pad.top + 4} width={146} height={58} rx={6} className="dual-tip" />
      <text x={tipX + 10} y={pad.top + 22} className="chart-value">{at.label}</text>
      <text x={tipX + 10} y={pad.top + 39} className="chart-tick" fill={left.color}>{left.name} {fa(at.a)}</text>
      <text x={tipX + 10} y={pad.top + 55} className="chart-tick" fill={right.color}>{right.name} {fb(at.b)}</text>
    </g>}
  </svg>;
}
