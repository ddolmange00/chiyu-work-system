// 공개 판례 판정 통계 — 4.4GB 판례 DB 를 **한 번만** 훑는 워커.
//
// 왜 워커인가: 2026-09-13 실측에서 `archiveStats` 가 질병별·근속 구간별로 32번 전체 스캔을 하며
// 메인 프로세스를 163초 동안 붙잡았다. 메인이 막히면 모든 클릭·IPC 가 같이 멈춘다.
// 그래서 ① 필요한 열만 한 번 읽어 JS 로 집계하고 ② 그 일을 워커 스레드에서 하며
// ③ 결과는 판례 DB 서명(크기·수정시각)별로 금고에 보관해 다음부터는 계산하지 않는다.
//
// 이 파일은 워커로도, 모듈로도 쓰인다. 워커일 때(`isMainThread === false`)는 DB 를 열어 집계를 보내고,
// 모듈일 때는 순수 함수(`aggregateArchiveRows`·`finalizeArchiveStats`)만 내놓는다.
import { DatabaseSync } from 'node:sqlite';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import * as stats from './analytics.js';

/** 근속 구간(개월). 예전 구현과 같은 경계 — 화면의 근속 곡선이 그대로 이어진다. */
export const TENURE_BINS = [[1, 12], [12, 36], [36, 60], [60, 120], [120, 240], [240, 100_000]] as const;

export type ArchiveRow = { disease_id: string | null; body_part: string | null; tenure_months: number | null; outcome: string; decided_on: string | null };
type Counter = { k: number; n: number };
type TenureCell = { sumMonths: number; k: number; n: number };

export type ArchiveRawStats = {
  total: number;
  byDisease: Record<string, Counter>;
  bodyParts: Record<string, Counter>;
  /** 질병 → 구간 번호 → 누적. 구간 번호는 `TENURE_BINS` 의 인덱스. */
  tenure: Record<string, Record<number, TenureCell>>;
  span: { first: string | null; last: string | null };
};

/** 한 줄씩 받아 집계한다. 스캔은 호출자가 한다(워커는 DB 커서, 시험은 배열). */
export function aggregateArchiveRows(rows: Iterable<ArchiveRow>): ArchiveRawStats {
  const raw: ArchiveRawStats = { total: 0, byDisease: {}, bodyParts: {}, tenure: {}, span: { first: null, last: null } };
  for (const row of rows) {
    const win = row.outcome === '인정' ? 1 : 0;
    raw.total += 1;
    if (row.disease_id !== null && row.disease_id !== undefined && String(row.disease_id) !== '') {
      const id = String(row.disease_id);
      const cell = raw.byDisease[id] ?? (raw.byDisease[id] = { k: 0, n: 0 });
      cell.k += win; cell.n += 1;
      const months = row.tenure_months === null || row.tenure_months === undefined ? null : Number(row.tenure_months);
      if (months !== null && Number.isFinite(months)) {
        const bin = TENURE_BINS.findIndex(([from, to]) => months >= from && months < to);
        if (bin >= 0) {
          const byBin = raw.tenure[id] ?? (raw.tenure[id] = {});
          const t = byBin[bin] ?? (byBin[bin] = { sumMonths: 0, k: 0, n: 0 });
          t.sumMonths += months; t.k += win; t.n += 1;
        }
      }
    }
    if (row.body_part) {
      const part = String(row.body_part);
      const cell = raw.bodyParts[part] ?? (raw.bodyParts[part] = { k: 0, n: 0 });
      cell.k += win; cell.n += 1;
    }
    const year = row.decided_on ? String(row.decided_on).slice(0, 4) : '';
    if (year) {
      if (!raw.span.first || year < raw.span.first) raw.span.first = year;
      if (!raw.span.last || year > raw.span.last) raw.span.last = year;
    }
  }
  return raw;
}

/** 집계를 화면 계약(옛 `archiveStats` 와 같은 모양)으로 마무리한다. 통계 함수는 메인의 것을 그대로 쓴다. */
export function finalizeArchiveStats(raw: ArchiveRawStats): Record<string, unknown> {
  const byDisease = Object.entries(raw.byDisease)
    .map(([diseaseId, cell]) => ({ diseaseId, ...stats.wilson(cell.k, cell.n) }))
    .sort((left, right) => right.n - left.n);
  const tenureFits = byDisease.filter((row) => row.n >= 300).slice(0, 5).map((row) => {
    const byBin = raw.tenure[row.diseaseId] ?? {};
    const rows = TENURE_BINS.map(([from, to], index) => {
      const cell = byBin[index];
      return { from, to, months: cell && cell.n ? cell.sumMonths / cell.n : 0, k: cell?.k ?? 0, n: cell?.n ?? 0 };
    }).filter((entry) => entry.n > 0);
    // x = log2(근속 연수). 근속이 두 배가 될 때 인정 오즈가 몇 배가 되나로 읽는다.
    const fit = stats.logisticFit(rows.map((entry) => ({ x: Math.log2(Math.max(entry.months / 12, 1 / 12)), k: entry.k, n: entry.n })));
    return {
      diseaseId: row.diseaseId, n: rows.reduce((sum, entry) => sum + entry.n, 0),
      bins: rows.map((entry) => ({ ...entry, years: entry.months / 12, rate: stats.wilson(entry.k, entry.n) })),
      fit, oddsPerDoubling: fit ? Math.exp(fit.b1) : null
    };
  });
  const bodyParts = Object.entries(raw.bodyParts)
    .sort((left, right) => right[1].n - left[1].n).slice(0, 10)
    .map(([part, cell]) => ({ part, ...stats.wilson(cell.k, cell.n) }));
  return {
    available: true, stage: '질병판정위원회', byDisease, tenureFits, bodyParts,
    span: { from: raw.span.first, to: raw.span.last },
    note: '질병판정위원회 판정의 집계입니다. 어느 질병군 검색어에 돈과 글을 쓸지 정하는 데만 씁니다. 개별 사건의 승인 가능성이 아닙니다.'
  };
}

export const ARCHIVE_STATS_QUERY =
  "SELECT disease_id, body_part, tenure_months, outcome, decided_on FROM archive_item WHERE procedure_stage='jilbyung' AND outcome IN ('인정','불인정')";

if (!isMainThread && parentPort) {
  // 워커: 판례 DB 를 읽기 전용으로 열어 한 번 훑고 집계를 보낸다.
  const { publicArchive } = workerData as { publicArchive: string };
  try {
    const db = new DatabaseSync(publicArchive, { readOnly: true });
    const started = Date.now();
    const rows = db.prepare(ARCHIVE_STATS_QUERY).iterate() as Iterable<ArchiveRow>;
    const raw = aggregateArchiveRows(rows);
    db.close();
    parentPort.postMessage({ ok: true, raw, ms: Date.now() - started });
  } catch (error) {
    parentPort.postMessage({ ok: false, error: error instanceof Error ? error.message : String(error) });
  }
}
