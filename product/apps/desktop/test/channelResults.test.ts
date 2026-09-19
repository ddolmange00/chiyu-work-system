// 당근·밴드 집행 결과 — 광고 API 가 없어 결과를 기간 단위로 받아 읽는다.
// 🔴 분모가 0 이면 비율을 만들지 않는다. 0클릭을 「0원짜리 클릭」으로 적지 않는다.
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

function minimalArchive(filename: string): void {
  const db = new DatabaseSync(filename);
  db.exec(`CREATE TABLE archive_item(archive_id TEXT PRIMARY KEY, source_layer TEXT, source_id TEXT UNIQUE, disease_id TEXT, outcome TEXT, procedure_stage TEXT, tenure_months INTEGER, body_part TEXT, decided_on TEXT);
    CREATE VIRTUAL TABLE archive_fts USING fts5(title, summary, tokenize='unicode61');`);
  db.prepare('INSERT INTO archive_item VALUES(?,?,?,?,?,?,?,?,?)')
    .run('public:channel:1', 'public', 'comwel:channel:1', 'msk', '인정', 'jilbyung', 120, '어깨', '2025-01-02');
  db.close();
}

async function openVault(): Promise<LocalVault> {
  const root = await mkdtemp(path.join(tmpdir(), 'chiyu-channel-')); roots.push(root);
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

type Interval = { k: number; n: number; rate: number | null; low: number | null; high: number | null };
type ResultRow = { id: string; channel: string; spend: number; impressions: number; clicks: number; leads: number; ctr: Interval; cpc: number | null; cpl: number | null };
type ChannelResults = {
  items: ResultRow[];
  byChannel: Array<{ channel: string; spend: number; clicks: number; leads: number; ctr: Interval; cpl: number | null; minUnit: number; rule: string }>;
  rules: Record<string, Record<string, unknown>>;
};
type Pacing = {
  month: string; budget: number; spent: number; byChannel: Array<{ channel: string; spent: number }>;
  daysElapsed: number; daysInMonth: number; idealToDate: number; projected: number | null;
  status: 'under' | 'on' | 'over'; demoExcluded: boolean; notes: string[];
};

const entry = (body: Record<string, unknown>) => ({
  body: { channel: '당근', period_start: '2026-09-01', period_end: '2026-09-07', spend: 30_000, impressions: 1_000, clicks: 50, leads: 2, ...body }
});

describe('지역·소셜 매체 결과', () => {
  it('CTR 은 구간으로, CPC·CPL 은 분모가 있을 때만 낸다', async () => {
    const vault = await openVault();
    await vault.request('saveChannelResult', entry({}));
    const read = await vault.request('channelResults', {}) as ChannelResults;
    const row = read.items[0]!;
    expect(row.ctr.rate).toBe(0.05);
    expect(row.ctr.low).toBeGreaterThan(0);
    expect(row.cpc).toBe(600);
    expect(row.cpl).toBe(15_000);

    // 리드가 0이면 「건당 얼마」가 없다 — 0원이 아니라 없음이다.
    await vault.request('saveChannelResult', entry({ channel: '밴드', leads: 0, clicks: 0, impressions: 0, spend: 10_000 }));
    const both = await vault.request('channelResults', {}) as ChannelResults;
    const band = both.items.find((item) => item.channel === '밴드')!;
    expect(band.cpl).toBeNull();
    expect(band.cpc).toBeNull();
    expect(band.ctr.rate).toBeNull();
  });

  it('매체별로 합치고 매체가 정한 최소 단위·규칙을 함께 준다', async () => {
    const vault = await openVault();
    await vault.request('saveChannelResult', entry({}));
    await vault.request('saveChannelResult', entry({ period_start: '2026-09-08', period_end: '2026-09-14', spend: 20_000, clicks: 30, impressions: 500, leads: 1 }));
    await vault.request('saveChannelResult', entry({ channel: '밴드', spend: 5_000 }));

    const all = await vault.request('channelResults', {}) as ChannelResults;
    const carrot = all.byChannel.find((item) => item.channel === '당근')!;
    expect(carrot.spend).toBe(50_000);
    expect(carrot.clicks).toBe(80);
    expect(carrot.cpl).toBe(Math.round(50_000 / 3));
    expect(carrot.minUnit).toBe(500);
    expect(carrot.rule).toContain('일 500원');
    expect(all.rules.밴드).toMatchObject({ minCpm: 1_000, unit: 'CPM' });
    expect(all.rules.플레이스광고).toMatchObject({ minBid: 50, maxBid: 5_000, dailyCap: 100_000 });

    // 매체 하나만 뽑아 볼 수 있다.
    const onlyBand = await vault.request('channelResults', { channel: '밴드' }) as ChannelResults;
    expect(onlyBand.items).toHaveLength(1);
    expect(onlyBand.byChannel).toHaveLength(1);
  });

  it('모르는 매체·뒤집힌 기간·노출보다 많은 클릭은 받지 않는다', async () => {
    const vault = await openVault();
    await expect(vault.request('saveChannelResult', entry({ channel: '인스타' }))).rejects.toThrow(/매체는/);
    await expect(vault.request('saveChannelResult', entry({ period_end: '2026-08-01' }))).rejects.toThrow(/종료일/);
    await expect(vault.request('saveChannelResult', entry({ clicks: 2_000 }))).rejects.toThrow(/클릭이 노출보다/);
  });

  it('같은 id 로 다시 저장하면 고쳐 쓰고, 지우면 사라진다', async () => {
    const vault = await openVault();
    const saved = await vault.request('saveChannelResult', entry({})) as ResultRow;
    await vault.request('saveChannelResult', entry({ id: saved.id, spend: 1_000 }));
    const read = await vault.request('channelResults', {}) as ChannelResults;
    expect(read.items).toHaveLength(1);
    expect(read.items[0]!.spend).toBe(1_000);
    expect(await vault.request('deleteChannelResult', { id: saved.id })).toEqual({ deleted: true });
    await expect(vault.request('deleteChannelResult', { id: saved.id })).rejects.toThrow(/찾지 못했습니다/);
  });
});

describe('예산 페이스', () => {
  const thisMonth = (day: number) => {
    const now = new Date(Date.now() + 9 * 3_600_000);
    return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  };

  it('이번 달 매체 지출과 광고비를 합쳐 이상선과 견준다', async () => {
    const vault = await openVault();
    await vault.request('saveChannelResult', { body: { channel: '당근', period_start: thisMonth(1), period_end: thisMonth(7), spend: 30_000, impressions: 100, clicks: 5, leads: 1 } });
    const pacing = await vault.request('budgetPacing', { adSpend: 10_000 }) as Pacing;
    expect(pacing.budget).toBe(400_000);
    expect(pacing.spent).toBe(40_000);
    expect(pacing.byChannel.map((row) => row.channel).sort()).toEqual(['검색광고', '당근']);
    expect(pacing.idealToDate).toBe(Math.round((400_000 * pacing.daysElapsed) / pacing.daysInMonth));
    expect(pacing.projected).toBe(Math.round((40_000 / pacing.daysElapsed) * pacing.daysInMonth));
    expect(pacing.demoExcluded).toBe(false);
  });

  it('엔진 광고비가 데모면 더하지 않고 그 사실을 적는다', async () => {
    const vault = await openVault();
    const pacing = await vault.request('budgetPacing', { adSpend: null }) as Pacing;
    expect(pacing.demoExcluded).toBe(true);
    expect(pacing.spent).toBe(0);
    expect(pacing.notes.join(' ')).toContain('실측이 아니라');
    // 쓴 돈이 0인데 달이 진행됐으면 「덜 쓰는 중」이다.
    expect(pacing.status).toBe(pacing.idealToDate > 0 ? 'under' : 'on');
  });
});
