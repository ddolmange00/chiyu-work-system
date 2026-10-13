// 영업·경영·마케팅 분석 — 금고 계약 시험(2026-09-12)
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

/** 판정 통계를 잴 수 있을 만큼 행을 넣은 시험용 공개 아카이브. 근속이 길수록 인정이 많게 만든다. */
function createArchive(filename: string): void {
  const db = new DatabaseSync(filename);
  db.exec(`
    CREATE TABLE archive_item(
      archive_id TEXT PRIMARY KEY, source_layer TEXT, source_type TEXT, source_site TEXT, source_id TEXT UNIQUE,
      title TEXT, summary TEXT, disease_id TEXT, disease_name TEXT, disease_name_ko TEXT, disease_type TEXT,
      disease_group TEXT, claimant_name_status TEXT, body_part TEXT, outcome TEXT, reason_codes_json TEXT,
      reviewed INTEGER, source_url TEXT, case_no TEXT, decided_on TEXT, court TEXT, benefit_type TEXT, license TEXT,
      collected_at TEXT, occupation TEXT, tenure_band TEXT, tenure_text TEXT, tenure_months INTEGER,
      tenure_month_values_json TEXT, watch TEXT, why_win TEXT, why_lose TEXT, decision_order TEXT,
      decision_reason TEXT, legal_citations_json TEXT, content_status TEXT, card_type TEXT, procedure_stage TEXT,
      document_sections_json TEXT, work_profile_json TEXT, extraction_warnings_json TEXT, structure_version TEXT,
      fetch_status TEXT, source_http_status INTEGER, payload_json TEXT
    );
    CREATE VIRTUAL TABLE archive_fts USING fts5(title,summary,decision_reason,decision_order,occupation,body_part,disease_name,tokenize='unicode61');
  `);
  const insert = db.prepare(`INSERT INTO archive_item(archive_id,source_layer,source_id,title,disease_id,outcome,procedure_stage,tenure_months,body_part,decided_on)
    VALUES(?,?,?,?,?,?,?,?,?,?)`);
  let serial = 0;
  // msk: 근속 구간마다 60건(모두 360건 — 근속 회귀의 최소 표본 300건을 넘긴다), 인정 비율 30% → 80% 로 오른다.
  for (const [months, wins] of [[6, 18], [24, 27], [48, 33], [90, 39], [180, 45], [300, 48]] as const) {
    for (let index = 0; index < 60; index++) {
      serial++;
      insert.run(`public:t:${serial}`, 'public', `t:${serial}`, '판정', 'msk', index < wins ? '인정' : '불인정', 'jilbyung', months, index % 2 ? '어깨' : '허리', '2020-05-01');
    }
  }
  for (let index = 0; index < 40; index++) {
    serial++;
    insert.run(`public:t:${serial}`, 'public', `t:${serial}`, '판정', 'cva', index < 15 ? '인정' : '불인정', 'jilbyung', 60, '뇌·심장', '2021-02-01');
  }
  db.exec(`INSERT INTO archive_fts(rowid,title,summary,decision_reason,decision_order,occupation,body_part,disease_name)
    SELECT rowid,title,summary,decision_reason,decision_order,occupation,body_part,disease_name FROM archive_item`);
  db.close();
}

async function openVault(): Promise<LocalVault> {
  const root = await mkdtemp(path.join(tmpdir(), 'chiyu-sales-')); roots.push(root);
  const publicArchive = path.join(root, 'public.sqlite3'); createArchive(publicArchive);
  const vault = await openLocalVault({ userData: path.join(root, 'user-data'), documents: path.join(root, 'documents'), publicArchive, keyProvider: { loadOrCreateKey: async () => randomBytes(32) } });
  opened.push(vault);
  return vault;
}

const newInquiry = async (vault: LocalVault, key: string, body: Record<string, unknown>) =>
  (await vault.request('createInquiry', { idempotencyKey: key, body: { phone: '010-2222-3333', ...body } }) as { inquiryId: string }).inquiryId;

const convert = async (vault: LocalVault, inquiryId: string, key: string, extra: Record<string, unknown> = {}) =>
  (await vault.request('convertInquiry', { id: inquiryId, idempotencyKey: key, body: {
    contractConfirmed: true, privacyNoticeConfirmed: true, sensitiveDataBasisConfirmed: true, legalName: '가나다', phone: '010-2222-3333',
    ageBand: '50대', caseTitle: '분석 사건', diseaseId: 'msk', caseFacts: {}, ...extra
  } }) as { caseId: string }).caseId;

describe('schema 12', () => {
  it('adds the sales columns and the payment, channel cost, and media ledger tables', async () => {
    const vault = await openVault();
    const status = await vault.request('localVaultStatus') as { databasePath: string };
    const db = new DatabaseSync(status.databasePath, { readOnly: true });
    const columns = (db.prepare('PRAGMA table_info(inquiry)').all() as Array<{ name: string }>).map((column) => column.name);
    expect(columns).toEqual(expect.arrayContaining(['search_keyword', 'campaign_code', 'lost_reason', 'first_response_at']));
    expect((db.prepare("SELECT value FROM local_meta WHERE key='schema_version'").get() as { value: string }).value).toBe('12');
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map((row) => row.name);
    // 2026-09-13 계약 §2 — 플레이스 주간·매체 결과까지 한 금고 안에 선다. GA4 보관표는 판 12 에서 없어졌다.
    expect(tables).toEqual(expect.arrayContaining(['payment', 'channel_cost', 'place_weekly', 'channel_results']));
    expect(tables).not.toContain('ga4_cache');
    db.close(); vault.close();
  });
});

describe('inquiry sales fields', () => {
  it('stores keyword, campaign, lost reason and first response, merging on update', async () => {
    const vault = await openVault();
    const id = await newInquiry(vault, 'a', { displayName: '가', source: '온라인', searchKeyword: ' 회전근개파열 산재 ', campaignCode: 'BLOG-MSK-01' });
    let row = (await vault.request('inquiries') as { items: Array<Record<string, unknown>> }).items[0]!;
    expect(row).toMatchObject({ search_keyword: '회전근개파열 산재', campaign_code: 'BLOG-MSK-01', first_response_at: null });
    // 상태를 처음 바꾸면 첫 회신 시각이 채워진다
    await vault.request('setInquiryStatus', { id, body: { status: 'consulted' } });
    row = (await vault.request('inquiries') as { items: Array<Record<string, unknown>> }).items[0]!;
    expect(typeof row.first_response_at).toBe('string');
    // 손으로 고친 값은 이후 상태 변경이 덮지 않는다
    await vault.request('updateInquiry', { id, body: { firstResponseAt: '2026-09-01T01:00:00.000Z' } });
    await vault.request('setInquiryStatus', { id, body: { status: 'not_engaged' } });
    await vault.request('updateInquiry', { id, body: { lostReason: '가격' } });
    row = (await vault.request('inquiries') as { items: Array<Record<string, unknown>> }).items[0]!;
    expect(row).toMatchObject({ first_response_at: '2026-09-01T01:00:00.000Z', lost_reason: '가격', search_keyword: '회전근개파열 산재' });
    await expect(vault.request('updateInquiry', { id, body: { lostReason: '모름' } })).rejects.toThrow(/놓친 이유/);
    // 빈 값은 지운다는 뜻이다
    await vault.request('updateInquiry', { id, body: { campaignCode: '' } });
    row = (await vault.request('inquiries') as { items: Array<Record<string, unknown>> }).items[0]!;
    expect(row.campaign_code).toBeNull();
    vault.close();
  });
});

describe('sales analytics', () => {
  it('counts cohorts, stages, speed, lost reasons and shrinks small groups', async () => {
    const vault = await openVault();
    const won = await newInquiry(vault, 'w', { displayName: '가', source: '온라인', searchKeyword: '요양보호사 허리디스크' });
    const lost = await newInquiry(vault, 'l', { displayName: '나', source: '온라인' });
    await newInquiry(vault, 'o', { displayName: '다', source: '지인소개' });
    await vault.request('setInquiryStatus', { id: won, body: { status: 'consulted' } });
    await convert(vault, won, 'cw');
    await vault.request('setInquiryStatus', { id: lost, body: { status: 'not_engaged' } });
    await vault.request('updateInquiry', { id: lost, body: { lostReason: '연락 두절' } });
    const sales = await vault.request('salesAnalytics') as Record<string, any>;
    expect(sales).toMatchObject({ total: 3, open: 1, lost: 1, converted: 1 });
    expect(sales.cohorts).toHaveLength(1);
    expect(sales.cohorts[0]).toMatchObject({ n: 3, converted: 1, open: 1, lost: 1 });
    expect(sales.stages.toConsult.k).toBe(1);
    expect(sales.stages.toConvert).toMatchObject({ k: 1, n: 1 });
    expect(sales.speed.n).toBe(2);
    expect(sales.speed.missing).toBe(1);
    expect(sales.lostReasons[0]).toMatchObject({ label: '연락 두절', count: 1, cumulative: 1 });
    const online = sales.bySource.rows.find((row: any) => row.name === '온라인');
    expect(online).toMatchObject({ n: 2, converted: 1 });
    // 표본 2건의 50% 는 사전값(30%) 쪽으로 당겨진다
    expect(online.shrunk).toBeGreaterThan(0.3);
    expect(online.shrunk).toBeLessThan(0.5);
    expect(online.undecided).toBe(true);
    expect(sales.byKeyword.rows[0]).toMatchObject({ name: '요양보호사 허리디스크', n: 1, converted: 1 });
    expect(sales.pipeline.byStatus.find((row: any) => row.status === 'new').count).toBe(1);
    vault.close();
  });
});

describe('payments and management analytics', () => {
  it('computes contracted vs collected, outstanding and aging from payments', async () => {
    const vault = await openVault();
    const id = await newInquiry(vault, 'p', { displayName: '라', source: '홍보' });
    const caseId = await convert(vault, id, 'cp', { fee: { retainer: 1_000_000, vatOnRetainer: 'excluded', contingency: 3_000_000, vatOnContingency: 'included' } });
    await vault.request('savePayment', { caseId, body: { kind: '착수금', amount: 600_000, paidAt: '2026-09-05' } });
    await vault.request('savePayment', { caseId, body: { kind: '착수금', amount: 100_000, direction: 'refund', paidAt: '2026-09-06' } });
    await expect(vault.request('savePayment', { caseId, body: { kind: '착수금', amount: 0 } })).rejects.toThrow(/금액/);
    await expect(vault.request('savePayment', { caseId, body: { kind: '상품권', amount: 10 } })).rejects.toThrow(/구분/);
    const list = await vault.request('payments', { caseId }) as Record<string, any>;
    expect(list.items).toHaveLength(2);
    expect(list.summary).toMatchObject({ retainerDue: 1_100_000, contingencyAgreed: 3_000_000, retainerPaid: 500_000, outstanding: 600_000 });
    const management = await vault.request('managementAnalytics') as Record<string, any>;
    expect(management.totals).toMatchObject({ cases: 1, retainerDue: 1_100_000, retainerPaid: 500_000, outstanding: 600_000, contingencyOpen: 3_000_000 });
    expect(management.totals.collectionRate).toBeCloseTo(500_000 / 1_100_000);
    expect(management.aging[0]).toMatchObject({ count: 1, amount: 600_000 });
    expect(management.feeByDisease[0]).toMatchObject({ diseaseId: 'msk', n: 1, avgRetainer: 1_100_000 });
    // 지우려면 사유가 있어야 한다
    await expect(vault.request('deletePayment', { id: list.items[0].paymentId, body: {} })).rejects.toThrow();
    await vault.request('deletePayment', { id: list.items[0].paymentId, body: { reason: '중복 입력' } });
    expect((await vault.request('payments', { caseId }) as Record<string, any>).items).toHaveLength(1);
    vault.close();
  });

  it('records a stage change only when the stage really changes', async () => {
    const vault = await openVault();
    const id = await newInquiry(vault, 's', { displayName: '마', source: '영업' });
    const caseId = await convert(vault, id, 'cs');
    const before = await vault.request('caseDetail', { id: caseId }) as Record<string, any>;
    await vault.request('updateCase', { id: caseId, body: { stage: before.stage } });
    let management = await vault.request('managementAnalytics') as Record<string, any>;
    expect(management.stale[0].known).toBe(false);
    await vault.request('updateCase', { id: caseId, body: { stage: '산재 접수' } });
    management = await vault.request('managementAnalytics') as Record<string, any>;
    expect(management.stale[0]).toMatchObject({ stage: '산재 접수', known: true });
    expect(management.stageAging[0]).toMatchObject({ stage: '산재 접수', count: 1, known: 1 });
    vault.close();
  });
});

describe('marketing analytics', () => {
  it('joins channel cost to inquiries and conversions', async () => {
    const vault = await openVault();
    const id = await newInquiry(vault, 'm1', { displayName: '바', source: '지하철' });
    await newInquiry(vault, 'm2', { displayName: '사', source: '지하철' });
    await convert(vault, id, 'cm');
    const month = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 7);
    await vault.request('saveChannelCost', { body: { month, source: '지하철', amount: 200_000 } });
    await expect(vault.request('saveChannelCost', { body: { month: '2026-13', source: '지하철', amount: 1 } })).rejects.toThrow(/달/);
    const marketing = await vault.request('marketingAnalytics', { days: 90, adSpend: 50_000 }) as Record<string, any>;
    const subway = marketing.sources.find((row: any) => row.name === '지하철');
    expect(subway).toMatchObject({ n: 2, converted: 1, cost: 200_000, cpl: 100_000, cpsc: 200_000 });
    const online = marketing.sources.find((row: any) => row.name === '온라인');
    expect(online).toMatchObject({ n: 0, cost: 50_000, cpl: null });
    expect(marketing.totals).toMatchObject({ inquiries: 2, converted: 1, cost: 250_000 });
    // 0 원은 지운다는 뜻이다
    await vault.request('saveChannelCost', { body: { month, source: '지하철', amount: 0 } });
    expect((await vault.request('channelCosts') as Record<string, any>).items).toHaveLength(0);
    vault.close();
  });

  it('keeps assumptions within range', async () => {
    const vault = await openVault();
    expect(await vault.request('analysisAssumptions')).toMatchObject({ targetAcquisitionShare: 0.15, avgRetainer: null });
    await vault.request('saveAnalysisAssumptions', { body: { avgRetainer: '1,500,000', targetAcquisitionShare: 0.2 } });
    expect(await vault.request('analysisAssumptions')).toMatchObject({ avgRetainer: 1_500_000, targetAcquisitionShare: 0.2, engagePriorMean: 0.3 });
    await expect(vault.request('saveAnalysisAssumptions', { body: { targetAcquisitionShare: 2 } })).rejects.toThrow(/획득비/);
    vault.close();
  });
});

describe('archive statistics', () => {
  it('rates diseases with intervals and fits tenure to approval', async () => {
    const vault = await openVault();
    const archive = await vault.request('archiveStats') as Record<string, any>;
    expect(archive.available).toBe(true);
    const msk = archive.byDisease.find((row: any) => row.diseaseId === 'msk');
    expect(msk.n).toBe(360);
    expect(msk.rate).toBeCloseTo(210 / 360);
    expect(msk.low).toBeLessThan(msk.rate);
    const fit = archive.tenureFits.find((row: any) => row.diseaseId === 'msk');
    expect(fit.fit.b1).toBeGreaterThan(0);
    expect(fit.oddsPerDoubling).toBeGreaterThan(1);
    expect(archive.tenureFits.find((row: any) => row.diseaseId === 'cva')).toBeUndefined();
    expect(archive.bodyParts.map((row: any) => row.part)).toEqual(expect.arrayContaining(['어깨', '허리']));
    vault.close();
  });
});

describe('ai snapshot', () => {
  it('carries aggregates without names, phones or case titles', async () => {
    const vault = await openVault();
    const id = await newInquiry(vault, 'ai', { displayName: '홍길순', source: '온라인', searchKeyword: '진폐 산재' });
    await convert(vault, id, 'cai', { fee: { retainer: 500_000 } });
    await newInquiry(vault, 'ai2', { displayName: '김철수', source: '지인소개' });
    const snapshot = await vault.request('analysisSnapshot') as Record<string, any>;
    const text = JSON.stringify(snapshot);
    expect(text).not.toContain('홍길순');
    expect(text).not.toContain('김철수');
    expect(text).not.toContain('가나다');
    expect(text).not.toContain('010-2222');
    expect(text).not.toContain('분석 사건');
    expect(snapshot.sample).toMatchObject({ inquiries: 2, converted: 1, cases: 1 });
    expect(snapshot.marketing.keywords[0]).toMatchObject({ name: '진폐 산재' });
    expect(snapshot.archive.byDisease.length).toBeGreaterThan(0);
    vault.close();
  });
});
