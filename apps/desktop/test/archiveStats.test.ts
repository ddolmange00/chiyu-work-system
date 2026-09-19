import { describe, expect, it } from 'vitest';
import { aggregateArchiveRows, finalizeArchiveStats, type ArchiveRow } from '../src/main/archiveStatsWorker.js';

function rows(): ArchiveRow[] {
  const out: ArchiveRow[] = [];
  // 질병 A: 400건, 근속이 길수록 인정이 많게 — 로지스틱 적합이 양의 기울기를 내야 한다.
  for (let i = 0; i < 400; i++) {
    const months = 6 + (i % 8) * 30;                     // 6~216개월
    const win = (i % 10) < Math.min(9, 2 + Math.floor(months / 40)) ? '인정' : '불인정';
    out.push({ disease_id: 'A', body_part: i % 2 ? '허리' : '어깨', tenure_months: months, outcome: win, decided_on: `20${10 + (i % 15)}-01-01` });
  }
  // 질병 B: 50건(300 미만이라 근속 곡선 대상 아님)
  for (let i = 0; i < 50; i++) out.push({ disease_id: 'B', body_part: '손목', tenure_months: 24, outcome: i % 3 ? '불인정' : '인정', decided_on: '2020-05-05' });
  // 질병 없음 · 근속 없음 · 판정 연도 없음도 섞는다
  out.push({ disease_id: null, body_part: null, tenure_months: null, outcome: '인정', decided_on: null });
  return out;
}

describe('공개 판례 집계(워커 순수 함수)', () => {
  it('한 번 훑어 질병별·부위별·구간별을 모두 센다', () => {
    const raw = aggregateArchiveRows(rows());
    expect(raw.total).toBe(451);
    expect(raw.byDisease.A?.n).toBe(400);
    expect(raw.byDisease.B?.n).toBe(50);
    expect(raw.bodyParts['허리']?.n).toBe(200);
    expect(raw.span).toEqual({ first: '2010', last: '2024' });
    // 구간 0(1~12개월)에는 6개월짜리만 들어간다
    expect(raw.tenure.A?.[0]?.n).toBe(50);
    expect(raw.tenure.A?.[0]?.sumMonths).toBe(300);
  });

  it('마무리 결과가 옛 계약 모양이고 근속 곡선은 300건 이상 질병에만 선다', () => {
    const done = finalizeArchiveStats(aggregateArchiveRows(rows())) as {
      available: boolean; byDisease: Array<{ diseaseId: string; n: number; rate: number | null }>;
      tenureFits: Array<{ diseaseId: string; n: number; bins: unknown[]; oddsPerDoubling: number | null }>;
      bodyParts: Array<{ part: string; n: number }>; span: { from: string | null; to: string | null };
    };
    expect(done.available).toBe(true);
    expect(done.byDisease[0]).toMatchObject({ diseaseId: 'A', n: 400 });
    expect(done.byDisease[1]).toMatchObject({ diseaseId: 'B', n: 50 });
    expect(done.tenureFits).toHaveLength(1);
    expect(done.tenureFits[0]?.diseaseId).toBe('A');
    expect(done.tenureFits[0]?.oddsPerDoubling ?? 0).toBeGreaterThan(1);
    expect(done.bodyParts[0]?.n).toBe(200);
    expect(done.span).toEqual({ from: '2010', to: '2024' });
  });
});
