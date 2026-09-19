// 마케팅 기준값 — 값을 코드에 박지 않고 사무소가 넣는다. 바뀐 자취가 남아야 지난달 성과를 읽을 수 있다.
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

/**
 * 금고는 공개 아카이브가 비어 있으면 열리지 않는다(설치가 깨진 것으로 본다).
 * 기준값 시험에 판례는 필요 없지만, 금고를 열려면 한 줄은 있어야 한다.
 */
function minimalArchive(filename: string): void {
  const db = new DatabaseSync(filename);
  db.exec(`CREATE TABLE archive_item(archive_id TEXT PRIMARY KEY, source_layer TEXT, source_id TEXT UNIQUE, disease_id TEXT, outcome TEXT, procedure_stage TEXT, tenure_months INTEGER, body_part TEXT, decided_on TEXT);
    CREATE VIRTUAL TABLE archive_fts USING fts5(title, summary, tokenize='unicode61');`);
  db.prepare('INSERT INTO archive_item VALUES(?,?,?,?,?,?,?,?,?)')
    .run('public:limits:1', 'public', 'comwel:limits:1', 'msk', '인정', 'jilbyung', 120, '어깨', '2025-01-02');
  db.close();
}

async function openVault(): Promise<{ vault: LocalVault; root: string }> {
  const root = await mkdtemp(path.join(tmpdir(), 'chiyu-limits-')); roots.push(root);
  const publicArchive = path.join(root, 'public.sqlite3');
  minimalArchive(publicArchive);
  const key = randomBytes(32);
  const vault = await openLocalVault({
    userData: path.join(root, 'user-data'), documents: path.join(root, 'documents'), publicArchive,
    keyProvider: { loadOrCreateKey: async () => Buffer.from(key) }
  });
  opened.push(vault);
  return { vault, root };
}

type Limits = {
  monthlyBudget: number; maxBid: number; maxMonthCost: number; bidBasis: string;
  exploreShare: number; fixedMarketingCost: number; officeFixedCost: number | null;
  reserveNow: number | null; blogHoursPerWeek: number; kinAnswersPerWeek: number;
};
type History = { items: Array<Record<string, unknown>>; current: Limits };

describe('마케팅 기준값', () => {
  it('기본값은 실측에서 온다 — 하루진입가 · 40만원', async () => {
    const { vault } = await openVault();
    const limits = await vault.request('marketingLimits', {}) as Limits;
    // 한 달 기준 진입가는 하루 기준보다 비쌌다(모바일 1.41배·PC 2.64배). 그래서 기본은 하루 기준이다.
    expect(limits.bidBasis).toBe('하루진입가');
    // 현수막에 나가던 40만원을 그대로 옮긴다. 새 돈이 아니다.
    expect(limits.monthlyBudget).toBe(400_000);
    expect(limits.fixedMarketingCost).toBe(400_000);
    // 아직 모르는 값은 비어 있어야 한다 — 지어내지 않는다.
    expect(limits.officeFixedCost).toBeNull();
    expect(limits.reserveNow).toBeNull();
  });

  it('바꾼 칸마다 이력이 남고, 사유도 함께 적힌다', async () => {
    const { vault } = await openVault();
    await vault.request('saveMarketingLimits', { body: {
      monthlyBudget: 600_000, maxMonthCost: 600_000, bidBasis: '막차가', reason: '유입 기록 30건 확인 후 1단계 승급'
    } });

    const history = await vault.request('marketingLimitHistory', { limit: 50 }) as History;
    expect(history.current.monthlyBudget).toBe(600_000);
    expect(history.current.bidBasis).toBe('막차가');

    const fields = history.items.map((row) => String(row.field));
    expect(fields).toContain('monthlyBudget');
    expect(fields).toContain('bidBasis');
    const budgetRow = history.items.find((row) => row.field === 'monthlyBudget')!;
    expect(String(budgetRow.before_value)).toBe('400000');
    expect(String(budgetRow.after_value)).toBe('600000');
    expect(String(budgetRow.reason)).toContain('1단계 승급');

    // 안 바꾼 칸은 이력에 남지 않는다 — 바뀐 자취만 쌓는다.
    expect(fields).not.toContain('blogHoursPerWeek');
  });

  it('두 겹 상한을 스스로 풀지 못한다', async () => {
    const { vault } = await openVault();
    // 월 예산이 월 최대비용보다 크면 거절한다. 한쪽만 올려 두고 다 쓴 줄 아는 일을 막는다.
    await expect(vault.request('saveMarketingLimits', { body: { monthlyBudget: 900_000 } }))
      .rejects.toThrow('월 최대비용');
    const limits = await vault.request('marketingLimits', {}) as Limits;
    expect(limits.monthlyBudget).toBe(400_000);
  });

  it('범위를 벗어난 값과 모르는 입찰 기준은 받지 않는다', async () => {
    const { vault } = await openVault();
    await expect(vault.request('saveMarketingLimits', { body: { bidBasis: '아무거나' } }))
      .rejects.toThrow('입찰 기준');
    await expect(vault.request('saveMarketingLimits', { body: { exploreShare: 0.95 } }))
      .rejects.toThrow('탐색 비율');
    await expect(vault.request('saveMarketingLimits', { body: { kinAnswersPerWeek: 2.5 } }))
      .rejects.toThrow('지식iN');
  });

  it('AI 가 읽는 지표에 기준값과 최근 변경이 실린다', async () => {
    const { vault } = await openVault();
    await vault.request('saveMarketingLimits', { body: { blogHoursPerWeek: 5, reason: '평일 매일 조금씩' } });
    const snapshot = await vault.request('analysisSnapshot', {}) as { limits: Limits; limitChanges: Array<Record<string, unknown>> };
    // AI 가 값 자체를 조언하려면 지금 값과 언제 바뀌었는지를 함께 읽어야 한다.
    expect(snapshot.limits.blogHoursPerWeek).toBe(5);
    expect(snapshot.limitChanges.some((row) => row.field === 'blogHoursPerWeek')).toBe(true);
  });


  it('답변 적은 글 기준은 기본 5 이고, 사무소가 고치면 이력에 남는다', async () => {
    const { vault } = await openVault();
    const before = await vault.request('marketingLimits', {}) as { kinFewAnswerMax: number };
    // 2 로 두면 후보가 거의 안 나온다. 답변 수는 조회 창 안에서 센 하한이다.
    expect(before.kinFewAnswerMax).toBe(5);

    await vault.request('saveMarketingLimits', { body: { kinFewAnswerMax: 7, reason: '후보가 부족해 문을 넓힌다' } });
    const after = await vault.request('marketingLimits', {}) as { kinFewAnswerMax: number };
    expect(after.kinFewAnswerMax).toBe(7);
    const history = await vault.request('marketingLimitHistory', { limit: 10 }) as History;
    const row = history.items.find((item) => item.field === 'kinFewAnswerMax');
    expect(String(row?.before_value)).toBe('5');
    expect(String(row?.after_value)).toBe('7');
  });

  it('조회 상한을 사무소가 고치고, 그 값이 엔진 환경으로 나갈 수 있게 남는다', async () => {
    const { vault } = await openVault();
    await vault.request('saveMarketingLimits', { body: { keywordCacheHours: 6, keywordLookupsPerDay: 3, reason: '호출 수를 아껴 쓴다' } });
    const limits = await vault.request('marketingLimits', {}) as { keywordCacheHours: number; keywordLookupsPerDay: number };
    expect(limits.keywordCacheHours).toBe(6);
    expect(limits.keywordLookupsPerDay).toBe(3);
    // 바꾼 칸은 사유와 함께 남는다 — 나중에 «그때는 몇 건이었나» 를 읽을 수 있어야 한다.
    const history = await vault.request('marketingLimitHistory', { limit: 10 }) as History;
    const fields = history.items.map((row) => String(row.field));
    expect(fields).toContain('keywordLookupsPerDay');
    expect(String(history.items.find((row) => row.field === 'keywordLookupsPerDay')?.reason)).toContain('아껴');
  });
});
