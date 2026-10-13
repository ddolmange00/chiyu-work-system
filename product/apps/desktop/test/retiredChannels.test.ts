// 당근·밴드·GA4 를 걷어낸 뒤(2026-10, 판 12) 옛 자료가 잃어지지 않는지 본다.
//  · 옛 집행 결과(당근·밴드)는 남고 「기타」 탭의 자료(channelResults)에 원래 이름으로 나온다.
//  · 옛 문의 유입 경로 당근·밴드는 「기타」가 되고 원래 이름은 세부에 남는다.
//  · 처음 보는 매체 이름이 반응 모델·배분을 죽이거나 섞이지 않는다.
//  · GA4 보관표와 저장된 서비스 계정 파일이 없어진다.
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { openLocalVault, type LocalVault } from '../src/main/localVault.js';
import { removeRetiredGa4Credentials, RETIRED_GA4_CREDENTIAL_FILE } from '../src/main/retiredData.js';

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
    .run('public:retired:1', 'public', 'comwel:retired:1', 'msk', '인정', 'jilbyung', 120, '어깨', '2025-01-02');
  db.close();
}

/** 같은 폴더·같은 열쇠로 다시 열 수 있게 연다(판을 되돌린 금고를 다시 여는 시험용). */
async function harness() {
  const root = await mkdtemp(path.join(tmpdir(), 'chiyu-retired-')); roots.push(root);
  const publicArchive = path.join(root, 'public.sqlite3');
  minimalArchive(publicArchive);
  const key = randomBytes(32);
  const userData = path.join(root, 'user-data');
  const open = async (): Promise<LocalVault> => {
    const vault = await openLocalVault({
      userData, documents: path.join(root, 'documents'), publicArchive,
      keyProvider: { loadOrCreateKey: async () => Buffer.from(key) }
    });
    opened.push(vault);
    return vault;
  };
  const databaseFile = path.join(userData, '개인금고', 'chiyu-local.sqlite3');
  return { root, userData, open, databaseFile };
}

/** 판 11 금고를 흉내낸다 — 판을 11 로 되돌리고 GA4 보관표를 되살려 값 하나를 넣는다. */
function rewindToVersion11(databaseFile: string, extra?: (db: DatabaseSync) => void): void {
  const db = new DatabaseSync(databaseFile);
  db.exec('CREATE TABLE IF NOT EXISTS ga4_cache(days INTEGER PRIMARY KEY, fetched_at TEXT NOT NULL, payload TEXT NOT NULL)');
  db.prepare('INSERT OR REPLACE INTO ga4_cache(days,fetched_at,payload) VALUES(?,?,?)').run(28, '2026-09-30T00:00:00.000Z', '{"totals":{"sessions":10}}');
  db.prepare("UPDATE local_meta SET value='11' WHERE key='schema_version'").run();
  extra?.(db);
  db.close();
}

const tableNames = (databaseFile: string): string[] => {
  const db = new DatabaseSync(databaseFile, { readOnly: true });
  const names = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map((row) => row.name);
  db.close();
  return names;
};

/** 이번 달에서 몇 달 앞선 달(KST 기준 — 금고와 같은 셈법). */
function monthBack(back: number): string {
  const kst = new Date(Date.now() + 9 * 3_600_000);
  return new Date(Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth() - back, 1)).toISOString().slice(0, 7);
}

type ResultRow = { id: string; channel: string; spend: number; leads: number; clicks: number; impressions: number };
type ByChannel = { channel: string; spend: number; impressions: number; clicks: number; leads: number; modeled: boolean };
type ChannelResults = { items: ResultRow[]; byChannel: ByChannel[] };

describe('판 12 이관 — 집행 결과', () => {
  it('옛 당근·밴드 집행 결과가 그대로 남고 「기타」 탭 자료에 원래 이름으로 나온다', async () => {
    const { open, databaseFile } = await harness();
    let vault = await open();
    const base = { period_start: '2026-09-01', period_end: '2026-09-07' };
    await vault.request('saveChannelResult', { body: { channel: '당근', ...base, spend: 30_000, impressions: 1_000, clicks: 50, leads: 2 } });
    await vault.request('saveChannelResult', { body: { channel: '밴드', ...base, spend: 10_000, impressions: 5_000, clicks: 20, leads: 0 } });
    await vault.request('saveChannelResult', { body: { channel: '플레이스광고', ...base, spend: 7_000, impressions: 300, clicks: 9, leads: 1 } });
    vault.close();
    rewindToVersion11(databaseFile);

    vault = await open();
    const read = await vault.request('channelResults', {}) as ChannelResults;
    expect(read.items.map((row) => row.channel).sort()).toEqual(['당근', '밴드', '플레이스광고']);
    const carrot = read.byChannel.find((row) => row.channel === '당근')!;
    expect(carrot).toMatchObject({ spend: 30_000, impressions: 1_000, clicks: 50, leads: 2, modeled: false });
    const band = read.byChannel.find((row) => row.channel === '밴드')!;
    expect(band).toMatchObject({ spend: 10_000, modeled: false });
    // 플레이스광고만 배분에 쓰이는 줄이다.
    expect(read.byChannel.find((row) => row.channel === '플레이스광고')!.modeled).toBe(true);
    // 이름으로 거른 보기도 된다.
    const only = await vault.request('channelResults', { channel: '당근' }) as ChannelResults;
    expect(only.items).toHaveLength(1);
    // 옛 줄을 지울 수도 있다 — 이름 제한 없이.
    expect(await vault.request('deleteChannelResult', { id: read.items.find((row) => row.channel === '당근')!.id })).toEqual({ deleted: true });
  });

  it('GA4 보관표(ga4_cache)가 사라지고, 새 금고에는 처음부터 없다', async () => {
    const fresh = await harness();
    const created = await fresh.open();
    created.close();
    expect(tableNames(fresh.databaseFile)).not.toContain('ga4_cache');

    const old = await harness();
    const first = await old.open();
    first.close();
    rewindToVersion11(old.databaseFile);
    expect(tableNames(old.databaseFile)).toContain('ga4_cache');
    const reopened = await old.open();
    reopened.close();
    expect(tableNames(old.databaseFile)).not.toContain('ga4_cache');
    const db = new DatabaseSync(old.databaseFile, { readOnly: true });
    expect((db.prepare("SELECT value FROM local_meta WHERE key='schema_version'").get() as { value: string }).value).toBe('12');
    db.close();
  });

  it('GA4 를 부르는 작업은 더 받지 않는다', async () => {
    const { open } = await harness();
    const vault = await open();
    for (const operation of ['ga4Config', 'ga4Report', 'saveGa4Config', 'clearGa4Config']) {
      await expect(vault.request(operation, {})).rejects.toThrow(/지원하지 않는 작업/);
    }
    const snapshot = await vault.request('analysisSnapshot', { adSpend: null }) as Record<string, unknown>;
    expect(snapshot).not.toHaveProperty('ga4');
    expect(snapshot).toHaveProperty('channelResults');
  });
});

describe('판 12 이관 — 문의 유입 경로', () => {
  it('옛 당근·밴드 유입 경로가 「기타」가 되고 원래 이름이 세부에 남는다', async () => {
    const { open, databaseFile } = await harness();
    let vault = await open();
    const make = (key: string, body: Record<string, unknown>) => vault.request('createInquiry', { idempotencyKey: key, body: { phone: '010-1111-2222', ...body } });
    await make('d1', { displayName: '당근손님', source: '당근', sourceDetail: '구로동 광고' });
    await make('d2', { displayName: '밴드손님', source: '밴드' });
    await make('d3', { displayName: '지하철손님', source: '지하철', sourceDetail: '2호선' });
    await make('d4', { displayName: '온라인손님', source: '온라인' });
    vault.close();
    rewindToVersion11(databaseFile);

    vault = await open();
    const items = (await vault.request('inquiries') as { items: Array<Record<string, unknown>> }).items;
    const by = (name: string) => items.find((item) => item.display_name === name)!;
    expect(by('당근손님')).toMatchObject({ source: '기타', source_detail: '당근 · 구로동 광고' });
    expect(by('밴드손님')).toMatchObject({ source: '기타', source_detail: '밴드' });
    // 지하철·홍보는 문의 유입 경로로 그대로 남는다.
    expect(by('지하철손님')).toMatchObject({ source: '지하철', source_detail: '2호선' });
    expect(by('온라인손님')).toMatchObject({ source: '온라인' });
    // 마케팅 분석 표에도 당근·밴드 줄이 없고 「기타」로 센다.
    const marketing = await vault.request('marketingAnalytics', { days: 0, adSpend: 0 }) as { sources: Array<{ name: string; n: number }> };
    expect(marketing.sources.some((row) => row.name === '당근' || row.name === '밴드')).toBe(false);
    expect(marketing.sources.find((row) => row.name === '기타')!.n).toBe(2);
  });

  it('옛 당근·밴드 채널 비용은 같은 달 「기타」 비용에 합친다', async () => {
    const { open, databaseFile } = await harness();
    let vault = await open();
    const month = monthBack(1);
    await vault.request('saveChannelCost', { body: { month, source: '당근', amount: 40_000 } });
    await vault.request('saveChannelCost', { body: { month, source: '밴드', amount: 10_000 } });
    await vault.request('saveChannelCost', { body: { month, source: '기타', amount: 5_000 } });
    await vault.request('saveChannelCost', { body: { month, source: '지하철', amount: 7_000 } });
    vault.close();
    rewindToVersion11(databaseFile);

    vault = await open();
    const items = (await vault.request('channelCosts') as { items: Array<{ month: string; source: string; amount: number }> }).items;
    expect(items.find((row) => row.source === '기타')!.amount).toBe(55_000);
    expect(items.find((row) => row.source === '지하철')!.amount).toBe(7_000);
    expect(items.some((row) => row.source === '당근' || row.source === '밴드')).toBe(false);
  });

  it('같은 이관을 다시 돌려도 세부가 두 번 붙지 않는다', async () => {
    const { open, databaseFile } = await harness();
    let vault = await open();
    await vault.request('createInquiry', { idempotencyKey: 'once', body: { displayName: '한번만', phone: '010-1111-2222', source: '당근', sourceDetail: '비즈프로필' } });
    vault.close();
    rewindToVersion11(databaseFile);
    vault = await open();
    vault.close();
    // 판이 12 라 이관은 다시 돌지 않는다 — 판을 또 되돌려 흉내내도 이미 「기타」라 건드리지 않는다.
    rewindToVersion11(databaseFile);
    vault = await open();
    const items = (await vault.request('inquiries') as { items: Array<Record<string, unknown>> }).items;
    expect(items[0]).toMatchObject({ source: '기타', source_detail: '당근 · 비즈프로필' });
  });
});

describe('모르는 매체 이름', () => {
  it('「기타」 기록·옛 당근 비용·기타 문의가 있어도 반응 모델과 배분이 죽지 않고 섞이지 않는다', async () => {
    const { open } = await harness();
    const vault = await open();
    const last = monthBack(1);
    // 「기타」 탭에 적은 참고 기록 — 지출이 커도 모델에 들어가면 안 된다.
    await vault.request('saveChannelResult', { body: { channel: '전단지', period_start: `${last}-01`, period_end: `${last}-07`, spend: 900_000, impressions: 1_000, clicks: 10, leads: 5 } });
    await vault.request('saveChannelResult', { body: { channel: '당근', period_start: `${last}-01`, period_end: `${last}-07`, spend: 800_000, impressions: 1_000, clicks: 10, leads: 5 } });
    // 비용 표에 남은 이름도, 문의 경로로만 있는 이름도.
    await vault.request('saveChannelCost', { body: { month: last, source: '엉뚱한매체', amount: 100_000 } });
    await vault.request('saveChannelCost', { body: { month: monthBack(2), source: '온라인', amount: 100_000 } });
    for (let index = 0; index < 3; index++) {
      await vault.request('createInquiry', { idempotencyKey: `etc-${index}`, body: { displayName: `기타${index}`, phone: '010-1111-2222', source: '기타', receivedAt: `${last}-15` } });
      await vault.request('createInquiry', { idempotencyKey: `on-${index}`, body: { displayName: `온${index}`, phone: '010-1111-2222', source: '온라인', receivedAt: `${monthBack(2)}-15` } });
    }

    const model = await vault.request('channelModel', { adSpend: null }) as { fitted: Array<{ channel: string; points: Array<{ spend: number }> }>; excluded: Array<{ channel: string }> };
    expect(model.fitted.map((fit) => fit.channel).sort()).toEqual(['온라인', '플레이스']);
    // 「기타」 탭 지출(전단지·당근)은 어느 곡선의 점에도 들어가지 않는다.
    const allSpends = model.fitted.flatMap((fit) => fit.points.map((point) => point.spend));
    expect(allSpends.some((value) => value >= 800_000)).toBe(false);
    expect(model.excluded.map((row) => row.channel)).not.toContain('전단지');
    // 비용 표에만 있는 낯선 이름은 사유와 함께 모델 밖에 놓인다.
    expect(model.excluded.map((row) => row.channel)).toContain('엉뚱한매체');
    expect(model.excluded.map((row) => row.channel)).toContain('기타');

    const simulation = await vault.request('simulateAllocation', { adSpend: null }) as { optimal: Array<{ channel: string }> };
    expect(simulation.optimal.map((row) => row.channel).every((name) => name === '온라인' || name === '플레이스')).toBe(true);
    const plan = await vault.request('budgetPlan', {}) as { rows: Array<{ name: string }> };
    expect(plan.rows.map((row) => row.name).sort()).toEqual(['온라인', '플레이스']);
    // 집행 결과의 실제 지출은 이번 달 페이스에 그대로 센다(돈은 나갔다) — 죽지 않는지만 본다.
    await expect(vault.request('budgetPacing', { adSpend: null })).resolves.toBeTruthy();
  });
});

describe('저장된 GA4 서비스 계정 파일', () => {
  it('있으면 지우고, 없으면 아무 일도 하지 않으며, 같은 폴더의 다른 파일은 건드리지 않는다', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'chiyu-ga4-file-')); roots.push(root);
    const folder = path.join(root, '마케팅');
    await mkdir(folder, { recursive: true });
    const credential = path.join(root, RETIRED_GA4_CREDENTIAL_FILE);
    expect(RETIRED_GA4_CREDENTIAL_FILE).toBe(path.join('마케팅', 'ga4.json.enc'));
    await writeFile(credential, 'encrypted-service-account');
    await writeFile(path.join(folder, 'searchad.json.enc'), 'keep-me');

    await expect(removeRetiredGa4Credentials(root)).resolves.toEqual({ removed: true });
    await expect(stat(credential)).rejects.toThrow();
    expect(await readdir(folder)).toEqual(['searchad.json.enc']);
    await expect(removeRetiredGa4Credentials(root)).resolves.toEqual({ removed: false });
    // 마케팅 폴더 자체가 없어도 죽지 않는다.
    await expect(removeRetiredGa4Credentials(path.join(root, '없는폴더'))).resolves.toEqual({ removed: false });
  });
});
