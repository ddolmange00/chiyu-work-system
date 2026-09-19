import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { loadStructuredArchiveManifest } from './build-local-public-archive.mjs';

const require = createRequire(import.meta.url);
const { openLocalVault } = require('../apps/desktop/dist-main/main/localVault.js');
const publicArchive = path.resolve('.runtime', 'local', 'public-archive.sqlite3');
if (!existsSync(publicArchive)) throw new Error(`PUBLIC_ARCHIVE_MISSING:${publicArchive}`);
const structuredManifest = loadStructuredArchiveManifest(path.resolve('.runtime', 'structured-archive-ready.json'));
const publicDb = new DatabaseSync(publicArchive, { readOnly: true });
let publicCoverage;
try {
  publicCoverage = publicDb.prepare(`SELECT
    COUNT(*) AS total,
    COUNT(*) FILTER (WHERE structure_version=?) AS structured,
    COUNT(*) FILTER (WHERE tenure_months IS NOT NULL) AS tenure,
    COUNT(*) FILTER (WHERE NULLIF(occupation,'') IS NOT NULL) AS occupation,
    COUNT(*) FILTER (WHERE NULLIF(body_part,'') IS NOT NULL) AS body_part,
    COUNT(*) FILTER (WHERE NULLIF(why_win,'') IS NOT NULL OR NULLIF(why_lose,'') IS NOT NULL) AS decision_factors
    FROM archive_item`).get(structuredManifest.structure_version);
} finally {
  publicDb.close();
}
if (Number(publicCoverage.total) !== 149008 || Number(publicCoverage.structured) !== 149008
  || Number(publicCoverage.tenure) < Number(structuredManifest.coverage?.withTenure ?? 0)
  || Number(publicCoverage.occupation) < Number(structuredManifest.coverage?.withOccupation ?? 0)
  || Number(publicCoverage.body_part) < 38000 || Number(publicCoverage.decision_factors) < 10000) {
  throw new Error(`PUBLIC_ARCHIVE_COVERAGE_INVALID:${JSON.stringify(publicCoverage)}`);
}

const root = await mkdtemp(path.join(tmpdir(), 'chiyu-local-core-'));
const userData = path.join(root, 'user-data'); const documents = path.join(root, 'documents'); const key = randomBytes(32);
const createVault = () => openLocalVault({ userData, documents, publicArchive, keyProvider: { loadOrCreateKey: async () => Buffer.from(key) } });
let vault;
try {
  vault = await createVault();
  const initial = vault.status();
  if (initial.publicArchiveCount !== 149008 || initial.officeArchiveCount !== 0) throw new Error(`INITIAL_STATE_INVALID:${JSON.stringify(initial)}`);
  const inquiry = await vault.request('createInquiry', { idempotencyKey: 'verify-inquiry', body: { displayName: '통합검증고객', phone: '010-2468-1357', source: '소개', occupationHint: '용접공', diseaseHint: 'msk', consultationNote: '어깨 부담작업 상담' } });
  await vault.request('setInquiryStatus', { id: inquiry.inquiryId, body: { status: 'engagement_review' } });
  const converted = await vault.request('convertInquiry', { id: inquiry.inquiryId, idempotencyKey: 'verify-convert', body: { contractConfirmed: true, privacyNoticeConfirmed: true, sensitiveDataBasisConfirmed: true, legalName: '통합검증고객', phone: '010-2468-1357', ageBand: '50대', occupation: '용접공', caseTitle: '어깨 업무부담 검토', diseaseId: 'msk', caseFacts: { bodyPart: '양측 어깨', workPeriod: '12년', incidentOutline: '반복 용접 작업' } } });
  const dueAt = new Date(Date.now() + 36 * 3_600_000).toISOString();
  await vault.request('updateCase', { id: converted.caseId, body: { legalName: '통합검증고객', phone: '010-2468-1357', ageBand: '50대', occupation: '용접공', title: '어깨 업무부담 검토', diseaseId: 'msk', stage: '접수 준비', nextAction: '작업동영상 확인', dueAt, caseFacts: { bodyPart: '양측 어깨', workPeriod: '12년', incidentOutline: '반복 용접 작업' } } });
  const event = await vault.request('createCalendarEvent', { idempotencyKey: 'verify-calendar', body: { title: '진단서 수령', memo: '원본 확인', startsAt: dueAt, priority: 'high', caseId: converted.caseId } });
  const calendar = await vault.request('calendar', { from: new Date(Date.now() - 86_400_000).toISOString(), to: new Date(Date.now() + 4 * 86_400_000).toISOString() });
  if (!calendar.items.some((item) => item.event_id === event.eventId)) throw new Error('CALENDAR_EVENT_MISSING');
  await vault.request('saveFormSubmission', { id: converted.caseId, idempotencyKey: 'verify-form', body: { schemaId: 'local.case.progress', schemaVersion: 1, values: { 'archive.outcome': '인정', 'archive.summary': '12년 용접 작업의 양측 어깨 부담 사건', 'archive.whyWin': '충분한 직력과 반복 작업', 'archive.watch': '반복 횟수와 중량 확인', 'archive.reasonCodes': 'WORK_LOAD,CAUSATION' } } });
  const publicSearch = await vault.request('archive', { dataset: 'public', q: '어깨', limit: 5 });
  if (publicSearch.total < 1 || publicSearch.items.some((item) => item.source_layer !== 'public')) throw new Error('PUBLIC_ARCHIVE_SEARCH_FAILED');
  // 「35년」이 420~431개월 구간으로 해석되고, 그 구간의 자료가 실제로 걸리는지 본다.
  // 특정 자료가 「상위 20건 안에 있을 것」을 요구하면 자료가 늘거나 정렬 키가 바뀔 때마다 깨진다.
  // 검사할 것은 순위가 아니라 ①질의 해석 ②그 자료가 결과 집합에 있는지 ③근속 값이 맞는지 셋이다.
  const publicTenureSearch = await vault.request('archive', { dataset: 'public', q: '35년', limit: 3000 });
  const tenureHit = publicTenureSearch.items.find((item) => item.source_id === 'law_iaciac:12743');
  if (publicTenureSearch.search?.tenure?.minMonths !== 420 || publicTenureSearch.search?.tenure?.maxMonths !== 431
    || publicTenureSearch.total < 1 || !tenureHit || tenureHit.tenure_months !== 420
    || publicTenureSearch.items.some((item) => !Array.isArray(item.tenure_month_values)
      || !item.tenure_month_values.some((months) => months >= 420 && months <= 431))) {
    throw new Error(`PUBLIC_TENURE_SEARCH_FAILED:${JSON.stringify({
      parsed: publicTenureSearch.search?.tenure ?? null,
      total: publicTenureSearch.total,
      found: Boolean(tenureHit),
      months: tenureHit?.tenure_months ?? null
    })}`);
  }
  const publicExport = await vault.request('exportData', { scope: 'archive', dataset: 'public', q: '서울남부-2021 판정 제 1371호' });
  const publicExportCsv = Buffer.from(publicExport.base64, 'base64').toString('utf8');
  if (!publicExportCsv.includes('"질병·상병","재해유형","산재 부위","직종","근무기간","근무개월","결과","승인·유리 사유","거절·불리 사유"')
    || !publicExportCsv.includes('"근골격계질환 (척추질환)"') || !publicExportCsv.includes('"18년 10개월"')
    || !publicExportCsv.includes('"226"') || !publicExportCsv.includes('"보항후산원, 굴진후산원"')) {
    throw new Error('PUBLIC_ARCHIVE_CORE_FIELDS_EXPORT_FAILED');
  }
  const officeSearch = await vault.request('archive', { dataset: 'office', q: '용접 어깨', limit: 5 });
  if (officeSearch.total !== 1 || officeSearch.items[0]?.case_id !== converted.caseId) throw new Error('OFFICE_ARCHIVE_SEARCH_FAILED');
  const officeTenureSearch = await vault.request('archive', { dataset: 'office', q: '어깨 12년', limit: 5 });
  if (officeTenureSearch.total !== 1 || officeTenureSearch.search?.tenure?.minMonths !== 144
    || officeTenureSearch.items[0]?.case_id !== converted.caseId || officeTenureSearch.items[0]?.tenure_months !== 144) {
    throw new Error('OFFICE_TENURE_SEARCH_FAILED');
  }
  const backup = await vault.backup();
  vault.close(); vault = null;

  const backupDb = new DatabaseSync(backup.path, { readOnly: true });
  const backupCheck = backupDb.prepare('PRAGMA quick_check').get().quick_check;
  const backupCases = Number(backupDb.prepare('SELECT COUNT(*) AS count FROM case_record WHERE deleted_at IS NULL').get().count);
  backupDb.close();
  if (backupCheck !== 'ok' || backupCases !== 1) throw new Error(`BACKUP_ASSERTION_FAILED:${backupCheck}:${backupCases}`);

  const databasePath = path.join(userData, '개인금고', 'chiyu-local.sqlite3');
  const bytes = await readFile(databasePath);
  if (bytes.includes(Buffer.from('통합검증고객')) || bytes.includes(Buffer.from('010-2468-1357'))) throw new Error('PLAINTEXT_PII_FOUND');
  vault = await createVault();
  const restartedCases = await vault.request('cases');
  if (restartedCases.items.length !== 1 || restartedCases.items[0].display_name !== '통합검증고객') throw new Error('RESTART_PERSISTENCE_FAILED');
  const finalStatus = vault.status();
  process.stdout.write(`${JSON.stringify({ publicArchive: finalStatus.publicArchiveCount, publicCoverage, publicTenureSearch: { query: '35년', matches: publicTenureSearch.total, knownCase: 'law_iaciac:12743' }, publicCoreFieldsExport: 'ok', officeArchive: finalStatus.officeArchiveCount, officeTenureSearch: { query: '어깨 12년', matches: officeTenureSearch.total }, inquiryId: inquiry.inquiryId, caseId: converted.caseId, calendarEventId: event.eventId, backup: { bytes: backup.size, quickCheck: backupCheck }, restart: 'ok', plaintextPii: false })}\n`);
} finally {
  vault?.close();
  const resolved = path.resolve(root); const prefix = path.resolve(tmpdir()) + path.sep;
  if (!resolved.startsWith(prefix) || !path.basename(resolved).startsWith('chiyu-local-core-')) throw new Error(`UNSAFE_TEMP_PATH:${resolved}`);
  await rm(resolved, { recursive: true, force: true });
}
