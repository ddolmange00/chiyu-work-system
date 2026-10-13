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
  it('기본값은 1페이지 가격에서 온다 — 막차가 · 40만원', async () => {
    const { vault } = await openVault();
    const limits = await vault.request('marketingLimits', {}) as Limits;
    // 사무소가 찾는 것은 1페이지 마지막 자리(막차가)다. 하루진입가는 「노출이 시작되는」 값이라 기본이 아니다.
    expect(limits.bidBasis).toBe('막차가');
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
      monthlyBudget: 600_000, maxMonthCost: 600_000, bidBasis: '하루진입가', reason: '유입 기록 30건 확인 후 1단계 승급'
    } });

    const history = await vault.request('marketingLimitHistory', { limit: 50 }) as History;
    expect(history.current.monthlyBudget).toBe(600_000);
    expect(history.current.bidBasis).toBe('하루진입가');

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

  it('검색광고 하루 최대는 한 달 최대와 맞물리고, 다른 칸 저장은 막지 않는다', async () => {
    const { vault } = await openVault();
    const before = await vault.request('marketingLimits', {}) as { maxDailyBudget: number };
    // 엔진이 코드에 박아 두던 10,000원을 그대로 옮긴 기본값이다.
    expect(before.maxDailyBudget).toBe(10_000);
    // 하루 2만 × 30.4일 = 60.8만 > 한 달 최대 40만 — 하루 예산이 한 달 선을 넘게 두지 않는다.
    await expect(vault.request('saveMarketingLimits', { body: { maxDailyBudget: 20_000 } }))
      .rejects.toThrow(/한 달 최대/);
    // 네이버 하루 예산은 10원 단위다.
    await expect(vault.request('saveMarketingLimits', { body: { maxDailyBudget: 2_505 } }))
      .rejects.toThrow(/10원 단위/);
    // 두 칸을 함께 올리면 받는다.
    await vault.request('saveMarketingLimits', { body: { maxDailyBudget: 20_000, maxMonthCost: 700_000 } });
    expect((await vault.request('marketingLimits', {}) as { maxDailyBudget: number }).maxDailyBudget).toBe(20_000);
    // 설정 화면은 모든 칸을 한꺼번에 보낸다 — 하루 최대·한 달 최대가 그대로면 다른 칸 저장은 통과해야 한다.
    await vault.request('saveMarketingLimits', { body: { maxDailyBudget: 20_000, maxMonthCost: 700_000, blogHoursPerWeek: 4 } });
    expect((await vault.request('marketingLimits', {}) as { blogHoursPerWeek: number }).blogHoursPerWeek).toBe(4);
  });

  it('광고 한도는 사무소가 세 칸을 직접 넣어 확정해야 한다 — 기본값으로는 확정되지 않는다', async () => {
    const { vault } = await openVault();
    type Confirmed = { adLimitsConfirmedAt: string | null };
    // 처음에는 확정되지 않았다 — 엔진은 이 상태에서 등록·그룹 생성을 전부 막는다.
    expect((await vault.request('marketingLimits', {}) as Confirmed).adLimitsConfirmedAt).toBeNull();
    // 다른 화면에서 한 칸만 고친 저장은 확정이 아니다.
    await vault.request('saveMarketingLimits', { body: { maxBid: 1_000 } });
    expect((await vault.request('marketingLimits', {}) as Confirmed).adLimitsConfirmedAt).toBeNull();
    // 확정하려면 세 칸을 모두 보내야 한다.
    await expect(vault.request('saveMarketingLimits', { body: { maxDailyBudget: 3_280, confirmAdLimits: true } }))
      .rejects.toThrow(/모두 넣어/);
    // 화면은 월 마케팅 예산(기본 40만)이 한 달 최대보다 크면 함께 낮춰 보낸다 — 금고의 «월 예산 ≤ 월 최대비용» 규칙.
    await expect(vault.request('saveMarketingLimits', { body: { maxDailyBudget: 3_280, maxBid: 1_000, maxMonthCost: 100_000, confirmAdLimits: true } }))
      .rejects.toThrow(/월 예산/);
    await vault.request('saveMarketingLimits', { body: { maxDailyBudget: 3_280, maxBid: 1_000, maxMonthCost: 100_000, monthlyBudget: 100_000, confirmAdLimits: true } });
    const after = await vault.request('marketingLimits', {}) as Confirmed & { maxDailyBudget: number; maxMonthCost: number };
    expect(after.adLimitsConfirmedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(after.maxDailyBudget).toBe(3_280);
    expect(after.maxMonthCost).toBe(100_000);
    // 2주 기간 한도 — 하루 최대 × 기간이 기간 총 한도를 넘으면 받지 않는다(대표님: 「2주만 볼 건데」).
    expect((await vault.request('marketingLimits', {}) as { adPeriodDays: number }).adPeriodDays).toBe(14);
    await expect(vault.request('saveMarketingLimits', { body: { adPeriodDays: 14, adPeriodBudget: 40_000, maxDailyBudget: 3_280 } }))
      .rejects.toThrow(/기간 총 한도/);
    // 화면은 기간 한도를 한 달 기준으로도 옮겨 보낸다 — 총 한도 × 30.4 ÷ 기간(10원 올림) = 108,580원.
    await vault.request('saveMarketingLimits', { body: { adPeriodDays: 14, adPeriodStart: '2026-09-28', adPeriodBudget: 50_000, maxDailyBudget: 3_570, maxMonthCost: 108_580 } });
    const period = await vault.request('marketingLimits', {}) as { adPeriodBudget: number; adPeriodStart: string };
    expect(period.adPeriodBudget).toBe(50_000);
    expect(period.adPeriodStart).toBe('2026-09-28');
  });
});
