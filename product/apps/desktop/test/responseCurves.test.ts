import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { Curves } from '../src/renderer/charts.js';

// 계약 §14.3 — 매체별 반응 곡선. 금고가 낸 점을 그대로 잇고, 지금 배분·최적 배분·구간만 표시한다.
// 그림 안 글자는 값·이름·축·범례뿐이다(계약 §6-b) — 여기서 그 규칙도 함께 지킨다.

const series = [
  {
    label: '검색광고',
    points: [{ x: 0, y: 0 }, { x: 200_000, y: 9 }, { x: 400_000, y: 14 }],
    at: { x: 200_000, y: 9, low: 6, high: 12 },
    best: { x: 300_000, y: 12 }
  },
  {
    label: '플레이스',
    points: [{ x: 0, y: 0 }, { x: 200_000, y: 4 }, { x: 400_000, y: 6 }],
    at: { x: 100_000, y: 3, low: null, high: null },
    best: null
  }
];

const draw = (rows: typeof series) =>
  renderToStaticMarkup(createElement(Curves, { series: rows, xLabel: '월 지출(원)', yLabel: '기대 문의(건)' }));

it('매체마다 선 하나를 긋고 범례에 이름을 적는다', () => {
  const svg = draw(series);
  expect((svg.match(/<path /g) ?? []).length).toBe(2);
  expect(svg).toContain('검색광고');
  expect(svg).toContain('플레이스');
  expect(svg).toContain('월 지출(원)');
  expect(svg).toContain('기대 문의(건)');
});

it('지금 배분은 채운 점, 최적 배분은 속 빈 점, 구간은 세로선으로만 그린다', () => {
  const svg = draw(series);
  // 채운 점 둘(매체마다 하나) + 속 빈 점 하나(최적이 있는 매체만)
  expect((svg.match(/<circle /g) ?? []).length).toBe(3);
  expect(svg).toContain('stroke-dasharray="3 2"');
  // 구간을 아는 매체만 세로선이 선다 — 모르는 매체에 0~0 을 그리지 않는다.
  expect((svg.match(/<line [^>]*stroke-width="1.5"/g) ?? []).length).toBe(1);
});

it('그림 안에는 값·이름·축·범례만 둔다 — 해석 문장을 넣지 않는다', () => {
  const svg = draw(series);
  const texts = [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((match) => match[1] ?? '');
  expect(texts.length).toBeGreaterThan(0);
  for (const text of texts) {
    expect(text).not.toMatch(/이|더 넣|좋|추천|권장|입니다|하십시오/);
  }
});

it('점이 둘 미만인 매체는 그리지 않고, 하나도 없으면 왜 못 그리는지 적는다', () => {
  const thin = draw([{ label: '플레이스', points: [{ x: 0, y: 0 }], at: null, best: null }]);
  expect(thin).toContain('곡선을 그리지 못했습니다');
  expect(thin).not.toContain('<path ');
});
