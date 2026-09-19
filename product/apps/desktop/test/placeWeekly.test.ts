// 플레이스 주간 기록 — 스마트플레이스는 공개 통계 API 가 없어 사무소가 옮겨 적는다.
// 옮겨 적는 자료일수록 넣을 때 막아야 한다(음수·주 중간 날짜·오타).
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { openLocalVault, type LocalVault } from '../src/main/localVault.js';

const roots: string[] = [];
const opened: LocalVault[] = [];
afterEach(async () => {
  for (const vault of opened.splice(0)) { try { vault.close(); } catch { /* 이미 닫힘 */ } }
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/** 금고는 공개 아카이브가 비어 있으면 열리지 않는다. 이 시험에 판례는 필요 없지만 한 줄은 있어야 한다. */
function minimalArchive(filename: string): void {
  const db = new DatabaseSync(filename);
  db.exec(`CREATE TABLE archive_item(archive_id TEXT PRIMARY KEY, source_layer TEXT, source_id TEXT UNIQUE, disease_id TEXT, outcome TEXT, procedure_stage TEXT, tenure_months INTEGER, body_part TEXT, decided_on TEXT);
    CREATE VIRTUAL TABLE archive_fts USING fts5(title, summary, tokenize='unicode61');`);
  db.prepare('INSERT INTO archive_item VALUES(?,?,?,?,?,?,?,?,?)')
    .run('public:place:1', 'public', 'comwel:place:1', 'msk', '인정', 'jilbyung', 120, '어깨', '2025-01-02');
  db.close();
}

async function openVault(): Promise<LocalVault> {
  const root = await mkdtemp(path.join(tmpdir(), 'chiyu-place-')); roots.push(root);
  const publicArchive = path.join(root, 'public.sqlite3');
  minimalArchive(publicArchive);
  const key = randomBytes(32);
  const vault = await openLocalVault({
    userData: path.join(root, 'user-data'), documents: path.join(root, 'documents'), publicArchive,
    keyProvider: { loadOrCreateKey: async () => Buffer.from(key) }
  });
  opened.push(vault);
  return vault;
}

type PlaceRow = Record<string, unknown>;
type PlaceWeekly = {
  items: PlaceRow[]; latest: PlaceRow | null; missingWeeks: number;
  series: { weeks: string[]; views: number[]; calls: number[]; directions: number[]; saves: number[]; reviews: number[] };
  reviewCallFit: { n: number; slope: number; intercept: number; r2: number } | null;
  reference: { callsPer100Reviews: number; directionsPer100Reviews: number; source: string };
};

const week = (weekStart: string, values: Partial<Record<string, number>> = {}) => ({
  body: { week_start: weekStart, views: 100, saves: 2, directions: 5, calls: 3, new_reviews: 1, photo_reviews: 0, posts: 1, ...values }
});

describe('플레이스 주간 기록', () => {
  it('주 중간 날짜를 넣어도 그 주 월요일 한 줄로 모인다', async () => {
    const vault = await openVault();
    // 2026-09-10 은 목요일이다. 같은 주 토요일을 다시 넣어도 새 줄이 생기면 안 된다.
    const first = await vault.request('savePlaceWeekly', week('2026-09-10')) as PlaceRow;
    expect(first.week_start).toBe('2026-09-07');
    await vault.request('savePlaceWeekly', week('2026-09-12', { calls: 9 }));
    const read = await vault.request('placeWeekly', {}) as PlaceWeekly;
    expect(read.items).toHaveLength(1);
    expect(read.items[0]!.calls).toBe(9);
    expect(read.latest!.week_start).toBe('2026-09-07');
  });

  it('음수·소수는 받지 않는다 — 조회 -3 은 자료가 아니라 오타다', async () => {
    const vault = await openVault();
    await expect(vault.request('savePlaceWeekly', week('2026-09-07', { views: -3 }))).rejects.toThrow(/조회/);
    await expect(vault.request('savePlaceWeekly', week('2026-09-07', { calls: 1.5 }))).rejects.toThrow(/전화/);
    await expect(vault.request('savePlaceWeekly', { body: { week_start: '9/7' } })).rejects.toThrow(/주 시작일/);
  });

  it('추이는 오래된 주부터, 목록은 최신 주부터 — 그리고 회귀는 x 가 셋 미만이면 내지 않는다', async () => {
    const vault = await openVault();
    await vault.request('savePlaceWeekly', week('2026-08-17', { new_reviews: 1, calls: 2 }));
    await vault.request('savePlaceWeekly', week('2026-08-24', { new_reviews: 1, calls: 4 }));
    const two = await vault.request('placeWeekly', {}) as PlaceWeekly;
    // 서로 다른 리뷰 수가 하나뿐이라 식을 내지 않는다.
    expect(two.reviewCallFit).toBeNull();
    expect(two.series.weeks).toEqual(['2026-08-17', '2026-08-24']);
    expect(two.items.map((row) => row.week_start)).toEqual(['2026-08-24', '2026-08-17']);

    await vault.request('savePlaceWeekly', week('2026-08-31', { new_reviews: 3, calls: 6 }));
    await vault.request('savePlaceWeekly', week('2026-09-07', { new_reviews: 5, photo_reviews: 1, calls: 10 }));
    const four = await vault.request('placeWeekly', {}) as PlaceWeekly;
    expect(four.reviewCallFit!.n).toBe(4);
    // 리뷰가 늘수록 전화가 는다 — 기울기는 양수여야 한다.
    expect(four.reviewCallFit!.slope).toBeGreaterThan(0);
    // 리뷰는 글 리뷰와 사진 리뷰를 합한 수다.
    expect(four.series.reviews).toEqual([1, 1, 3, 6]);
    // 바깥 기준은 지어내지 않고 출처와 함께 그대로 준다.
    expect(four.reference).toEqual({ callsPer100Reviews: 2, directionsPer100Reviews: 5, source: '네이버 D-플레이스 리포트(2022)' });
  });

  it('아무것도 없으면 최근 8주가 모두 미입력이고, 지우면 다시 비어야 한다', async () => {
    const vault = await openVault();
    const empty = await vault.request('placeWeekly', {}) as PlaceWeekly;
    expect(empty.missingWeeks).toBe(8);
    expect(empty.latest).toBeNull();
    expect(empty.reviewCallFit).toBeNull();

    await vault.request('savePlaceWeekly', week('2026-09-07'));
    expect(await vault.request('deletePlaceWeekly', { week_start: '2026-09-09' })).toEqual({ deleted: true });
    expect(((await vault.request('placeWeekly', {})) as PlaceWeekly).items).toHaveLength(0);
    await expect(vault.request('deletePlaceWeekly', { week_start: '2026-09-07' })).rejects.toThrow(/찾지 못했습니다/);
  });
});
