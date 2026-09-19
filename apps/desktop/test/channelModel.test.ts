// 반응 모델 통로 — 금고가 지출·문의를 달별로 모아 순수 함수에 넘기는지, UTM 설정이 저장되는지 본다.
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { buildTrackedUrl, openLocalVault, type LocalVault } from '../src/main/localVault.js';

const roots: string[] = [];
const opened: LocalVault[] = [];
afterEach(async () => {
  for (const vault of opened.splice(0)) { try { vault.close(); } catch { /* 이미 닫힘 */ } }
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

function minimalArchive(filename: string): void {
  const db = new DatabaseSync(filename);
  db.exec(`CREATE TABLE archive_item(archive_id TEXT PRIMARY KEY, source_layer TEXT, source_id TEXT UNIQUE, disease_id TEXT, outcome TEXT, procedure_stage TEXT, tenure_months INTEGER, body_part TEXT, decided_on TEXT);
    CREATE VIRTUAL TABLE archive_fts USING fts5(title, summary, tokenize='unicode61');`);
  db.prepare('INSERT INTO archive_item VALUES(?,?,?,?,?,?,?,?,?)')
    .run('public:plan:1', 'public', 'comwel:plan:1', 'msk', '인정', 'jilbyung', 120, '어깨', '2025-01-02');
  db.close();
}

async function openVault(): Promise<LocalVault> {
  const root = await mkdtemp(path.join(tmpdir(), 'chiyu-model-')); roots.push(root);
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

/** 이번 달에서 몇 달 앞선 달(KST 기준 — 금고와 같은 셈법). */
function monthBack(back: number): string {
  const kst = new Date(Date.now() + 9 * 3_600_000);
  return new Date(Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth() - back, 1)).toISOString().slice(0, 7);
}

type Fit = {
  channel: string; a: number | null; aLow: number | null; aHigh: number | null; b: number; bFitted: boolean;
  n: number; shrunk: boolean; note: string; lastSpend: number; currentSpend: number; minUnit: number; prior: number;
  intakeRate: number; fee: number | null; points: Array<{ month: string; spend: number; inquiries: number }>;
};
type Model = {
  fitted: Fit[]; excluded: Array<{ channel: string; why: string }>; months: string[];
  currentMonth: string; lastMonth: string; notes: string[];
  assumptions: { fee: number | null; contingency: number | null; b: number };
  dataQuality: { months: number; channelsWithData: number; monthsWithSpend: number; inquiries: number };
};
type Simulation = {
  budget: number; coldStart: boolean; notes: string[];
  optimal: Array<{ channel: string; spend: number; inquiries: { low: number | null; mid: number | null; high: number | null }; revenue: unknown; marginal: { inquiriesPer10k: number | null; revenuePer10k: number | null }; delta: { vsLast: number; vsCurrent: number }; why: string }>;
  totals: { spend: number; inquiries: number | null; revenue: number | null; roi: number | null };
  custom: Array<{ channel: string; spend: number }> | null;
  curves: Array<{ channel: string; grid: Array<{ spend: number; inquiries: number | null }> }>;
  limits: { monthlyBudget: number; exploreShare: number; moveRate: number };
};

/** 한 달에 문의 몇 건. 접수 날짜를 그 달 15일로 박아 달 경계에 걸리지 않게 한다. */
async function seedInquiries(vault: LocalVault, source: string, month: string, count: number): Promise<void> {
  for (let index = 0; index < count; index++) {
    await vault.request('createInquiry', {
      idempotencyKey: `${source}-${month}-${index}`,
      body: { displayName: `시험${index}`, phone: '010-1111-2222', source, receivedAt: `${month}-15` }
    });
  }
}

describe('반응 모델 통로', () => {
  it('달별 지출과 문의를 매체마다 한 줄로 모은다', async () => {
    const vault = await openVault();
    for (const [back, amount] of [[3, 100_000], [2, 200_000], [1, 400_000]] as const) {
      await vault.request('saveChannelCost', { body: { month: monthBack(back), source: '온라인', amount } });
      await seedInquiries(vault, '온라인', monthBack(back), back === 3 ? 2 : back === 2 ? 3 : 5);
    }
    // 집행 결과 표의 「플레이스광고」는 비용 표의 「플레이스」와 같은 매체다.
    await vault.request('saveChannelResult', {
      body: { channel: '플레이스광고', periodStart: `${monthBack(1)}-01`, periodEnd: `${monthBack(1)}-28`, spend: 50_000, impressions: 1000, clicks: 30, leads: 1 }
    });
    await seedInquiries(vault, '지인소개', monthBack(1), 4);

    const model = await vault.request('channelModel', { adSpend: null }) as Model;
    const online = model.fitted.find((fit) => fit.channel === '온라인')!;
    expect(online.points.map((point) => point.spend)).toEqual([100_000, 200_000, 400_000]);
    expect(online.points.map((point) => point.inquiries)).toEqual([2, 3, 5]);
    expect(online.n).toBe(3);
    expect(online.bFitted).toBe(true);
    expect(online.a).toBeGreaterThan(0);
    expect(online.lastSpend).toBe(400_000);
    expect(online.minUnit).toBe(10_000);
    const place = model.fitted.find((fit) => fit.channel === '플레이스')!;
    expect(place.points).toEqual([{ month: monthBack(1), spend: 50_000, inquiries: 0 }]);
    expect(place.note).toContain('문의가 0건');
    // 지인소개는 돈을 넣는 매체가 아니라 모델 밖이다.
    expect(model.excluded.map((row) => row.channel)).toContain('지인소개');
    expect(model.dataQuality.channelsWithData).toBe(2);
    expect(model.months).toHaveLength(12);
    expect(model.months).not.toContain(model.currentMonth);
    expect(model.notes.some((note) => note.includes('착수금'))).toBe(true);
    expect(model.notes.some((note) => note.includes('실측이 아니라'))).toBe(true);
  });

  it('배분은 기준값 예산을 그대로 쓰고 제약을 지키며 저장하지 않는다', async () => {
    const vault = await openVault();
    await vault.request('saveMarketingLimits', { body: { monthlyBudget: 600_000, maxMonthCost: 1_000_000 } });
    await vault.request('saveAnalysisAssumptions', { body: { avgRetainer: 1_000_000 } });
    for (const [back, amount] of [[3, 100_000], [2, 200_000], [1, 300_000]] as const) {
      await vault.request('saveChannelCost', { body: { month: monthBack(back), source: '온라인', amount } });
      await seedInquiries(vault, '온라인', monthBack(back), 3);
    }
    const plan = await vault.request('simulateAllocation', { adSpend: null }) as Simulation;
    expect(plan.coldStart).toBe(false);
    expect(plan.limits.monthlyBudget).toBe(600_000);
    expect(plan.optimal.reduce((sum, row) => sum + row.spend, 0)).toBe(600_000);
    const online = plan.optimal.find((row) => row.channel === '온라인')!;
    // 지난달 30만원 · 이동률 0.3 → 21만~39만 안에서만 움직인다.
    expect(online.spend).toBeGreaterThanOrEqual(210_000);
    expect(online.spend).toBeLessThanOrEqual(390_000);
    expect(online.marginal.inquiriesPer10k).toBeGreaterThan(0);
    expect(online.marginal.revenuePer10k).toBeGreaterThan(0);
    expect(plan.totals.revenue).toBeGreaterThan(0);
    expect(plan.curves.find((curve) => curve.channel === '온라인')!.grid).toHaveLength(21);
    // 실험값은 저장되지 않는다 — 기준값은 그대로다.
    const experiment = await vault.request('simulateAllocation', { budget: 1_000_000, adSpend: null }) as Simulation;
    expect(experiment.budget).toBe(1_000_000);
    expect((await vault.request('marketingLimits') as { monthlyBudget: number }).monthlyBudget).toBe(600_000);
  });

  it('지출 기록이 없으면 배분 대신 왜 없는지를 말한다', async () => {
    const vault = await openVault();
    const plan = await vault.request('simulateAllocation', { adSpend: null }) as Simulation;
    expect(plan.coldStart).toBe(true);
    expect(plan.optimal).toEqual([]);
    expect(plan.notes.some((note) => note.includes('채널 비용'))).toBe(true);
  });

  it('착수금을 적지 않으면 매출 대신 사유를 남긴다', async () => {
    const vault = await openVault();
    await vault.request('saveChannelCost', { body: { month: monthBack(1), source: '온라인', amount: 200_000 } });
    await seedInquiries(vault, '온라인', monthBack(1), 3);
    const plan = await vault.request('simulateAllocation', { adSpend: null }) as Simulation;
    expect(plan.totals.revenue).toBeNull();
    expect(plan.totals.roi).toBeNull();
    expect(plan.optimal.every((row) => row.revenue === null)).toBe(true);
    expect(plan.notes.some((note) => note.includes('착수금') && note.includes('매출은 계산하지 않'))).toBe(true);
  });
});

describe('랜딩 URL 과 UTM', () => {
  it('설정을 저장하고 미리보기 URL 을 함께 돌려준다', async () => {
    const vault = await openVault();
    const before = await vault.request('marketingTracking') as { landingUrl: string; source: string; configured: boolean; preview: string | null };
    expect(before).toMatchObject({ landingUrl: '', source: 'naver', configured: false, preview: null });

    const saved = await vault.request('saveMarketingTracking', {
      body: { landingUrl: 'https://chiyu.example/sanjae?utm_test=1', campaign: 'powerlink', content: 'shoulder' }
    }) as { configured: boolean; preview: string; campaign: string; content: string };
    expect(saved.configured).toBe(true);
    expect(saved.preview).toContain('&utm_source=naver&utm_medium=cpc&utm_campaign=powerlink');
    expect(saved.preview).toContain(`utm_term=${encodeURIComponent('회전근개파열 산재')}`);
    expect(saved.preview).toContain('utm_content=shoulder');
    const read = await vault.request('marketingTracking') as { landingUrl: string; content: string };
    expect(read.landingUrl).toBe('https://chiyu.example/sanjae?utm_test=1');
    expect(read.content).toBe('shoulder');

    await expect(vault.request('saveMarketingTracking', { body: { landingUrl: 'chiyu.example' } })).rejects.toThrow(/http/);
    await expect(vault.request('saveMarketingTracking', { body: { landingUrl: 'https://chiyu.example', campaign: '파워링크 1' } })).rejects.toThrow(/영문/);
  });

  it('쿼리가 이미 있으면 & 로 잇고, 한글 검색어는 인코딩하며, 조각(#) 앞에 붙인다', () => {
    expect(buildTrackedUrl('https://chiyu.example/lp', '회전근개파열 산재'))
      .toBe(`https://chiyu.example/lp?utm_source=naver&utm_medium=cpc&utm_campaign=powerlink&utm_term=${encodeURIComponent('회전근개파열 산재')}`);
    expect(buildTrackedUrl('https://chiyu.example/lp?a=1', '산재'))
      .toBe(`https://chiyu.example/lp?a=1&utm_source=naver&utm_medium=cpc&utm_campaign=powerlink&utm_term=${encodeURIComponent('산재')}`);
    expect(buildTrackedUrl('https://chiyu.example/lp?a=1&', '산재')).toContain('?a=1&utm_source=');
    // 조각 뒤에 붙이면 브라우저가 쿼리로 읽지 않아 utm 이 조용히 사라진다.
    expect(buildTrackedUrl('https://chiyu.example/lp#form', '산재'))
      .toBe(`https://chiyu.example/lp?utm_source=naver&utm_medium=cpc&utm_campaign=powerlink&utm_term=${encodeURIComponent('산재')}#form`);
    expect(buildTrackedUrl('', '산재')).toBeNull();
    // 검색어가 없거나 검색어 붙이기를 껐으면 utm_term 을 만들지 않는다.
    expect(buildTrackedUrl('https://chiyu.example/lp', '')).not.toContain('utm_term');
    expect(buildTrackedUrl('https://chiyu.example/lp', '산재', { source: 'naver', medium: 'cpc', campaign: 'powerlink', termFromKeyword: false, content: '' }))
      .not.toContain('utm_term');
  });
});
