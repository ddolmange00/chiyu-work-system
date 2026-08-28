import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { backup as backupSqlite, DatabaseSync } from 'node:sqlite';
import { decryptLocalValue, encryptLocalValue, type LocalKeyProvider } from './localCrypto.js';

export type LocalVaultPaths = {
  root: string;
  database: string;
  keyVault: string;
  backups: string;
  publicArchive: string;
};

export type LocalVaultStatus = {
  state: 'ready';
  databasePath: string;
  publicArchivePath: string;
  publicArchiveCount: number;
  officeArchiveCount: number;
  lastBackupAt: string | null;
};

export interface LocalVault {
  request(operation: string, payload?: Record<string, unknown>): Promise<unknown>;
  status(): LocalVaultStatus;
  backup(): Promise<{ path: string; size: number }>;
  close(): void;
}

export class LocalVaultError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
  }
}

type PrivateInquiry = { displayName: string; phone: string; consultationNote?: string };
type PrivateCustomer = {
  legalName: string;
  phone: string;
  ageBand: string;
  residenceRegion?: string;
  occupation?: string;
  workplace?: string;
};
type PrivateCase = { title: string; nextAction?: string; facts: Record<string, unknown> };

type ArchiveFilters = {
  sourceSite: string[];
  stage: string[];
  diseaseId: string[];
  outcome: string[];
  bodyPart: string[];
  tenureBand: string[];
  benefitType: string[];
  contentStatus: string[];
  cardType: string[];
  reviewed: string;
};

type ArchiveRow = Record<string, unknown>;
type SqlInput = null | number | bigint | string | NodeJS.ArrayBufferView;
type LocalTenureValue = { text: string; months: number; band: string; monthValues: number[] };
type LocalTenureQuery = { minMonths: number; maxMonths: number; label: string; residualQuery: string };
type LocalArchiveSearchEvidence = { kind: 'tenure' | 'occupation' | 'text'; heading: string; quote: string };

const officeId = 'local-office';
const actorId = 'local-owner';
const ownerName = '대표';
const allowedInquiryStatuses = new Set(['new', 'scheduled', 'consulted', 'engagement_review', 'converted', 'not_engaged', 'closed']);
const archiveSiteMeta: Record<string, { label: string; host: string }> = {
  comwel_disease: { label: '근로복지공단 질병판정서', host: 'jilbyungcase.comwel.or.kr' },
  comwel_review: { label: '근로복지공단 심사결정서', host: 'simsacase.comwel.or.kr' },
  iaciac: { label: '산재보험재심사위원회', host: 'law.go.kr' },
  law_prec: { label: '국가법령정보센터 판례', host: 'law.go.kr' },
  comwel_court: { label: '근로복지공단 산재판례', host: 'sanjaecase.comwel.or.kr' },
  office: { label: '자체 데이터 아카이브', host: '이 컴퓨터' }
};

const schema = `
  PRAGMA foreign_keys=ON;
  PRAGMA journal_mode=WAL;
  PRAGMA synchronous=FULL;
  PRAGMA busy_timeout=5000;
  CREATE TABLE IF NOT EXISTS local_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS inquiry(
    inquiry_id TEXT PRIMARY KEY, display_alias TEXT NOT NULL, private_enc TEXT NOT NULL, phone_last4 TEXT NOT NULL,
    source TEXT NOT NULL, occupation_hint TEXT, disease_hint TEXT, status TEXT NOT NULL, next_contact_at TEXT,
    owner TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, converted_case_id TEXT,
    deleted_at TEXT, delete_reason TEXT
  );
  CREATE INDEX IF NOT EXISTS inquiry_status_idx ON inquiry(status, created_at DESC);
  CREATE INDEX IF NOT EXISTS inquiry_next_contact_idx ON inquiry(next_contact_at);
  CREATE TABLE IF NOT EXISTS customer(
    customer_id TEXT PRIMARY KEY, private_enc TEXT NOT NULL, phone_last4 TEXT NOT NULL, created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL, deleted_at TEXT
  );
  CREATE TABLE IF NOT EXISTS case_record(
    case_id TEXT PRIMARY KEY, customer_id TEXT NOT NULL REFERENCES customer(customer_id), inquiry_id TEXT REFERENCES inquiry(inquiry_id),
    private_enc TEXT NOT NULL, disease_id TEXT NOT NULL, stage TEXT NOT NULL, due_at TEXT, agreement_at TEXT NOT NULL,
    intake_at TEXT NOT NULL, owner TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    deleted_at TEXT, delete_reason TEXT
  );
  CREATE INDEX IF NOT EXISTS case_active_idx ON case_record(deleted_at, stage, due_at);
  CREATE TABLE IF NOT EXISTS case_event(
    event_id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES case_record(case_id), kind TEXT NOT NULL,
    details_enc TEXT, occurred_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS case_event_idx ON case_event(case_id, occurred_at DESC);
  CREATE TABLE IF NOT EXISTS calendar_event(
    event_id TEXT PRIMARY KEY, case_id TEXT REFERENCES case_record(case_id), private_enc TEXT NOT NULL,
    starts_at TEXT NOT NULL, ends_at TEXT, all_day INTEGER NOT NULL DEFAULT 0, priority TEXT NOT NULL,
    status TEXT NOT NULL, created_at TEXT NOT NULL, cancelled_at TEXT
  );
  CREATE INDEX IF NOT EXISTS calendar_range_idx ON calendar_event(starts_at, status);
  CREATE TABLE IF NOT EXISTS form_submission(
    submission_id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES case_record(case_id), schema_id TEXT NOT NULL,
    schema_version INTEGER NOT NULL, values_enc TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS form_submission_idx ON form_submission(case_id, created_at DESC);
  CREATE TABLE IF NOT EXISTS vault_record(
    vault_record_id TEXT PRIMARY KEY, subject_type TEXT NOT NULL, subject_id TEXT NOT NULL, schema_id TEXT NOT NULL,
    schema_version INTEGER NOT NULL, envelope_enc TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS vault_record_idx ON vault_record(subject_type, subject_id, created_at DESC);
  CREATE TABLE IF NOT EXISTS office_archive(
    archive_id TEXT PRIMARY KEY, source_layer TEXT NOT NULL DEFAULT 'office', source_type TEXT NOT NULL,
    source_site TEXT NOT NULL DEFAULT 'office', source_id TEXT NOT NULL UNIQUE, case_id TEXT,
    title TEXT NOT NULL, summary TEXT NOT NULL, disease_id TEXT, disease_name TEXT, disease_name_ko TEXT,
    disease_type TEXT, disease_group TEXT, claimant_name_status TEXT, body_part TEXT, outcome TEXT,
    reason_codes_json TEXT NOT NULL DEFAULT '[]', reviewed INTEGER NOT NULL DEFAULT 0, source_url TEXT,
    case_no TEXT, decided_on TEXT, court TEXT, benefit_type TEXT, license TEXT, collected_at TEXT,
    occupation TEXT, tenure_band TEXT, tenure_text TEXT, tenure_months INTEGER,
    tenure_month_values_json TEXT NOT NULL DEFAULT '[]', watch TEXT, why_win TEXT, why_lose TEXT,
    decision_order TEXT, decision_reason TEXT, legal_citations_json TEXT NOT NULL DEFAULT '[]',
    content_status TEXT NOT NULL, card_type TEXT, procedure_stage TEXT,
    document_sections_json TEXT NOT NULL DEFAULT '[]', work_profile_json TEXT NOT NULL DEFAULT '{}',
    extraction_warnings_json TEXT NOT NULL DEFAULT '[]', structure_version TEXT, fetch_status TEXT,
    source_http_status INTEGER, payload_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS office_archive_filter_idx ON office_archive(disease_id, outcome, reviewed);
  CREATE VIRTUAL TABLE IF NOT EXISTS office_archive_fts USING fts5(
    archive_id UNINDEXED, title, summary, decision_reason, decision_order, occupation, body_part, disease_name,
    tokenize='unicode61'
  );
  CREATE TABLE IF NOT EXISTS idempotency(
    operation TEXT NOT NULL, request_key TEXT NOT NULL, response_enc TEXT NOT NULL, created_at TEXT NOT NULL,
    PRIMARY KEY(operation, request_key)
  );
  CREATE TABLE IF NOT EXISTS audit_log(
    audit_id TEXT PRIMARY KEY, action TEXT NOT NULL, object_type TEXT NOT NULL, object_id TEXT NOT NULL,
    reason TEXT, at TEXT NOT NULL, previous_hash TEXT, entry_hash TEXT NOT NULL
  );
`;

function nowIso(): string { return new Date().toISOString(); }
function requiredString(value: unknown, field: string, max = 500): string {
  const text = String(value ?? '').trim();
  if (!text) throw new LocalVaultError('VALIDATION_FAILED', `${field}을(를) 입력해 주세요.`);
  if (text.length > max) throw new LocalVaultError('VALIDATION_FAILED', `${field}이(가) 너무 깁니다.`);
  return text;
}
function optionalString(value: unknown, max = 4000): string | undefined {
  const text = String(value ?? '').trim();
  return text ? text.slice(0, max) : undefined;
}
function objectValue(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}
function parseJson<T>(value: unknown, fallback: T): T {
  try { return value ? JSON.parse(String(value)) as T : fallback; } catch { return fallback; }
}
function commaList(value: unknown): string[] {
  return [...new Set(String(value ?? '').split(',').map((item) => item.trim()).filter(Boolean))];
}
function sqlList(column: string, values: string[], bindings: SqlInput[]): string | null {
  if (!values.length) return null;
  bindings.push(...values);
  return `${column} IN (${values.map(() => '?').join(',')})`;
}
function tenureBandForMonths(months: number): string {
  if (months < 12) return '1년 미만';
  if (months < 60) return '1–4년';
  if (months < 120) return '5–9년';
  if (months < 240) return '10–19년';
  return '20년 이상';
}
function durationMonths(years: string | undefined, months: string | undefined): number | null {
  const yearValue = Number(years ?? 0); const monthValue = Number(months ?? 0);
  if (!Number.isInteger(yearValue) || !Number.isInteger(monthValue) || yearValue < 0 || yearValue > 80 || monthValue < 0 || monthValue > 11) return null;
  const total = yearValue * 12 + monthValue; return total > 0 && total <= 960 ? total : null;
}
function formatTenureDuration(months: number): string {
  const years = Math.floor(months / 12); const remainder = months % 12;
  return `${years ? `${years}년` : ''}${years && remainder ? ' ' : ''}${remainder ? `${remainder}개월` : ''}`;
}
export function parseLocalTenureValue(value: unknown): LocalTenureValue | null {
  const text = String(value ?? '').replace(/개\s*월/g, '개월').replace(/\s+/g, ' ').trim(); if (!text) return null;
  const range = /(?<!\d)(\d{1,2})\s*년?(?:\s*(\d{1,2})\s*개월)?\s*(?:~|∼|～|\-|부터)\s*(\d{1,2})\s*년(?:\s*(\d{1,2})\s*개월)?(?:\s*까지)?(?!\d)/.exec(text);
  if (range) {
    const first = durationMonths(range[1], range[2]); const second = durationMonths(range[3], range[4]); if (first === null || second === null) return null;
    const min = Math.min(first, second); const max = Math.max(first, second);
    return { text: `${formatTenureDuration(min)}–${formatTenureDuration(max)}`, months: min, band: tenureBandForMonths(min), monthValues: Array.from({ length: max - min + 1 }, (_, index) => min + index) };
  }
  const single = /(?:약\s*)?(?<!\d)(?:(\d{1,2})\s*년(?:\s*(\d{1,2})\s*개월)?|(\d{1,3})\s*개월)\s*(이상|이하|미만|초과|정도|가량)?(?!\d)/.exec(text);
  if (!single) return null;
  const exact = single[3] ? durationMonths(undefined, single[3]) : durationMonths(single[1], single[2]); if (exact === null) return null;
  const qualifier = single[4] ?? (/^약\s*/.test(single[0]) ? '약' : ''); let min = exact; let max = exact;
  if (qualifier === '이상') max = 960;
  else if (qualifier === '이하') min = 1;
  else if (qualifier === '미만') { min = 1; max = Math.max(1, exact - 1); }
  else if (qualifier === '초과') { min = Math.min(960, exact + 1); max = 960; }
  else if (qualifier === '정도' || qualifier === '가량' || qualifier === '약') { const margin = single[1] ? 12 : 2; min = Math.max(1, exact - margin); max = Math.min(960, exact + margin); }
  return { text: single[0].trim(), months: exact, band: tenureBandForMonths(exact), monthValues: Array.from({ length: max - min + 1 }, (_, index) => min + index) };
}
export function parseLocalTenureQuery(value: unknown): LocalTenureQuery | null {
  const query = String(value ?? '').replace(/개\s*월/g, '개월').replace(/\s+/g, ' ').trim(); if (!query) return null;
  const tenureCue = /(?:근속(?:기간)?|근무(?:기간)?|재직(?:기간)?|직력(?:기간)?|경력(?:기간)?|종사(?:기간)?|노출(?:기간)?)/g;
  const cue = '(?:(?:근속(?:기간)?|근무(?:기간)?|재직(?:기간)?|직력(?:기간)?|경력(?:기간)?|종사(?:기간)?|노출(?:기간)?)\\s*)?';
  const range = new RegExp(`${cue}(?<!\\d)(\\d{1,2})\\s*년?(?:\\s*(\\d{1,2})\\s*개월)?\\s*(?:~|∼|～|\\-|부터)\\s*(\\d{1,2})\\s*년(?:\\s*(\\d{1,2})\\s*개월)?(?:\\s*까지)?(?!\\d)`, 'i').exec(query);
  if (range) {
    const first = durationMonths(range[1], range[2]); const second = durationMonths(range[3], range[4]); if (first === null || second === null) return null;
    const minMonths = Math.min(first, second); const maxMonths = Math.max(first, second); const residualQuery = query.replace(range[0], ' ').replace(tenureCue, ' ').replace(/\s+/g, ' ').trim();
    return { minMonths, maxMonths, label: `${formatTenureDuration(minMonths)}–${formatTenureDuration(maxMonths)}`, residualQuery };
  }
  const single = new RegExp(`${cue}(약\\s*)?(?<!\\d)(?:(\\d{1,2})\\s*년(?:\\s*(\\d{1,2})\\s*개월)?|(\\d{1,3})\\s*개월)\\s*(이상|이하|미만|초과|정도|가량)?(?!\\d)`, 'i').exec(query);
  if (!single) return null;
  const exact = single[4] ? durationMonths(undefined, single[4]) : durationMonths(single[2], single[3]); if (exact === null) return null;
  const qualifier = single[5] ?? (single[1] ? '약' : ''); let minMonths = exact; let maxMonths = exact;
  if (qualifier === '이상') maxMonths = 960;
  else if (qualifier === '이하') minMonths = 1;
  else if (qualifier === '미만') { minMonths = 1; maxMonths = Math.max(1, exact - 1); }
  else if (qualifier === '초과') { minMonths = Math.min(960, exact + 1); maxMonths = 960; }
  else if (qualifier === '정도' || qualifier === '가량' || qualifier === '약') { const margin = single[2] ? 12 : 2; minMonths = Math.max(1, exact - margin); maxMonths = Math.min(960, exact + margin); }
  else if (single[2] && !single[3]) maxMonths = Math.min(960, exact + 11);
  const residualQuery = query.replace(single[0], ' ').replace(tenureCue, ' ').replace(/\s+/g, ' ').trim();
  return { minMonths, maxMonths, label: qualifier ? single[0].trim() : single[2] && !single[3] ? `${single[2]}년대` : formatTenureDuration(exact), residualQuery };
}
function localTenureWorkProfile(tenure: LocalTenureValue | null): Record<string, unknown> {
  if (!tenure) return {};
  const evidence = [{ section: 'document', heading: '자체 사건 기록', quote: `해당 업무 기간 ${tenure.text}` }];
  return { occupation: null, tenureText: tenure.text, tenureBand: tenure.band, tenureMonths: tenure.months, tenureKind: 'total_employment', occupationConfidence: 'none', tenureConfidence: 'high', occupationEvidence: [], tenureEvidence: evidence, employmentHistory: [], tenureCandidates: [{ text: tenure.text, months: tenure.months, searchMonths: tenure.monthValues, kind: 'total_employment', basis: 'normalized_source_text', confidence: 'high', evidence, isPrimary: true, searchEligible: true }], warnings: [] };
}
function localEvidenceText(value: unknown, max: number): string { return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : ''; }
function localEvidenceArray(value: unknown): Array<{ heading?: unknown; quote?: unknown }> { return Array.isArray(value) ? value.filter((item) => item && typeof item === 'object') as Array<{ heading?: unknown; quote?: unknown }> : []; }
function localSectionArray(value: unknown): Array<{ heading?: unknown; text?: unknown }> { return Array.isArray(value) ? value.filter((item) => item && typeof item === 'object') as Array<{ heading?: unknown; text?: unknown }> : []; }
function localSearchTerms(value: unknown): string[] { return [...new Set(String(value ?? '').toLocaleLowerCase('ko-KR').split(/[^\p{L}\p{N}]+/u).map((term) => term.trim()).filter((term) => term.length >= 2))]; }
function localIncludesTerms(value: string, terms: string[]): boolean { const normalized = value.toLocaleLowerCase('ko-KR'); return terms.every((term) => normalized.includes(term)); }
function localExcerptAround(value: string, terms: string[], radius = 150): string {
  const normalized = value.toLocaleLowerCase('ko-KR'); const indexes = terms.map((term) => normalized.indexOf(term)).filter((index) => index >= 0);
  const center = indexes.length ? Math.min(...indexes) : 0; const start = Math.max(0, center - radius); const end = Math.min(value.length, center + radius * 2);
  return `${start ? '…' : ''}${value.slice(start, end).trim()}${end < value.length ? '…' : ''}`;
}
function findLocalArchiveSearchEvidence(row: ArchiveRow, textQuery: string, tenureQuery: LocalTenureQuery | null, maxItems = 3): LocalArchiveSearchEvidence[] {
  const profile = objectValue(row.work_profile); const found: LocalArchiveSearchEvidence[] = []; const seen = new Set<string>();
  const add = (kind: LocalArchiveSearchEvidence['kind'], value: { heading?: unknown; quote?: unknown }) => {
    const quote = localEvidenceText(value.quote, 1200); if (!quote || seen.has(quote) || found.length >= maxItems) return;
    seen.add(quote); found.push({ kind, heading: localEvidenceText(value.heading, 120) || '원문', quote });
  };
  if (tenureQuery && Array.isArray(profile.tenureCandidates)) for (const candidate of profile.tenureCandidates) {
    if (!candidate || typeof candidate !== 'object') continue; const value = candidate as Record<string, unknown>;
    const searchMonths = (Array.isArray(value.searchMonths) ? value.searchMonths : [value.months]).map(Number).filter(Number.isInteger);
    if (value.searchEligible === false || !searchMonths.some((months) => months >= tenureQuery.minMonths && months <= tenureQuery.maxMonths)) continue;
    for (const evidence of localEvidenceArray(value.evidence)) add('tenure', evidence);
  }
  const terms = localSearchTerms(textQuery); if (terms.length) {
    for (const evidence of localEvidenceArray(profile.occupationEvidence)) if (localIncludesTerms(`${localEvidenceText(evidence.heading, 120)} ${localEvidenceText(evidence.quote, 1200)}`, terms)) add('occupation', evidence);
    for (const evidence of localEvidenceArray(profile.tenureEvidence)) if (localIncludesTerms(`${localEvidenceText(evidence.heading, 120)} ${localEvidenceText(evidence.quote, 1200)}`, terms)) add('tenure', evidence);
    for (const section of localSectionArray(row.document_sections)) { const text = localEvidenceText(section.text, 48_000); if (text && localIncludesTerms(text, terms)) add('text', { heading: section.heading, quote: localExcerptAround(text, terms) }); }
    for (const field of ['decision_reason', 'decision_order'] as const) { const text = localEvidenceText(row[field], 48_000); if (text && localIncludesTerms(text, terms)) add('text', { heading: field === 'decision_reason' ? '판단 이유' : '주문·결론', quote: localExcerptAround(text, terms) }); }
  }
  return found;
}
function directPiiMatches(value: unknown): string[] {
  const text = JSON.stringify(value);
  return [
    ['phone', /01[016789]-?\d{3,4}-?\d{4}/],
    ['rrn', /\d{6}-?[1-4]\d{6}/],
    ['email', /[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/]
  ].filter(([, pattern]) => (pattern as RegExp).test(text)).map(([id]) => id as string);
}
function csvCell(value: unknown): string {
  const text = Array.isArray(value) ? value.join(' | ') : String(value ?? '');
  return `"${text.replace(/"/g, '""')}"`;
}
function csvBase64(headers: string[], rows: unknown[][]): string {
  const csv = `\uFEFF${[headers, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n')}`;
  return Buffer.from(csv, 'utf8').toString('base64');
}
function archiveSort(a: ArchiveRow, b: ArchiveRow): number {
  const reasonA = a.decision_reason ? 0 : 1; const reasonB = b.decision_reason ? 0 : 1;
  return reasonA - reasonB || String(b.decided_on ?? b.collected_at ?? '').localeCompare(String(a.decided_on ?? a.collected_at ?? '')) || String(a.title).localeCompare(String(b.title), 'ko');
}

const defaultForm = {
  schema_id: 'local.case.progress',
  version: 1,
  title: '사건 진행·판단 기록',
  status: 'published',
  definition: {
    sourceSheet: '로컬 사건 원장',
    fields: [
      { fieldKey: 'case.progressMemo', label: '진행 메모', type: 'long_text', group: '진행 기록', requiredAt: 'never', sensitivityTier: 'A', llmAllowed: false, retentionPolicy: 'case_plus_3y' },
      { fieldKey: 'archive.outcome', label: '최종 판단 결과', type: 'select', options: ['인정', '불인정', '취소', '기각', '각하', '진행 중'], group: '판단 아카이브 기록', requiredAt: 'case_close', sensitivityTier: 'C', llmAllowed: true, retentionPolicy: 'office_knowledge' },
      { fieldKey: 'archive.summary', label: '비식별 사건 요약', type: 'long_text', group: '판단 아카이브 기록', requiredAt: 'case_close', sensitivityTier: 'C', llmAllowed: true, retentionPolicy: 'office_knowledge' },
      { fieldKey: 'archive.whyWin', label: '인정·유리 사유', type: 'long_text', group: '판단 아카이브 기록', requiredAt: 'never', sensitivityTier: 'C', llmAllowed: true, retentionPolicy: 'office_knowledge' },
      { fieldKey: 'archive.whyLose', label: '불인정·불리 사유', type: 'long_text', group: '판단 아카이브 기록', requiredAt: 'never', sensitivityTier: 'C', llmAllowed: true, retentionPolicy: 'office_knowledge' },
      { fieldKey: 'archive.watch', label: '다음 사건에서 확인할 점', type: 'long_text', group: '판단 아카이브 기록', requiredAt: 'never', sensitivityTier: 'C', llmAllowed: true, retentionPolicy: 'office_knowledge' },
      { fieldKey: 'archive.reasonCodes', label: '판단 코드(쉼표 구분)', type: 'text', group: '판단 아카이브 기록', requiredAt: 'never', sensitivityTier: 'C', llmAllowed: true, retentionPolicy: 'office_knowledge' }
    ]
  }
};

class SqliteLocalVault implements LocalVault {
  private readonly db: DatabaseSync;
  private readonly publicDb: DatabaseSync;
  private publicHasSummaryFlags = false;
  private publicHasTenureIndex = false;
  private publicHasFacetTable = false;
  private lastBackupAt: string | null;
  private closed = false;

  constructor(private readonly paths: LocalVaultPaths, private readonly key: Buffer) {
    this.db = new DatabaseSync(paths.database);
    this.db.exec(schema);
    this.db.prepare("INSERT OR IGNORE INTO local_meta(key,value) VALUES('schema_version','1')").run();
    this.migrateLocalSchema();
    this.publicDb = new DatabaseSync(paths.publicArchive, { readOnly: true });
    const publicProbe = this.publicDb.prepare("SELECT count(*) AS tables FROM sqlite_master WHERE type='table' AND name='archive_item'").get() as Record<string, unknown>;
    if (Number(publicProbe.tables ?? 0) !== 1) throw new LocalVaultError('PUBLIC_ARCHIVE_INVALID', '설치된 공공 아카이브 파일을 열지 못했습니다. 프로그램을 다시 설치해 주세요.');
    const publicRows = this.publicDb.prepare('SELECT count(*) AS count FROM archive_item').get() as Record<string, unknown>;
    const publicColumns = this.publicDb.prepare('PRAGMA table_info(archive_item)').all() as Array<Record<string, unknown>>;
    const publicColumnNames = new Set(publicColumns.map((column) => String(column.name)));
    this.publicHasSummaryFlags = publicColumnNames.has('has_reason') && publicColumnNames.has('has_legal');
    const tenureIndexTable = this.publicDb.prepare("SELECT count(*) AS tables FROM sqlite_master WHERE type='table' AND name='archive_tenure_month'").get() as Record<string, unknown>;
    this.publicHasTenureIndex = Number(tenureIndexTable.tables ?? 0) === 1;
    const facetTable = this.publicDb.prepare("SELECT count(*) AS tables FROM sqlite_master WHERE type='table' AND name='archive_facet'").get() as Record<string, unknown>;
    this.publicHasFacetTable = Number(facetTable.tables ?? 0) === 1;
    if (Number(publicRows.count ?? 0) < 1) throw new LocalVaultError('PUBLIC_ARCHIVE_INVALID', '설치된 공공 아카이브에 자료가 없습니다. 프로그램을 다시 설치해 주세요.');
    this.lastBackupAt = (this.db.prepare("SELECT value FROM local_meta WHERE key='last_backup_at'").get() as Record<string, unknown> | undefined)?.value as string ?? null;
  }

  private migrateLocalSchema(): void {
    const version = Number((this.db.prepare("SELECT value FROM local_meta WHERE key='schema_version'").get() as Record<string, unknown> | undefined)?.value ?? 1);
    if (version >= 2) return;
    this.transaction(() => {
      const rows = this.db.prepare("SELECT archive_id,tenure_text,work_profile_json FROM office_archive WHERE tenure_text IS NOT NULL AND tenure_text<>'' AND (tenure_months IS NULL OR tenure_month_values_json='[]')").all() as Record<string, unknown>[];
      const update = this.db.prepare('UPDATE office_archive SET tenure_text=?,tenure_band=?,tenure_months=?,tenure_month_values_json=?,work_profile_json=?,updated_at=? WHERE archive_id=?');
      for (const row of rows) {
        const tenure = parseLocalTenureValue(row.tenure_text); if (!tenure) continue;
        const currentProfile = parseJson<Record<string, unknown>>(row.work_profile_json, {});
        update.run(tenure.text, tenure.band, tenure.months, JSON.stringify(tenure.monthValues), JSON.stringify({ ...currentProfile, ...localTenureWorkProfile(tenure) }), nowIso(), row.archive_id as string);
      }
      this.db.prepare("UPDATE local_meta SET value='2' WHERE key='schema_version'").run();
    });
  }

  private encrypt(value: unknown, aad: string): string { return encryptLocalValue(this.key, value, aad); }
  private decrypt<T>(value: unknown, aad: string): T { return decryptLocalValue<T>(this.key, String(value), aad); }

  private transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = work(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  private audit(action: string, objectType: string, objectId: string, reason?: string): void {
    const previous = this.db.prepare('SELECT entry_hash FROM audit_log ORDER BY at DESC, audit_id DESC LIMIT 1').get() as Record<string, unknown> | undefined;
    const at = nowIso(); const previousHash = String(previous?.entry_hash ?? '');
    const entryHash = createHash('sha256').update([previousHash, at, action, objectType, objectId, reason ?? ''].join('|')).digest('hex');
    this.db.prepare('INSERT INTO audit_log(audit_id,action,object_type,object_id,reason,at,previous_hash,entry_hash) VALUES(?,?,?,?,?,?,?,?)')
      .run(randomUUID(), action, objectType, objectId, reason ?? null, at, previousHash || null, entryHash);
  }

  private replay<T>(operation: string, key: string | undefined): T | undefined {
    if (!key) return undefined;
    const row = this.db.prepare('SELECT response_enc FROM idempotency WHERE operation=? AND request_key=?').get(operation, key) as Record<string, unknown> | undefined;
    return row ? this.decrypt<T>(row.response_enc, `idempotency|${operation}|${key}`) : undefined;
  }

  private remember(operation: string, key: string | undefined, response: unknown): void {
    if (!key) return;
    this.db.prepare('INSERT INTO idempotency(operation,request_key,response_enc,created_at) VALUES(?,?,?,?)')
      .run(operation, key, this.encrypt(response, `idempotency|${operation}|${key}`), nowIso());
  }

  private presentInquiry(row: Record<string, unknown>): Record<string, unknown> {
    const value = this.decrypt<PrivateInquiry>(row.private_enc, `inquiry|${row.inquiry_id}|private`);
    return { ...row, private_enc: undefined, display_name: value.displayName, phone_display: value.phone, consultation_note: value.consultationNote, pii_masked: false };
  }

  private presentCase(row: Record<string, unknown>): Record<string, unknown> {
    const customer = this.decrypt<PrivateCustomer>(row.customer_private_enc, `customer|${row.customer_id}|private`);
    const caseValue = this.decrypt<PrivateCase>(row.case_private_enc, `case|${row.case_id}|private`);
    return {
      case_id: row.case_id, customer_id: row.customer_id, title: caseValue.title, disease_id: row.disease_id,
      stage: row.stage, next_action: caseValue.nextAction, due_at: row.due_at, agreement_at: row.agreement_at,
      intake_at: row.intake_at, owner: row.owner, display_alias: `고객-${String(row.customer_id).slice(0, 6)}`,
      display_name: customer.legalName, phone_last4: row.phone_last4, phone_display: customer.phone, pii_masked: false,
      age_band: customer.ageBand, residence_region: customer.residenceRegion, occupation: customer.occupation,
      workplace: customer.workplace, facts: caseValue.facts
    };
  }

  private activeCases(): Record<string, unknown>[] {
    return (this.db.prepare(`SELECT c.*,c.private_enc AS case_private_enc,u.private_enc AS customer_private_enc,u.phone_last4
      FROM case_record c JOIN customer u ON u.customer_id=c.customer_id WHERE c.deleted_at IS NULL ORDER BY c.intake_at DESC`).all() as Record<string, unknown>[])
      .map((row) => this.presentCase(row));
  }

  private inquiries(): { items: Record<string, unknown>[] } {
    const rows = this.db.prepare('SELECT * FROM inquiry WHERE deleted_at IS NULL ORDER BY created_at DESC').all() as Record<string, unknown>[];
    return { items: rows.map((row) => this.presentInquiry(row)) };
  }

  private createInquiry(payload: Record<string, unknown>): Record<string, unknown> {
    const body = objectValue(payload.body); const requestKey = optionalString(payload.idempotencyKey, 200);
    const replay = this.replay<Record<string, unknown>>('createInquiry', requestKey); if (replay) return replay;
    const displayName = requiredString(body.displayName, '문의자 이름', 120);
    const phone = requiredString(body.phone, '연락처', 30); const digits = phone.replace(/\D/g, '');
    if (digits.length < 10 || digits.length > 11) throw new LocalVaultError('VALIDATION_FAILED', '연락처 형식을 확인해 주세요.');
    const id = randomUUID(); const at = nowIso(); const status = 'new';
    const response = { inquiryId: id, status, createdAt: at };
    this.transaction(() => {
      this.db.prepare(`INSERT INTO inquiry(inquiry_id,display_alias,private_enc,phone_last4,source,occupation_hint,disease_hint,status,next_contact_at,owner,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, `문의-${id.slice(0, 6)}`, this.encrypt({ displayName, phone, consultationNote: optionalString(body.consultationNote, 8000) }, `inquiry|${id}|private`), digits.slice(-4), requiredString(body.source, '유입 경로', 120), optionalString(body.occupationHint, 180) ?? null, optionalString(body.diseaseHint, 80) ?? null, status, null, ownerName, at, at);
      this.audit('inquiry.created', 'inquiry', id);
      this.remember('createInquiry', requestKey, response);
    });
    return response;
  }

  private updateInquiry(payload: Record<string, unknown>): Record<string, unknown> {
    const id = requiredString(payload.id, '문의 ID'); const body = objectValue(payload.body);
    const row = this.db.prepare('SELECT * FROM inquiry WHERE inquiry_id=? AND deleted_at IS NULL').get(id) as Record<string, unknown> | undefined;
    if (!row) throw new LocalVaultError('NOT_FOUND', '수정할 문의를 찾지 못했습니다.');
    const current = this.decrypt<PrivateInquiry>(row.private_enc, `inquiry|${id}|private`);
    const phone = requiredString(body.phone ?? current.phone, '연락처', 30); const digits = phone.replace(/\D/g, '');
    const nextContact: string | null = body.nextContactAt === null || body.nextContactAt === '' ? null : optionalString(body.nextContactAt, 40) ?? (row.next_contact_at ? String(row.next_contact_at) : null);
    this.transaction(() => {
      this.db.prepare(`UPDATE inquiry SET private_enc=?,phone_last4=?,source=?,occupation_hint=?,disease_hint=?,next_contact_at=?,updated_at=? WHERE inquiry_id=?`)
        .run(this.encrypt({ displayName: requiredString(body.displayName ?? current.displayName, '문의자 이름', 120), phone, consultationNote: optionalString(body.consultationNote ?? current.consultationNote, 8000) }, `inquiry|${id}|private`), digits.slice(-4), requiredString(body.source ?? row.source, '유입 경로', 120), optionalString(body.occupationHint, 180) ?? null, optionalString(body.diseaseHint, 80) ?? null, nextContact, nowIso(), id);
      this.audit('inquiry.updated', 'inquiry', id);
    });
    return { inquiryId: id, updated: true };
  }

  private deleteInquiry(payload: Record<string, unknown>): Record<string, unknown> {
    const id = requiredString(payload.id, '문의 ID'); const reason = requiredString(objectValue(payload.body).reason, '삭제 사유', 500);
    const row = this.db.prepare('SELECT converted_case_id FROM inquiry WHERE inquiry_id=? AND deleted_at IS NULL').get(id) as Record<string, unknown> | undefined;
    if (!row) throw new LocalVaultError('NOT_FOUND', '삭제할 문의를 찾지 못했습니다.');
    if (row.converted_case_id) throw new LocalVaultError('CONFLICT', '사건으로 전환된 문의는 사건 기록에서 관리해 주세요.');
    this.transaction(() => { this.db.prepare('UPDATE inquiry SET deleted_at=?,delete_reason=?,updated_at=? WHERE inquiry_id=?').run(nowIso(), reason, nowIso(), id); this.audit('inquiry.deleted', 'inquiry', id, reason); });
    return { inquiryId: id, deleted: true };
  }

  private setInquiryStatus(payload: Record<string, unknown>): Record<string, unknown> {
    const id = requiredString(payload.id, '문의 ID'); const status = requiredString(objectValue(payload.body).status, '문의 상태', 80);
    if (!allowedInquiryStatuses.has(status)) throw new LocalVaultError('VALIDATION_FAILED', '지원하지 않는 문의 상태입니다.');
    const result = this.db.prepare('UPDATE inquiry SET status=?,updated_at=? WHERE inquiry_id=? AND deleted_at IS NULL').run(status, nowIso(), id);
    if (!result.changes) throw new LocalVaultError('NOT_FOUND', '상태를 바꿀 문의를 찾지 못했습니다.');
    this.audit('inquiry.status_changed', 'inquiry', id, status);
    return { inquiryId: id, status };
  }

  private convertInquiry(payload: Record<string, unknown>): Record<string, unknown> {
    const inquiryId = requiredString(payload.id, '문의 ID'); const body = objectValue(payload.body); const requestKey = requiredString(payload.idempotencyKey, '중복 방지 키', 200);
    const replay = this.replay<Record<string, unknown>>('convertInquiry', requestKey); if (replay) return replay;
    if (body.contractConfirmed !== true || body.privacyNoticeConfirmed !== true || body.sensitiveDataBasisConfirmed !== true) throw new LocalVaultError('VALIDATION_FAILED', '착수·개인정보 처리 확인을 모두 완료해 주세요.');
    const inquiry = this.db.prepare('SELECT * FROM inquiry WHERE inquiry_id=? AND deleted_at IS NULL').get(inquiryId) as Record<string, unknown> | undefined;
    if (!inquiry) throw new LocalVaultError('NOT_FOUND', '전환할 문의를 찾지 못했습니다.');
    if (inquiry.converted_case_id) throw new LocalVaultError('ALREADY_CONVERTED', '이미 고객·사건으로 전환된 문의입니다.');
    const privateInquiry = this.decrypt<PrivateInquiry>(inquiry.private_enc, `inquiry|${inquiryId}|private`);
    const customerId = randomUUID(); const caseId = randomUUID(); const at = nowIso(); const response = { customerId, caseId };
    const customer: PrivateCustomer = {
      legalName: requiredString(body.legalName ?? privateInquiry.displayName, '고객 이름', 120),
      phone: requiredString(body.phone ?? privateInquiry.phone, '연락처', 30),
      ageBand: requiredString(body.ageBand, '연령대', 40),
      ...(optionalString(body.residenceRegion, 180) ? { residenceRegion: optionalString(body.residenceRegion, 180)! } : {}),
      ...(optionalString(body.occupation, 180) ? { occupation: optionalString(body.occupation, 180)! } : {}),
      ...(optionalString(body.workplace, 240) ? { workplace: optionalString(body.workplace, 240)! } : {})
    };
    const caseValue: PrivateCase = { title: requiredString(body.caseTitle, '사건 이름', 500), nextAction: '초기 자료 확인', facts: objectValue(body.caseFacts) };
    this.transaction(() => {
      this.db.prepare('INSERT INTO customer(customer_id,private_enc,phone_last4,created_at,updated_at) VALUES(?,?,?,?,?)')
        .run(customerId, this.encrypt(customer, `customer|${customerId}|private`), customer.phone.replace(/\D/g, '').slice(-4), at, at);
      this.db.prepare(`INSERT INTO case_record(case_id,customer_id,inquiry_id,private_enc,disease_id,stage,due_at,agreement_at,intake_at,owner,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(caseId, customerId, inquiryId, this.encrypt(caseValue, `case|${caseId}|private`), requiredString(body.diseaseId, '재해 유형', 80), '약정 완료', null, String(inquiry.created_at), at, ownerName, at, at);
      this.db.prepare('INSERT INTO case_event(event_id,case_id,kind,details_enc,occurred_at) VALUES(?,?,?,?,?)')
        .run(randomUUID(), caseId, 'case.created', this.encrypt({ source: 'inquiry', inquiryId }, `case-event|${caseId}|case.created|${at}`), at);
      this.db.prepare("UPDATE inquiry SET status='converted',converted_case_id=?,updated_at=? WHERE inquiry_id=?").run(caseId, at, inquiryId);
      this.audit('inquiry.converted', 'case_record', caseId);
      this.remember('convertInquiry', requestKey, response);
    });
    return response;
  }

  private cases(): { items: Record<string, unknown>[] } { return { items: this.activeCases() }; }

  private caseDetail(payload: Record<string, unknown>): Record<string, unknown> {
    const id = requiredString(payload.id, '사건 ID');
    const row = this.db.prepare(`SELECT c.*,c.private_enc AS case_private_enc,u.private_enc AS customer_private_enc,u.phone_last4
      FROM case_record c JOIN customer u ON u.customer_id=c.customer_id WHERE c.case_id=? AND c.deleted_at IS NULL`).get(id) as Record<string, unknown> | undefined;
    if (!row) throw new LocalVaultError('NOT_FOUND', '사건을 찾지 못했습니다.');
    const presented = this.presentCase(row);
    const events = this.db.prepare('SELECT event_id,kind,occurred_at FROM case_event WHERE case_id=? ORDER BY occurred_at DESC').all(id);
    const submissionRow = this.db.prepare('SELECT * FROM form_submission WHERE case_id=? ORDER BY created_at DESC LIMIT 1').get(id) as Record<string, unknown> | undefined;
    const formSubmission = submissionRow ? { submission_id: submissionRow.submission_id, created_at: submissionRow.created_at, values: this.decrypt(submissionRow.values_enc, `form-submission|${submissionRow.submission_id}|values`) } : null;
    const related = this.archiveResponse({ dataset: 'public', diseaseId: String(presented.disease_id), limit: 6, offset: 0 }).items;
    const customerCaseCount = Number((this.db.prepare('SELECT COUNT(*) AS count FROM case_record WHERE customer_id=? AND deleted_at IS NULL').get(String(row.customer_id)) as Record<string, unknown>).count);
    const facts = objectValue(presented.facts); const missing = !facts.bodyPart ? '불편·재해 부위를 확인해 주세요.' : !facts.workPeriod ? '해당 업무 기간을 확인해 주세요.' : !facts.incidentOutline ? '초기 사고·노출 개요를 확인해 주세요.' : null;
    return { ...presented, events, form: defaultForm, formSubmission, related, relatedStage: String(presented.stage), nextQuestion: missing, latestOutcomeAssessment: null, customer_case_count: customerCaseCount };
  }

  private updateCase(payload: Record<string, unknown>): Record<string, unknown> {
    const id = requiredString(payload.id, '사건 ID'); const body = objectValue(payload.body);
    const row = this.db.prepare(`SELECT c.*,c.private_enc AS case_private_enc,u.private_enc AS customer_private_enc,u.phone_last4
      FROM case_record c JOIN customer u ON u.customer_id=c.customer_id WHERE c.case_id=? AND c.deleted_at IS NULL`).get(id) as Record<string, unknown> | undefined;
    if (!row) throw new LocalVaultError('NOT_FOUND', '수정할 사건을 찾지 못했습니다.');
    const currentCustomer = this.decrypt<PrivateCustomer>(row.customer_private_enc, `customer|${row.customer_id}|private`);
    const currentCase = this.decrypt<PrivateCase>(row.case_private_enc, `case|${id}|private`);
    const customer: PrivateCustomer = {
      legalName: requiredString(body.legalName ?? currentCustomer.legalName, '고객 이름', 120), phone: requiredString(body.phone ?? currentCustomer.phone, '연락처', 30),
      ageBand: requiredString(body.ageBand ?? currentCustomer.ageBand, '연령대', 40),
      ...(optionalString(body.residenceRegion, 180) ? { residenceRegion: optionalString(body.residenceRegion, 180)! } : {}),
      ...(optionalString(body.occupation, 180) ? { occupation: optionalString(body.occupation, 180)! } : {}),
      ...(optionalString(body.workplace, 240) ? { workplace: optionalString(body.workplace, 240)! } : {})
    };
    const nextAction = optionalString(body.nextAction, 1000);
    const caseValue: PrivateCase = { title: requiredString(body.title ?? currentCase.title, '사건 이름', 500), ...(nextAction ? { nextAction } : {}), facts: body.caseFacts ? objectValue(body.caseFacts) : currentCase.facts };
    const at = nowIso();
    this.transaction(() => {
      this.db.prepare('UPDATE customer SET private_enc=?,phone_last4=?,updated_at=? WHERE customer_id=?').run(this.encrypt(customer, `customer|${row.customer_id}|private`), customer.phone.replace(/\D/g, '').slice(-4), at, String(row.customer_id));
      const dueAt = body.dueAt === null || body.dueAt === '' ? null : optionalString(body.dueAt, 40) ?? (row.due_at ? String(row.due_at) : null);
      this.db.prepare('UPDATE case_record SET private_enc=?,disease_id=?,stage=?,due_at=?,updated_at=? WHERE case_id=?').run(this.encrypt(caseValue, `case|${id}|private`), requiredString(body.diseaseId ?? row.disease_id, '재해 유형', 80), requiredString(body.stage ?? row.stage, '진행 단계', 120), dueAt, at, id);
      this.db.prepare('INSERT INTO case_event(event_id,case_id,kind,details_enc,occurred_at) VALUES(?,?,?,?,?)').run(randomUUID(), id, 'case.updated', this.encrypt({ fields: Object.keys(body) }, `case-event|${id}|case.updated|${at}`), at);
      this.audit('case.updated', 'case_record', id);
    });
    return { caseId: id, updated: true };
  }

  private deleteCase(payload: Record<string, unknown>): Record<string, unknown> {
    const id = requiredString(payload.id, '사건 ID'); const reason = requiredString(objectValue(payload.body).reason, '삭제 사유', 500); const at = nowIso();
    const result = this.db.prepare('UPDATE case_record SET deleted_at=?,delete_reason=?,updated_at=? WHERE case_id=? AND deleted_at IS NULL').run(at, reason, at, id);
    if (!result.changes) throw new LocalVaultError('NOT_FOUND', '삭제할 사건을 찾지 못했습니다.');
    this.audit('case.deleted', 'case_record', id, reason); return { caseId: id, deleted: true };
  }

  private saveVaultRecord(payload: Record<string, unknown>): Record<string, unknown> {
    const body = objectValue(payload.body); const requestKey = requiredString(payload.idempotencyKey, '중복 방지 키', 200);
    const replay = this.replay<Record<string, unknown>>('saveVaultRecord', requestKey); if (replay) return replay;
    const id = randomUUID(); const at = nowIso(); const response = { vaultRecordId: id, createdAt: at };
    this.transaction(() => {
      this.db.prepare('INSERT INTO vault_record(vault_record_id,subject_type,subject_id,schema_id,schema_version,envelope_enc,created_at) VALUES(?,?,?,?,?,?,?)')
        .run(id, requiredString(body.subjectType, '보호정보 종류', 80), requiredString(body.subjectId, '대상 ID', 120), requiredString(body.schemaId, '스키마 ID', 160), Number(body.schemaVersion ?? 1), this.encrypt(body.envelope, `vault-record|${id}|envelope`), at);
      this.audit('vault_record.created', 'vault_record', id); this.remember('saveVaultRecord', requestKey, response);
    }); return response;
  }

  private vaultRecord(payload: Record<string, unknown>): Record<string, unknown> {
    const subjectType = requiredString(payload.subjectType, '보호정보 종류', 80); const subjectId = requiredString(payload.subjectId, '대상 ID', 120);
    const rows = this.db.prepare('SELECT * FROM vault_record WHERE subject_type=? AND subject_id=? ORDER BY created_at DESC').all(subjectType, subjectId) as Record<string, unknown>[];
    return { items: rows.map((row) => ({ vault_record_id: row.vault_record_id, subject_type: row.subject_type, subject_id: row.subject_id, schema_id: row.schema_id, schema_version: row.schema_version, created_at: row.created_at, envelope: this.decrypt(row.envelope_enc, `vault-record|${row.vault_record_id}|envelope`) })) };
  }

  private saveFormSubmission(payload: Record<string, unknown>): Record<string, unknown> {
    const caseId = requiredString(payload.id, '사건 ID'); const body = objectValue(payload.body); const requestKey = requiredString(payload.idempotencyKey, '중복 방지 키', 200);
    const replay = this.replay<Record<string, unknown>>('saveFormSubmission', requestKey); if (replay) return replay;
    const caseRow = this.db.prepare('SELECT * FROM case_record WHERE case_id=? AND deleted_at IS NULL').get(caseId) as Record<string, unknown> | undefined;
    if (!caseRow) throw new LocalVaultError('NOT_FOUND', '진행정보를 저장할 사건을 찾지 못했습니다.');
    const id = randomUUID(); const at = nowIso(); const values = objectValue(body.values);
    const archiveValues = Object.fromEntries(Object.entries(values).filter(([key]) => key.startsWith('archive.')));
    const pii = directPiiMatches(archiveValues); let archiveProjection: Record<string, unknown> | undefined;
    this.transaction(() => {
      this.db.prepare('INSERT INTO form_submission(submission_id,case_id,schema_id,schema_version,values_enc,created_at) VALUES(?,?,?,?,?,?)')
        .run(id, caseId, requiredString(body.schemaId, '양식 ID', 160), Number(body.schemaVersion ?? 1), this.encrypt(values, `form-submission|${id}|values`), at);
      this.db.prepare('INSERT INTO case_event(event_id,case_id,kind,details_enc,occurred_at) VALUES(?,?,?,?,?)').run(randomUUID(), caseId, 'form.submitted', this.encrypt({ submissionId: id }, `case-event|${caseId}|form.submitted|${at}`), at);
      if (pii.length) archiveProjection = { status: 'blocked_pii', message: '진행정보는 저장했지만 자체 아카이브 칸에 직접식별정보가 있어 판단 카드는 만들지 않았습니다.' };
      else if (Object.values(archiveValues).some((value) => String(value ?? '').trim())) archiveProjection = this.projectOfficeArchive(caseRow, values, at);
      this.audit('form_submission.created', 'case_record', caseId); const response = { submissionId: id, archiveProjection }; this.remember('saveFormSubmission', requestKey, response);
    });
    return { submissionId: id, archiveProjection };
  }

  private projectOfficeArchive(caseRow: Record<string, unknown>, values: Record<string, unknown>, at: string): Record<string, unknown> {
    const caseValue = this.decrypt<PrivateCase>(caseRow.private_enc, `case|${caseRow.case_id}|private`); const facts = objectValue(caseValue.facts);
    const archiveId = `office:${caseRow.case_id}`; const existed = Boolean(this.db.prepare('SELECT 1 FROM office_archive WHERE archive_id=?').get(archiveId));
    const reasonCodes = commaList(values['archive.reasonCodes']);
    const tenure = parseLocalTenureValue(facts.workPeriod); const workProfile = localTenureWorkProfile(tenure);
    const summary = optionalString(values['archive.summary'], 4000) ?? `${caseRow.disease_id} 사건의 비식별 판단 기록`;
    const title = `${String(caseRow.disease_id).toUpperCase()} 사건 판단 기록`;
    this.db.prepare(`INSERT INTO office_archive(
      archive_id,source_layer,source_type,source_site,source_id,case_id,title,summary,disease_id,body_part,outcome,reason_codes_json,reviewed,
      collected_at,occupation,tenure_band,tenure_text,tenure_months,tenure_month_values_json,watch,why_win,why_lose,legal_citations_json,content_status,card_type,procedure_stage,
      document_sections_json,work_profile_json,extraction_warnings_json,payload_json,created_at,updated_at
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(archive_id) DO UPDATE SET summary=excluded.summary,body_part=excluded.body_part,outcome=excluded.outcome,
      reason_codes_json=excluded.reason_codes_json,tenure_band=excluded.tenure_band,tenure_text=excluded.tenure_text,tenure_months=excluded.tenure_months,
      tenure_month_values_json=excluded.tenure_month_values_json,work_profile_json=excluded.work_profile_json,watch=excluded.watch,why_win=excluded.why_win,
      why_lose=excluded.why_lose,procedure_stage=excluded.procedure_stage,content_status='review_pending',reviewed=0,updated_at=excluded.updated_at`)
      .run(archiveId, 'office', 'office_case_record', 'office', archiveId, String(caseRow.case_id), title, summary, String(caseRow.disease_id),
        optionalString(facts.bodyPart, 80) ?? null, optionalString(values['archive.outcome'], 80) ?? null, JSON.stringify(reasonCodes), 0,
        at.slice(0, 10), null, tenure?.band ?? null, tenure?.text ?? optionalString(facts.workPeriod, 80) ?? null, tenure?.months ?? null, JSON.stringify(tenure?.monthValues ?? []), optionalString(values['archive.watch'], 1800) ?? null,
        optionalString(values['archive.whyWin'], 3000) ?? null, optionalString(values['archive.whyLose'], 3000) ?? null, '[]', 'review_pending',
        '사건 결과 기록', String(caseRow.stage), '[]', JSON.stringify(workProfile), '[]', JSON.stringify({ source: 'local-case-form' }), at, at);
    this.db.prepare('DELETE FROM office_archive_fts WHERE archive_id=?').run(archiveId);
    this.db.prepare('INSERT INTO office_archive_fts(archive_id,title,summary,decision_reason,decision_order,occupation,body_part,disease_name) VALUES(?,?,?,?,?,?,?,?)')
      .run(archiveId, title, summary, [values['archive.whyWin'], values['archive.whyLose'], values['archive.watch']].filter(Boolean).join(' '), '', '', optionalString(facts.bodyPart, 80) ?? '', String(caseRow.disease_id));
    return { status: existed ? 'updated' : 'created', message: existed ? '진행정보와 자체 아카이브 판단 카드를 함께 갱신했습니다.' : '진행정보를 저장하고 자체 아카이브 판단 카드를 만들었습니다.', archiveId };
  }

  private calendar(payload: Record<string, unknown>): Record<string, unknown> {
    const from = requiredString(payload.from, '조회 시작일', 40); const to = requiredString(payload.to, '조회 종료일', 40);
    const manual = (this.db.prepare("SELECT * FROM calendar_event WHERE status='active' AND starts_at>=? AND starts_at<? ORDER BY starts_at").all(from, to) as Record<string, unknown>[]).map((row) => {
      const value = this.decrypt<{ title: string; memo?: string }>(row.private_enc, `calendar|${row.event_id}|private`);
      return { event_id: row.event_id, case_id: row.case_id, title: value.title, memo: value.memo, starts_at: row.starts_at, ends_at: row.ends_at, all_day: Boolean(row.all_day), priority: row.priority, source_type: 'manual' };
    });
    const cases = this.activeCases();
    const caseEvents = cases.filter((item) => item.due_at && String(item.due_at) >= from && String(item.due_at) < to).map((item) => ({ event_id: `case:${item.case_id}`, case_id: item.case_id, title: item.next_action || `${item.title} 기한`, starts_at: item.due_at, all_day: false, priority: 'high', source_type: 'case_deadline' }));
    const consultationEvents = this.inquiries().items.filter((item) => item.next_contact_at && String(item.next_contact_at) >= from && String(item.next_contact_at) < to && !['converted', 'closed', 'not_engaged'].includes(String(item.status))).map((item) => ({ event_id: `inquiry:${item.inquiry_id}`, title: `${item.display_name} 회신`, starts_at: item.next_contact_at, all_day: false, priority: 'normal', source_type: 'consultation' }));
    return { items: [...manual, ...caseEvents, ...consultationEvents].sort((a, b) => String(a.starts_at).localeCompare(String(b.starts_at))), cases: cases.map((item) => ({ case_id: item.case_id, title: item.title })) };
  }

  private createCalendarEvent(payload: Record<string, unknown>): Record<string, unknown> {
    const body = objectValue(payload.body); const requestKey = requiredString(payload.idempotencyKey, '중복 방지 키', 200); const replay = this.replay<Record<string, unknown>>('createCalendarEvent', requestKey); if (replay) return replay;
    const id = randomUUID(); const at = nowIso(); const startsAt = requiredString(body.startsAt, '일정 시각', 40);
    if (Number.isNaN(new Date(startsAt).getTime())) throw new LocalVaultError('VALIDATION_FAILED', '일정 날짜와 시간을 확인해 주세요.');
    const response = { eventId: id, createdAt: at };
    this.transaction(() => {
      this.db.prepare('INSERT INTO calendar_event(event_id,case_id,private_enc,starts_at,ends_at,all_day,priority,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)')
        .run(id, optionalString(body.caseId, 120) ?? null, this.encrypt({ title: requiredString(body.title, '일정 이름', 300), memo: optionalString(body.memo, 2000) }, `calendar|${id}|private`), startsAt, optionalString(body.endsAt, 40) ?? null, body.allDay === true ? 1 : 0, optionalString(body.priority, 40) ?? 'normal', 'active', at);
      this.audit('calendar.created', 'calendar_event', id); this.remember('createCalendarEvent', requestKey, response);
    }); return response;
  }

  private cancelCalendarEvent(payload: Record<string, unknown>): Record<string, unknown> {
    const id = requiredString(payload.id, '일정 ID'); const at = nowIso(); const result = this.db.prepare("UPDATE calendar_event SET status='cancelled',cancelled_at=? WHERE event_id=? AND status='active'").run(at, id);
    if (!result.changes) throw new LocalVaultError('NOT_FOUND', '취소할 일정을 찾지 못했습니다.'); this.audit('calendar.cancelled', 'calendar_event', id); return { eventId: id, status: 'cancelled' };
  }

  private deadlines(): { summary: { overdue: number; urgent: number; this_week: number }; cases: Array<Record<string, unknown> & { urgency: string }>; consultations: Record<string, unknown>[] } {
    const now = Date.now(); const week = now + 7 * 86_400_000;
    const cases = this.activeCases().filter((item) => item.due_at).map<Record<string, unknown> & { urgency: string }>((item) => {
      const time = new Date(String(item.due_at)).getTime(); const urgency = time < now ? 'overdue' : time <= now + 48 * 3_600_000 ? 'urgent' : 'planned'; return { ...item, urgency };
    }).sort((a, b) => new Date(String(a.due_at)).getTime() - new Date(String(b.due_at)).getTime());
    const consultations = this.inquiries().items.filter((item) => item.next_contact_at && !['converted', 'closed', 'not_engaged'].includes(String(item.status)));
    return { summary: { overdue: cases.filter((item) => item.urgency === 'overdue').length, urgent: cases.filter((item) => item.urgency === 'urgent').length, this_week: cases.filter((item) => { const time = new Date(String(item.due_at)).getTime(); return time >= now && time <= week; }).length }, cases, consultations };
  }

  private archiveWhere(filters: ArchiveFilters, query: { textQuery: string; tenure: LocalTenureQuery | null }, isPublic: boolean): { joins: string; where: string; bindings: SqlInput[] } {
    const bindings: SqlInput[] = []; const clauses: string[] = [];
    let joins = '';
    if (query.textQuery) {
      if (isPublic) { joins = 'JOIN archive_fts ON archive_fts.rowid=a.rowid'; clauses.push('archive_fts MATCH ?'); bindings.push(query.textQuery.split(/\s+/).filter(Boolean).map((token) => `"${token.replace(/"/g, '""')}"`).join(' AND ')); }
      else { joins = 'JOIN office_archive_fts f ON f.archive_id=a.archive_id'; clauses.push('office_archive_fts MATCH ?'); bindings.push(query.textQuery.split(/\s+/).filter(Boolean).map((token) => `"${token.replace(/"/g, '""')}"`).join(' AND ')); }
    }
    if (query.tenure) {
      clauses.push(isPublic && this.publicHasTenureIndex
        ? 'a.archive_id IN (SELECT m.archive_id FROM archive_tenure_month m WHERE m.months BETWEEN ? AND ?)'
        : 'EXISTS (SELECT 1 FROM json_each(a.tenure_month_values_json) tenure_value WHERE CAST(tenure_value.value AS INTEGER) BETWEEN ? AND ?)');
      bindings.push(query.tenure.minMonths, query.tenure.maxMonths);
    }
    for (const [column, values] of [['a.source_site', filters.sourceSite], ['a.procedure_stage', filters.stage], ['a.disease_id', filters.diseaseId], ['a.outcome', filters.outcome], ['a.body_part', filters.bodyPart], ['a.tenure_band', filters.tenureBand], ['a.benefit_type', filters.benefitType], ['a.content_status', filters.contentStatus], ['a.card_type', filters.cardType]] as Array<[string, string[]]>) {
      const clause = sqlList(column, values, bindings); if (clause) clauses.push(clause);
    }
    if (filters.reviewed === 'true' || filters.reviewed === 'false') { clauses.push('a.reviewed=?'); bindings.push(filters.reviewed === 'true' ? 1 : 0); }
    return { joins, where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', bindings };
  }

  private parseArchiveRequest(payload: Record<string, unknown>): { dataset: 'all' | 'public' | 'office'; filters: ArchiveFilters; query: { textQuery: string; tenure: LocalTenureQuery | null }; limit: number; offset: number } {
    const dataset = ['all', 'public', 'office'].includes(String(payload.dataset)) ? String(payload.dataset) as 'all' | 'public' | 'office' : 'all';
    const filters: ArchiveFilters = { sourceSite: commaList(payload.sourceSite), stage: commaList(payload.stage), diseaseId: commaList(payload.diseaseId), outcome: commaList(payload.outcome), bodyPart: commaList(payload.bodyPart), tenureBand: commaList(payload.tenureBand), benefitType: commaList(payload.benefitType), contentStatus: commaList(payload.contentStatus), cardType: commaList(payload.cardType), reviewed: String(payload.reviewed ?? '') };
    const rawQuery = String(payload.q ?? '').trim(); const tenure = parseLocalTenureQuery(rawQuery);
    const textQuery = tenure?.residualQuery ?? rawQuery;
    return { dataset, filters, query: { textQuery, tenure }, limit: Math.min(10000, Math.max(1, Number(payload.limit ?? 40))), offset: Math.max(0, Number(payload.offset ?? 0)) };
  }

  private queryArchiveRows(db: DatabaseSync, table: string, isPublic: boolean, request: ReturnType<SqliteLocalVault['parseArchiveRequest']>, fetchLimit: number): { rows: ArchiveRow[]; total: number } {
    const built = this.archiveWhere(request.filters, request.query, isPublic); const total = Number((db.prepare(`SELECT ${this.archiveCountExpression(built.joins)} AS count FROM ${this.archiveScanTable(table, isPublic)} a ${built.joins} ${built.where}`).get(...built.bindings) as Record<string, unknown>).count);
    const scanTable = this.archiveScanTable(table, isPublic);
    const sortExpression = scanTable === 'archive_facet'
      ? 'a.has_reason DESC,COALESCE(a.decided_on,a.collected_at) DESC,a.title'
      : "CASE WHEN a.decision_reason IS NULL OR a.decision_reason='' THEN 1 ELSE 0 END,COALESCE(a.decided_on,a.collected_at) DESC,a.title";
    const uniqueRows = this.archiveCountExpression(built.joins) === 'COUNT(*)';
    const identifierSql = uniqueRows
      ? `SELECT a.archive_id AS archive_id FROM ${scanTable} a ${built.joins} ${built.where} ORDER BY ${sortExpression} LIMIT ?`
      : `SELECT a.archive_id AS archive_id FROM ${scanTable} a ${built.joins} ${built.where} GROUP BY a.archive_id ORDER BY ${sortExpression} LIMIT ?`;
    const identifiers = (db.prepare(identifierSql).all(...built.bindings, fetchLimit) as Array<Record<string, unknown>>).map((row) => String(row.archive_id));
    const rowsById = new Map<string, ArchiveRow>();
    if (identifiers.length) {
      const slots = identifiers.map(() => '?').join(',');
      for (const row of db.prepare(`SELECT * FROM ${table} WHERE archive_id IN (${slots})`).all(...identifiers) as ArchiveRow[])
        rowsById.set(String((row as Record<string, unknown>).archive_id), row);
    }
    const rows = identifiers.flatMap((id) => { const row = rowsById.get(id); return row ? [row] : []; });
    return { rows: rows.map((row) => this.presentArchive(row)), total };
  }

  private presentArchive(row: ArchiveRow): ArchiveRow {
    const payload = parseJson<Record<string, unknown>>(row.payload_json, {});
    return {
      ...payload, ...row,
      reviewed: Boolean(row.reviewed),
      reason_codes: parseJson<string[]>(row.reason_codes_json, []), legal_citations: parseJson<string[]>(row.legal_citations_json, []),
      tenure_month_values: parseJson<number[]>(row.tenure_month_values_json, []), document_sections: parseJson<unknown[]>(row.document_sections_json, []),
      work_profile: parseJson<Record<string, unknown>>(row.work_profile_json, {}), extraction_warnings: parseJson<string[]>(row.extraction_warnings_json, []),
      structure_version: row.structure_version || 'source-parse-v15',
      reason_codes_json: undefined, legal_citations_json: undefined, tenure_month_values_json: undefined,
      document_sections_json: undefined, work_profile_json: undefined, extraction_warnings_json: undefined, payload_json: undefined
    };
  }

  private facetRows(db: DatabaseSync, table: string, isPublic: boolean, request: ReturnType<SqliteLocalVault['parseArchiveRequest']>, column: string, key: string): Array<Record<string, unknown>> {
    const built = this.archiveWhere(request.filters, request.query, isPublic);
    return (db.prepare(`SELECT a.${column} AS value,${this.archiveCountExpression(built.joins)} AS count FROM ${this.archiveScanTable(table, isPublic)} a ${built.joins} ${built.where}${built.where ? ' AND' : ' WHERE'} a.${column} IS NOT NULL AND a.${column}<>'' GROUP BY a.${column} ORDER BY count DESC,value LIMIT 80`).all(...built.bindings) as Record<string, unknown>[]).map((row) => ({ [key]: row.value, count: Number(row.count) }));
  }

  /** 집계·정렬은 좁은 동반 표에서 수행한다. 본문 표는 화면에 낼 행만 읽는다. */
  private archiveScanTable(table: string, isPublic: boolean): string {
    return isPublic && this.publicHasFacetTable ? 'archive_facet' : table;
  }

  private archiveCountExpression(joins: string): string {
    const trimmed = joins.trim();
    // 전문검색 조인은 rowid/archive_id 동등 조인이라 1:1 이다. 중복이 생기지 않으므로
    // COUNT(DISTINCT) 대신 COUNT(*) 로 세면 색인만으로 끝난다.
    if (!trimmed || /^JOIN (?:archive_fts ON archive_fts\.rowid=a\.rowid|office_archive_fts f ON f\.archive_id=a\.archive_id)$/.test(trimmed)) return 'COUNT(*)';
    return 'COUNT(DISTINCT a.archive_id)';
  }

  private archiveSummary(db: DatabaseSync, table: string, isPublic: boolean, request: ReturnType<SqliteLocalVault['parseArchiveRequest']>): Record<string, number> {
    const built = this.archiveWhere(request.filters, request.query, isPublic);
    const row = db.prepare(`SELECT ${this.archiveCountExpression(built.joins)} AS total,
      COALESCE(SUM(CASE WHEN a.reviewed=1 THEN 1 ELSE 0 END),0) AS reviewed,
      COALESCE(SUM(CASE WHEN a.content_status='metadata_only' THEN 1 ELSE 0 END),0) AS metadata_only,
      COALESCE(SUM(CASE WHEN ${isPublic && this.publicHasSummaryFlags ? 'a.has_reason=1' : "a.decision_reason IS NOT NULL AND a.decision_reason<>''"} THEN 1 ELSE 0 END),0) AS with_reason,
      COALESCE(SUM(CASE WHEN ${isPublic && this.publicHasSummaryFlags ? 'a.has_legal=1' : "a.legal_citations_json IS NOT NULL AND a.legal_citations_json<>'[]'"} THEN 1 ELSE 0 END),0) AS with_legal,
      COALESCE(SUM(CASE WHEN a.reviewed=1 AND a.outcome IS NOT NULL AND a.outcome<>'' THEN 1 ELSE 0 END),0) AS decision_ready
      FROM ${this.archiveScanTable(table, isPublic)} a ${built.joins} ${built.where}`).get(...built.bindings) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(row).map(([key, value]) => [key, Number(value)]));
  }

  private mergeFacets(rows: Array<Array<Record<string, unknown>>>, key: string): Array<Record<string, unknown>> {
    const counts = new Map<string, number>(); for (const group of rows) for (const row of group) counts.set(String(row[key]), (counts.get(String(row[key])) ?? 0) + Number(row.count));
    return [...counts].map(([value, count]) => ({ [key]: value, count })).sort((a, b) => Number(b.count) - Number(a.count) || String(a[key]).localeCompare(String(b[key]), 'ko'));
  }

  private archiveResponse(payload: Record<string, unknown>): Record<string, any> {
    const request = this.parseArchiveRequest(payload); const fetchLimit = request.offset + request.limit;
    const publicResult = request.dataset === 'office' ? { rows: [], total: 0 } : this.queryArchiveRows(this.publicDb, 'archive_item', true, request, fetchLimit);
    const officeResult = request.dataset === 'public' ? { rows: [], total: 0 } : this.queryArchiveRows(this.db, 'office_archive', false, request, fetchLimit);
    const items = [...publicResult.rows, ...officeResult.rows].sort(archiveSort).slice(request.offset, request.offset + request.limit)
      .map((item) => ({ ...item, search_evidence: findLocalArchiveSearchEvidence(item, request.query.textQuery, request.query.tenure) }));
    const facetSources: Array<{ db: DatabaseSync; table: string; public: boolean }> = [];
    if (request.dataset !== 'office') facetSources.push({ db: this.publicDb, table: 'archive_item', public: true });
    if (request.dataset !== 'public') facetSources.push({ db: this.db, table: 'office_archive', public: false });
    const facet = (column: string, key: string) => this.mergeFacets(facetSources.map((source) => this.facetRows(source.db, source.table, source.public, request, column, key)), key);
    const total = publicResult.total + officeResult.total;
    const stages = facet('procedure_stage', 'stage'); const diseases = facet('disease_id', 'disease_id'); const outcomes = facet('outcome', 'outcome');
    const bodyParts = facet('body_part', 'body_part'); const tenureBands = facet('tenure_band', 'tenure_band'); const benefitTypes = facet('benefit_type', 'benefit_type');
    const sourceTypes = facet('source_type', 'source_type'); const cardTypes = facet('card_type', 'card_type'); const sites = facet('source_site', 'source_site');
    const sourceSites = sites.map((row) => ({ ...row, id: row.source_site, label: archiveSiteMeta[String(row.source_site)]?.label ?? row.source_site, host: archiveSiteMeta[String(row.source_site)]?.host ?? '' }));
    const summaries = facetSources.map((source) => this.archiveSummary(source.db, source.table, source.public, request));
    const sum = (key: string) => summaries.reduce((total, row) => total + Number(row[key] ?? 0), 0);
    const datasets = {
      public: request.dataset === 'office' ? this.queryArchiveRows(this.publicDb, 'archive_item', true, request, 1).total : publicResult.total,
      office: request.dataset === 'public' ? this.queryArchiveRows(this.db, 'office_archive', false, request, 1).total : officeResult.total,
      all: 0
    }; datasets.all = datasets.public + datasets.office;
    return {
      items, total, totalShown: items.length, limit: request.limit, offset: request.offset, dataset: request.dataset, datasets,
      search: { textQuery: request.query.textQuery, tenure: request.query.tenure ? { minMonths: request.query.tenure.minMonths, maxMonths: request.query.tenure.maxMonths, label: request.query.tenure.label } : null },
      facets: {
        summary: { total, reviewed: sum('reviewed'), metadata_only: sum('metadata_only'), with_reason: sum('with_reason'), with_legal: sum('with_legal'), own_lessons: datasets.office, decision_ready: sum('decision_ready') },
        stages, diseases, outcomes, bodyParts, tenureBands, benefitTypes, sourceSites, sourceTypes, cardTypes
      }
    };
  }

  private createArchiveCard(payload: Record<string, unknown>): Record<string, unknown> {
    const body = objectValue(payload.body); const requestKey = requiredString(payload.idempotencyKey, '중복 방지 키', 200); const replay = this.replay<Record<string, unknown>>('createArchiveCard', requestKey); if (replay) return replay;
    const pii = directPiiMatches(body); if (pii.length) throw new LocalVaultError('VALIDATION_FAILED', '자체 판단 카드에는 연락처·주민번호·이메일 등 직접식별정보를 넣을 수 없습니다.');
    const id = `office:${randomUUID()}`; const at = nowIso(); const reasonCodes = Array.isArray(body.reasonCodes) ? body.reasonCodes.map(String) : commaList(body.reasonCodes); const response = { archiveId: id, reviewed: false };
    const tenure = parseLocalTenureValue(body.tenureText); const workProfile = localTenureWorkProfile(tenure);
    this.transaction(() => {
      this.db.prepare(`INSERT INTO office_archive(archive_id,source_layer,source_type,source_site,source_id,case_id,title,summary,disease_id,body_part,outcome,reason_codes_json,reviewed,collected_at,occupation,tenure_band,tenure_text,tenure_months,tenure_month_values_json,watch,why_win,why_lose,legal_citations_json,content_status,card_type,procedure_stage,document_sections_json,work_profile_json,extraction_warnings_json,payload_json,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, 'office', 'office_knowledge_card', 'office', id, optionalString(body.caseId, 120) ?? null, requiredString(body.title, '판단 카드 제목', 500), requiredString(body.summary, '비식별 요약', 4000), optionalString(body.diseaseId, 80) ?? null, optionalString(body.bodyPart, 80) ?? null, optionalString(body.outcome, 80) ?? null, JSON.stringify(reasonCodes), 0, at.slice(0, 10), optionalString(body.occupation, 180) ?? null, tenure?.band ?? optionalString(body.tenureBand, 80) ?? null, tenure?.text ?? optionalString(body.tenureText, 80) ?? null, tenure?.months ?? null, JSON.stringify(tenure?.monthValues ?? []), optionalString(body.watch, 1800) ?? null, optionalString(body.whyWin, 3000) ?? null, optionalString(body.whyLose, 3000) ?? null, JSON.stringify(Array.isArray(body.legalCitations) ? body.legalCitations : []), 'review_pending', optionalString(body.cardType, 120) ?? '사무소 판단 카드', optionalString(body.procedureStage, 120) ?? 'office', '[]', JSON.stringify(workProfile), '[]', '{}', at, at);
      this.db.prepare('INSERT INTO office_archive_fts(archive_id,title,summary,decision_reason,decision_order,occupation,body_part,disease_name) VALUES(?,?,?,?,?,?,?,?)').run(id, requiredString(body.title, '판단 카드 제목', 500), requiredString(body.summary, '비식별 요약', 4000), [body.whyWin, body.whyLose, body.watch].filter(Boolean).map(String).join(' '), '', optionalString(body.occupation, 180) ?? '', optionalString(body.bodyPart, 80) ?? '', optionalString(body.diseaseId, 80) ?? '');
      this.audit('archive.office.created', 'office_archive', id); this.remember('createArchiveCard', requestKey, response);
    }); return response;
  }

  private reviewArchiveItem(payload: Record<string, unknown>): Record<string, unknown> {
    const id = requiredString(payload.id, '아카이브 ID'); const at = nowIso(); const result = this.db.prepare("UPDATE office_archive SET reviewed=1,content_status='human_reviewed',updated_at=? WHERE archive_id=?").run(at, id);
    if (!result.changes) throw new LocalVaultError('NOT_FOUND', '검수할 자체 판단 카드를 찾지 못했습니다.'); this.audit('archive.office.reviewed', 'office_archive', id); return { item: { archive_id: id, reviewed: true, content_status: 'human_reviewed' } };
  }

  private dashboard(): Record<string, unknown> {
    const cases = this.activeCases(); const week = Date.now() + 7 * 86_400_000;
    return { tasks: cases.filter((item) => !item.due_at || new Date(String(item.due_at)).getTime() <= week).sort((a, b) => String(a.due_at ?? '9999').localeCompare(String(b.due_at ?? '9999'))).slice(0, 12) };
  }

  private aiBriefing(): Record<string, unknown> {
    const deadlines = this.deadlines(); const newInquiries = this.inquiries().items.filter((item) => item.status === 'new').length; const priorities: string[] = [];
    if (deadlines.summary.overdue) priorities.push(`기한이 지난 사건 ${deadlines.summary.overdue}건을 먼저 확인합니다.`);
    if (deadlines.summary.urgent) priorities.push(`48시간 안에 처리할 사건 ${deadlines.summary.urgent}건이 있습니다.`);
    if (newInquiries) priorities.push(`새 고객문의 ${newInquiries}건에 회신합니다.`);
    if (!priorities.length) priorities.push('임박한 기한이 없습니다. 진행 사건의 다음 행동을 확인합니다.');
    return { headline: priorities[0], priorities, provider: 'local-rules', model: '로컬 규칙' };
  }

  private aiCaseAssist(payload: Record<string, unknown>): Record<string, unknown> {
    const detail = this.caseDetail(payload); const facts = objectValue(detail.facts); const missingFacts = [!facts.bodyPart ? '불편·재해 부위' : '', !facts.workPeriod ? '해당 업무 기간' : '', !facts.incidentOutline ? '초기 사고·노출 개요' : ''].filter(Boolean);
    return { summary: missingFacts.length ? `${missingFacts.length}개 핵심 사실을 더 확인해야 합니다.` : '기본 사건 사실이 기록되어 있습니다.', missingFacts, nextSteps: missingFacts.map((item) => `${item}을(를) 확인해 사건 기록에 저장합니다.`), strengths: [], weaknesses: [], archiveNotes: [], provider: 'rules', model: '로컬 규칙', warning: '자동 정리는 검토용이며 원자료 확인이 필요합니다.', assessment: null };
  }

  private exportData(payload: Record<string, unknown>): Record<string, unknown> {
    const scope = String(payload.scope ?? 'archive');
    if (scope === 'cases') {
      const rows = this.activeCases(); return { filename: `치유_사건원장_${nowIso().slice(0, 10)}.csv`, base64: csvBase64(['고객', '연락처', '사건', '재해유형', '진행단계', '다음행동', '기한', '담당'], rows.map((row) => [row.display_name, row.phone_display, row.title, row.disease_id, row.stage, row.next_action, row.due_at, row.owner])) };
    }
    const response = this.archiveResponse({ ...payload, limit: 10000, offset: 0 });
    return {
      filename: `치유_아카이브_${nowIso().slice(0, 10)}.csv`,
      base64: csvBase64(
        ['출처', '사건번호', '제목', '요약', '질병·상병', '재해유형', '산재 부위', '직종', '근무기간', '근무개월', '결과', '승인·유리 사유', '거절·불리 사유', '결정일', '원문'],
        response.items.map((row: ArchiveRow) => [row.source_layer, row.case_no, row.title, row.summary, row.disease_name_ko ?? row.disease_name, row.disease_type ?? row.disease_group ?? row.disease_id, row.body_part, row.occupation, row.tenure_text, row.tenure_months, row.outcome, row.why_win, row.why_lose, row.decided_on, row.source_url])
      )
    };
  }

  status(): LocalVaultStatus {
    const publicArchiveCount = Number((this.publicDb.prepare('SELECT COUNT(*) AS count FROM archive_item').get() as Record<string, unknown>).count);
    const officeArchiveCount = Number((this.db.prepare('SELECT COUNT(*) AS count FROM office_archive').get() as Record<string, unknown>).count);
    return { state: 'ready', databasePath: this.paths.database, publicArchivePath: this.paths.publicArchive, publicArchiveCount, officeArchiveCount, lastBackupAt: this.lastBackupAt };
  }

  async backup(): Promise<{ path: string; size: number }> {
    const timestamp = nowIso().replace(/[:.]/g, '-'); const filename = path.join(this.paths.backups, `치유_개인금고_${timestamp}.sqlite3`);
    await mkdir(this.paths.backups, { recursive: true }); await backupSqlite(this.db, filename);
    const check = new DatabaseSync(filename, { readOnly: true });
    try { const result = check.prepare('PRAGMA quick_check').get() as Record<string, unknown>; if (result.quick_check !== 'ok') throw new LocalVaultError('BACKUP_INVALID', '백업 파일 검사에 실패했습니다.'); } finally { check.close(); }
    this.lastBackupAt = nowIso(); this.db.prepare("INSERT INTO local_meta(key,value) VALUES('last_backup_at',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(this.lastBackupAt);
    this.audit('local_vault.backup', 'database', path.basename(filename)); return { path: filename, size: (await stat(filename)).size };
  }

  async request(operation: string, payload: Record<string, unknown> = {}): Promise<unknown> {
    if (this.closed) throw new LocalVaultError('LOCAL_VAULT_CLOSED', '개인금고가 닫혀 있습니다. 프로그램을 다시 실행해 주세요.');
    switch (operation) {
      case 'session': return { actor: { id: actorId, displayName: ownerName, role: 'owner' }, device: { id: 'local-computer', name: process.env.COMPUTERNAME ?? '이 컴퓨터', status: 'active', networkZone: 'local-only' }, vault: { status: 'connected', aLayer: 'local-aes-256-gcm', bLayer: 'windows-dpapi' } };
      case 'dashboard': return this.dashboard();
      case 'inquiries': return this.inquiries();
      case 'createInquiry': return this.createInquiry(payload);
      case 'updateInquiry': return this.updateInquiry(payload);
      case 'deleteInquiry': return this.deleteInquiry(payload);
      case 'setInquiryStatus': return this.setInquiryStatus(payload);
      case 'convertInquiry': return this.convertInquiry(payload);
      case 'cases': return this.cases();
      case 'caseDetail': return this.caseDetail(payload);
      case 'updateCase': return this.updateCase(payload);
      case 'deleteCase': return this.deleteCase(payload);
      case 'saveVaultRecord': return this.saveVaultRecord(payload);
      case 'vaultRecord': return this.vaultRecord(payload);
      case 'saveFormSubmission': return this.saveFormSubmission(payload);
      case 'calendar': return this.calendar(payload);
      case 'createCalendarEvent': return this.createCalendarEvent(payload);
      case 'cancelCalendarEvent': return this.cancelCalendarEvent(payload);
      case 'deadlines': return this.deadlines();
      case 'archive': return this.archiveResponse(payload);
      case 'archiveAnalytics': return this.archiveResponse({ ...payload, limit: 1, offset: 0 }).facets;
      case 'createArchiveCard': return this.createArchiveCard(payload);
      case 'reviewArchiveItem': return this.reviewArchiveItem(payload);
      case 'structureArchiveItem': throw new LocalVaultError('LOCAL_ARCHIVE_READ_ONLY', '설치된 공공자료는 읽기 전용입니다. 최신 원문은 공식 사이트에서 확인해 주세요.');
      case 'aiBriefing': return this.aiBriefing();
      case 'aiCaseAssist': return this.aiCaseAssist(payload);
      case 'exportData': return this.exportData(payload);
      case 'localVaultStatus': return this.status();
      case 'backupLocalVault': return this.backup();
      default: throw new LocalVaultError('OPERATION_NOT_ALLOWED', '이 로컬 버전에서 지원하지 않는 작업입니다.');
    }
  }

  close(): void {
    if (this.closed) return; this.closed = true; this.publicDb.close(); this.db.close(); this.key.fill(0);
  }
}

export async function openLocalVault(input: { userData: string; documents: string; publicArchive: string; keyProvider: LocalKeyProvider }): Promise<LocalVault> {
  const root = path.join(path.resolve(input.userData), '개인금고');
  const backups = path.join(path.resolve(input.documents), '치유 업무자료', '백업');
  const paths: LocalVaultPaths = { root, database: path.join(root, 'chiyu-local.sqlite3'), keyVault: path.join(root, 'local-key.vault'), backups, publicArchive: path.resolve(input.publicArchive) };
  if (!existsSync(paths.publicArchive)) throw new LocalVaultError('PUBLIC_ARCHIVE_MISSING', `공공 아카이브 파일을 찾지 못했습니다: ${paths.publicArchive}`);
  await mkdir(root, { recursive: true }); await mkdir(backups, { recursive: true });
  const key = await input.keyProvider.loadOrCreateKey();
  try { return new SqliteLocalVault(paths, key); } catch (error) { key.fill(0); throw error; }
}
