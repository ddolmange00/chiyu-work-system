import { randomBytes } from 'node:crypto';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { openLocalVault, type LocalVault } from '../src/main/localVault.js';

const temporaryRoots: string[] = [];

function createPublicArchive(filename: string): void {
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
  db.prepare(`INSERT INTO archive_item VALUES(${Array.from({ length: 45 }, () => '?').join(',')})`).run(
    'public:test:1', 'public', 'comwel_jilbyung_web', 'comwel_disease', 'comwel_jilbyung_web:test:1',
    '어깨 질병판정', '용접공의 어깨 부담업무 판단', 'msk', '회전근개파열', '회전근개파열', '근골격계',
    '근골격계', 'redacted_by_official_source', '어깨', '인정', '["WORK_LOAD"]', 0,
    'https://example.com/decision', '테스트-1', '2025-01-02', '질병판정위원회', '요양', 'unrestricted',
    '2025-01-03', '용접공', '10–19년', '12년', 144, '[144]', null, null, null, '인정',
    '반복적인 어깨 부담업무와 상병의 관련성을 인정한다.', '["산업재해보상보험법 제37조"]', 'source_extracted',
    null, 'jilbyung', '[{"heading":"인정 사실","text":"원고는 용접공으로 12년 동안 근무하며 반복적으로 어깨 부담업무를 하였다."}]',
    '{"occupationEvidence":[{"heading":"인정 사실","quote":"원고는 용접공으로 12년 동안 근무하였다."}],"tenureEvidence":[{"heading":"인정 사실","quote":"원고는 용접공으로 12년 동안 근무하였다."}],"tenureCandidates":[{"text":"12년","months":144,"searchMonths":[144],"searchEligible":true,"evidence":[{"heading":"인정 사실","quote":"원고는 용접공으로 12년 동안 근무하였다."}]}]}',
    '[]', 'source-parse-v15', 'ok', 200, '{}'
  );
  db.exec(`INSERT INTO archive_fts(rowid,title,summary,decision_reason,decision_order,occupation,body_part,disease_name)
    SELECT rowid,title,summary,decision_reason,decision_order,occupation,body_part,disease_name FROM archive_item`);
  db.close();
}

afterEach(async () => {
  for (const root of temporaryRoots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe('localVault core workflow', () => {
  it('persists inquiry, case, calendar and office archive without plaintext PII', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'chiyu-local-vault-')); temporaryRoots.push(root);
    const documents = path.join(root, 'documents'); const publicArchive = path.join(root, 'public.sqlite3'); const key = randomBytes(32);
    createPublicArchive(publicArchive);
    const createVault = () => openLocalVault({ userData: path.join(root, 'user-data'), documents, publicArchive, keyProvider: { loadOrCreateKey: async () => Buffer.from(key) } });
    let vault: LocalVault = await createVault();

    const inquiry = await vault.request('createInquiry', { idempotencyKey: 'inquiry-1', body: { displayName: '로컬테스트고객', phone: '010-9876-5432', source: '소개', occupationHint: '용접공', diseaseHint: 'msk', consultationNote: '양측 어깨 통증 상담' } }) as { inquiryId: string };
    const replay = await vault.request('createInquiry', { idempotencyKey: 'inquiry-1', body: { displayName: '다른이름', phone: '010-1111-2222', source: '온라인' } }) as { inquiryId: string };
    expect(replay.inquiryId).toBe(inquiry.inquiryId);
    const inquiries = await vault.request('inquiries') as { items: Array<Record<string, unknown>> };
    expect(inquiries.items).toHaveLength(1);
    expect(inquiries.items[0]).toMatchObject({ display_name: '로컬테스트고객', phone_display: '010-9876-5432' });

    await vault.request('setInquiryStatus', { id: inquiry.inquiryId, body: { status: 'engagement_review' } });
    const conversionBody = { contractConfirmed: true, privacyNoticeConfirmed: true, sensitiveDataBasisConfirmed: true, legalName: '로컬테스트고객', phone: '010-9876-5432', ageBand: '50대', occupation: '용접공', workplace: '테스트사업장', caseTitle: '어깨 초기 검토', diseaseId: 'msk', caseFacts: { bodyPart: '양측 어깨', workPeriod: '12년', incidentOutline: '반복 용접 작업' } };
    const rollbackProbe = new DatabaseSync(vault.status().databasePath);
    rollbackProbe.exec("CREATE TRIGGER test_case_rollback BEFORE INSERT ON case_record BEGIN SELECT RAISE(ABORT,'forced rollback'); END");
    await expect(vault.request('convertInquiry', { id: inquiry.inquiryId, idempotencyKey: 'convert-rollback', body: conversionBody })).rejects.toThrow('forced rollback');
    expect(Number(rollbackProbe.prepare('SELECT count(*) AS total FROM customer').get().total)).toBe(0);
    expect(Number(rollbackProbe.prepare('SELECT count(*) AS total FROM case_record').get().total)).toBe(0);
    expect(rollbackProbe.prepare('SELECT converted_case_id FROM inquiry WHERE inquiry_id=?').get(inquiry.inquiryId)?.converted_case_id).toBeNull();
    expect(Number(rollbackProbe.prepare("SELECT count(*) AS total FROM idempotency WHERE operation='convertInquiry' AND request_key='convert-rollback'").get().total)).toBe(0);
    rollbackProbe.exec('DROP TRIGGER test_case_rollback');
    rollbackProbe.close();

    const converted = await vault.request('convertInquiry', { id: inquiry.inquiryId, idempotencyKey: 'convert-1', body: conversionBody }) as { customerId: string; caseId: string };
    const dueAt = new Date(Date.now() + 24 * 3_600_000).toISOString();
    await vault.request('updateCase', { id: converted.caseId, body: { legalName: '로컬테스트고객', phone: '010-9876-5432', ageBand: '50대', occupation: '용접공', workplace: '테스트사업장', title: '어깨 사건', diseaseId: 'msk', stage: '접수 준비', nextAction: '신청서 준비', dueAt, caseFacts: { bodyPart: '양측 어깨', workPeriod: '12년', incidentOutline: '반복 용접 작업' } } });
    const cases = await vault.request('cases') as { items: Array<Record<string, unknown>> };
    expect(cases.items[0]).toMatchObject({ case_id: converted.caseId, display_name: '로컬테스트고객', next_action: '신청서 준비' });

    await vault.request('saveFormSubmission', { id: converted.caseId, idempotencyKey: 'form-1', body: { schemaId: 'local.case.progress', schemaVersion: 1, values: { 'case.progressMemo': '신청서 준비 중', 'archive.outcome': '인정', 'archive.summary': '12년 용접 작업의 양측 어깨 부담 사건', 'archive.whyWin': '반복 작업과 충분한 직력', 'archive.watch': '작업 자세와 반복 횟수 확인', 'archive.reasonCodes': 'WORK_LOAD,CAUSATION' } } });
    const archive = await vault.request('archive', { dataset: 'all', q: '어깨', limit: 40 }) as { total: number; datasets: { public: number; office: number }; items: Array<Record<string, unknown>> };
    expect(archive.total).toBe(2);
    expect(archive.datasets).toMatchObject({ public: 1, office: 1 });
    const tenureArchive = await vault.request('archive', { dataset: 'all', q: '12년', limit: 40 }) as { total: number; search: { tenure: { minMonths: number; maxMonths: number } }; items: Array<Record<string, unknown>> };
    expect(tenureArchive.total).toBe(2);
    expect(tenureArchive.search.tenure).toMatchObject({ minMonths: 144, maxMonths: 155 });
    expect(tenureArchive.items.every((item) => item.tenure_band === '10–19년' && (item.tenure_month_values as number[]).includes(144))).toBe(true);
    const publicTenureItem = tenureArchive.items.find((item) => item.source_layer === 'public');
    expect(publicTenureItem?.search_evidence).toContainEqual({ kind: 'tenure', heading: '인정 사실', quote: '원고는 용접공으로 12년 동안 근무하였다.' });
    const occupationArchive = await vault.request('archive', { dataset: 'public', q: '용접공', limit: 40 }) as { items: Array<Record<string, unknown>> };
    expect(occupationArchive.items[0]?.search_evidence).toContainEqual({ kind: 'occupation', heading: '인정 사실', quote: '원고는 용접공으로 12년 동안 근무하였다.' });
    const publicExport = await vault.request('exportData', { scope: 'archive', dataset: 'public', q: '어깨' }) as { base64: string };
    const publicExportCsv = Buffer.from(publicExport.base64, 'base64').toString('utf8');
    expect(publicExportCsv).toContain('"질병·상병","재해유형","산재 부위","직종","근무기간"');
    expect(publicExportCsv).toContain('"회전근개파열","근골격계","어깨","용접공","12년"');

    const event = await vault.request('createCalendarEvent', { idempotencyKey: 'calendar-1', body: { title: '진단서 확인', memo: '원본 수령', startsAt: dueAt, priority: 'high', caseId: converted.caseId } }) as { eventId: string };
    const calendar = await vault.request('calendar', { from: new Date(Date.now() - 86_400_000).toISOString(), to: new Date(Date.now() + 3 * 86_400_000).toISOString() }) as { items: Array<Record<string, unknown>> };
    expect(calendar.items.some((item) => item.event_id === event.eventId && item.title === '진단서 확인')).toBe(true);
    await vault.request('cancelCalendarEvent', { id: event.eventId });

    const backup = await vault.backup();
    expect(backup.size).toBeGreaterThan(0);
    const status = vault.status(); const databaseBytes = await readFile(status.databasePath);
    expect(databaseBytes.includes(Buffer.from('로컬테스트고객'))).toBe(false);
    expect(databaseBytes.includes(Buffer.from('010-9876-5432'))).toBe(false);
    vault.close();

    const legacyProbe = new DatabaseSync(status.databasePath);
    legacyProbe.exec("UPDATE local_meta SET value='1' WHERE key='schema_version'; UPDATE office_archive SET tenure_band=NULL,tenure_months=NULL,tenure_month_values_json='[]',work_profile_json='{}'");
    legacyProbe.close();

    vault = await createVault();
    const reopened = await vault.request('cases') as { items: Array<Record<string, unknown>> };
    expect(reopened.items).toHaveLength(1);
    expect(reopened.items[0]?.display_name).toBe('로컬테스트고객');
    expect(vault.status().officeArchiveCount).toBe(1);
    const migratedArchive = await vault.request('archive', { dataset: 'office', q: '12년', limit: 10 }) as { total: number; items: Array<Record<string, unknown>> };
    expect(migratedArchive.total).toBe(1);
    expect(migratedArchive.items[0]).toMatchObject({ tenure_text: '12년', tenure_band: '10–19년', tenure_months: 144 });
    vault.close();
  });

  it('normalizes a manually created archive card before tenure filtering', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'chiyu-local-vault-')); temporaryRoots.push(root);
    const publicArchive = path.join(root, 'public.sqlite3'); createPublicArchive(publicArchive);
    const vault = await openLocalVault({ userData: path.join(root, 'user-data'), documents: path.join(root, 'documents'), publicArchive, keyProvider: { loadOrCreateKey: async () => randomBytes(32) } });
    await vault.request('createArchiveCard', { idempotencyKey: 'manual-card-1', body: { title: '광업소 장기 직력', summary: '광업소 업무의 비식별 판단 카드', tenureText: '21년', tenureBand: '1년 미만' } });
    const result = await vault.request('archive', { dataset: 'office', q: '21년', limit: 10 }) as { total: number; items: Array<Record<string, unknown>> };
    expect(result.total).toBe(1);
    expect(result.items[0]).toMatchObject({ tenure_text: '21년', tenure_band: '20년 이상', tenure_months: 252, tenure_month_values: [252] });
    vault.close();
  });

  // 사건 수정 폼은 자기가 아는 칸만 보낸다. 저장이 나머지 사실을 지우면 안 되고,
  // 상세 응답의 키 이름은 수정 폼이 읽는 이름과 같아야 한다(둘이 어긋나 값이 사라진 적이 있다).
  it('keeps case facts the edit form does not send, and answers with the keys that form reads', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'chiyu-local-vault-')); temporaryRoots.push(root);
    const publicArchive = path.join(root, 'public.sqlite3'); createPublicArchive(publicArchive);
    const vault = await openLocalVault({ userData: path.join(root, 'user-data'), documents: path.join(root, 'documents'), publicArchive, keyProvider: { loadOrCreateKey: async () => randomBytes(32) } });

    const inquiry = await vault.request('createInquiry', { idempotencyKey: 'facts-inquiry', body: { displayName: '사실보존고객', phone: '010-2222-3333', source: '소개' } }) as { inquiryId: string };
    const converted = await vault.request('convertInquiry', { id: inquiry.inquiryId, idempotencyKey: 'facts-convert', body: { contractConfirmed: true, privacyNoticeConfirmed: true, sensitiveDataBasisConfirmed: true, legalName: '사실보존고객', phone: '010-2222-3333', ageBand: '50대', caseTitle: '어깨 초기 검토', diseaseId: 'msk', caseFacts: { bodyPart: '양측 어깨', workPeriod: '12년', incidentOutline: '반복 용접 작업', legacyReference: 'A-2019-0007' } } }) as { caseId: string };

    const opened = await vault.request('caseDetail', { id: converted.caseId }) as { facts: Record<string, unknown> };
    expect(opened.facts).toMatchObject({ bodyPart: '양측 어깨', workPeriod: '12년', incidentOutline: '반복 용접 작업' });

    await vault.request('updateCase', { id: converted.caseId, body: { legalName: '사실보존고객', phone: '010-2222-3333', ageBand: '50대', title: '어깨 사건', diseaseId: 'msk', stage: '접수 준비', caseFacts: { bodyPart: '우측 어깨', workPeriod: '12년', incidentOutline: '반복 용접 작업' } } });
    const afterEdit = await vault.request('caseDetail', { id: converted.caseId }) as { facts: Record<string, unknown> };
    expect(afterEdit.facts.bodyPart).toBe('우측 어깨');
    expect(afterEdit.facts.legacyReference).toBe('A-2019-0007');
    vault.close();
  });

  // 상담 완료 뒤에도 이전 단계로 되돌릴 수 있어야 한다.
  it('moves an inquiry between consultation states in both directions', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'chiyu-local-vault-')); temporaryRoots.push(root);
    const publicArchive = path.join(root, 'public.sqlite3'); createPublicArchive(publicArchive);
    const vault = await openLocalVault({ userData: path.join(root, 'user-data'), documents: path.join(root, 'documents'), publicArchive, keyProvider: { loadOrCreateKey: async () => randomBytes(32) } });

    const inquiry = await vault.request('createInquiry', { idempotencyKey: 'status-inquiry', body: { displayName: '상태전이고객', phone: '010-4444-5555', source: '워킹' } }) as { inquiryId: string };
    for (const status of ['consulted', 'new', 'consulted', 'engagement_review', 'consulted', 'new', 'not_engaged', 'consulted']) {
      await vault.request('setInquiryStatus', { id: inquiry.inquiryId, body: { status } });
      const items = (await vault.request('inquiries') as { items: Array<Record<string, unknown>> }).items;
      expect(items[0]?.status).toBe(status);
    }
    vault.close();
  });

  // 소개자명은 유입 경로 문자열이 아니라 암호화 blob에 남는다.
  it('stores a referral name encrypted and keeps it through an update', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'chiyu-local-vault-')); temporaryRoots.push(root);
    const publicArchive = path.join(root, 'public.sqlite3'); createPublicArchive(publicArchive);
    const vault = await openLocalVault({ userData: path.join(root, 'user-data'), documents: path.join(root, 'documents'), publicArchive, keyProvider: { loadOrCreateKey: async () => randomBytes(32) } });

    const inquiry = await vault.request('createInquiry', { idempotencyKey: 'referral-1', body: { displayName: '소개받은고객', phone: '010-6666-7777', source: '소개', referrerName: '김소개' } }) as { inquiryId: string };
    const listed = (await vault.request('inquiries') as { items: Array<Record<string, unknown>> }).items[0];
    expect(listed).toMatchObject({ source: '소개', referrer_name: '김소개' });

    await vault.request('updateInquiry', { id: inquiry.inquiryId, body: { occupationHint: '용접공' } });
    expect((await vault.request('inquiries') as { items: Array<Record<string, unknown>> }).items[0]?.referrer_name).toBe('김소개');

    await vault.request('updateInquiry', { id: inquiry.inquiryId, body: { source: '워킹', referrerName: '' } });
    const cleared = (await vault.request('inquiries') as { items: Array<Record<string, unknown>> }).items[0];
    expect(cleared?.source).toBe('워킹');
    expect(cleared?.referrer_name).toBeUndefined();

    const databaseBytes = await readFile(vault.status().databasePath);
    expect(databaseBytes.includes(Buffer.from('김소개'))).toBe(false);
    vault.close();
  });

  // 9/10~9/12 일정은 9/11 에도 잡혀야 한다. 장소는 표가 아니라 암호blob 에 남는다.
  it('keeps a multi-day event visible on the days it spans and stores its place encrypted', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'chiyu-local-vault-')); temporaryRoots.push(root);
    const publicArchive = path.join(root, 'public.sqlite3'); createPublicArchive(publicArchive);
    const vault = await openLocalVault({ userData: path.join(root, 'user-data'), documents: path.join(root, 'documents'), publicArchive, keyProvider: { loadOrCreateKey: async () => randomBytes(32) } });

    const startsAt = '2026-09-10T01:00:00.000Z'; const endsAt = '2026-09-12T09:00:00.000Z';
    const event = await vault.request('createCalendarEvent', { idempotencyKey: 'span-1', body: { title: '특별진찰 동행', startsAt, endsAt, location: '근로복지공단 서울관악지사', address: '서울특별시 동작구 보라매로5길 23', priority: 'high' } }) as { eventId: string };

    const middleDay = await vault.request('calendar', { from: '2026-09-11T00:00:00.000Z', to: '2026-09-12T00:00:00.000Z' }) as { items: Array<Record<string, unknown>> };
    const spanned = middleDay.items.find((item) => item.event_id === event.eventId);
    expect(spanned).toBeTruthy();
    expect(spanned).toMatchObject({ location: '근로복지공단 서울관악지사', address: '서울특별시 동작구 보라매로5길 23', ends_at: endsAt });

    const after = await vault.request('calendar', { from: '2026-09-13T00:00:00.000Z', to: '2026-09-14T00:00:00.000Z' }) as { items: Array<Record<string, unknown>> };
    expect(after.items.some((item) => item.event_id === event.eventId)).toBe(false);

    await expect(vault.request('createCalendarEvent', { idempotencyKey: 'span-bad', body: { title: '거꾸로 일정', startsAt: endsAt, endsAt: startsAt } })).rejects.toThrow('앞설 수 없습니다');

    const databaseBytes = await readFile(vault.status().databasePath);
    expect(databaseBytes.includes(Buffer.from('보라매로5길'))).toBe(false);
    vault.close();
  });

  // 공단 관할·담당자는 수정 폼이 보내는 다른 사실과 같은 자리에 병합돼야 한다.
  it('stores the COMWEL branch and officer alongside the other case facts', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'chiyu-local-vault-')); temporaryRoots.push(root);
    const publicArchive = path.join(root, 'public.sqlite3'); createPublicArchive(publicArchive);
    const vault = await openLocalVault({ userData: path.join(root, 'user-data'), documents: path.join(root, 'documents'), publicArchive, keyProvider: { loadOrCreateKey: async () => randomBytes(32) } });

    const inquiry = await vault.request('createInquiry', { idempotencyKey: 'comwel-inquiry', body: { displayName: '관할확인고객', phone: '010-8888-9999', source: '워킹' } }) as { inquiryId: string };
    const converted = await vault.request('convertInquiry', { id: inquiry.inquiryId, idempotencyKey: 'comwel-convert', body: { contractConfirmed: true, privacyNoticeConfirmed: true, sensitiveDataBasisConfirmed: true, legalName: '관할확인고객', phone: '010-8888-9999', ageBand: '60대', caseTitle: '난청 검토', diseaseId: 'hl', caseFacts: { bodyPart: '양측 귀', workPeriod: '25년', incidentOutline: '조선소 소음' } } }) as { caseId: string };

    await vault.request('updateCase', { id: converted.caseId, body: { legalName: '관할확인고객', phone: '010-8888-9999', ageBand: '60대', title: '난청 검토', diseaseId: 'hl', stage: '산재 접수', caseFacts: { comwelBranch: '서울관악지사', comwelOfficer: '김주무관' } } });
    const detail = await vault.request('caseDetail', { id: converted.caseId }) as { facts: Record<string, unknown> };
    expect(detail.facts).toMatchObject({ bodyPart: '양측 귀', workPeriod: '25년', comwelBranch: '서울관악지사', comwelOfficer: '김주무관' });
    vault.close();
  });

  // 약정 금액은 착수에서 받고 수정에서 고칠 수 있어야 하며, 안 보내면 있던 값이 남아야 한다.
  it('keeps the engagement fee through an update that does not mention it', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'chiyu-local-vault-')); temporaryRoots.push(root);
    const publicArchive = path.join(root, 'public.sqlite3'); createPublicArchive(publicArchive);
    const vault = await openLocalVault({ userData: path.join(root, 'user-data'), documents: path.join(root, 'documents'), publicArchive, keyProvider: { loadOrCreateKey: async () => randomBytes(32) } });

    const inquiry = await vault.request('createInquiry', { idempotencyKey: 'fee-inquiry', body: { displayName: '약정고객', phone: '010-5555-6666', source: '소개', referrerName: '박소개' } }) as { inquiryId: string };
    const converted = await vault.request('convertInquiry', { id: inquiry.inquiryId, idempotencyKey: 'fee-convert', body: { contractConfirmed: true, privacyNoticeConfirmed: true, sensitiveDataBasisConfirmed: true, legalName: '약정고객', phone: '010-5555-6666', ageBand: '40대', caseTitle: '어깨 검토', diseaseId: 'msk', caseFacts: { bodyPart: '어깨' }, fee: { retainer: '1,000,000', vatOnRetainer: 'excluded', contingency: '3000000', vatOnContingency: 'included', note: '보상금의 10%' } } }) as { caseId: string };

    const opened = await vault.request('caseDetail', { id: converted.caseId }) as { fee: Record<string, unknown> };
    expect(opened.fee).toMatchObject({ retainer: 1_000_000, vatOnRetainer: 'excluded', contingency: 3_000_000, vatOnContingency: 'included', note: '보상금의 10%' });

    // 약정을 언급하지 않는 수정에서는 값이 남는다.
    await vault.request('updateCase', { id: converted.caseId, body: { legalName: '약정고객', phone: '010-5555-6666', ageBand: '40대', title: '어깨 검토', diseaseId: 'msk', stage: '산재 접수' } });
    const kept = await vault.request('caseDetail', { id: converted.caseId }) as { fee: Record<string, unknown> };
    expect(kept.fee).toMatchObject({ retainer: 1_000_000, contingency: 3_000_000 });

    // 숫자가 아닌 값은 조용히 0 으로 만들지 않고 거절한다.
    await expect(vault.request('updateCase', { id: converted.caseId, body: { title: '어깨 검토', fee: { retainer: '백만원' } } })).rejects.toThrow('착수금');
    vault.close();
  });

  // 「상담 예정」은 상태에서 뺐다(2026-09-08 요청). 새로 넣을 수도 없고, 이미 있던 것은 「새 문의」로 돌아온다.
  it('rejects the removed scheduled status and moves old rows back to new', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'chiyu-local-vault-')); temporaryRoots.push(root);
    const publicArchive = path.join(root, 'public.sqlite3'); createPublicArchive(publicArchive);
    const key = randomBytes(32);
    const createVault = () => openLocalVault({ userData: path.join(root, 'user-data'), documents: path.join(root, 'documents'), publicArchive, keyProvider: { loadOrCreateKey: async () => Buffer.from(key) } });
    let vault: LocalVault = await createVault();

    const inquiry = await vault.request('createInquiry', { idempotencyKey: 'gone-status', body: { displayName: '예정고객', phone: '010-7777-8888', source: '워킹' } }) as { inquiryId: string };
    await expect(vault.request('setInquiryStatus', { id: inquiry.inquiryId, body: { status: 'scheduled' } })).rejects.toThrow();
    const databasePath = vault.status().databasePath;
    vault.close();

    // 예전 금고를 흉내 낸다 — 그 시절 상태값을 직접 써 넣고 이관 표시를 되돌린다.
    const legacy = new DatabaseSync(databasePath);
    legacy.exec("UPDATE inquiry SET status='scheduled'; UPDATE local_meta SET value='2' WHERE key='schema_version'");
    legacy.close();

    vault = await createVault();
    const items = (await vault.request('inquiries') as { items: Array<Record<string, unknown>> }).items;
    expect(items[0]?.status).toBe('new');
    vault.close();
  });

  // 사건 관리 양식에서 「결과 가능성 검토」 절을 뺐다(2026-09-08 판정). 칸이 하나도 남지 않아야 한다.
  it('publishes disease forms without the outcome-review section', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'chiyu-local-vault-')); temporaryRoots.push(root);
    const publicArchive = path.join(root, 'public.sqlite3'); createPublicArchive(publicArchive);
    const vault = await openLocalVault({ userData: path.join(root, 'user-data'), documents: path.join(root, 'documents'), publicArchive, keyProvider: { loadOrCreateKey: async () => randomBytes(32) } });

    const template = await vault.request('formTemplates', { diseaseId: 'msk' }) as { selected: { groups: string[]; fields: Array<Record<string, unknown>> } };
    expect(template.selected.groups).not.toContain('결과 가능성 검토');
    expect(template.selected.fields.some((item) => String(item.fieldKey).startsWith('assessment.'))).toBe(false);
    // 남아 있어야 하는 절까지 함께 지우지 않았는지 본다.
    expect(template.selected.groups).toContain('판단 아카이브 기록');
    expect(template.selected.groups).toContain('사건 기본');
    vault.close();
  });

  // 접수 날짜는 손으로 정할 수 있고, 유입 경로의 세부(소개자·영업사원·어떤 홍보인지)는 암호문에 남는다.
  it('keeps a hand-set intake date and an encrypted source detail', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'chiyu-local-vault-')); temporaryRoots.push(root);
    const publicArchive = path.join(root, 'public.sqlite3'); createPublicArchive(publicArchive);
    const vault = await openLocalVault({ userData: path.join(root, 'user-data'), documents: path.join(root, 'documents'), publicArchive, keyProvider: { loadOrCreateKey: async () => randomBytes(32) } });

    await vault.request('createInquiry', { idempotencyKey: 'received-1', body: {
      displayName: '접수날짜고객', phone: '010-2222-3333', source: '홍보', sourceDetail: '구로역 현수막',
      receivedAt: '2026-08-21', diseaseHint: 'etc', diseaseDetail: '화학물질 중독'
    } });
    const items = (await vault.request('inquiries') as { items: Array<Record<string, unknown>> }).items;
    expect(String(items[0]?.received_at)).toContain('2026-08-2');
    expect(items[0]).toMatchObject({ source: '홍보', source_detail: '구로역 현수막', disease_hint: 'etc', disease_detail: '화학물질 중독' });

    // 세부는 평문으로 남지 않는다.
    const databaseBytes = await readFile(vault.status().databasePath);
    expect(databaseBytes.includes(Buffer.from('구로역 현수막'))).toBe(false);

    // 날짜 형식이 아니면 조용히 오늘로 만들지 않고 거절한다.
    await expect(vault.request('createInquiry', { idempotencyKey: 'received-2', body: {
      displayName: '형식오류고객', phone: '010-2222-4444', source: '워킹', receivedAt: '어제'
    } })).rejects.toThrow('접수 날짜');
    vault.close();
  });

  // 옛 경로 이름은 새 이름으로 옮기되, 그 이름이 담고 있던 정보를 세부 칸에 남긴다.
  it('moves legacy source names into the new list without losing what they meant', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'chiyu-local-vault-')); temporaryRoots.push(root);
    const publicArchive = path.join(root, 'public.sqlite3'); createPublicArchive(publicArchive);
    const key = randomBytes(32);
    const createVault = () => openLocalVault({ userData: path.join(root, 'user-data'), documents: path.join(root, 'documents'), publicArchive, keyProvider: { loadOrCreateKey: async () => Buffer.from(key) } });
    let vault: LocalVault = await createVault();
    await vault.request('createInquiry', { idempotencyKey: 'legacy-1', body: { displayName: '옛경로고객', phone: '010-3333-4444', source: '온라인' } });
    const databasePath = vault.status().databasePath;
    vault.close();

    // 예전 금고를 흉내 낸다 — 그 시절 경로 이름을 직접 써 넣고 이관 표시를 되돌린다.
    const legacy = new DatabaseSync(databasePath);
    legacy.exec("UPDATE inquiry SET source='네이버 검색'; UPDATE local_meta SET value='3' WHERE key='schema_version'");
    legacy.close();

    vault = await createVault();
    const items = (await vault.request('inquiries') as { items: Array<Record<string, unknown>> }).items;
    expect(items[0]).toMatchObject({ source: '온라인', source_detail: '네이버 검색' });
    vault.close();
  });

  // 반복 일정 — 규칙 한 줄로 회차를 펼치고, 한 회차만 빼고, 규칙을 고칠 수 있어야 한다.
  it('repeats an event by rule, skips one occurrence and edits the rule', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'chiyu-local-vault-')); temporaryRoots.push(root);
    const publicArchive = path.join(root, 'public.sqlite3'); createPublicArchive(publicArchive);
    const vault = await openLocalVault({ userData: path.join(root, 'user-data'), documents: path.join(root, 'documents'), publicArchive, keyProvider: { loadOrCreateKey: async () => randomBytes(32) } });

    // 2026-09-07 은 월요일이다. 매주 월요일, 10월 5일까지.
    const created = await vault.request('createCalendarEvent', { idempotencyKey: 'repeat-1', body: {
      title: '주간 사건 점검', startsAt: '2026-09-07T09:00:00', priority: 'normal',
      repeat: { freq: 'weekly', weekdays: [1], until: '2026-10-05' }
    } }) as { eventId: string };

    const range = async () => (await vault.request('calendar', { from: '2026-09-01T00:00:00.000Z', to: '2026-10-31T00:00:00.000Z' }) as { items: Array<Record<string, unknown>> })
      .items.filter((item) => item.master_event_id === created.eventId);

    const first = await range();
    expect(first.map((item) => item.occurrence_date)).toEqual(['2026-09-07', '2026-09-14', '2026-09-21', '2026-09-28', '2026-10-05']);

    // 한 회차만 뺀다. 나머지는 남는다.
    await vault.request('cancelCalendarEvent', { id: `${created.eventId}@2026-09-21` });
    expect((await range()).map((item) => item.occurrence_date)).toEqual(['2026-09-07', '2026-09-14', '2026-09-28', '2026-10-05']);

    // 회차를 열어 고쳐도 규칙 한 줄을 고친다. 매월 첫째 월요일로 바꾼다.
    await vault.request('updateCalendarEvent', { id: `${created.eventId}@2026-09-14`, body: {
      title: '월간 사건 점검', repeat: { freq: 'monthlyWeekday', weekdays: [1], week: 1, until: '2026-12-31' }
    } });
    const monthly = await range();
    expect(monthly.map((item) => item.occurrence_date)).toEqual(['2026-09-07', '2026-10-05']);
    expect(monthly[0]?.title).toBe('월간 사건 점검');

    // 요일은 여러 개를 고를 수 있다. 매주 월·수, 9월 한 달.
    const twice = await vault.request('createCalendarEvent', { idempotencyKey: 'repeat-3', body: {
      title: '주 2회 점검', startsAt: '2026-09-07T09:00:00',
      repeat: { freq: 'weekly', weekdays: [1, 3], until: '2026-09-30' }
    } }) as { eventId: string };
    const twiceDays = (await vault.request('calendar', { from: '2026-09-01T00:00:00.000Z', to: '2026-10-01T00:00:00.000Z' }) as { items: Array<Record<string, unknown>> })
      .items.filter((item) => item.master_event_id === twice.eventId).map((item) => item.occurrence_date);
    expect(twiceDays).toEqual(['2026-09-07', '2026-09-09', '2026-09-14', '2026-09-16', '2026-09-21', '2026-09-23', '2026-09-28', '2026-09-30']);

    // 예전 자료의 요일 하나짜리 규칙도 그대로 읽는다.
    const legacyWeekday = await vault.request('createCalendarEvent', { idempotencyKey: 'repeat-4', body: {
      title: '옛 규칙', startsAt: '2026-09-07T09:00:00', repeat: { freq: 'weekly', weekday: 1, until: '2026-09-21' }
    } }) as { eventId: string };
    const legacyDays = (await vault.request('calendar', { from: '2026-09-01T00:00:00.000Z', to: '2026-10-01T00:00:00.000Z' }) as { items: Array<Record<string, unknown>> })
      .items.filter((item) => item.master_event_id === legacyWeekday.eventId).map((item) => item.occurrence_date);
    expect(legacyDays).toEqual(['2026-09-07', '2026-09-14', '2026-09-21']);

    // 끝나는 날이 없는 반복은 만들지 않는다.
    await expect(vault.request('createCalendarEvent', { idempotencyKey: 'repeat-2', body: {
      title: '끝없는 반복', startsAt: '2026-09-07T09:00:00', repeat: { freq: 'weekly', weekdays: [1] }
    } })).rejects.toThrow('반복 종료일');
    vault.close();
  });
});

// 요청사항 1① 「상담 날짜 입력 칸」 — 접수 날짜와 따로 저장되고, 고치면 바뀌고, 비우면 지워진다.
describe('consultation date', () => {
  it('stores the consultation date separately from the received date', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'chiyu-local-vault-')); temporaryRoots.push(root);
    const publicArchive = path.join(root, 'public.sqlite3'); createPublicArchive(publicArchive);
    const vault = await openLocalVault({ userData: path.join(root, 'user-data'), documents: path.join(root, 'documents'), publicArchive, keyProvider: { loadOrCreateKey: async () => randomBytes(32) } });
    const row = async (id: string) => (await vault.request('inquiries') as { items: Array<Record<string, unknown>> }).items.find((item) => item.inquiry_id === id)!;
    const { inquiryId } = await vault.request('createInquiry', { idempotencyKey: 'consulted-date', body: { displayName: '상담일고객', phone: '010-7777-8888', source: '워킹', receivedAt: '2026-09-08', consultedAt: '2026-09-10' } }) as { inquiryId: string };
    expect((await row(inquiryId)).consulted_at).toBe('2026-09-10');
    await vault.request('updateInquiry', { id: inquiryId, body: { phone: '010-7777-8888', source: '워킹', consultationNote: '메모만 고침' } });
    expect((await row(inquiryId)).consulted_at).toBe('2026-09-10');
    await vault.request('updateInquiry', { id: inquiryId, body: { phone: '010-7777-8888', source: '워킹', consultedAt: '2026-09-11' } });
    expect((await row(inquiryId)).consulted_at).toBe('2026-09-11');
    await vault.request('updateInquiry', { id: inquiryId, body: { phone: '010-7777-8888', source: '워킹', consultedAt: '' } });
    expect((await row(inquiryId)).consulted_at ?? null).toBeNull();
    vault.close();
  });
});

// 2026-09-11 — 사건 양식 편집 캔버스. 폭(¼ 단위)과 여러 줄 칸 높이가 저장되고 사건 화면 양식까지 간다.
describe('case form layout', () => {
  it('keeps width and height from the layout editor and hands them to the case form', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'chiyu-local-vault-')); temporaryRoots.push(root);
    const publicArchive = path.join(root, 'public.sqlite3'); createPublicArchive(publicArchive);
    const vault = await openLocalVault({ userData: path.join(root, 'user-data'), documents: path.join(root, 'documents'), publicArchive, keyProvider: { loadOrCreateKey: async () => randomBytes(32) } });
    type Field = { fieldKey: string; label: string; type: string; group: string; width: number; rows?: number; hidden: boolean };
    const read = async () => (await vault.request('formTemplates', { diseaseId: 'hl' }) as { selected: { fields: Field[] } }).selected.fields;

    const before = await read();
    const tall = before.find((field) => field.type === 'long_text');
    const short = before.find((field) => field.type !== 'long_text');
    expect(tall).toBeDefined();
    expect(short).toBeDefined();
    // 따로 정하지 않은 여러 줄 칸은 한 줄 전체·3줄
    expect(tall!.width).toBe(4);
    expect(tall!.rows).toBe(3);

    await vault.request('saveFormTemplate', {
      diseaseId: 'hl',
      fields: before.map((field, order) => ({
        fieldKey: field.fieldKey, label: field.label, hidden: field.hidden, order, type: field.type, group: field.group,
        width: field.fieldKey === tall!.fieldKey ? 3 : field.fieldKey === short!.fieldKey ? 2 : field.width,
        ...(field.fieldKey === tall!.fieldKey ? { rows: 7 } : {})
      }))
    });
    const after = await read();
    expect(after.find((field) => field.fieldKey === tall!.fieldKey)).toMatchObject({ width: 3, rows: 7 });
    expect(after.find((field) => field.fieldKey === short!.fieldKey)?.width).toBe(2);

    // 사건 화면이 받는 양식에도 같은 값이 간다
    const { inquiryId } = await vault.request('createInquiry', { idempotencyKey: 'layout-inquiry', body: { displayName: '배치고객', phone: '010-1212-3434', source: '워킹' } }) as { inquiryId: string };
    const { caseId } = await vault.request('convertInquiry', { id: inquiryId, idempotencyKey: 'layout-convert', body: { contractConfirmed: true, privacyNoticeConfirmed: true, sensitiveDataBasisConfirmed: true, legalName: '배치고객', phone: '010-1212-3434', ageBand: '50대', caseTitle: '배치 사건', diseaseId: 'hl', caseFacts: {} } }) as { caseId: string };
    const detail = await vault.request('caseDetail', { id: caseId }) as { form: { definition: { fields: Field[] } } };
    expect(detail.form.definition.fields.find((field) => field.fieldKey === tall!.fieldKey)).toMatchObject({ width: 3, rows: 7 });
    vault.close();
  });
  it('옛 모양으로 적힌 반복 규칙을 읽고, 지금 모양으로 다시 적는다', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'chiyu-local-vault-')); temporaryRoots.push(root);
    const documents = path.join(root, 'documents'); const publicArchive = path.join(root, 'public.sqlite3'); const key = randomBytes(32);
    createPublicArchive(publicArchive);
    const createVault = () => openLocalVault({ userData: path.join(root, 'user-data'), documents, publicArchive, keyProvider: { loadOrCreateKey: async () => Buffer.from(key) } });
    let vault: LocalVault = await createVault();
    const legacy = await vault.request('createCalendarEvent', { idempotencyKey: 'legacy-1', body: {
      title: '매월 첫째 월요일', startsAt: '2026-09-07T09:00:00', repeat: { freq: 'monthlyWeekday', weekdays: [1], week: 1, until: '2026-12-31' }
    } }) as { eventId: string };
    const broken = await vault.request('createCalendarEvent', { idempotencyKey: 'legacy-2', body: {
      title: '망가진 규칙', startsAt: '2026-09-09T09:00:00', repeat: { freq: 'weekly', weekdays: [3], until: '2026-12-31' }
    } }) as { eventId: string };
    vault.close();

    // 2026-09-08 이전 금고를 그대로 흉내낸다. 요일이 하나(weekday)뿐이고 판은 7이라 이관이 다시 돈다.
    const file = path.join(root, 'user-data', '개인금고', 'chiyu-local.sqlite3');
    const db = new DatabaseSync(file);
    db.prepare('UPDATE calendar_event SET repeat_json=? WHERE event_id=?')
      .run(JSON.stringify({ freq: 'monthlyWeekday', weekday: 1, week: 1, until: '2026-12-31' }), legacy.eventId);
    db.prepare('UPDATE calendar_event SET repeat_json=? WHERE event_id=?').run('{"freq":"weekly"}', broken.eventId);
    db.prepare("UPDATE local_meta SET value='7' WHERE key='schema_version'").run();
    db.close();

    vault = await createVault();
    const calendar = await vault.request('calendar', { from: '2026-09-01T00:00:00.000Z', to: '2026-11-01T00:00:00.000Z' }) as { items: Array<Record<string, unknown>>; warnings: string[] };
    const days = (id: string) => calendar.items.filter((item) => item.master_event_id === id).map((item) => item.occurrence_date ?? item.starts_at);
    // 옛 규칙도 달력이 죽지 않고 회차를 편다.
    expect(days(legacy.eventId)).toEqual(['2026-09-07', '2026-10-05']);
    // 읽지 못하는 규칙은 숨기지 않는다. 첫 날 한 번만 두고 사유를 함께 올린다.
    expect(days(broken.eventId)).toHaveLength(1);
    expect(calendar.warnings.join(' ')).toContain('망가진 규칙');
    vault.close();

    // 읽는 쪽만 고치지 않는다. 적혀 있는 자료도 지금 모양으로 옮긴다.
    const after = new DatabaseSync(file);
    const row = after.prepare('SELECT repeat_json FROM calendar_event WHERE event_id=?').get(legacy.eventId) as Record<string, unknown>;
    expect(JSON.parse(String(row.repeat_json))).toMatchObject({ freq: 'monthlyWeekday', weekdays: [1], week: 1 });
    // 판 7 로 되돌린 금고를 다시 열면 이관이 마지막 판까지 올라간다(지금은 12 — 매체 원장 11, 당근·밴드·GA4 정리 12).
    expect(String((after.prepare("SELECT value FROM local_meta WHERE key='schema_version'").get() as Record<string, unknown>).value)).toBe('12');
    after.close();
  });
});
