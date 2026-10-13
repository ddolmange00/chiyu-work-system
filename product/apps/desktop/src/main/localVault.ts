import { officeRequestIdentity } from './officeRequestContext.js';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { backup as backupSqlite, DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
// 공공 아카이브 조회는 서버와 같은 코드를 쓴다. 두 벌로 두면 화면마다 다른 결과가 나온다.
import {
  archiveFacetBundleRows, archiveFacetRows, archiveReasonFacetRows, archiveSummaryRow, countArchiveRows, detectArchiveCapabilities, mergeArchiveFacets,
  queryArchiveRows, type ArchiveCapabilities, type ArchiveFilters, type ArchiveRow
} from '@chiyu/archive-query';
import { buildDefaultForms } from '@chiyu/case-forms';
// 엑셀 삽입·추출 규칙도 서버와 같은 코드를 쓴다.
import {
  buildCaseWorkbook, mapRowToFormValues, matchWorkbookHeaders, parseCaseWorkbook, reviewImportRows,
  type CaseExportMode, type CaseWorkbookRow
} from '@chiyu/case-workbook';
import { decryptLocalValue, encryptLocalValue, type LocalKeyProvider } from './localCrypto.js';
// 분석 계산은 금고를 모르는 순수 함수로 둔다. 같은 자료면 같은 답이 나오고 시험으로 잠근다.
import * as stats from './analytics.js';
// GA4 는 서명·파싱·저장이 모두 금고 밖 일이라 따로 둔다. 금고는 캐시 표와 요청 순서만 맡는다.
import * as ga4 from './ga4.js';
import { aggregateArchiveRows, ARCHIVE_STATS_QUERY, finalizeArchiveStats, type ArchiveRawStats, type ArchiveRow as ArchiveStatsRow } from './archiveStatsWorker.js';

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
  /** 공개 판례 집계를 워커로 미리 해 둔다(보관이 없을 때만). 메인 스레드를 막지 않는다. */
  warmArchiveStats(): void;
  close(): void;
}

export class LocalVaultError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
  }
}

// 소개자명은 실제 사람 이름이라 유입 경로 문자열이 아니라 암호화 blob에 둔다.
// sourceDetail 은 경로마다 뜻이 다르다 — 지인소개면 소개자, 영업이면 영업사원, 홍보면 어떤 홍보인지.
// 사람 이름이 들어올 수 있어 평문 컬럼이 아니라 A층 암호문에 둔다. referrerName 은 그 이전 이름이다.
// consultedAt: 상담을 실제로 한 날(요청사항 1① 「상담 날짜 입력 칸」). 접수 날짜와 다르다.
type PrivateInquiry = { displayName: string; phone: string; consultationNote?: string; referrerName?: string; sourceDetail?: string; diseaseDetail?: string; consultedAt?: string };
type PrivateCustomer = {
  legalName: string;
  phone: string;
  ageBand: string;
  residenceRegion?: string;
  occupation?: string;
  workplace?: string;
};
// 약정 금액은 사건마다 다르고 개인 거래 정보라 사건 암호blob 안에 둔다.
// vat: 'excluded' = 부가세 별도(적은 금액에 10% 를 더해 받는다), 'included' = 부가세 포함.
type CaseFee = { retainer?: number; vatOnRetainer?: 'included' | 'excluded'; contingency?: number; vatOnContingency?: 'included' | 'excluded'; note?: string };
type PrivateCase = { title: string; nextAction?: string; facts: Record<string, unknown>; fee?: CaseFee };
// 장소·주소는 방문지라 제목·메모와 같은 암호blob 에 둔다. 표 구조는 그대로 쓴다.
type PrivateCalendar = { title: string; memo?: string; location?: string; address?: string };


type SqlInput = null | number | bigint | string | NodeJS.ArrayBufferView;
type LocalTenureValue = { text: string; months: number; band: string; monthValues: number[] };
type LocalTenureQuery = { minMonths: number; maxMonths: number; label: string; residualQuery: string };
type LocalArchiveSearchEvidence = { kind: 'tenure' | 'occupation' | 'text'; heading: string; quote: string };

const officeId = 'local-office';
const actorId = 'local-owner';
const ownerName = '대표';
// 「상담 예정」은 2026-09-08 사무소 요청으로 상태에서 뺐다. 상담 전이면 「새 문의」다.
const allowedInquiryStatuses = new Set(['new', 'consulted', 'engagement_review', 'converted', 'not_engaged', 'closed']);
// 영업 분석(2026-09-12). 놓친 이유는 docs/05 lost_reason 목록을 사무소 말로 옮긴 것이다.
const LOST_REASONS = ['가격', '대상 아님', '보류', '타사 선택', '연락 두절', '기타'] as const;
const PAYMENT_KINDS = ['착수금', '분할금', '잔금', '성공보수', '기타'] as const;
const OPEN_STATUSES = new Set(['new', 'consulted', 'engagement_review']);
const LOST_STATUSES = new Set(['not_engaged', 'closed']);
const CONSULTED_STATUSES = new Set(['consulted', 'engagement_review', 'converted']);
// 돈으로 사는 매체만 배분 대상이다. 「지인소개·영업·워킹」은 예산을 넣는 곳이 아니라
// 성과를 비교하는 유입 경로다. 후보에 넣으면 「지인소개에 6만원」 같은 말이 안 되는 제안이 나온다.
//
// 최소 집행 단위는 매체가 정한 값이라 기준값 화면의 입력칸으로 만들지 않는다.
// 당근 검색광고 일 500원 · 밴드 소셜광고 최소 30만원 · 플레이스는 노출당 0.5원이라 사실상 하한이 없다(2026-09-12 확인).
// 이 크기 이하의 판례 파일은 메인에서 바로 센다(수십 ms). 4.4GB 설치본은 워커로(한 번 16초).
const SYNC_ARCHIVE_LIMIT_BYTES = 64 * 1024 * 1024;
const CHANNEL_MIN_UNIT: Record<string, number> = { 온라인: 10_000, 당근: 15_000, 밴드: 300_000, 플레이스: 10_000, 지하철: 30_000, 홍보: 30_000 };
const PAID_CHANNELS = new Set(Object.keys(CHANNEL_MIN_UNIT));
const DEFAULT_MIN_UNIT = 10_000;
// 매체 종류 사전값 — 「문의 의도가 의뢰에 얼마나 가까운가」다. 성과 표본이 없을 때 탐색 몫을
// 나누는 가중의 한 축이고(다른 축은 실제 들어온 문의 수), 성과가 쌓이면 자리를 내준다.
// 근거 = 마케팅 플레이북 §10「검색 의도별 채널」 — 검색광고(파워링크)는 거래형 의도가 직접 닿아
// 최고 구간까지 쓰는 채널, 플레이스는 지역형 의도, 당근은 읍면동 타깃·리드폼(§11), 밴드는 인지도용
// CPM, 지하철·홍보는 유입 경로를 매체별로 잴 수단이 없는 오프라인이다. 코드가 지어낸 순위가 아니라
// 플레이북의 의도-채널 대응을 0~1 로 옮긴 값이며, 실측이 쌓이면 효율이 이 값을 덮는다.
const CHANNEL_PRIOR: Record<string, number> = { 온라인: 1.0, 플레이스: 0.8, 당근: 0.6, 밴드: 0.4, 지하철: 0.3, 홍보: 0.3 };
const DEFAULT_CHANNEL_PRIOR = 0.3;
// 지역·소셜 매체가 정한 최소 집행 단위와 운영 규칙(2026-09-13 조사 · docs/31 §9).
// 코드가 정하는 값이 아니라 매체가 정한 값이라 기준값 화면의 입력칸으로 만들지 않는다.
const CHANNEL_RESULT_CHANNELS = ['당근', '밴드', '플레이스광고', '기타'] as const;
const CHANNEL_RESULT_RULES = {
  당근: { minDaily: 500, unit: 'CPC', note: '검색광고 일 500원·디스플레이 5,000원부터, 읍면동 타깃, 리드폼 목표 가능' },
  밴드: { minCpm: 1_000, unit: 'CPM', note: '지역 타깃 시 최소 CPM 1,000원, 수정 후 1일 재최적화' },
  플레이스광고: { minBid: 50, maxBid: 5_000, dailyCap: 100_000, unit: 'CPC' }
} as const;
const CHANNEL_RESULT_MIN_UNIT: Record<string, number> = { 당근: 500, 밴드: 1_000, 플레이스광고: 50, 기타: 0 };
// 네이버 D-플레이스 리포트(2022). 우리 자료가 얇을 때 기울기를 견줄 바깥 기준이다.
const PLACE_REFERENCE = { callsPer100Reviews: 2, directionsPer100Reviews: 5, source: '네이버 D-플레이스 리포트(2022)' } as const;

/**
 * 주 시작일을 월요일로 맞춘다. 사무소가 주 중간 날짜를 골라도 같은 주는 한 줄이어야 한다.
 * 날짜만 다루므로 UTC 로 계산한다(시간대가 끼면 하루씩 밀린다).
 */
function mondayOf(value: unknown, field = '주 시작일'): string {
  const text = String(value ?? '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new LocalVaultError('VALIDATION_FAILED', `${field}은(는) 2026-09-07 처럼 적어 주세요.`);
  const date = new Date(`${text}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime())) throw new LocalVaultError('VALIDATION_FAILED', `${field}을(를) 날짜로 읽지 못했습니다.`);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date.toISOString().slice(0, 10);
}

/** 월요일에서 주 단위로 움직인 날짜. */
function weekShift(monday: string, weeks: number): string {
  const date = new Date(`${monday}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() - weeks * 7);
  return date.toISOString().slice(0, 10);
}

/** 날짜 칸(YYYY-MM-DD). 기간은 시간까지 필요 없다. */
function dayString(value: unknown, field: string): string {
  const text = String(value ?? '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new LocalVaultError('VALIDATION_FAILED', `${field}은(는) 2026-09-07 처럼 적어 주세요.`);
  if (!Number.isFinite(new Date(`${text}T00:00:00.000Z`).getTime())) throw new LocalVaultError('VALIDATION_FAILED', `${field}을(를) 날짜로 읽지 못했습니다.`);
  return text;
}

/** 셀 수 있는 값. 음수·소수를 받지 않는다 — 조회수 -3 은 오타지 자료가 아니다. */
function countValue(value: unknown, field: string, max = 100_000_000): number {
  if (value === undefined || value === null || String(value).trim() === '') return 0;
  const number = Number(String(value).replace(/[,\s]/g, ''));
  if (!Number.isInteger(number) || number < 0 || number > max) {
    throw new LocalVaultError('VALIDATION_FAILED', `${field}은(는) 0 이상의 정수로 적어 주세요.`);
  }
  return number;
}
// 가정값은 사무소가 넣는다. 모르는 값을 지어내지 않는다 — 비워 두면 그 계산은 「가정 필요」로 선다.
// 획득비 목표 15% 는 「착수 1건 획득비는 기대 수임료의 10~20%」라는 업계 벤치마크의 가운데다.
// 착수율 사전값 30%·강도 10 은 「표본이 없을 때 가상의 10건만큼만 믿는 출발점」이다.
type AnalysisAssumptions = { avgRetainer: number | null; avgContingency: number | null; targetAcquisitionShare: number; clickToInquiry: number | null; engagePriorMean: number; engagePriorStrength: number };
// 마케팅 기준값. 코드에 박지 않는다 — 사무소 사정은 달마다 바뀌고, 박아 두면 설치본을 다시 구워야 한다.
// 입찰 기준(bidBasis)은 엔진 adresolve 가 이미 받는 세 가지다. 무엇을 걸지는 사무소가 고른다.
// 2026-09-12 실측: 사무소 계정 90일 집행 10,129원 · 실제 클릭 단가 99원 · 한 달 기준 진입가는 하루 기준보다
// 모바일 1.41배 · PC 2.64배 비쌌다. 2026-10-13 기본을 「막차가」(1페이지 마지막 자리)로 바꾼다 — 사무소가 찾는 값이다.
type MarketingLimits = {
  monthlyBudget: number; maxBid: number; maxMonthCost: number;
  // 광고그룹 하루 예산의 상한(2026-09-28). 네이버는 그룹 하루 예산에서 광고를 멈추므로 실제로 돈을 막는 자리다.
  maxDailyBudget: number;
  // 사무소가 「검색광고 → ② 한도」에서 세 칸을 직접 넣고 저장한 시각. 없으면(null) 엔진이 등록·그룹 생성을 전부 막는다
  // (2026-09-28 대표님 지시 — 「한도는 사용자가 앱에서 넣게」). 코드 기본값으로 돈이 나가지 않게 한다.
  adLimitsConfirmedAt: string | null;
  // 광고 기간(2026-09-28 대표님: "우리는 2주 동안 한도 두고 할 거라 한 달이 아니라 2주만 볼 건데").
  // 기간 총 한도가 있으면 「하루 최대 × 기간 ≤ 기간 총 한도」로 본다. 없으면 한 달 기준만 본다.
  adPeriodDays: number; adPeriodStart: string | null; adPeriodBudget: number | null;
  bidBasis: '진입가' | '하루진입가' | '막차가';
  exploreShare: number; concentration: number; moveRate: number; minShare: number;
  fixedMarketingCost: number; officeFixedCost: number | null; reserveMonths: number; reserveNow: number | null;
  blogHoursPerWeek: number; kinAnswersPerWeek: number; kinFewAnswerMax: number;
  keywordCacheHours: number; keywordLookupsPerDay: number;
};
const defaultAssumptions: AnalysisAssumptions = { avgRetainer: null, avgContingency: null, targetAcquisitionShare: 0.15, clickToInquiry: null, engagePriorMean: 0.3, engagePriorStrength: 10 };
// 40만원은 지금 현수막에 나가는 돈이다. 새 돈이 아니라 옮기는 돈이라 0단계 기본값으로 둔다.
const defaultLimits: MarketingLimits = {
  monthlyBudget: 400_000, maxBid: 3_000, maxMonthCost: 400_000, bidBasis: '막차가',
  // 엔진이 코드에 박아 두던 10,000원을 그대로 기본값으로 옮긴다(하루 1만 × 30.4일 = 월 30.4만 ≤ 월 최대비용 40만).
  maxDailyBudget: 10_000, adLimitsConfirmedAt: null, adPeriodDays: 14, adPeriodStart: null, adPeriodBudget: null,
  exploreShare: 0.35, concentration: 1.5, moveRate: 0.3, minShare: 0.05,
  fixedMarketingCost: 400_000, officeFixedCost: null, reserveMonths: 3, reserveNow: null,
  blogHoursPerWeek: 3, kinAnswersPerWeek: 5, kinFewAnswerMax: 5,
  // 하루 조회 상한 300 — 검색광고 API 는 호출당 요금이 없고(속도 제한만), 30 은 상세 팝업 열다 보면 오전에 잠겼다(2026-09-13).
  keywordCacheHours: 24, keywordLookupsPerDay: 300
};
type SalesRecord = {
  id: string; name: string; source: string; sourceDetail: string | null; keyword: string | null; campaign: string | null; status: string;
  receivedAt: string; firstResponseAt: string | null; consulted: boolean; converted: boolean; convertedAt: string | null;
  lostReason: string | null; nextContactAt: string | null; disease: string | null
};
type CaseMoney = { retainerDue: number; contingencyAgreed: number; retainerPaid: number; contingencyPaid: number; refunded: number; outstanding: number; hasFee: boolean };
/** KST 달력의 「YYYY-MM」. 저장값은 UTC 라 그대로 자르면 월말 문의가 다음 달로 밀린다. */
function kstMonthKey(value: unknown): string | null {
  if (!value) return null;
  const time = new Date(String(value)).getTime();
  return Number.isFinite(time) ? new Date(time + 9 * 3_600_000).toISOString().slice(0, 7) : null;
}
function withVat(amount: number | undefined, vat: 'included' | 'excluded' | undefined): number {
  if (!amount) return 0;
  return Math.round(vat === 'excluded' ? amount * 1.1 : amount);
}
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
    source TEXT NOT NULL, occupation_hint TEXT, disease_hint TEXT, status TEXT NOT NULL, next_contact_at TEXT, received_at TEXT,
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
    status TEXT NOT NULL, created_at TEXT NOT NULL, cancelled_at TEXT, repeat_json TEXT, repeat_skip_json TEXT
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
  CREATE TABLE IF NOT EXISTS limit_advice(
    advice_id TEXT PRIMARY KEY, created_at TEXT NOT NULL, field TEXT NOT NULL,
    current_value TEXT NOT NULL, suggested_value TEXT NOT NULL,
    evidence TEXT NOT NULL, calculation TEXT NOT NULL, confidence TEXT NOT NULL,
    counter TEXT NOT NULL, revisit TEXT NOT NULL, sample_size INTEGER NOT NULL,
    decision TEXT NOT NULL DEFAULT 'pending', decided_at TEXT, decided_reason TEXT
  );
  CREATE INDEX IF NOT EXISTS limit_advice_idx ON limit_advice(decision, created_at DESC);
  CREATE TABLE IF NOT EXISTS marketing_limit_log(
    log_id TEXT PRIMARY KEY, changed_at TEXT NOT NULL, actor TEXT NOT NULL,
    field TEXT NOT NULL, before_value TEXT, after_value TEXT NOT NULL, reason TEXT
  );
  CREATE INDEX IF NOT EXISTS marketing_limit_log_idx ON marketing_limit_log(changed_at DESC);
  CREATE TABLE IF NOT EXISTS payment(
    payment_id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES case_record(case_id), direction TEXT NOT NULL, kind TEXT NOT NULL,
    amount INTEGER NOT NULL, paid_at TEXT NOT NULL, memo_enc TEXT, created_at TEXT NOT NULL, deleted_at TEXT, delete_reason TEXT
  );
  CREATE INDEX IF NOT EXISTS payment_case_idx ON payment(case_id, paid_at);
  CREATE TABLE IF NOT EXISTS channel_cost(
    month TEXT NOT NULL, source TEXT NOT NULL, amount INTEGER NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(month, source)
  );
  -- 스마트플레이스는 공개 통계 API 가 없다(2026-09-13 조사). 사무소가 주 단위로 옮겨 적는다.
  CREATE TABLE IF NOT EXISTS place_weekly(
    week_start TEXT PRIMARY KEY, views INTEGER NOT NULL DEFAULT 0, saves INTEGER NOT NULL DEFAULT 0,
    directions INTEGER NOT NULL DEFAULT 0, calls INTEGER NOT NULL DEFAULT 0, new_reviews INTEGER NOT NULL DEFAULT 0,
    photo_reviews INTEGER NOT NULL DEFAULT 0, posts INTEGER NOT NULL DEFAULT 0,
    top_keywords TEXT, note TEXT, updated_at TEXT NOT NULL
  );
  -- 당근·밴드도 광고 API 가 없다. 집행 결과를 기간 단위로 받아 CPL·CTR 을 낸다.
  CREATE TABLE IF NOT EXISTS channel_results(
    id TEXT PRIMARY KEY, channel TEXT NOT NULL, period_start TEXT NOT NULL, period_end TEXT NOT NULL,
    spend INTEGER NOT NULL DEFAULT 0, impressions INTEGER NOT NULL DEFAULT 0, clicks INTEGER NOT NULL DEFAULT 0,
    leads INTEGER NOT NULL DEFAULT 0, note TEXT, updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS channel_results_idx ON channel_results(channel, period_start DESC);
  -- GA4 응답 보관. 같은 자료를 한 시간 안에 다시 부르지 않는다(구글 호출 한도와 대기 시간).
  CREATE TABLE IF NOT EXISTS ga4_cache(
    days INTEGER PRIMARY KEY, fetched_at TEXT NOT NULL, payload TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS audit_log(
    audit_id TEXT PRIMARY KEY, action TEXT NOT NULL, object_type TEXT NOT NULL, object_id TEXT NOT NULL,
    reason TEXT, at TEXT NOT NULL, previous_hash TEXT, entry_hash TEXT NOT NULL
  );
  -- 이 프로그램을 쓰는 사람. 운영자는 사무소 대표 한 사람이고, 나머지는 운영자가 등록한다.
  CREATE TABLE IF NOT EXISTS app_user(
    user_id TEXT PRIMARY KEY, display_name TEXT NOT NULL, role TEXT NOT NULL,
    memo TEXT, status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_seen_at TEXT
  );
  -- 이 프로그램이 설치된 컴퓨터. 사무소 밖에서 붙는 것을 운영자가 허용·차단한다.
  CREATE TABLE IF NOT EXISTS app_device(
    device_id TEXT PRIMARY KEY, device_name TEXT NOT NULL, user_id TEXT REFERENCES app_user(user_id),
    status TEXT NOT NULL, network_zone TEXT NOT NULL, app_version TEXT,
    first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, decided_at TEXT, decided_reason TEXT
  );
  CREATE INDEX IF NOT EXISTS app_device_status_idx ON app_device(status, last_seen_at DESC);
  -- 사건 양식에서 사무소가 바꾼 부분만 담는다. 기본 양식은 코드가 정본이라
  -- 프로그램을 새로 받아도 개선분이 그대로 오고, 사무소가 고친 것은 그 위에 남는다.
  CREATE TABLE IF NOT EXISTS form_override(
    disease_id TEXT PRIMARY KEY, definition_json TEXT NOT NULL, updated_at TEXT NOT NULL
  );
`;

function nowIso(): string { return new Date().toISOString(); }
function requiredString(value: unknown, field: string, max = 500): string {
  const text = String(value ?? '').trim();
  if (!text) throw new LocalVaultError('VALIDATION_FAILED', `${field}을(를) 입력해 주세요.`);
  if (text.length > max) throw new LocalVaultError('VALIDATION_FAILED', `${field}이(가) 너무 깁니다.`);
  return text;
}
function optionalMoney(value: unknown, field: string): number | undefined {
  if (value === undefined || value === null || String(value).trim() === '') return undefined;
  const amount = Number(String(value).replace(/[,\s]/g, ''));
  if (!Number.isFinite(amount) || amount < 0) throw new LocalVaultError('VALIDATION_FAILED', `${field}은(는) 0 이상의 숫자로 넣어 주세요.`);
  if (amount > 1_000_000_000_000) throw new LocalVaultError('VALIDATION_FAILED', `${field}이(가) 너무 큽니다.`);
  return Math.round(amount);
}
function optionalVat(value: unknown): 'included' | 'excluded' | undefined {
  const text = String(value ?? '').trim();
  return text === 'included' || text === 'excluded' ? text : undefined;
}
function readCaseFee(value: unknown): CaseFee | undefined {
  if (value === undefined || value === null) return undefined;
  const body = objectValue(value);
  const fee: CaseFee = {
    ...(optionalMoney(body.retainer, '착수금') !== undefined ? { retainer: optionalMoney(body.retainer, '착수금')! } : {}),
    ...(optionalVat(body.vatOnRetainer) ? { vatOnRetainer: optionalVat(body.vatOnRetainer)! } : {}),
    ...(optionalMoney(body.contingency, '성공보수') !== undefined ? { contingency: optionalMoney(body.contingency, '성공보수')! } : {}),
    ...(optionalVat(body.vatOnContingency) ? { vatOnContingency: optionalVat(body.vatOnContingency)! } : {}),
    ...(optionalString(body.note, 1000) ? { note: optionalString(body.note, 1000)! } : {})
  };
  return Object.keys(fee).length ? fee : undefined;
}

function optionalString(value: unknown, max = 4000): string | undefined {
  const text = String(value ?? '').trim();
  return text ? text.slice(0, max) : undefined;
}
// 같은 매체를 두 표가 다른 이름으로 적는다: 집행 결과 표는 「플레이스광고」, 비용 표·배분은 「플레이스」다.
// 반응 모델은 한 매체를 한 줄로 봐야 하므로 **읽을 때만** 한 이름으로 모은다(표의 값은 그대로 둔다).
const CHANNEL_RESULT_TO_MODEL: Record<string, string> = { 플레이스광고: '플레이스' };
// 랜딩 URL 과 UTM(계약 §14.2). 네이버 유입은 utm 이 없으면 GA4 에서 (direct) 로 섞인다.
type MarketingTracking = { landingUrl: string; source: string; medium: string; campaign: string; termFromKeyword: boolean; content: string };
const defaultTracking: MarketingTracking = { landingUrl: '', source: 'naver', medium: 'cpc', campaign: 'powerlink', termFromKeyword: true, content: '' };
/** 미리보기에 쓰는 보기 검색어. 한글이 어떻게 인코딩되는지 화면에서 바로 보이게 한다. */
const TRACKING_SAMPLE_KEYWORD = '회전근개파열 산재';

/**
 * 검색어 하나의 최종 URL. 순수 함수라 화면·엔진 중계·시험이 같은 문자열을 본다.
 *
 * 🔴 이미 쿼리가 있으면 `&` 로 잇는다. 값은 전부 encodeURIComponent — 한글 검색어가 그대로 들어가면
 *    네이버가 링크를 잘라 버린다.
 * 🔴 조각(#)이 있으면 그 **앞**에 붙인다. 뒤에 붙이면 브라우저가 쿼리로 읽지 않아 utm 이 조용히 사라진다.
 * 🔴 랜딩 URL 이 없으면 null 이다. 빈 문자열을 돌려주면 화면이 「붙였다」고 착각한다.
 */
export function buildTrackedUrl(landingUrl: string, keyword: string, tracking: Omit<MarketingTracking, 'landingUrl'> = defaultTracking): string | null {
  const base = String(landingUrl ?? '').trim();
  if (!base) return null;
  const term = String(keyword ?? '').trim();
  const parameters: Array<[string, string]> = [];
  if (tracking.source) parameters.push(['utm_source', tracking.source]);
  if (tracking.medium) parameters.push(['utm_medium', tracking.medium]);
  if (tracking.campaign) parameters.push(['utm_campaign', tracking.campaign]);
  if (tracking.termFromKeyword && term) parameters.push(['utm_term', term]);
  if (tracking.content) parameters.push(['utm_content', tracking.content]);
  if (!parameters.length) return base;
  const hash = base.indexOf('#');
  const head = hash >= 0 ? base.slice(0, hash) : base;
  const tail = hash >= 0 ? base.slice(hash) : '';
  const query = parameters.map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join('&');
  const joiner = head.includes('?') ? (/[?&]$/.test(head) ? '' : '&') : '?';
  return `${head}${joiner}${query}${tail}`;
}

/** KST 달력의 이번 달(YYYY-MM). 저장값이 UTC 라 9시간을 더해 자른다(kstMonthKey 와 같은 기준). */
function kstMonthNow(): string {
  return new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 7);
}

/** 「YYYY-MM」에서 몇 달 앞으로. 30일 빼기로 구하면 달 경계에서 틀린다. */
function monthShift(month: string, back: number): string {
  const year = Number(month.slice(0, 4));
  const index = Number(month.slice(5, 7)) - 1 - Math.round(back);
  return new Date(Date.UTC(year, index, 1)).toISOString().slice(0, 7);
}

/** 범위 안의 비율·배수. 기준값 저장·배분 실험·배분 시뮬레이터가 같은 문장으로 거절해야 한다. */
function rangeValue(value: unknown, field: string, low: number, high: number): number {
  const number = Number(value);
  if (!Number.isFinite(number) || number < low || number > high) throw new LocalVaultError('VALIDATION_FAILED', `${field}는 ${low}~${high} 사이로 적어 주세요.`);
  return number;
}

/** 범위 안의 금액. 위와 같은 이유로 한 곳에 둔다. */
function moneyInRange(value: unknown, field: string, max: number): number {
  const number = optionalMoney(value, field) ?? 0;
  if (number < 0 || number > max) throw new LocalVaultError('VALIDATION_FAILED', `${field}는 0~${max.toLocaleString('ko-KR')}원 사이로 적어 주세요.`);
  return number;
}

/**
 * 접수 날짜. 화면은 「2026-09-08」처럼 날짜만 준다. 날짜만 오면 그 날 0시로 읽는다.
 * 어제 받은 문의를 오늘 입력하는 일이 있어 손으로 고칠 수 있어야 한다.
 */
/**
 * 반복 일정 규칙. 사무소가 말한 네 가지만 받는다 — 매주 무슨 요일, 매월 며칠,
 * 매월 몇째 무슨 요일, 매년 몇월 며칠. 끝나는 날(until)은 반드시 받는다.
 * 끝을 정하지 않으면 잘못 만든 반복이 달력에 영원히 남는다.
 */
type CalendarRepeat =
  | { freq: 'weekly'; weekdays: number[]; until: string }
  | { freq: 'monthlyDay'; monthDay: number; until: string }
  | { freq: 'monthlyWeekday'; weekdays: number[]; week: number; until: string }
  | { freq: 'yearly'; month: number; monthDay: number; until: string };

/** 그 컴퓨터가 보는 날짜(YYYY-MM-DD). 달력은 사용자가 사는 시간대로 읽는다. */
function localDayKeyOf(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function wholeNumber(value: unknown, field: string, min: number, max: number): number {
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) throw new LocalVaultError('VALIDATION_FAILED', `${field} 값을 확인해 주세요.`);
  return number;
}

/**
 * 반복 요일. 매주 월·수·금처럼 여러 요일을 고를 수 있다(2026-09-08 요청).
 * 예전 자료는 요일 하나(weekday)만 담고 있어 그것도 그대로 읽는다.
 */
function parseWeekdays(rule: Record<string, unknown>): number[] {
  const source = Array.isArray(rule.weekdays) ? rule.weekdays : rule.weekday === undefined ? [] : [rule.weekday];
  const days = [...new Set(source.map((item) => wholeNumber(item, '반복 요일', 0, 6)))].sort((a, b) => a - b);
  if (!days.length) throw new LocalVaultError('VALIDATION_FAILED', '반복할 요일을 하나 이상 고르세요.');
  return days;
}

function parseRepeat(value: unknown): CalendarRepeat | null {
  if (value === null || value === undefined || value === '') return null;
  const rule = objectValue(value);
  const untilText = requiredString(rule.until, '반복 종료일', 40);
  const until = /^\d{4}-\d{2}-\d{2}$/.test(untilText) ? untilText : localDayKeyOf(new Date(untilText));
  if (Number.isNaN(new Date(`${until}T00:00:00`).valueOf())) throw new LocalVaultError('VALIDATION_FAILED', '반복 종료일을 확인해 주세요.');
  const freq = requiredString(rule.freq, '반복 방식', 40);
  if (freq === 'weekly') return { freq, weekdays: parseWeekdays(rule), until };
  if (freq === 'monthlyDay') return { freq, monthDay: wholeNumber(rule.monthDay, '반복 날짜', 1, 31), until };
  if (freq === 'monthlyWeekday') return { freq, weekdays: parseWeekdays(rule), week: wholeNumber(rule.week, '몇째 주', 1, 5), until };
  if (freq === 'yearly') return { freq, month: wholeNumber(rule.month, '반복 월', 1, 12), monthDay: wholeNumber(rule.monthDay, '반복 날짜', 1, 31), until };
  throw new LocalVaultError('VALIDATION_FAILED', '반복 방식을 확인해 주세요.');
}

/**
 * 금고에 적힌 반복 규칙을 읽는다. 저장된 값은 지어낸 모양이 아니라 parseRepeat 를 그대로 통과시킨다.
 * 2026-09-08 이전에 적힌 규칙은 요일이 하나(weekday)라 weekdays 가 없다 — 그대로 쓰면 달력 전체가 죽는다.
 * 읽지 못하는 규칙은 버리지 않고 사유를 돌려준다. 화면이 「이 일정의 반복을 읽지 못했다」고 말할 수 있어야 한다.
 */
function storedRepeat(value: unknown): { rule: CalendarRepeat | null; error: string | null } {
  const raw = parseJson<unknown>(value, null);
  if (raw === null || raw === undefined || raw === '') return { rule: null, error: null };
  try { return { rule: parseRepeat(raw), error: null }; }
  catch (error) { return { rule: null, error: error instanceof LocalVaultError ? error.message : '반복 규칙을 읽지 못했습니다.' }; }
}

/** 그 날이 규칙에 걸리는가. 달을 넘겨 버리는 날짜(2월 31일)는 걸리지 않는다. */
function repeatMatches(rule: CalendarRepeat, date: Date): boolean {
  if (rule.freq === 'weekly') return rule.weekdays.includes(date.getDay());
  if (rule.freq === 'monthlyDay') return date.getDate() === rule.monthDay;
  if (rule.freq === 'yearly') return date.getMonth() + 1 === rule.month && date.getDate() === rule.monthDay;
  if (!rule.weekdays.includes(date.getDay())) return false;
  const nth = Math.floor((date.getDate() - 1) / 7) + 1;
  if (rule.week < 5) return nth === rule.week;
  // 마지막 주는 「그 요일이 이 달에 다시 오지 않는 날」이다.
  const next = new Date(date); next.setDate(next.getDate() + 7);
  return next.getMonth() !== date.getMonth();
}

function parseReceivedAt(value: unknown): string | null {
  const text = optionalString(value, 40);
  if (!text) return null;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(text) ? new Date(`${text}T00:00:00`) : new Date(text);
  if (Number.isNaN(date.valueOf())) throw new LocalVaultError('VALIDATION_FAILED', '접수 날짜 형식을 확인해 주세요.');
  return date.toISOString();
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

// 재해마다 채워야 하는 칸이 다르다. 난청은 청력검사 다섯 값과 특진 회차가, 근골격계는 부위·직력과
// 질병판정위원회 일정이 있어야 한다. 노무사님 로우데이터가 재해별로 시트를 나눠 둔 것과 같은 구조다.
// 사무소가 이미 쓰는 여섯 양식을 그대로 쓰고, 해당 재해가 없으면 공통 양식으로 물러선다.
// 한 번만 만들어 두 색인이 같은 객체를 가리키게 한다. 두 번 부르면 같은 양식의 사본이
// 둘 생겨, 한쪽으로 고친 값이 다른 쪽에 안 보인다(2026-09-04 독립 검수에서 지적).
const defaultForms = buildDefaultForms();
const diseaseFormsBySchema = new Map(defaultForms.map((form) => [form.schemaId, form]));
const diseaseFormByDisease = new Map(defaultForms.map((form) => [form.diseaseId, form]));
const otherDiseaseForm = diseaseFormByDisease.get('acc');
if (otherDiseaseForm) diseaseFormByDisease.set('etc', otherDiseaseForm);

// 사무소가 고친 부분(이름·폭·순서·숨김·추가 칸)을 기본 양식 위에 얹는다.
// 화면은 완성된 양식만 받는다 — 겹치는 규칙이 화면에도 있으면 두 곳이 어긋난다.
type CaseFormOverride = {
  fields?: Record<string, { label?: string; width?: number; rows?: number; hidden?: boolean; order?: number; placeholder?: string }>;
  added?: Array<Record<string, unknown>>;
};

function applyFormOverride(fields: Array<Record<string, unknown>>, override: CaseFormOverride) {
  const patches = override.fields ?? {};
  const merged: Array<Record<string, unknown>> = fields.map((field, index) => {
    const patch = patches[String(field.fieldKey)] ?? {};
    return {
      ...field,
      ...(patch.label ? { label: patch.label } : {}),
      ...(patch.placeholder !== undefined ? { placeholder: patch.placeholder } : {}),
      // 여러 줄 칸은 따로 정하지 않았으면 한 줄 전체다. 사건 화면이 늘 그렇게 그려 왔다
      width: Math.min(4, Math.max(1, Number(patch.width ?? field.width ?? (field.type === 'long_text' ? 4 : 1)))),
      ...(patch.rows ? { rows: Math.min(12, Math.max(1, Number(patch.rows))) } : {}),
      hidden: patch.hidden === true,
      order: Number.isFinite(Number(patch.order)) ? Number(patch.order) : index
    };
  });
  // 사무소가 새로 만든 칸. 보호 등급은 주지 않는다 — 봉투가 필요한 정보는 기본 양식에만 둔다.
  for (const [index, extra] of (override.added ?? []).entries()) {
    const key = String(extra.fieldKey ?? '');
    if (!key || merged.some((field) => field.fieldKey === key)) continue;
    merged.push({
      fieldKey: key, label: String(extra.label ?? key), type: String(extra.type ?? 'short_text'),
      group: String(extra.group ?? '사무소 추가'), requiredAt: 'never', sensitivityTier: 'A',
      llmAllowed: false, retentionPolicy: 'case_plus_3y', analysisAllowed: false, legalTags: [],
      ...(extra.placeholder ? { placeholder: String(extra.placeholder) } : {}),
      ...(Array.isArray(extra.options) && extra.options.length ? { options: extra.options.map(String) } : {}),
      width: Math.min(4, Math.max(1, Number(extra.width ?? (extra.type === 'long_text' ? 4 : 1)))), hidden: false,
      ...(extra.rows ? { rows: Math.min(12, Math.max(1, Number(extra.rows))) } : {}),
      order: Number.isFinite(Number(extra.order)) ? Number(extra.order) : fields.length + index,
      addedByOffice: true
    });
  }
  return merged
    .filter((field) => !field.hidden)
    .sort((a, b) => Number(a.order) - Number(b.order));
}

function caseFormFor(diseaseId?: string | null, override?: CaseFormOverride) {
  const matched = diseaseFormByDisease.get(String(diseaseId ?? ''));
  if (!matched) return defaultForm;
  const fields = override
    ? applyFormOverride(matched.fields as Array<Record<string, unknown>>, override)
    : matched.fields;
  return {
    schema_id: matched.schemaId,
    version: matched.version,
    title: matched.title,
    status: matched.status,
    customized: Boolean(override),
    definition: { sourceSheet: matched.sourceSheet, fields }
  };
}

class SqliteLocalVault implements LocalVault {
  private readonly db: DatabaseSync;
  private readonly publicDb: DatabaseSync;
  private publicCapabilities: ArchiveCapabilities = { hasFacetTable: false, hasTenureIndex: false, hasSummaryFlags: false, hasReasonIndex: false, hasClaimantType: false };
  private lastBackupAt: string | null;
  private closed = false;

  constructor(private readonly paths: LocalVaultPaths, private readonly key: Buffer, private readonly ga4Store: ga4.Ga4Store | null = null) {
    this.db = new DatabaseSync(paths.database);
    this.db.exec(schema);
    // Additive migration: the standalone data format remains readable.
    const auditColumns = this.db.prepare('PRAGMA table_info(audit_log)').all() as { name: string }[];
    for (const column of ['actor_id', 'device_id']) {
      if (!auditColumns.some(item => item.name === column)) this.db.exec(`ALTER TABLE audit_log ADD COLUMN ${column} TEXT`);
    }
    this.db.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;');
    this.db.prepare("INSERT OR IGNORE INTO local_meta(key,value) VALUES('schema_version','1')").run();
    this.migrateLocalSchema();
    if (process.env.CHIIYU_OFFICE_SERVER !== '1') this.registerThisComputer();
    this.publicDb = new DatabaseSync(paths.publicArchive, { readOnly: true });
    const publicProbe = this.publicDb.prepare("SELECT count(*) AS tables FROM sqlite_master WHERE type='table' AND name='archive_item'").get() as Record<string, unknown>;
    if (Number(publicProbe.tables ?? 0) !== 1) throw new LocalVaultError('PUBLIC_ARCHIVE_INVALID', '설치된 공공 아카이브 파일을 열지 못했습니다. 프로그램을 다시 설치해 주세요.');
    const publicRows = this.publicDb.prepare('SELECT count(*) AS count FROM archive_item').get() as Record<string, unknown>;
    this.publicCapabilities = detectArchiveCapabilities(this.publicDb);
    if (Number(publicRows.count ?? 0) < 1) throw new LocalVaultError('PUBLIC_ARCHIVE_INVALID', '설치된 공공 아카이브에 자료가 없습니다. 프로그램을 다시 설치해 주세요.');
    this.lastBackupAt = (this.db.prepare("SELECT value FROM local_meta WHERE key='last_backup_at'").get() as Record<string, unknown> | undefined)?.value as string ?? null;
  }

  private migrateLocalSchema(): void {
    const version = Number((this.db.prepare("SELECT value FROM local_meta WHERE key='schema_version'").get() as Record<string, unknown> | undefined)?.value ?? 1);
    if (version < 2) this.transaction(() => {
      const rows = this.db.prepare("SELECT archive_id,tenure_text,work_profile_json FROM office_archive WHERE tenure_text IS NOT NULL AND tenure_text<>'' AND (tenure_months IS NULL OR tenure_month_values_json='[]')").all() as Record<string, unknown>[];
      const update = this.db.prepare('UPDATE office_archive SET tenure_text=?,tenure_band=?,tenure_months=?,tenure_month_values_json=?,work_profile_json=?,updated_at=? WHERE archive_id=?');
      for (const row of rows) {
        const tenure = parseLocalTenureValue(row.tenure_text); if (!tenure) continue;
        const currentProfile = parseJson<Record<string, unknown>>(row.work_profile_json, {});
        update.run(tenure.text, tenure.band, tenure.months, JSON.stringify(tenure.monthValues), JSON.stringify({ ...currentProfile, ...localTenureWorkProfile(tenure) }), nowIso(), row.archive_id as string);
      }
      this.db.prepare("UPDATE local_meta SET value='2' WHERE key='schema_version'").run();
    });
    // 「상담 예정」 상태를 없앴다(2026-09-08 사무소 요청). 이미 그 상태인 문의는 아직 상담 전이므로
    // 「새 문의」로 되돌린다. 예약 자체는 일정에 남아 있어 잃는 것이 없다.
    if (version < 3) this.transaction(() => {
      this.db.prepare("UPDATE inquiry SET status='new',updated_at=? WHERE status='scheduled'").run(nowIso());
      this.db.prepare("UPDATE local_meta SET value='3' WHERE key='schema_version'").run();
    });
    // 유입 경로를 사무소가 부르는 이름으로 맞춘다(2026-09-08). 옛 이름이 담고 있던 정보는
    // 세부 칸으로 옮겨 잃지 않는다 — 「네이버 검색」이었다는 사실이 「온라인」에 묻히면 안 된다.
    // 접수 날짜 칸도 이때 만든다. 옛 문의는 만든 시각을 접수 날짜로 삼는다.
    if (version < 4) this.transaction(() => {
      const columns = this.db.prepare('PRAGMA table_info(inquiry)').all() as Record<string, unknown>[];
      if (!columns.some((column) => String(column.name) === 'received_at')) this.db.exec('ALTER TABLE inquiry ADD COLUMN received_at TEXT');
      this.db.prepare('UPDATE inquiry SET received_at=created_at WHERE received_at IS NULL').run();
      const sourceMoves: Record<string, { source: string; detail?: string }> = {
        '소개': { source: '지인소개' },
        '네이버 검색': { source: '온라인', detail: '네이버 검색' },
        '광고': { source: '홍보', detail: '광고' },
        '현수막': { source: '홍보', detail: '현수막' }
      };
      const rows = this.db.prepare('SELECT inquiry_id,source,private_enc FROM inquiry').all() as Record<string, unknown>[];
      const update = this.db.prepare('UPDATE inquiry SET source=?,private_enc=? WHERE inquiry_id=?');
      for (const row of rows) {
        const id = String(row.inquiry_id);
        const move = sourceMoves[String(row.source)];
        const value = this.decrypt<PrivateInquiry>(row.private_enc, `inquiry|${id}|private`);
        const detail = value.sourceDetail ?? move?.detail ?? value.referrerName;
        if (!move && detail === value.sourceDetail) continue;
        update.run(move?.source ?? String(row.source), this.encrypt({ ...value, sourceDetail: detail }, `inquiry|${id}|private`), id);
      }
      this.db.prepare("UPDATE local_meta SET value='4' WHERE key='schema_version'").run();
    });
    // 반복 일정 규칙과 건너뛴 회차를 담을 칸을 만든다(2026-09-08).
    if (version < 5) this.transaction(() => {
      const columns = this.db.prepare('PRAGMA table_info(calendar_event)').all() as Record<string, unknown>[];
      const names = new Set(columns.map((column) => String(column.name)));
      if (!names.has('repeat_json')) this.db.exec('ALTER TABLE calendar_event ADD COLUMN repeat_json TEXT');
      if (!names.has('repeat_skip_json')) this.db.exec('ALTER TABLE calendar_event ADD COLUMN repeat_skip_json TEXT');
      this.db.prepare("UPDATE local_meta SET value='5' WHERE key='schema_version'").run();
    });
    // 영업 분석 칸(2026-09-12). 되돌린 새 화면판이 금고를 판 6으로 올리며 search_keyword 등을 먼저
    // 만들었을 수 있다 — 판 6이라 적으면 그 금고에서 이관이 건너뛰어진다. 판 7로 두고 없는 칸만 만든다.
    if (version < 7) this.transaction(() => {
      const names = new Set((this.db.prepare('PRAGMA table_info(inquiry)').all() as Record<string, unknown>[]).map((column) => String(column.name)));
      for (const name of ['search_keyword', 'campaign_code', 'lost_reason', 'first_response_at']) {
        if (!names.has(name)) this.db.exec(`ALTER TABLE inquiry ADD COLUMN ${name} TEXT`);
      }
      this.db.prepare("UPDATE local_meta SET value='7' WHERE key='schema_version'").run();
    });
    // 반복 요일을 하나만 적던 때(2026-09-08 이전) 자료를 지금 모양으로 옮긴다. 읽는 쪽만 고치면
    // 자료는 옛 모양으로 남아 다음 사람이 같은 곳에서 또 넘어진다.
    if (version < 8) this.transaction(() => {
      const rows = this.db.prepare("SELECT event_id, repeat_json FROM calendar_event WHERE repeat_json IS NOT NULL").all() as Record<string, unknown>[];
      for (const row of rows) {
        const { rule } = storedRepeat(row.repeat_json);
        if (!rule) continue;
        const next = JSON.stringify(rule);
        if (next !== String(row.repeat_json)) this.db.prepare('UPDATE calendar_event SET repeat_json=? WHERE event_id=?').run(next, String(row.event_id));
      }
      this.db.prepare("UPDATE local_meta SET value='8' WHERE key='schema_version'").run();
    });
    // 마케팅 기준값 이력(2026-09-12). 값은 local_meta 에 두고, 바뀐 자취만 따로 쌓는다.
    if (version < 9) this.transaction(() => {
      this.db.exec(`CREATE TABLE IF NOT EXISTS marketing_limit_log(
        log_id TEXT PRIMARY KEY, changed_at TEXT NOT NULL, actor TEXT NOT NULL,
        field TEXT NOT NULL, before_value TEXT, after_value TEXT NOT NULL, reason TEXT
      ); CREATE INDEX IF NOT EXISTS marketing_limit_log_idx ON marketing_limit_log(changed_at DESC);`);
      this.db.prepare("UPDATE local_meta SET value='9' WHERE key='schema_version'").run();
    });
    // 근거 산출 모델(2026-09-12). 권고 한 건과 그 결말을 남긴다. 기각 사유가 남아야
    // 다음 권고 때 같은 말을 되풀이하지 않는다.
    if (version < 10) this.transaction(() => {
      this.db.exec(`CREATE TABLE IF NOT EXISTS limit_advice(
        advice_id TEXT PRIMARY KEY, created_at TEXT NOT NULL, field TEXT NOT NULL,
        current_value TEXT NOT NULL, suggested_value TEXT NOT NULL,
        evidence TEXT NOT NULL, calculation TEXT NOT NULL, confidence TEXT NOT NULL,
        counter TEXT NOT NULL, revisit TEXT NOT NULL, sample_size INTEGER NOT NULL,
        decision TEXT NOT NULL DEFAULT 'pending', decided_at TEXT, decided_reason TEXT
      ); CREATE INDEX IF NOT EXISTS limit_advice_idx ON limit_advice(decision, created_at DESC);`);
      this.db.prepare("UPDATE local_meta SET value='10' WHERE key='schema_version'").run();
    });
    // 매체 원장(2026-09-13 계약 §2). 플레이스·당근·밴드는 공개 통계 API 가 없어 사무소가
    // 손으로 옮겨 적는다. GA4 는 응답을 보관해 같은 자료를 되묻지 않는다.
    if (version < 11) this.transaction(() => {
      this.db.exec(`CREATE TABLE IF NOT EXISTS place_weekly(
        week_start TEXT PRIMARY KEY, views INTEGER NOT NULL DEFAULT 0, saves INTEGER NOT NULL DEFAULT 0,
        directions INTEGER NOT NULL DEFAULT 0, calls INTEGER NOT NULL DEFAULT 0, new_reviews INTEGER NOT NULL DEFAULT 0,
        photo_reviews INTEGER NOT NULL DEFAULT 0, posts INTEGER NOT NULL DEFAULT 0,
        top_keywords TEXT, note TEXT, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS channel_results(
        id TEXT PRIMARY KEY, channel TEXT NOT NULL, period_start TEXT NOT NULL, period_end TEXT NOT NULL,
        spend INTEGER NOT NULL DEFAULT 0, impressions INTEGER NOT NULL DEFAULT 0, clicks INTEGER NOT NULL DEFAULT 0,
        leads INTEGER NOT NULL DEFAULT 0, note TEXT, updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS channel_results_idx ON channel_results(channel, period_start DESC);
      CREATE TABLE IF NOT EXISTS ga4_cache(
        days INTEGER PRIMARY KEY, fetched_at TEXT NOT NULL, payload TEXT NOT NULL
      );`);
      this.db.prepare("UPDATE local_meta SET value='11' WHERE key='schema_version'").run();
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
    const previous = this.db.prepare('SELECT entry_hash FROM audit_log ORDER BY rowid DESC LIMIT 1').get() as Record<string, unknown> | undefined;
    const at = nowIso(); const previousHash = String(previous?.entry_hash ?? '');
    const identity = officeRequestIdentity.getStore();
    const parts = [previousHash, at, action, objectType, objectId, reason ?? ''];
    if (identity) parts.push(identity.actorId, identity.deviceId);
    const entryHash = createHash('sha256').update(parts.join('|')).digest('hex');
    this.db.prepare('INSERT INTO audit_log(audit_id,action,object_type,object_id,reason,at,previous_hash,entry_hash,actor_id,device_id) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(randomUUID(), action, objectType, objectId, reason ?? null, at, previousHash || null, entryHash, identity?.actorId ?? null, identity?.deviceId ?? null);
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
    return { ...row, private_enc: undefined, display_name: value.displayName, phone_display: value.phone, consultation_note: value.consultationNote,
      // 옛 자료는 소개자 이름만 있고 경로 세부가 없다. 그 값을 그대로 세부로 읽는다.
      source_detail: value.sourceDetail ?? value.referrerName, referrer_name: value.referrerName, disease_detail: value.diseaseDetail, consulted_at: value.consultedAt,
      received_at: row.received_at ?? row.created_at, pii_masked: false };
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
      workplace: customer.workplace, facts: caseValue.facts, fee: caseValue.fee
    };
  }

  private activeCases(): Record<string, unknown>[] {
    return (this.db.prepare(`SELECT c.*,c.private_enc AS case_private_enc,u.private_enc AS customer_private_enc,u.phone_last4
      FROM case_record c JOIN customer u ON u.customer_id=c.customer_id WHERE c.deleted_at IS NULL ORDER BY c.intake_at DESC`).all() as Record<string, unknown>[])
      .map((row) => this.presentCase(row));
  }

  private inquiries(): { items: Record<string, unknown>[] } {
    const rows = this.db.prepare('SELECT * FROM inquiry WHERE deleted_at IS NULL ORDER BY COALESCE(received_at,created_at) DESC').all() as Record<string, unknown>[];
    return { items: rows.map((row) => this.presentInquiry(row)) };
  }

  private createInquiry(payload: Record<string, unknown>): Record<string, unknown> {
    const body = objectValue(payload.body); const requestKey = optionalString(payload.idempotencyKey, 200);
    const replay = this.replay<Record<string, unknown>>('createInquiry', requestKey); if (replay) return replay;
    const displayName = requiredString(body.displayName, '문의자 이름', 120);
    const phone = requiredString(body.phone, '연락처', 30); const digits = phone.replace(/\D/g, '');
    if (digits.length < 10 || digits.length > 11) throw new LocalVaultError('VALIDATION_FAILED', '연락처 형식을 확인해 주세요.');
    const id = randomUUID(); const at = nowIso(); const status = 'new';
    // 접수 날짜는 손으로 고칠 수 있다. 어제 받은 문의를 오늘 입력하는 일이 있다.
    const receivedAt = parseReceivedAt(body.receivedAt) ?? at;
    const response = { inquiryId: id, status, createdAt: at, receivedAt };
    this.transaction(() => {
      this.db.prepare(`INSERT INTO inquiry(inquiry_id,display_alias,private_enc,phone_last4,source,occupation_hint,disease_hint,status,next_contact_at,received_at,owner,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, `문의-${id.slice(0, 6)}`, this.encrypt({ displayName, phone, consultationNote: optionalString(body.consultationNote, 8000), referrerName: optionalString(body.referrerName, 120), sourceDetail: optionalString(body.sourceDetail ?? body.referrerName, 200), diseaseDetail: optionalString(body.diseaseDetail, 200), consultedAt: optionalString(body.consultedAt, 40) }, `inquiry|${id}|private`), digits.slice(-4), requiredString(body.source, '유입 경로', 120), optionalString(body.occupationHint, 180) ?? null, optionalString(body.diseaseHint, 80) ?? null, status, null, receivedAt, ownerName, at, at);
      this.applyInquirySales(id, body);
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
      this.db.prepare(`UPDATE inquiry SET private_enc=?,phone_last4=?,source=?,occupation_hint=?,disease_hint=?,next_contact_at=?,received_at=?,updated_at=? WHERE inquiry_id=?`)
        .run(this.encrypt({ displayName: requiredString(body.displayName ?? current.displayName, '문의자 이름', 120), phone, consultationNote: optionalString(body.consultationNote ?? current.consultationNote, 8000), referrerName: optionalString(body.referrerName ?? current.referrerName, 120), sourceDetail: optionalString(body.sourceDetail ?? current.sourceDetail ?? current.referrerName, 200), diseaseDetail: optionalString(body.diseaseDetail ?? current.diseaseDetail, 200), consultedAt: optionalString(body.consultedAt ?? current.consultedAt, 40) }, `inquiry|${id}|private`), digits.slice(-4), requiredString(body.source ?? row.source, '유입 경로', 120), optionalString(body.occupationHint, 180) ?? null, optionalString(body.diseaseHint, 80) ?? null, nextContact, parseReceivedAt(body.receivedAt) ?? (row.received_at ? String(row.received_at) : String(row.created_at)), nowIso(), id);
      this.applyInquirySales(id, body);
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
    const at = nowIso();
    const result = this.db.prepare('UPDATE inquiry SET status=?,updated_at=? WHERE inquiry_id=? AND deleted_at IS NULL').run(status, at, id);
    // 첫 회신 시각 — 「새 문의」에서 처음 벗어난 때를 첫 응대로 본다. 손으로 적은 값이 있으면 덮지 않는다.
    if (result.changes && status !== 'new') this.db.prepare('UPDATE inquiry SET first_response_at=? WHERE inquiry_id=? AND first_response_at IS NULL').run(at, id);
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
    const engagementFee = readCaseFee(body.fee);
    const caseValue: PrivateCase = { title: requiredString(body.caseTitle, '사건 이름', 500), nextAction: '초기 자료 확인', facts: objectValue(body.caseFacts), ...(engagementFee ? { fee: engagementFee } : {}) };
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
    const customerCaseCount = Number((this.db.prepare('SELECT COUNT(*) AS count FROM case_record WHERE customer_id=? AND deleted_at IS NULL').get(String(row.customer_id)) as Record<string, unknown>).count);
    const facts = objectValue(presented.facts); const missing = !facts.bodyPart ? '불편·재해 부위를 확인해 주세요.' : !facts.workPeriod ? '해당 업무 기간을 확인해 주세요.' : !facts.incidentOutline ? '초기 사고·노출 개요를 확인해 주세요.' : null;
    return { ...presented, events, form: caseFormFor(presented.disease_id as string, this.formOverrideFor(String(presented.disease_id ?? ''))), formSubmission, nextQuestion: missing, customer_case_count: customerCaseCount };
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
    // 수정 폼은 자기가 아는 칸만 보낸다. 통째로 갈아끼우면 폼에 없는 사실이 저장 한 번에 사라진다.
    const caseValue: PrivateCase = { title: requiredString(body.title ?? currentCase.title, '사건 이름', 500), ...(nextAction ? { nextAction } : {}), facts: body.caseFacts ? { ...currentCase.facts, ...objectValue(body.caseFacts) } : currentCase.facts, ...((body.fee !== undefined ? readCaseFee(body.fee) : currentCase.fee) ? { fee: (body.fee !== undefined ? readCaseFee(body.fee) : currentCase.fee)! } : {}) };
    const at = nowIso();
    this.transaction(() => {
      this.db.prepare('UPDATE customer SET private_enc=?,phone_last4=?,updated_at=? WHERE customer_id=?').run(this.encrypt(customer, `customer|${row.customer_id}|private`), customer.phone.replace(/\D/g, '').slice(-4), at, String(row.customer_id));
      const dueAt = body.dueAt === null || body.dueAt === '' ? null : optionalString(body.dueAt, 40) ?? (row.due_at ? String(row.due_at) : null);
      this.db.prepare('UPDATE case_record SET private_enc=?,disease_id=?,stage=?,due_at=?,updated_at=? WHERE case_id=?').run(this.encrypt(caseValue, `case|${id}|private`), requiredString(body.diseaseId ?? row.disease_id, '재해 유형', 80), requiredString(body.stage ?? row.stage, '진행 단계', 120), dueAt, at, id);
      // 수정 폼은 단계를 매번 보내므로 「case.updated 에 stage 가 있다」는 바뀌었다는 뜻이 아니다.
      // 실제로 바뀐 때만 따로 남긴다 — 「이 단계에 며칠째」를 재려면 바뀐 시각이 있어야 한다.
      const stageNow = String((this.db.prepare('SELECT stage FROM case_record WHERE case_id=?').get(id) as Record<string, unknown> | undefined)?.stage ?? '');
      if (stageNow && stageNow !== String(row.stage)) this.db.prepare('INSERT INTO case_event(event_id,case_id,kind,details_enc,occurred_at) VALUES(?,?,?,?,?)').run(randomUUID(), id, 'case.stage_changed', this.encrypt({ from: row.stage, to: stageNow }, `case-event|${id}|case.stage_changed|${at}`), at);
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
    // 반복 일정은 행을 여러 개 만들지 않는다. 규칙 한 줄을 두고 조회 범위에서 회차를 펼친다.
    // 회차마다 행을 만들면 규칙을 고칠 때 이미 만든 행과 어긋난다.
    const manual: Record<string, unknown>[] = [];
    const warnings: string[] = [];
    const rows = this.db.prepare("SELECT * FROM calendar_event WHERE status='active' ORDER BY starts_at").all() as Record<string, unknown>[];
    for (const row of rows) {
      const value = this.decrypt<PrivateCalendar>(row.private_enc, `calendar|${row.event_id}|private`);
      const base = { case_id: row.case_id, title: value.title, memo: value.memo, location: value.location, address: value.address, all_day: Boolean(row.all_day), priority: row.priority, source_type: 'manual' };
      const stored = storedRepeat(row.repeat_json);
      const rule = stored.rule;
      if (stored.error) warnings.push(`「${value.title}」의 반복 규칙을 읽지 못해 첫 날 한 번만 보여 줍니다. ${stored.error}`);
      if (!rule) {
        if (String(row.starts_at) < to && String(row.ends_at ?? row.starts_at) >= from) {
          manual.push({ event_id: row.event_id, master_event_id: row.event_id, ...base, starts_at: row.starts_at, ends_at: row.ends_at, repeat: null });
        }
        continue;
      }
      const skips = new Set(parseJson<string[]>(row.repeat_skip_json, []));
      const start = new Date(String(row.starts_at));
      const span = row.ends_at ? new Date(String(row.ends_at)).getTime() - start.getTime() : 0;
      const untilEnd = new Date(`${rule.until}T23:59:59`).getTime();
      const limit = new Date(to).getTime();
      const day = new Date(Math.max(new Date(from).getTime(), start.getTime()));
      day.setHours(0, 0, 0, 0);
      for (; day.getTime() < limit && day.getTime() <= untilEnd; day.setDate(day.getDate() + 1)) {
        if (!repeatMatches(rule, day)) continue;
        const key = localDayKeyOf(day);
        if (skips.has(key)) continue;
        const occurrence = new Date(day);
        occurrence.setHours(start.getHours(), start.getMinutes(), start.getSeconds(), 0);
        if (occurrence.getTime() < start.getTime()) continue;
        manual.push({
          event_id: `${row.event_id}@${key}`, master_event_id: row.event_id, occurrence_date: key, ...base,
          starts_at: occurrence.toISOString(), ends_at: span ? new Date(occurrence.getTime() + span).toISOString() : null, repeat: rule
        });
      }
    }
    const cases = this.activeCases();
    const caseEvents = cases.filter((item) => item.due_at && String(item.due_at) >= from && String(item.due_at) < to).map((item) => ({ event_id: `case:${item.case_id}`, case_id: item.case_id, title: item.next_action || `${item.title} 기한`, starts_at: item.due_at, all_day: false, priority: 'high', source_type: 'case_deadline' }));
    const consultationEvents = this.inquiries().items.filter((item) => item.next_contact_at && String(item.next_contact_at) >= from && String(item.next_contact_at) < to && !['converted', 'closed', 'not_engaged'].includes(String(item.status))).map((item) => ({ event_id: `inquiry:${item.inquiry_id}`, title: `${item.display_name} 회신`, starts_at: item.next_contact_at, all_day: false, priority: 'normal', source_type: 'consultation' }));
    return { warnings, items: [...manual, ...caseEvents, ...consultationEvents].sort((a, b) => String(a.starts_at).localeCompare(String(b.starts_at))), cases: cases.map((item) => ({ case_id: item.case_id, title: item.title })) };
  }

  private createCalendarEvent(payload: Record<string, unknown>): Record<string, unknown> {
    const body = objectValue(payload.body); const requestKey = requiredString(payload.idempotencyKey, '중복 방지 키', 200); const replay = this.replay<Record<string, unknown>>('createCalendarEvent', requestKey); if (replay) return replay;
    const id = randomUUID(); const at = nowIso(); const startsAt = requiredString(body.startsAt, '일정 시각', 40);
    if (Number.isNaN(new Date(startsAt).getTime())) throw new LocalVaultError('VALIDATION_FAILED', '일정 날짜와 시간을 확인해 주세요.');
    const endsAt = optionalString(body.endsAt, 40) ?? null;
    if (endsAt !== null && Number.isNaN(new Date(endsAt).getTime())) throw new LocalVaultError('VALIDATION_FAILED', '일정 종료 날짜를 확인해 주세요.');
    if (endsAt !== null && new Date(endsAt).getTime() < new Date(startsAt).getTime()) throw new LocalVaultError('VALIDATION_FAILED', '일정이 끝나는 날이 시작하는 날보다 앞설 수 없습니다.');
    const repeat = parseRepeat(body.repeat);
    if (repeat && new Date(`${repeat.until}T23:59:59`).getTime() < new Date(startsAt).getTime()) throw new LocalVaultError('VALIDATION_FAILED', '반복 종료일이 첫 일정보다 앞설 수 없습니다.');
    const response = { eventId: id, createdAt: at };
    this.transaction(() => {
      this.db.prepare('INSERT INTO calendar_event(event_id,case_id,private_enc,starts_at,ends_at,all_day,priority,status,created_at,repeat_json) VALUES(?,?,?,?,?,?,?,?,?,?)')
        .run(id, optionalString(body.caseId, 120) ?? null, this.encrypt({ title: requiredString(body.title, '일정 이름', 300), memo: optionalString(body.memo, 2000), location: optionalString(body.location, 300), address: optionalString(body.address, 300) }, `calendar|${id}|private`), startsAt, endsAt, body.allDay === true ? 1 : 0, optionalString(body.priority, 40) ?? 'normal', 'active', at, repeat ? JSON.stringify(repeat) : null);
      this.audit('calendar.created', 'calendar_event', id); this.remember('createCalendarEvent', requestKey, response);
    }); return response;
  }

  private cancelCalendarEvent(payload: Record<string, unknown>): Record<string, unknown> {
    // 반복 일정은 「그 날 한 번만」 빼는 일이 잦다(공휴일·연기). 회차 날짜를 주면 그 날만 건너뛴다.
    const raw = requiredString(payload.id, '일정 ID');
    const [id, occurrenceFromId] = raw.split('@');
    const occurrence = optionalString(payload.occurrenceDate, 40) ?? occurrenceFromId;
    const at = nowIso();
    if (occurrence) {
      const row = this.db.prepare("SELECT repeat_skip_json FROM calendar_event WHERE event_id=? AND status='active'").get(id!) as Record<string, unknown> | undefined;
      if (!row) throw new LocalVaultError('NOT_FOUND', '취소할 일정을 찾지 못했습니다.');
      const skips = new Set(parseJson<string[]>(row.repeat_skip_json, []));
      skips.add(occurrence);
      this.db.prepare('UPDATE calendar_event SET repeat_skip_json=? WHERE event_id=?').run(JSON.stringify([...skips]), id!);
      this.audit('calendar.occurrence_cancelled', 'calendar_event', `${id}@${occurrence}`);
      return { eventId: id, occurrenceDate: occurrence, status: 'skipped' };
    }
    const result = this.db.prepare("UPDATE calendar_event SET status='cancelled',cancelled_at=? WHERE event_id=? AND status='active'").run(at, id!);
    if (!result.changes) throw new LocalVaultError('NOT_FOUND', '취소할 일정을 찾지 못했습니다.'); this.audit('calendar.cancelled', 'calendar_event', id!); return { eventId: id, status: 'cancelled' };
  }

  /** 일정 고치기. 반복 회차를 열어 고쳐도 규칙 한 줄(원본)을 고친다 — 회차만 따로 고치면 규칙과 어긋난다. */
  /**
   * 서류 서식 설정 — 사무소가 고친 문구·숨긴 칸과 새로 만든 서식.
   * 값이 아니라 「어떤 값을 넣을 자리인가」만 담으므로 개인정보가 아니다.
   * 표를 새로 만들지 않고 local_meta 한 줄에 둔다.
   */
  private documentSettings(): Record<string, unknown> {
    const row = this.db.prepare("SELECT value FROM local_meta WHERE key='document_settings'").get() as Record<string, unknown> | undefined;
    return { settings: parseJson<Record<string, unknown>>(row?.value, { overrides: {}, custom: [] }) };
  }

  private saveDocumentSettings(payload: Record<string, unknown>): Record<string, unknown> {
    const body = objectValue(payload.body);
    const overridesInput = objectValue(body.overrides);
    const overrides: Record<string, unknown> = {};
    for (const [id, value] of Object.entries(overridesInput)) {
      const patch = objectValue(value);
      const hidden = Array.isArray(patch.hiddenFields) ? patch.hiddenFields.map((item) => String(item).slice(0, 200)) : [];
      const labels: Record<string, string> = {};
      for (const [from, to] of Object.entries(objectValue(patch.labels))) labels[String(from).slice(0, 200)] = String(to).slice(0, 200);
      overrides[String(id).slice(0, 120)] = {
        title: optionalString(patch.title, 200), formNumber: optionalString(patch.formNumber, 200),
        submitTo: optionalString(patch.submitTo, 200), hiddenFields: hidden, labels
      };
    }
    const custom = (Array.isArray(body.custom) ? body.custom : []).map((entry) => {
      const item = objectValue(entry);
      const sections = (Array.isArray(item.sections) ? item.sections : []).map((sectionValue) => {
        const section = objectValue(sectionValue);
        const fields = (Array.isArray(section.fields) ? section.fields : []).map((fieldValue) => {
          const field = objectValue(fieldValue);
          return {
            label: requiredString(field.label, '칸 이름', 200),
            source: requiredString(field.source, '칸에 넣을 값', 40),
            text: optionalString(field.text, 500)
          };
        });
        if (!fields.length) throw new LocalVaultError('VALIDATION_FAILED', '서식의 절에는 칸이 하나 이상 있어야 합니다.');
        return { heading: requiredString(section.heading, '절 이름', 200), fields };
      });
      if (!sections.length) throw new LocalVaultError('VALIDATION_FAILED', '서식에는 절이 하나 이상 있어야 합니다.');
      return {
        id: requiredString(item.id, '서식 ID', 120), title: requiredString(item.title, '서식 이름', 200),
        formNumber: optionalString(item.formNumber, 200) ?? '', submitTo: optionalString(item.submitTo, 200) ?? '', sections
      };
    });
    const settings = { overrides, custom };
    this.transaction(() => {
      this.db.prepare("INSERT INTO local_meta(key,value) VALUES('document_settings',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(settings));
      this.audit('document_settings.saved', 'document_settings', 'office');
    });
    return { saved: true, settings };
  }

  private updateCalendarEvent(payload: Record<string, unknown>): Record<string, unknown> {
    const id = requiredString(payload.id, '일정 ID').split('@')[0]!;
    const body = objectValue(payload.body);
    const row = this.db.prepare("SELECT * FROM calendar_event WHERE event_id=? AND status='active'").get(id) as Record<string, unknown> | undefined;
    if (!row) throw new LocalVaultError('NOT_FOUND', '고칠 일정을 찾지 못했습니다.');
    const current = this.decrypt<PrivateCalendar>(row.private_enc, `calendar|${id}|private`);
    const startsAt = optionalString(body.startsAt, 40) ?? String(row.starts_at);
    if (Number.isNaN(new Date(startsAt).getTime())) throw new LocalVaultError('VALIDATION_FAILED', '일정 날짜와 시간을 확인해 주세요.');
    const endsAt = body.endsAt === null || body.endsAt === '' ? null : optionalString(body.endsAt, 40) ?? (row.ends_at ? String(row.ends_at) : null);
    if (endsAt !== null && Number.isNaN(new Date(endsAt).getTime())) throw new LocalVaultError('VALIDATION_FAILED', '일정 종료 날짜를 확인해 주세요.');
    if (endsAt !== null && new Date(endsAt).getTime() < new Date(startsAt).getTime()) throw new LocalVaultError('VALIDATION_FAILED', '일정이 끝나는 날이 시작하는 날보다 앞설 수 없습니다.');
    const repeat = body.repeat === undefined ? storedRepeat(row.repeat_json).rule : parseRepeat(body.repeat);
    if (repeat && new Date(`${repeat.until}T23:59:59`).getTime() < new Date(startsAt).getTime()) throw new LocalVaultError('VALIDATION_FAILED', '반복 종료일이 첫 일정보다 앞설 수 없습니다.');
    this.transaction(() => {
      this.db.prepare('UPDATE calendar_event SET case_id=?,private_enc=?,starts_at=?,ends_at=?,all_day=?,priority=?,repeat_json=? WHERE event_id=?')
        .run(optionalString(body.caseId, 120) ?? null,
          this.encrypt({
            title: requiredString(body.title ?? current.title, '일정 이름', 300),
            memo: optionalString(body.memo ?? current.memo, 2000),
            location: optionalString(body.location ?? current.location, 300),
            address: optionalString(body.address ?? current.address, 300)
          }, `calendar|${id}|private`),
          startsAt, endsAt, body.allDay === undefined ? Number(row.all_day) : (body.allDay === true ? 1 : 0),
          optionalString(body.priority, 40) ?? String(row.priority), repeat ? JSON.stringify(repeat) : null, id);
      this.audit('calendar.updated', 'calendar_event', id);
    });
    return { eventId: id, updated: true };
  }

  private deadlines(): { summary: { overdue: number; urgent: number; this_week: number }; cases: Array<Record<string, unknown> & { urgency: string }>; consultations: Record<string, unknown>[] } {
    const now = Date.now(); const week = now + 7 * 86_400_000;
    const cases = this.activeCases().filter((item) => item.due_at).map<Record<string, unknown> & { urgency: string }>((item) => {
      const time = new Date(String(item.due_at)).getTime(); const urgency = time < now ? 'overdue' : time <= now + 48 * 3_600_000 ? 'urgent' : 'planned'; return { ...item, urgency };
    }).sort((a, b) => new Date(String(a.due_at)).getTime() - new Date(String(b.due_at)).getTime());
    const consultations = this.inquiries().items.filter((item) => item.next_contact_at && !['converted', 'closed', 'not_engaged'].includes(String(item.status)));
    return { summary: { overdue: cases.filter((item) => item.urgency === 'overdue').length, urgent: cases.filter((item) => item.urgency === 'urgent').length, this_week: cases.filter((item) => { const time = new Date(String(item.due_at)).getTime(); return time >= now && time <= week; }).length }, cases, consultations };
  }

  // ── 마케팅 홈 집계 ────────────────────────────────────────────────
  //
  // 이 화면이 답하는 질문: 이번 달 문의가 어디서 얼마나 들어왔고, 그중 몇 건이
  // 착수까지 갔는가. 「광고가 효과 있었나」는 여기서 답하지 않는다 — 광고 클릭과
  // 문의를 잇는 수단이 아직 없기 때문이다(그 사실을 화면에 적는다).
  //
  // 시간대: 저장값은 전부 UTC ISO 다(nowIso). 그런데 손입력 접수일은
  // parseReceivedAt 이 KST 자정을 UTC 로 바꿔 넣는다 — 2026-09-01 이 2026-08-31T15:00Z 로
  // 들어간다. 그래서 substr(x,1,10) 으로 날짜를 자르면 손입력 문의가 전부 하루씩
  // 앞으로 밀린다. datetime(x,'+9 hours') 로 KST 벽시계로 바꾼 뒤에 자른다.
  // 바인딩 값도 같은 모양('YYYY-MM-DD HH:MM:SS')이어야 한다 — ISO 의 'T' 는
  // 공백보다 커서 문자열 비교가 조용히 전부 거짓이 된다.
  private static kstWindow(date: Date, days: number): { from: string; to: string } {
    const at = new Date(date.getTime() + 9 * 3_600_000);
    const to = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() + 1));
    const from = new Date(to.getTime() - days * 86_400_000);
    const stamp = (value: Date) => value.toISOString().slice(0, 19).replace('T', ' ');
    return { from: stamp(from), to: stamp(to) };
  }

  private static kstMonth(date: Date, monthsAgo: number, dayLimit: number): { from: string; to: string } {
    const at = new Date(date.getTime() + 9 * 3_600_000);
    const first = Date.UTC(at.getUTCFullYear(), at.getUTCMonth() - monthsAgo, 1);
    const stamp = (value: number) => new Date(value).toISOString().slice(0, 19).replace('T', ' ');
    // 이번 달 10일까지 지났으면 지난달도 10일까지만 센다. 안 그러면 월초마다 -90% 가 찍힌다.
    return { from: stamp(first), to: stamp(first + dayLimit * 86_400_000) };
  }

  private marketingCount(column: string, table: string, extra: string, window: { from: string; to: string }): number {
    // COALESCE 로 감싼다. SUM(CASE…) 은 대상 행이 0건이면 0 이 아니라 NULL 을 준다 —
    // 「세어 봤더니 0」과 「셀 수 없다」가 화면에서 섞인다.
    const row = this.db.prepare(
      `SELECT COALESCE(COUNT(*),0) AS n FROM ${table}
       WHERE deleted_at IS NULL ${extra}
         AND datetime(${column},'+9 hours') >= ? AND datetime(${column},'+9 hours') < ?`
    ).get(window.from, window.to) as { n: number };
    return Number(row?.n ?? 0);
  }

  private marketingKpi(column: string, table: string, extra: string, now: Date, dayLimit: number) {
    const current = this.marketingCount(column, table, extra, SqliteLocalVault.kstMonth(now, 0, dayLimit));
    const previous = this.marketingCount(column, table, extra, SqliteLocalVault.kstMonth(now, 1, dayLimit));
    return {
      current,
      previous,
      // 지난달이 0이면 증감률은 정의되지 않는다. 0 으로 나눈 Infinity 를 화면에 보내지 않는다.
      delta: previous === 0 ? null : Math.round(((current - previous) / previous) * 1000) / 10,
    };
  }

  private marketingSpark(column: string, table: string, extra: string, now: Date, days: number): number[] {
    const window = SqliteLocalVault.kstWindow(now, days);
    const rows = this.db.prepare(
      `SELECT date(${column},'+9 hours') AS day, COUNT(*) AS n FROM ${table}
       WHERE deleted_at IS NULL ${extra}
         AND datetime(${column},'+9 hours') >= ? AND datetime(${column},'+9 hours') < ?
       GROUP BY day`
    ).all(window.from, window.to) as Array<{ day: string; n: number }>;
    const byDay = new Map(rows.map((row) => [row.day, Number(row.n)]));
    // 빈 날은 SQL 이 만들어 주지 않는다. 여기서 0 으로 채워야 선이 끊기지 않는다.
    const out: number[] = [];
    const end = new Date(`${window.to.slice(0, 10)}T00:00:00Z`).getTime();
    for (let i = days; i > 0; i -= 1) {
      out.push(byDay.get(new Date(end - i * 86_400_000).toISOString().slice(0, 10)) ?? 0);
    }
    return out;
  }

  private marketingOverview(payload: Record<string, unknown>): Record<string, unknown> {
    const now = new Date();
    const kstDay = new Date(now.getTime() + 9 * 3_600_000).getUTCDate();
    const grain = ['day', 'week', 'month'].includes(String(payload.grain)) ? String(payload.grain) : 'week';
    // 구간 표현식은 화이트리스트에서만 고른다. payload 문자열을 SQL 에 이어 붙이지 않는다.
    const bucket = ({
      day: "date(COALESCE(received_at,created_at),'+9 hours')",
      // 월요일 앵커. strftime('%Y-%W') 는 연초에 '2026-00' 버킷을 만들어 정렬이 깨진다.
      week: "date(COALESCE(received_at,created_at),'+9 hours','weekday 0','-6 days')",
      month: "strftime('%Y-%m', datetime(COALESCE(received_at,created_at),'+9 hours'))",
    } as const)[grain as 'day' | 'week' | 'month'];

    // ① KPI — 이번 달 같은 일수 vs 지난달 같은 일수
    const kpi = {
      inquiries: this.marketingKpi('COALESCE(received_at,created_at)', 'inquiry', '', now, kstDay),
      // 「상담 예약」이라는 실체가 스키마에 없다. next_contact_at 은 «다음 연락 약속»이고
      // 착수·종결 뒤에도 지워지지 않아 상태로 걸러야 한다. 화면 라벨도 그렇게 적는다.
      appointments: this.marketingKpi(
        'next_contact_at', 'inquiry',
        "AND next_contact_at IS NOT NULL AND status NOT IN ('converted','closed','not_engaged')", now, kstDay),
      // agreement_at 을 쓰면 틀린다 — 전환 경로가 그 열에 문의 생성 시각을 넣는다.
      // intake_at 은 전환을 누른 시각이라 «착수 처리한 날»이다. 라벨을 그렇게 적는다.
      intakes: this.marketingKpi('intake_at', 'case_record', '', now, kstDay),
    };
    const spark = {
      inquiries: this.marketingSpark('COALESCE(received_at,created_at)', 'inquiry', '', now, 21),
      appointments: this.marketingSpark(
        'next_contact_at', 'inquiry',
        "AND next_contact_at IS NOT NULL AND status NOT IN ('converted','closed','not_engaged')", now, 21),
      intakes: this.marketingSpark('intake_at', 'case_record', '', now, 21),
    };

    // ② 유입 경로별 추이 — 계열은 GROUP BY 결과 그대로 쓴다. 7개를 하드코딩하면
    // 목록 밖 값(서버가 화이트리스트를 검증하지 않는다)이 조용히 사라져 합계가 어긋난다.
    const trendWindow = SqliteLocalVault.kstWindow(now, grain === 'day' ? 14 : grain === 'week' ? 56 : 365);
    const trendRows = this.db.prepare(
      `SELECT ${bucket} AS bucket, source, COUNT(*) AS n FROM inquiry
       WHERE deleted_at IS NULL
         AND datetime(COALESCE(received_at,created_at),'+9 hours') >= ?
         AND datetime(COALESCE(received_at,created_at),'+9 hours') < ?
       GROUP BY bucket, source ORDER BY bucket`
    ).all(trendWindow.from, trendWindow.to) as Array<{ bucket: string; source: string; n: number }>;
    const buckets = [...new Set(trendRows.map((row) => row.bucket))].sort();
    const series = [...new Set(trendRows.map((row) => row.source))].sort();
    const trend = buckets.map((label) => {
      const cells: Record<string, number> = {};
      for (const name of series) cells[name] = 0;
      for (const row of trendRows.filter((item) => item.bucket === label)) cells[row.source] = Number(row.n);
      return { bucket: label, total: Object.values(cells).reduce((sum, value) => sum + value, 0), cells };
    });

    // ③ 퍼널 — 반드시 코호트다. 앞 단계는 접수일 창, 마지막은 착수일 창으로 세면
    // 지난달 문의가 이번 달 착수된 건이 마지막 칸에 얹혀 퍼널이 뒤집힌다.
    // 「상담함」은 현재 status 스냅샷이 아니라 audit_log 로 센다 — status 는 상태이지
    // 이력이 아니라 new→consulted→not_engaged 로 간 문의는 상담한 사실이 사라진다.
    //
    // 창을 90일로 잡는 이유: 문의가 착수까지 가는 데 시간이 걸린다. 이번 달로 자르면
    // 매달 초에 착수가 0 으로 보이는데, 그건 착수가 없었다는 뜻이 아니라 아직 안 끝났다는
    // 뜻이다. 화면에 「최근 90일 접수분」이라고 적어 무엇을 세는지 밝힌다.
    const cohortDays = 90;
    const cohort = SqliteLocalVault.kstWindow(now, cohortDays);
    // 단계는 반드시 포함 관계여야 한다. 앞 단계보다 뒤 단계가 커지면 화면에서
    // 105% 같은 전환율이 찍히고, 그건 사무소가 「고장났다」고 읽는다.
    // 그래서 「상담 이상」을 세 갈래의 합집합으로 만든다 —
    //   ① 상태 이력(audit_log)에 상담 계열 전이가 있는 문의
    //   ② 지금 상태가 상담 계열인 문의 (이력 이전에 만들어진 자료)
    //   ③ 사건이 있는 문의 (convertInquiry 는 inquiry.status_changed 를 남기지 않고
    //      inquiry.converted 를 «사건 쪽에» 남긴다 — ①로는 잡히지 않는다)
    // 이렇게 하면 착수 ⊆ 상담이상 ⊆ 접수 가 구조적으로 보장된다.
    const funnelRow = this.db.prepare(
      `WITH c AS (
         SELECT i.inquiry_id, i.status, i.next_contact_at FROM inquiry i
         WHERE i.deleted_at IS NULL
           AND datetime(COALESCE(i.received_at,i.created_at),'+9 hours') >= ?
           AND datetime(COALESCE(i.received_at,i.created_at),'+9 hours') < ?),
       live AS (
         SELECT DISTINCT c.inquiry_id FROM c
           JOIN case_record r ON r.inquiry_id = c.inquiry_id AND r.deleted_at IS NULL),
       seen AS (
         SELECT DISTINCT c.inquiry_id FROM c
           JOIN audit_log a ON a.object_id = c.inquiry_id
          WHERE a.object_type='inquiry' AND a.action='inquiry.status_changed'
            AND a.reason IN ('consulted','engagement_review','converted')
         UNION
         SELECT c.inquiry_id FROM c WHERE c.status IN ('consulted','engagement_review','converted')
         UNION
         SELECT inquiry_id FROM live)
       SELECT
         (SELECT COUNT(*) FROM c) AS received,
         (SELECT COUNT(*) FROM c WHERE next_contact_at IS NOT NULL) AS scheduled,
         (SELECT COUNT(*) FROM seen) AS consulted,
         (SELECT COUNT(*) FROM live) AS intake`
    ).get(cohort.from, cohort.to) as Record<string, number>;

    // ④ 유입 경로별 성과 — 문의는 창, 나머지는 그 문의를 끝까지 추적한다.
    // case_record 의 deleted_at 은 반드시 ON 절에 둔다. WHERE 로 옮기면 LEFT JOIN 이
    // INNER 로 무너져 착수 없는 경로가 통째로 사라지고 분모가 틀린다.
    const bySource = this.db.prepare(
      `SELECT i.source AS source, COUNT(*) AS inquiries,
              SUM(CASE WHEN i.next_contact_at IS NOT NULL THEN 1 ELSE 0 END) AS scheduled,
              SUM(CASE WHEN r.case_id IS NOT NULL THEN 1 ELSE 0 END) AS intake
         FROM inquiry i
         LEFT JOIN case_record r ON r.inquiry_id = i.inquiry_id AND r.deleted_at IS NULL
        WHERE i.deleted_at IS NULL
          AND datetime(COALESCE(i.received_at,i.created_at),'+9 hours') >= ?
          AND datetime(COALESCE(i.received_at,i.created_at),'+9 hours') < ?
        GROUP BY i.source ORDER BY inquiries DESC`
    ).all(cohort.from, cohort.to) as Array<Record<string, number | string>>;

    // ⑤ 오늘 할 일 — 이미 있는 두 통로를 그대로 쓴다. 새로 짜면 규칙이 두 벌이 된다.
    const board = this.dashboard() as { tasks: Array<Record<string, unknown>>; caseStages: Array<{ stage: string; count: number }> };
    const due = this.deadlines();

    // ⑥ 사건이 지워졌는데 문의는 「전환됨」으로 남아 있는 불일치. 화면에 숫자로 띄우지
    // 않고 개수만 넘긴다 — 0 이 아니면 어딘가 어긋난 것이다.
    const orphan = this.db.prepare(
      `SELECT COUNT(*) AS n FROM inquiry i
         LEFT JOIN case_record r ON r.case_id = i.converted_case_id
        WHERE i.deleted_at IS NULL AND i.status='converted'
          AND (r.case_id IS NULL OR r.deleted_at IS NOT NULL)`
    ).get() as { n: number };

    return {
      generatedAt: nowIso(),
      window: { grain, cohort, days: kstDay, cohortDays },
      kpi, spark,
      trend: { buckets: trend, series },
      funnel: {
        received: Number(funnelRow?.received ?? 0),
        scheduled: Number(funnelRow?.scheduled ?? 0),
        consulted: Number(funnelRow?.consulted ?? 0),
        intake: Number(funnelRow?.intake ?? 0),
      },
      sources: bySource.map((row) => ({
        source: String(row.source ?? '미기록'),
        inquiries: Number(row.inquiries ?? 0),
        scheduled: Number(row.scheduled ?? 0),
        intake: Number(row.intake ?? 0),
      })),
      tasks: board.tasks,
      caseStages: board.caseStages,
      deadlines: due.summary,
      // 화면이 「없는 것」을 지어내지 않도록, 무엇을 셀 수 없는지 함께 보낸다.
      unavailable: [
        { key: 'visits', label: '웹사이트 방문', why: '방문을 기록하는 곳이 이 앱에 없습니다.' },
        { key: 'adClickToInquiry', label: '광고 클릭 → 문의 연결', why: '폼 전환 스크립트나 상담기록지 중 하나를 먼저 두어야 이을 수 있습니다.' },
      ],
      integrity: { convertedButCaseGone: Number(orphan?.n ?? 0) },
    };
  }

  private parseArchiveRequest(payload: Record<string, unknown>): { dataset: 'all' | 'public' | 'office'; filters: ArchiveFilters; query: { textQuery: string; tenure: LocalTenureQuery | null }; limit: number; offset: number } {
    const dataset = ['all', 'public', 'office'].includes(String(payload.dataset)) ? String(payload.dataset) as 'all' | 'public' | 'office' : 'all';
    const filters: ArchiveFilters = { sourceSite: commaList(payload.sourceSite), stage: commaList(payload.stage), diseaseId: commaList(payload.diseaseId), outcome: commaList(payload.outcome), bodyPart: commaList(payload.bodyPart), tenureBand: commaList(payload.tenureBand), benefitType: commaList(payload.benefitType), contentStatus: commaList(payload.contentStatus), cardType: commaList(payload.cardType), claimantType: commaList(payload.claimantType), reasonCode: commaList(payload.reasonCode), reviewed: String(payload.reviewed ?? '') };
    const rawQuery = String(payload.q ?? '').trim(); const tenure = parseLocalTenureQuery(rawQuery);
    const textQuery = tenure?.residualQuery ?? rawQuery;
    return { dataset, filters, query: { textQuery, tenure }, limit: Math.min(10000, Math.max(1, Number(payload.limit ?? 40))), offset: Math.max(0, Number(payload.offset ?? 0)) };
  }

  private archiveResponse(payload: Record<string, unknown>): Record<string, any> {
    const request = this.parseArchiveRequest(payload); const fetchLimit = request.offset + request.limit;
    // 화면은 목록과 분류 집계를 따로 부른다. 목록 요청에까지 집계를 다 돌리면
    // 149,008건에서 조건을 바꿀 때마다 쓰지도 않는 계산을 몇 초씩 기다리게 된다.
    const mode = String(payload.mode ?? '');
    const wantsFacets = mode !== 'results';
    const compactOnly = mode === 'compact';
    // 자체 금고에는 동반 표·색인이 없다. 본문 표를 직접 훑는다.
    const officeCapabilities: ArchiveCapabilities = { hasFacetTable: false, hasTenureIndex: false, hasSummaryFlags: false, hasReasonIndex: false, hasClaimantType: false };
    // compact 는 화면의 분류·범위 건수 전용이다. 쓰지 않는 목록을 다시 정렬하고 본문까지
    // 읽지 않으며, 아래 집계에서 이미 얻은 total 을 재사용한다.
    const publicResult = request.dataset === 'office' || compactOnly ? { rows: [], total: 0 } : queryArchiveRows(this.publicDb, 'archive_item', true, request, this.publicCapabilities, fetchLimit);
    const officeResult = request.dataset === 'public' || compactOnly ? { rows: [], total: 0 } : queryArchiveRows(this.db, 'office_archive', false, request, officeCapabilities, fetchLimit);
    const items = [...publicResult.rows, ...officeResult.rows].sort(archiveSort).slice(request.offset, request.offset + request.limit)
      .map((item) => ({ ...item, search_evidence: findLocalArchiveSearchEvidence(item, request.query.textQuery, request.query.tenure) }));
    const facetSources: Array<{ db: DatabaseSync; table: string; public: boolean }> = [];
    if (request.dataset !== 'office') facetSources.push({ db: this.publicDb, table: 'archive_item', public: true });
    if (request.dataset !== 'public') facetSources.push({ db: this.db, table: 'office_archive', public: false });
    const hasFacetRestrictions = Boolean(request.query.textQuery || request.query.tenure
      || Object.values(request.filters).some((value) => Array.isArray(value) ? value.length : Boolean(value)));
    // 검색·필터가 있으면 같은 조건을 분류마다 반복하지 않고 좁혀진 행을 한 번만 읽는다.
    const facetBundles = wantsFacets && hasFacetRestrictions
      ? facetSources.map((source) => ({ source, bundle: archiveFacetBundleRows(source.db, source.table, source.public, request, source.public ? this.publicCapabilities : officeCapabilities) }))
      : [];
    const facet = (column: string, key: string) => !wantsFacets ? [] : mergeArchiveFacets(
      facetBundles.length
        ? facetBundles.map(({ bundle }) => bundle.facets[key] ?? [])
        : facetSources.map((source) => archiveFacetRows(source.db, source.table, source.public, request, source.public ? this.publicCapabilities : officeCapabilities, column, key)), key);
    const stages = facet('procedure_stage', 'stage'); const diseases = facet('disease_id', 'disease_id'); const outcomes = facet('outcome', 'outcome');
    const bodyParts = facet('body_part', 'body_part'); const tenureBands = facet('tenure_band', 'tenure_band'); const benefitTypes = facet('benefit_type', 'benefit_type');
    const sourceTypes = facet('source_type', 'source_type'); const cardTypes = facet('card_type', 'card_type'); const sites = facet('source_site', 'source_site');
    // 청구인 구분은 공공 자료에만 있는 열이다. 자체 아카이브에 같은 질의를 돌리면 그 자리서 실패한다.
    const publicFacetSources = facetSources.filter((source) => source.public);
    const claimantTypes = !wantsFacets || !this.publicCapabilities.hasClaimantType ? [] : mergeArchiveFacets(
      facetBundles.length
        ? facetBundles.filter(({ source }) => source.public).map(({ bundle }) => bundle.facets.claimant_type ?? [])
        : publicFacetSources.map((source) => archiveFacetRows(source.db, source.table, true, request, this.publicCapabilities, 'claimant_type', 'claimant_type')), 'claimant_type');
    // 판단 쟁점은 색인 표가 있어야 화면이 기다릴 만한 속도로 집계된다.
    // 색인이 없는 저장소에서는 목록을 비워 보내고, 화면은 그 조건을 아예 내지 않는다.
    const reasonCodes = !wantsFacets ? [] : this.publicCapabilities.hasReasonIndex || request.dataset === 'office'
      ? mergeArchiveFacets(facetSources.map((source) => archiveReasonFacetRows(source.db, source.table, source.public, request, source.public ? this.publicCapabilities : officeCapabilities)), 'reason_code')
      : [];
    const sourceSites = sites.map((row) => ({ ...row, id: row.source_site, label: archiveSiteMeta[String(row.source_site)]?.label ?? row.source_site, host: archiveSiteMeta[String(row.source_site)]?.host ?? '' }));
    const summaryEntries = !wantsFacets ? [] : facetBundles.length
      ? facetBundles.map(({ source, bundle }) => ({ source, summary: bundle.summary }))
      : facetSources.map((source) => ({ source, summary: archiveSummaryRow(source.db, source.table, source.public, request, source.public ? this.publicCapabilities : officeCapabilities) }));
    const summaries = summaryEntries.map(({ summary }) => summary);
    const sum = (key: string) => summaries.reduce((total, row) => total + Number(row[key] ?? 0), 0);
    const total = compactOnly ? sum('total') : publicResult.total + officeResult.total;
    // 범위별 건수도 목록 요청에는 필요 없다. 화면은 집계 요청에서 받아 둔다.
    const compactSourceTotal = (isPublic: boolean) => {
      const summarized = summaryEntries.find(({ source }) => source.public === isPublic);
      if (summarized) return Number(summarized.summary.total ?? 0);
      return isPublic
        ? countArchiveRows(this.publicDb, 'archive_item', true, request, this.publicCapabilities)
        : countArchiveRows(this.db, 'office_archive', false, request, officeCapabilities);
    };
    const datasets = compactOnly
      ? { public: compactSourceTotal(true), office: compactSourceTotal(false), all: 0 }
      : {
        public: request.dataset === 'office' ? (wantsFacets ? countArchiveRows(this.publicDb, 'archive_item', true, request, this.publicCapabilities) : 0) : publicResult.total,
        office: request.dataset === 'public' ? (wantsFacets ? countArchiveRows(this.db, 'office_archive', false, request, officeCapabilities) : 0) : officeResult.total,
        all: 0
      };
    datasets.all = datasets.public + datasets.office;
    return {
      items, total, totalShown: items.length, limit: request.limit, offset: request.offset, dataset: request.dataset, datasets,
      search: { textQuery: request.query.textQuery, tenure: request.query.tenure ? { minMonths: request.query.tenure.minMonths, maxMonths: request.query.tenure.maxMonths, label: request.query.tenure.label } : null },
      facets: {
        summary: { total, reviewed: sum('reviewed'), metadata_only: sum('metadata_only'), with_reason: sum('with_reason'), with_legal: sum('with_legal'), own_lessons: datasets.office, decision_ready: sum('decision_ready') },
        stages, diseases, outcomes, bodyParts, tenureBands, benefitTypes, sourceSites, sourceTypes, cardTypes,
        claimantTypes, reasonCodes, reasonIndexReady: this.publicCapabilities.hasReasonIndex,
        // 목록 요청에서는 집계를 돌리지 않는다. 빈 목록을 「분류가 없다」로 읽지 않도록 표시해 둔다.
        omitted: !wantsFacets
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

  // 「오늘 할 일」은 아침에 처음 여는 화면이다. 착수한 사건만 보면 방금 들어온 문의가
  // 여기에 나타나지 않아, 회신하지 않은 문의가 쌓여도 화면은 「할 일 없음」이라고 답한다
  // (2026-09-03 발견 — 문의 3건이 미회신인데 빈 화면이었다).
  // 그래서 아직 사건이 되지 않은 문의도 같은 목록에 올린다.
  private dashboard(): Record<string, unknown> {
    const week = Date.now() + 7 * 86_400_000;
    const dueSoon = (value: unknown) => !value || new Date(String(value)).getTime() <= week;

    const cases = this.activeCases()
      .filter((item) => dueSoon(item.due_at))
      .map((item) => ({ ...item, task_kind: 'case' as const, task_due_at: item.due_at ?? null }));

    // 회신 약속이 있으면 그 시각이, 없으면 접수 순서가 기준이다.
    const waiting = new Set(['new', 'consulted', 'engagement_review']);
    const inquiries = this.inquiries().items
      .filter((item) => waiting.has(String(item.status)))
      .filter((item) => dueSoon(item.next_contact_at))
      .map((item) => ({ ...item, task_kind: 'inquiry' as const, task_due_at: item.next_contact_at ?? null }));

    const tasks = [...cases, ...inquiries]
      .sort((a, b) => String(a.task_due_at ?? '9999').localeCompare(String(b.task_due_at ?? '9999')))
      .slice(0, 12);

    // 「경영 분석」 화면은 caseStages 를 읽는데 이 통로가 준 적이 없어 늘 0으로 보였다
    // (2026-09-03 발견 — 사건이 있어도 모든 단계가 0건). 진행 중 사건을 단계별로 센다.
    // 기한이 임박한 것만 세면 안 된다. 경영 지표는 진행 중 전체가 대상이다.
    const stageCount = new Map<string, number>();
    for (const item of this.activeCases()) {
      const stage = String(item.stage ?? '').trim() || '단계 미지정';
      stageCount.set(stage, (stageCount.get(stage) ?? 0) + 1);
    }
    const caseStages = [...stageCount.entries()].map(([stage, count]) => ({ stage, count }));

    return { tasks, caseStages, counts: { cases: cases.length, inquiries: inquiries.length } };
  }

  private aiBriefing(): Record<string, unknown> {
    const deadlines = this.deadlines(); const newInquiries = this.inquiries().items.filter((item) => item.status === 'new').length; const priorities: string[] = [];
    if (deadlines.summary.overdue) priorities.push(`기한이 지난 사건 ${deadlines.summary.overdue}건을 먼저 확인합니다.`);
    if (deadlines.summary.urgent) priorities.push(`48시간 안에 처리할 사건 ${deadlines.summary.urgent}건이 있습니다.`);
    if (newInquiries) priorities.push(`새 고객문의 ${newInquiries}건에 회신합니다.`);
    if (!priorities.length) priorities.push('임박한 기한이 없습니다. 진행 사건의 다음 행동을 확인합니다.');
    return { headline: priorities[0], priorities, provider: 'local-rules', model: '로컬 규칙' };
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

  // ── 사건 양식 편집 ───────────────────────────────────────────────
  private formOverrideFor(diseaseId: string): CaseFormOverride | undefined {
    const row = this.db.prepare('SELECT definition_json FROM form_override WHERE disease_id=?').get(diseaseId) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    try { return JSON.parse(String(row.definition_json)) as CaseFormOverride; }
    catch { return undefined; }
  }

  private formTemplates(payload: Record<string, unknown>): Record<string, unknown> {
    const diseaseId = optionalString(payload.diseaseId, 80);
    const forms = buildDefaultForms();
    const list = forms.map((form) => {
      const override = this.formOverrideFor(form.diseaseId);
      return {
        diseaseId: form.diseaseId, schemaId: form.schemaId, title: form.title, sheet: form.sourceSheet,
        fieldCount: form.fields.length, customized: Boolean(override),
        // 숨긴 칸과 새로 만든 칸의 수를 알려 준다. 「무엇이 달라졌나」가 목록에서 바로 보여야 한다.
        hiddenCount: Object.values(override?.fields ?? {}).filter((patch) => patch.hidden === true).length,
        addedCount: (override?.added ?? []).length
      };
    });
    if (!diseaseId) return { templates: list };

    const form = forms.find((item) => item.diseaseId === diseaseId);
    if (!form) throw new LocalVaultError('NOT_FOUND', '해당 재해 양식을 찾지 못했습니다.');
    const override = this.formOverrideFor(diseaseId) ?? {};
    const patches = override.fields ?? {};
    // 편집 화면에는 숨긴 칸도 보여야 한다. 숨겼다고 목록에서 사라지면 되돌릴 방법이 없다.
    const base = (form.fields as Array<Record<string, unknown>>).map((field, index) => {
      const patch = patches[String(field.fieldKey)] ?? {};
      return {
        fieldKey: field.fieldKey, defaultLabel: field.label, label: patch.label ?? field.label,
        type: field.type, group: field.group, sensitivityTier: field.sensitivityTier,
        sourceHeader: field.sourceHeader ?? null,
        width: Number(patch.width ?? (field.type === 'long_text' ? 4 : 1)), rows: Number(patch.rows ?? 3), hidden: patch.hidden === true,
        order: Number.isFinite(Number(patch.order)) ? Number(patch.order) : index,
        addedByOffice: false, protectedField: ['B1', 'B2'].includes(String(field.sensitivityTier))
      };
    });
    const added = (override.added ?? []).map((extra, index) => ({
      fieldKey: extra.fieldKey, defaultLabel: extra.label, label: extra.label,
      type: extra.type ?? 'short_text', group: extra.group ?? '사무소 추가', sensitivityTier: 'A',
      sourceHeader: null, width: Number(extra.width ?? (extra.type === 'long_text' ? 4 : 1)), rows: Number(extra.rows ?? 3), hidden: false,
      order: Number.isFinite(Number(extra.order)) ? Number(extra.order) : form.fields.length + index,
      addedByOffice: true, protectedField: false
    }));
    return {
      templates: list,
      selected: {
        diseaseId, title: form.title, sheet: form.sourceSheet, customized: Boolean(this.formOverrideFor(diseaseId)),
        groups: [...new Set(form.fields.map((field) => String(field.group ?? '기타')))],
        fields: [...base, ...added].sort((a, b) => Number(a.order) - Number(b.order))
      }
    };
  }

  private saveFormTemplate(payload: Record<string, unknown>): Record<string, unknown> {
    const diseaseId = requiredString(payload.diseaseId, '재해 유형', 80);
    const form = buildDefaultForms().find((item) => item.diseaseId === diseaseId);
    if (!form) throw new LocalVaultError('NOT_FOUND', '해당 재해 양식을 찾지 못했습니다.');
    const known = new Set(form.fields.map((field) => String(field.fieldKey)));
    const protectedKeys = new Set(form.fields.filter((field) => ['B1', 'B2'].includes(String(field.sensitivityTier))).map((field) => String(field.fieldKey)));

    const incoming = Array.isArray(payload.fields) ? payload.fields as Array<Record<string, unknown>> : [];
    const fields: NonNullable<CaseFormOverride['fields']> = {};
    const added: Array<Record<string, unknown>> = [];
    for (const [index, entry] of incoming.entries()) {
      const key = requiredString(entry.fieldKey, '칸 ID', 120);
      const label = requiredString(entry.label, '칸 이름', 120);
      const width = Math.min(4, Math.max(1, Number(entry.width ?? 1)));
      const hidden = entry.hidden === true;
      // 여러 줄 칸의 높이(줄 수). 편집 캔버스에서 아래 끝을 끌어 정한다
      const rows = entry.rows === undefined || entry.rows === null ? undefined : Math.min(12, Math.max(1, Number(entry.rows) || 3));
      if (known.has(key)) {
        // 주민번호처럼 봉투에 들어가는 칸은 숨길 수는 있어도 이름·성격을 바꾸지 못하게 한다.
        if (protectedKeys.has(key) && label !== String(form.fields.find((field) => field.fieldKey === key)?.label)) {
          throw new LocalVaultError('PROTECTED_FIELD', '보호 등급 칸의 이름은 바꿀 수 없습니다.');
        }
        fields[key] = { label, width, hidden, order: index, ...(rows ? { rows } : {}) };
      } else {
        added.push({
          fieldKey: key, label, width, order: index, ...(rows ? { rows } : {}),
          type: ['short_text', 'long_text', 'date', 'integer', 'money', 'boolean', 'code'].includes(String(entry.type)) ? String(entry.type) : 'short_text',
          group: optionalString(entry.group, 60) ?? '사무소 추가',
          ...(optionalString(entry.placeholder, 200) ? { placeholder: optionalString(entry.placeholder, 200) } : {}),
          ...(Array.isArray(entry.options) ? { options: entry.options.map(String).slice(0, 40) } : {})
        });
      }
    }
    if (!Object.keys(fields).length && !added.length) throw new LocalVaultError('VALIDATION_FAILED', '저장할 칸이 없습니다.');

    const at = nowIso();
    this.db.prepare(`INSERT INTO form_override(disease_id,definition_json,updated_at) VALUES(?,?,?)
      ON CONFLICT(disease_id) DO UPDATE SET definition_json=excluded.definition_json,updated_at=excluded.updated_at`)
      .run(diseaseId, JSON.stringify({ fields, added }), at);
    this.audit('form_template.saved', 'form_override', diseaseId);
    return { diseaseId, savedAt: at, fieldCount: Object.keys(fields).length, addedCount: added.length };
  }

  private resetFormTemplate(payload: Record<string, unknown>): Record<string, unknown> {
    const diseaseId = requiredString(payload.diseaseId, '재해 유형', 80);
    this.db.prepare('DELETE FROM form_override WHERE disease_id=?').run(diseaseId);
    this.audit('form_template.reset', 'form_override', diseaseId);
    return { diseaseId, reset: true };
  }

  // ── 사용자·프로그램 ─────────────────────────────────────────────
  // 이 컴퓨터는 프로그램을 열 때마다 스스로 등록하고 접속 시각을 남긴다.
  // 운영자가 「누가 어느 컴퓨터에서 쓰고 있나」를 목록으로 볼 수 있어야
  // 나중에 사무소 밖 접속을 허용·차단할 수 있다.
  private registerThisComputer(): void {
    const at = nowIso();
    // 검사·스크립트는 Electron 밖에서 이 금고를 여니 app 이 없다. 판번호를 못 읽는다고
    // 금고가 안 열리면 안 되므로 그때는 「개발 중」으로 적는다.
    const appVersion = process.env.CHIIYU_APP_VERSION || '0.7.10';
    const owner = this.db.prepare('SELECT user_id FROM app_user WHERE role=? LIMIT 1').get('owner') as Record<string, unknown> | undefined;
    let ownerId = owner ? String(owner.user_id) : '';
    if (!ownerId) {
      ownerId = actorId;
      this.db.prepare('INSERT INTO app_user(user_id,display_name,role,memo,status,created_at,updated_at,last_seen_at) VALUES(?,?,?,?,?,?,?,?)')
        .run(ownerId, ownerName, 'owner', '프로그램을 처음 설치한 사람입니다.', 'active', at, at, at);
    } else {
      this.db.prepare('UPDATE app_user SET last_seen_at=? WHERE user_id=?').run(at, ownerId);
    }
    const deviceId = 'local-computer';
    const deviceName = process.env.COMPUTERNAME ?? '이 컴퓨터';
    const existing = this.db.prepare('SELECT device_id FROM app_device WHERE device_id=?').get(deviceId);
    if (existing) {
      this.db.prepare('UPDATE app_device SET device_name=?,last_seen_at=?,app_version=? WHERE device_id=?')
        .run(deviceName, at, appVersion, deviceId);
    } else {
      // 프로그램을 설치한 컴퓨터는 처음부터 허용이다. 자기 컴퓨터를 자기가 승인하게 하지 않는다.
      this.db.prepare(`INSERT INTO app_device(device_id,device_name,user_id,status,network_zone,app_version,first_seen_at,last_seen_at,decided_at,decided_reason)
        VALUES(?,?,?,?,?,?,?,?,?,?)`)
        .run(deviceId, deviceName, ownerId, 'allowed', 'local-only', appVersion, at, at, at, '프로그램을 설치한 컴퓨터입니다.');
    }
  }

  private accessOverview(): Record<string, unknown> {
    const users = this.db.prepare('SELECT * FROM app_user ORDER BY CASE role WHEN ? THEN 0 ELSE 1 END, created_at').all('owner') as Record<string, unknown>[];
    const devices = this.db.prepare('SELECT * FROM app_device ORDER BY CASE status WHEN ? THEN 0 ELSE 1 END, last_seen_at DESC').all('pending') as Record<string, unknown>[];
    const byUser = new Map(users.map((row) => [String(row.user_id), String(row.display_name)]));
    return {
      users: users.map((row) => ({
        userId: row.user_id, displayName: row.display_name, role: row.role, memo: row.memo,
        status: row.status, createdAt: row.created_at, lastSeenAt: row.last_seen_at,
        deviceCount: devices.filter((device) => device.user_id === row.user_id).length
      })),
      devices: devices.map((row) => ({
        deviceId: row.device_id, deviceName: row.device_name, userId: row.user_id,
        userName: row.user_id ? byUser.get(String(row.user_id)) ?? '삭제된 사용자' : '연결된 사용자 없음',
        status: row.status, networkZone: row.network_zone, appVersion: row.app_version,
        firstSeenAt: row.first_seen_at, lastSeenAt: row.last_seen_at,
        decidedAt: row.decided_at, decidedReason: row.decided_reason,
        isThisComputer: row.device_id === 'local-computer'
      })),
      pendingCount: devices.filter((row) => row.status === 'pending').length,
      // 지금은 이 컴퓨터 한 대만 쓰는 구조다. 여러 대를 관리하는 것처럼 보이면 안 된다.
      remoteAccess: { enabled: false, reason: '아직 업무 서버를 켜지 않아 다른 컴퓨터가 접속할 수 없습니다. 서버를 연결하면 접속 요청이 이 목록에 「승인 대기」로 올라옵니다.' }
    };
  }

  private saveUser(payload: Record<string, unknown>): Record<string, unknown> {
    const displayName = requiredString(payload.displayName, '이름', 80);
    const role = ['staff', 'reviewer'].includes(String(payload.role)) ? String(payload.role) : 'staff';
    const memo = optionalString(payload.memo, 300);
    const at = nowIso();
    const userId = optionalString(payload.userId, 80);
    if (userId) {
      const current = this.db.prepare('SELECT role FROM app_user WHERE user_id=?').get(userId) as Record<string, unknown> | undefined;
      if (!current) throw new LocalVaultError('NOT_FOUND', '수정할 사용자를 찾지 못했습니다.');
      // 운영자는 사무소를 책임지는 자리다. 화면에서 역할을 바꾸거나 지우지 못하게 한다.
      if (current.role === 'owner') throw new LocalVaultError('OWNER_PROTECTED', '운영자 계정은 이 화면에서 바꿀 수 없습니다.');
      this.db.prepare('UPDATE app_user SET display_name=?,role=?,memo=?,updated_at=? WHERE user_id=?')
        .run(displayName, role, memo ?? null, at, userId);
      this.audit('app_user.updated', 'app_user', userId);
      return { userId };
    }
    const id = randomUUID();
    this.db.prepare('INSERT INTO app_user(user_id,display_name,role,memo,status,created_at,updated_at,last_seen_at) VALUES(?,?,?,?,?,?,?,?)')
      .run(id, displayName, role, memo ?? null, 'active', at, at, null);
    this.audit('app_user.created', 'app_user', id);
    return { userId: id };
  }

  private removeUser(payload: Record<string, unknown>): Record<string, unknown> {
    const userId = requiredString(payload.userId, '사용자 ID', 80);
    const row = this.db.prepare('SELECT role FROM app_user WHERE user_id=?').get(userId) as Record<string, unknown> | undefined;
    if (!row) throw new LocalVaultError('NOT_FOUND', '삭제할 사용자를 찾지 못했습니다.');
    if (row.role === 'owner') throw new LocalVaultError('OWNER_PROTECTED', '운영자 계정은 삭제할 수 없습니다.');
    this.transaction(() => {
      // 사용자를 지워도 그 사람이 쓰던 컴퓨터 기록은 남긴다. 누가 언제 접속했는지는 지워지면 안 된다.
      this.db.prepare("UPDATE app_device SET user_id=NULL,status='blocked',decided_at=?,decided_reason=? WHERE user_id=?")
        .run(nowIso(), '연결된 사용자가 삭제되었습니다.', userId);
      this.db.prepare('DELETE FROM app_user WHERE user_id=?').run(userId);
      this.audit('app_user.deleted', 'app_user', userId);
    });
    return { removed: true };
  }

  private setDeviceStatus(payload: Record<string, unknown>): Record<string, unknown> {
    const deviceId = requiredString(payload.deviceId, '프로그램 ID', 120);
    const status = String(payload.status);
    if (!['allowed', 'blocked'].includes(status)) throw new LocalVaultError('VALIDATION_FAILED', '허용 또는 차단만 지정할 수 있습니다.');
    const row = this.db.prepare('SELECT device_id,status FROM app_device WHERE device_id=?').get(deviceId) as Record<string, unknown> | undefined;
    if (!row) throw new LocalVaultError('NOT_FOUND', '해당 프로그램을 찾지 못했습니다.');
    // 지금 쓰고 있는 컴퓨터를 차단하면 스스로 문을 잠그는 셈이 된다.
    if (deviceId === 'local-computer' && status === 'blocked') {
      throw new LocalVaultError('SELF_BLOCK_REFUSED', '지금 사용 중인 이 컴퓨터는 차단할 수 없습니다.');
    }
    this.db.prepare('UPDATE app_device SET status=?,decided_at=?,decided_reason=? WHERE device_id=?')
      .run(status, nowIso(), optionalString(payload.reason, 200) ?? (status === 'allowed' ? '운영자가 허용했습니다.' : '운영자가 차단했습니다.'), deviceId);
    this.audit(`app_device.${status}`, 'app_device', deviceId);
    return { deviceId, status };
  }

  private removeDevice(payload: Record<string, unknown>): Record<string, unknown> {
    const deviceId = requiredString(payload.deviceId, '프로그램 ID', 120);
    if (deviceId === 'local-computer') throw new LocalVaultError('SELF_REMOVE_REFUSED', '지금 사용 중인 이 컴퓨터는 목록에서 뺄 수 없습니다.');
    const row = this.db.prepare('SELECT device_id FROM app_device WHERE device_id=?').get(deviceId);
    if (!row) throw new LocalVaultError('NOT_FOUND', '해당 프로그램을 찾지 못했습니다.');
    this.db.prepare('DELETE FROM app_device WHERE device_id=?').run(deviceId);
    this.audit('app_device.removed', 'app_device', deviceId);
    return { removed: true };
  }

  // 상담 중 옆에서 보여 줄 것. 「비슷한 조건에서 무엇이 자주 문제됐나」를 집계로만 낸다.
  // 사람이 적은 부위 표기(양측 어깨)를 아카이브가 쓰는 값(어깨)으로 맞춰야 조건이 걸린다.
  private archiveBodyParts: string[] | null = null;
  private matchBodyPart(text: string): string | null {
    const value = String(text ?? '').replace(/\s+/g, '');
    if (!value) return null;
    if (!this.archiveBodyParts) {
      this.archiveBodyParts = (this.publicDb.prepare(
        `SELECT body_part AS value FROM ${this.publicCapabilities.hasFacetTable ? 'archive_facet' : 'archive_item'}
         WHERE body_part IS NOT NULL AND body_part<>'' GROUP BY body_part ORDER BY COUNT(*) DESC LIMIT 60`
      ).all() as Record<string, unknown>[]).map((row) => String(row.value));
    }
    // 긴 이름이 먼저 걸리게 한다 — 「손목」이 「손가락」보다 앞서면 안 된다.
    return [...this.archiveBodyParts].sort((a, b) => b.length - a.length)
      .find((part) => value.includes(part.replace(/\s+/g, ''))) ?? null;
  }

  private consultationInsight(payload: Record<string, unknown>): Record<string, unknown> {
    const diseaseId = optionalString(payload.diseaseId, 80) ?? '';
    if (!diseaseId) return { state: 'need_disease', reason: '재해 유형을 고르면 비슷한 사례를 찾습니다.' };
    const bodyPart = this.matchBodyPart(String(payload.bodyPart ?? ''));
    const tenureText = String(payload.tenureText ?? '').trim();

    // 사업주가 보험료를 다투는 사건은 상담 참고가 되지 않는다. 근로자 청구만 본다.
    const request: Record<string, unknown> = { dataset: 'public', diseaseId, claimantType: 'worker', limit: 5, offset: 0 };
    if (bodyPart) request.bodyPart = bodyPart;
    if (tenureText) request.q = tenureText;

    let response = this.archiveResponse(request) as Record<string, any>;
    // 조건을 다 걸어 표본이 너무 적으면 판단 근거가 되지 못한다. 근속부터 풀고 그다음 부위를 푼다.
    const relaxed: string[] = [];
    if (Number(response.total) < 20 && tenureText) {
      relaxed.push('근속기간');
      const { q: _dropped, ...withoutTenure } = request;
      response = this.archiveResponse(withoutTenure) as Record<string, any>;
    }
    if (Number(response.total) < 20 && bodyPart) {
      relaxed.push('부위');
      response = this.archiveResponse({ dataset: 'public', diseaseId, claimantType: 'worker', limit: 5, offset: 0 }) as Record<string, any>;
    }

    const outcomes = (response.facets?.outcomes ?? []) as Array<{ outcome: string; count: number }>;
    const classified = outcomes.reduce((sum, row) => sum + Number(row.count), 0);
    const codes = (response.facets?.reasonCodes ?? []) as Array<{ reason_code: string; count: number }>;
    const directed = codes.filter((row) => /_(?:YES|NO)$/.test(row.reason_code));
    const pick = (suffix: string) => directed.filter((row) => row.reason_code.endsWith(suffix))
      .slice(0, 3).map((row) => ({ code: row.reason_code, count: row.count, share: classified ? Math.round((row.count / classified) * 100) : 0 }));

    return {
      state: 'ready',
      matched: { diseaseId, bodyPart, tenureText: tenureText || null, relaxed },
      total: Number(response.total ?? 0),
      outcomes: outcomes.slice(0, 6),
      losing: pick('_NO'), winning: pick('_YES'),
      cases: (response.items ?? []).map((item: Record<string, unknown>) => ({
        archive_id: item.archive_id, title: item.title, outcome: item.outcome, decided_on: item.decided_on,
        body_part: item.body_part, tenure_text: item.tenure_text, occupation: item.occupation,
        procedure_stage: item.procedure_stage, source_url: item.source_url,
        why_lose: item.why_lose, why_win: item.why_win
      }))
    };
  }

  // 엑셀로 뽑을 수 있는 재해는 양식이 정한다. 화면이 목록을 따로 들고 있으면
  // 양식이 늘어도 화면은 모르고, 시트가 없는 재해를 내놓게 된다.
  private caseWorkbookOptions(): Record<string, unknown> {
    return { diseases: buildDefaultForms().map((form) => ({ diseaseId: form.diseaseId, sheet: form.sourceSheet, fieldCount: form.fields.length })) };
  }

  // ── 엑셀 추출 ────────────────────────────────────────────────────
  // 재해 하나 / 전부 / 분석용 세 가지. 분석용은 사람을 특정하는 열을 뺀다.
  private exportCaseWorkbook(payload: Record<string, unknown>): Record<string, unknown> {
    const mode = (['disease', 'all', 'analysis'].includes(String(payload.mode)) ? String(payload.mode) : 'all') as CaseExportMode;
    const diseaseId = optionalString(payload.diseaseId, 80);
    if (mode === 'disease' && !diseaseId) throw new LocalVaultError('VALIDATION_FAILED', '내보낼 재해 유형을 골라 주세요.');

    const rows = this.db.prepare(`SELECT c.*,c.private_enc AS case_private_enc,u.private_enc AS customer_private_enc,u.phone_last4
      FROM case_record c JOIN customer u ON u.customer_id=c.customer_id
      WHERE c.deleted_at IS NULL ${mode === 'disease' ? 'AND c.disease_id=?' : ''} ORDER BY c.intake_at DESC`)
      .all(...(mode === 'disease' && diseaseId ? [diseaseId] : [])) as Record<string, unknown>[];

    const valuesStatement = this.db.prepare('SELECT submission_id,values_enc FROM form_submission WHERE case_id=? ORDER BY created_at DESC LIMIT 1');
    const records = rows.map((row) => {
      const presented = this.presentCase(row);
      const submission = valuesStatement.get(String(row.case_id)) as Record<string, unknown> | undefined;
      const values = submission ? objectValue(this.decrypt(submission.values_enc, `form-submission|${submission.submission_id}|values`)) : {};
      return {
        diseaseId: String(row.disease_id),
        caseReference: String(values['case.reference'] ?? presented.case_id ?? ''),
        displayName: String(presented.display_name ?? ''),
        phone: String(presented.phone_display ?? ''),
        values: values as Record<string, string | number | boolean | null | undefined>
      };
    });

    const built = buildCaseWorkbook({ mode, ...(diseaseId ? { diseaseId } : {}), records });
    const label = mode === 'analysis' ? '분석용' : mode === 'disease' ? (built.sheets[0]?.sheet ?? '사건') : '전체';
    this.audit('case.workbook_exported', 'case_record', `${mode}:${records.length}`);
    return {
      filename: `치유_사건_${label}_${nowIso().slice(0, 10)}.xlsx`,
      base64: Buffer.from(built.bytes).toString('base64'),
      sheets: built.sheets, mode: built.mode, caseCount: records.length,
      // 봉투 안 정보는 파일에 담지 않는다. 담지 않았다는 사실을 화면이 말할 수 있게 알려 준다.
      protectedOmitted: built.omittedProtected,
      notice: mode === 'analysis'
        ? '이름·연락처·주민번호를 뺀 분석용 파일입니다.'
        : '주민번호는 봉투에 남고 파일에는 담기지 않습니다.'
    };
  }

  // ── 엑셀 삽입: 확정 전 미리보기 ─────────────────────────────────
  // 맞추지 못한 열과 확인이 필요한 줄을 먼저 보여 준다. 조용히 버리지 않는다.
  private previewCaseWorkbook(payload: Record<string, unknown>): Record<string, unknown> {
    const parsed = this.readWorkbookPayload(payload);
    const review = reviewImportRows(parsed.rows);
    return {
      sheets: parsed.sheetSummary.filter((summary) => summary.rows > 0),
      skippedSheets: parsed.skippedSheets,
      columns: matchWorkbookHeaders(parsed.rows),
      rows: review,
      totalRows: review.length,
      needsReviewCount: review.filter((row) => row.needsReview).length
    };
  }

  private readWorkbookPayload(payload: Record<string, unknown>): ReturnType<typeof parseCaseWorkbook> {
    const base64 = requiredString(payload.base64, '엑셀 파일', 200_000_000);
    let bytes: Buffer;
    try { bytes = Buffer.from(base64, 'base64'); }
    catch { throw new LocalVaultError('VALIDATION_FAILED', '엑셀 파일을 읽지 못했습니다.'); }
    try { return parseCaseWorkbook(new Uint8Array(bytes)); }
    catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.startsWith('NO_IMPORTABLE_ROWS')) throw new LocalVaultError('NO_IMPORTABLE_ROWS', '넣을 수 있는 줄을 찾지 못했습니다. 시트 이름과 열 제목 줄을 확인해 주세요.');
      throw new LocalVaultError('WORKBOOK_UNREADABLE', '엑셀 파일을 여는 데 실패했습니다. 파일이 손상되지 않았는지 확인해 주세요.');
    }
  }

  // ── 엑셀 삽입: 확정 ─────────────────────────────────────────────
  private importCaseWorkbook(payload: Record<string, unknown>): Record<string, unknown> {
    const requestKey = requiredString(payload.idempotencyKey, '중복 방지 키', 200);
    const replay = this.replay<Record<string, unknown>>('importCaseWorkbook', requestKey); if (replay) return replay;
    const parsed = this.readWorkbookPayload(payload);

    // 사용자가 고른 줄만 넣는다. 고르지 않았으면 확인이 필요 없는 줄만 넣는다.
    const selected = Array.isArray(payload.selected) ? new Set(payload.selected.map((value) => String(value))) : null;
    const review = new Map(reviewImportRows(parsed.rows).map((row) => [`${row.sheet}|${row.rowNumber}`, row]));
    const chosen = parsed.rows.filter((row) => {
      const key = `${row.sheetName}|${row.rowNumber}`;
      return selected ? selected.has(key) : !review.get(key)?.needsReview;
    });
    if (!chosen.length) throw new LocalVaultError('VALIDATION_FAILED', '넣을 줄을 하나도 고르지 않았습니다.');

    const formByDisease = new Map(buildDefaultForms().map((form) => [form.diseaseId, form]));
    // 이미 있는 연번은 다시 넣지 않는다. 같은 파일을 두 번 넣어도 사건이 겹치지 않아야 한다.
    const existingReferences = new Set(
      (this.db.prepare('SELECT case_id FROM case_record WHERE deleted_at IS NULL').all() as Record<string, unknown>[])
        .flatMap((row) => {
          const submission = this.db.prepare('SELECT submission_id,values_enc FROM form_submission WHERE case_id=? ORDER BY created_at DESC LIMIT 1').get(String(row.case_id)) as Record<string, unknown> | undefined;
          if (!submission) return [];
          const values = objectValue(this.decrypt(submission.values_enc, `form-submission|${submission.submission_id}|values`));
          const reference = String(values['case.reference'] ?? '').trim();
          return reference ? [reference] : [];
        })
    );

    const created: Array<{ sheet: string; rowNumber: number; caseId: string }> = [];
    const skipped: Array<{ sheet: string; rowNumber: number; reason: string }> = [];
    const at = nowIso();

    this.transaction(() => {
      for (const row of chosen) {
        if (row.caseReference && existingReferences.has(row.caseReference)) {
          skipped.push({ sheet: row.sheetName, rowNumber: row.rowNumber, reason: `연번 ${row.caseReference}은(는) 이미 있는 사건입니다.` });
          continue;
        }
        const form = formByDisease.get(row.diseaseId);
        if (!form) { skipped.push({ sheet: row.sheetName, rowNumber: row.rowNumber, reason: '이 시트에 맞는 사건 양식이 없습니다.' }); continue; }

        const customerId = randomUUID(); const caseId = randomUUID();
        const phone = row.phone || '';
        const customer: PrivateCustomer = {
          legalName: row.displayName || `연번 ${row.caseReference || row.rowNumber}`,
          phone, ageBand: '미확인'
        };
        const caseValue: PrivateCase = { title: row.caseTitle || `${row.sheetName} 사건`, nextAction: '엑셀에서 넣은 사건 확인', facts: {} };
        const values = mapRowToFormValues(row, form);
        if (row.caseReference) values['case.reference'] = row.caseReference;

        this.db.prepare('INSERT INTO customer(customer_id,private_enc,phone_last4,created_at,updated_at) VALUES(?,?,?,?,?)')
          .run(customerId, this.encrypt(customer, `customer|${customerId}|private`), phone.replace(/\D/g, '').slice(-4), at, at);
        this.db.prepare(`INSERT INTO case_record(case_id,customer_id,inquiry_id,private_enc,disease_id,stage,due_at,agreement_at,intake_at,owner,created_at,updated_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
          .run(caseId, customerId, null, this.encrypt(caseValue, `case|${caseId}|private`), row.diseaseId, row.agencyStage || '약정 완료', null, row.contractDate ?? at, at, ownerName, at, at);
        const submissionId = randomUUID();
        this.db.prepare('INSERT INTO form_submission(submission_id,case_id,schema_id,schema_version,values_enc,created_at) VALUES(?,?,?,?,?,?)')
          .run(submissionId, caseId, form.schemaId, Number(form.version ?? 1), this.encrypt(values, `form-submission|${submissionId}|values`), at);
        this.db.prepare('INSERT INTO case_event(event_id,case_id,kind,details_enc,occurred_at) VALUES(?,?,?,?,?)')
          .run(randomUUID(), caseId, 'case.created', this.encrypt({ source: 'workbook', sheet: row.sheetName, rowNumber: row.rowNumber }, `case-event|${caseId}|case.created|${at}`), at);

        if (row.caseReference) existingReferences.add(row.caseReference);
        created.push({ sheet: row.sheetName, rowNumber: row.rowNumber, caseId });
      }
      this.audit('case.workbook_imported', 'case_record', `${created.length}건`);
    });

    const response = {
      createdCount: created.length, created, skipped,
      // 주민번호는 파일에서 읽어도 봉투 없이 저장하지 않는다.
      rrnRowCount: chosen.filter((row) => row.rrn).length,
      notice: chosen.some((row) => row.rrn) ? '주민번호가 적힌 줄이 있어 사건은 만들었지만 주민번호는 저장하지 않았습니다. 사건 화면에서 따로 넣어 주세요.' : null
    };
    this.remember('importCaseWorkbook', requestKey, response);
    return response;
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

  // ── 영업·경영·마케팅 분석 (2026-09-12) ─────────────────────────────
  //
  // 경계 — 한 숫자는 한 곳에서만 계산한다.
  //   마케팅  노출 → 문의        채널·검색어별 문의, 비용, 문의당·착수당 비용
  //   영업    문의 → 상담 → 착수  코호트, 응답 속도, 파이프라인, 놓친 이유
  //   경영    착수 이후          약정 대 수납, 미수 경과, 단계 체류, 기한 부하, 단가
  // 경로별 착수율은 groupConversions 하나에서만 나온다. 마케팅과 영업 화면이 다른 수를 말하지 않게.

  private applyInquirySales(id: string, body: Record<string, unknown>): void {
    const has = (key: string) => Object.prototype.hasOwnProperty.call(body, key);
    const text = (value: unknown, max: number) => { const clean = typeof value === 'string' ? value.trim() : ''; return clean ? clean.slice(0, max) : null; };
    if (has('searchKeyword')) this.db.prepare('UPDATE inquiry SET search_keyword=? WHERE inquiry_id=?').run(text(body.searchKeyword, 200), id);
    if (has('campaignCode')) this.db.prepare('UPDATE inquiry SET campaign_code=? WHERE inquiry_id=?').run(text(body.campaignCode, 80), id);
    if (has('lostReason')) {
      const reason = text(body.lostReason, 40);
      if (reason && !(LOST_REASONS as readonly string[]).includes(reason)) throw new LocalVaultError('VALIDATION_FAILED', '놓친 이유를 목록에서 골라 주세요.');
      this.db.prepare('UPDATE inquiry SET lost_reason=? WHERE inquiry_id=?').run(reason, id);
    }
    if (has('firstResponseAt')) {
      const raw = text(body.firstResponseAt, 40);
      const at = raw ? new Date(raw) : null;
      if (at && !Number.isFinite(at.getTime())) throw new LocalVaultError('VALIDATION_FAILED', '첫 회신 시각 형식을 확인해 주세요.');
      this.db.prepare('UPDATE inquiry SET first_response_at=? WHERE inquiry_id=?').run(at ? at.toISOString() : null, id);
    }
  }

  /** 문의 한 건의 영업 이력. 상태 변경 감사 기록에서 「언제 상담까지 갔나」를 되살린다. */
  private salesRecords(): SalesRecord[] {
    const rows = this.db.prepare('SELECT * FROM inquiry WHERE deleted_at IS NULL').all() as Record<string, unknown>[];
    const history = new Map<string, Array<{ status: string; at: string }>>();
    for (const entry of this.db.prepare("SELECT object_id,reason,at FROM audit_log WHERE action='inquiry.status_changed' ORDER BY at").all() as Record<string, unknown>[]) {
      const list = history.get(String(entry.object_id)) ?? [];
      list.push({ status: String(entry.reason ?? ''), at: String(entry.at) });
      history.set(String(entry.object_id), list);
    }
    const convertedAt = new Map((this.db.prepare("SELECT object_id,at FROM audit_log WHERE action='inquiry.converted'").all() as Record<string, unknown>[])
      .map((entry) => [String(entry.object_id), String(entry.at)] as const));
    return rows.map((row) => {
      const id = String(row.inquiry_id);
      const log = history.get(id) ?? [];
      const value = this.decrypt<PrivateInquiry>(row.private_enc, `inquiry|${id}|private`);
      const converted = Boolean(row.converted_case_id) || String(row.status) === 'converted';
      const convertAt = row.converted_case_id ? convertedAt.get(String(row.converted_case_id)) ?? null : null;
      const firstMove = log.find((entry) => entry.status !== 'new')?.at ?? null;
      return {
        id, name: value.displayName, source: String(row.source), sourceDetail: value.sourceDetail ?? value.referrerName ?? null,
        keyword: row.search_keyword ? String(row.search_keyword) : null, campaign: row.campaign_code ? String(row.campaign_code) : null,
        status: String(row.status), receivedAt: String(row.received_at ?? row.created_at),
        firstResponseAt: row.first_response_at ? String(row.first_response_at) : firstMove ?? convertAt,
        consulted: converted || CONSULTED_STATUSES.has(String(row.status)) || log.some((entry) => CONSULTED_STATUSES.has(entry.status)) || Boolean(value.consultedAt),
        converted, convertedAt: convertAt, lostReason: row.lost_reason ? String(row.lost_reason) : null,
        nextContactAt: row.next_contact_at ? String(row.next_contact_at) : null, disease: row.disease_hint ? String(row.disease_hint) : null
      };
    });
  }

  /** 묶음별 착수율. 전체 쪽으로 당겨 잡은 값과 Wilson 구간을 함께 낸다. */
  private groupConversions(records: SalesRecord[], key: (item: SalesRecord) => string | null, assumptions: AnalysisAssumptions) {
    const map = new Map<string, { n: number; consulted: number; converted: number; lost: number }>();
    for (const item of records) {
      const name = key(item); if (!name) continue;
      const cell = map.get(name) ?? { n: 0, consulted: 0, converted: 0, lost: 0 };
      cell.n++; if (item.consulted) cell.consulted++; if (item.converted) cell.converted++; if (LOST_STATUSES.has(item.status)) cell.lost++;
      map.set(name, cell);
    }
    const entries = [...map.entries()];
    const prior = stats.fitBetaPrior(entries.map(([, cell]) => ({ k: cell.converted, n: cell.n })), { mean: assumptions.engagePriorMean, strength: assumptions.engagePriorStrength });
    return {
      prior,
      rows: entries.map(([name, cell]) => ({ name, ...cell, rate: stats.wilson(cell.converted, cell.n), shrunk: stats.shrink(cell.converted, cell.n, prior), undecided: stats.undecided(stats.wilson(cell.converted, cell.n)) }))
        .sort((left, right) => right.n - left.n || left.name.localeCompare(right.name))
    };
  }

  private analysisAssumptions(): AnalysisAssumptions {
    const raw = (this.db.prepare("SELECT value FROM local_meta WHERE key='analysis_assumptions'").get() as Record<string, unknown> | undefined)?.value;
    return { ...defaultAssumptions, ...parseJson<Partial<AnalysisAssumptions>>(raw, {}) };
  }

  private saveAnalysisAssumptions(payload: Record<string, unknown>): Record<string, unknown> {
    const body = objectValue(payload.body);
    const money = (value: unknown, field: string): number | null => value === null || value === '' || value === undefined ? null : optionalMoney(value, field) ?? null;
    const ratio = rangeValue;
    const current = this.analysisAssumptions();
    const next: AnalysisAssumptions = {
      avgRetainer: 'avgRetainer' in body ? money(body.avgRetainer, '평균 착수금') : current.avgRetainer,
      avgContingency: 'avgContingency' in body ? money(body.avgContingency, '평균 성공보수') : current.avgContingency,
      targetAcquisitionShare: 'targetAcquisitionShare' in body ? ratio(body.targetAcquisitionShare, '획득비 목표 비율', 0.01, 0.5) : current.targetAcquisitionShare,
      clickToInquiry: 'clickToInquiry' in body ? (body.clickToInquiry === null || body.clickToInquiry === '' ? null : ratio(body.clickToInquiry, '클릭→문의 전환율', 0, 1)) : current.clickToInquiry,
      engagePriorMean: 'engagePriorMean' in body ? ratio(body.engagePriorMean, '착수율 사전값', 0.01, 0.99) : current.engagePriorMean,
      engagePriorStrength: 'engagePriorStrength' in body ? ratio(body.engagePriorStrength, '사전값 강도', 1, 200) : current.engagePriorStrength
    };
    this.transaction(() => {
      this.db.prepare("INSERT INTO local_meta(key,value) VALUES('analysis_assumptions',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(next));
      this.audit('analysis.assumptions_saved', 'local_meta', 'analysis_assumptions');
    });
    return next;
  }

  private salesAnalytics(_payload: Record<string, unknown>): Record<string, unknown> {
    const now = new Date();
    const records = this.salesRecords();
    const assumptions = this.analysisAssumptions();
    const open = records.filter((item) => OPEN_STATUSES.has(item.status));
    const lost = records.filter((item) => LOST_STATUSES.has(item.status));
    const converted = records.filter((item) => item.converted);
    // ① 코호트 — 접수 달로 묶는다. 아직 열린 문의는 실패로 세지 않는다(끝난 건만 분모에 넣은 비율을 따로 둔다).
    const cohortMap = new Map<string, { n: number; consulted: number; converted: number; open: number; lost: number }>();
    for (const item of records) {
      const month = kstMonthKey(item.receivedAt) ?? '미상';
      const cell = cohortMap.get(month) ?? { n: 0, consulted: 0, converted: 0, open: 0, lost: 0 };
      cell.n++; if (item.consulted) cell.consulted++; if (item.converted) cell.converted++; if (OPEN_STATUSES.has(item.status)) cell.open++; if (LOST_STATUSES.has(item.status)) cell.lost++;
      cohortMap.set(month, cell);
    }
    const cohorts = [...cohortMap.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([month, cell]) => ({
      month, ...cell, consultRate: stats.wilson(cell.consulted, cell.n), convertRate: stats.wilson(cell.converted, cell.n), convertOfResolved: stats.wilson(cell.converted, cell.n - cell.open)
    }));
    // ② 단계 전환
    const consulted = records.filter((item) => item.consulted);
    const stages = {
      toConsult: stats.wilson(consulted.length, records.length),
      toConvert: stats.wilson(converted.length, consulted.length),
      overall: stats.wilson(converted.length, records.length),
      overallResolved: stats.wilson(converted.length, records.length - open.length)
    };
    // ③ 응답 속도 — 접수 → 첫 회신(시간)
    const hours = records.map((item) => stats.hoursBetween(item.receivedAt, item.firstResponseAt)).filter((value): value is number => value !== null);
    const speed = {
      n: hours.length, missing: records.length - hours.length, median: stats.quantile(hours, 0.5), p90: stats.quantile(hours, 0.9), box: stats.boxSummary(hours),
      within1h: stats.wilson(hours.filter((value) => value <= 1).length, hours.length), within24h: stats.wilson(hours.filter((value) => value <= 24).length, hours.length),
      bins: stats.histogram(hours, [1, 24, 72], ['1시간 안', '1~24시간', '1~3일', '3일 넘게'])
    };
    // ④ 파이프라인 — 열린 문의의 나이와 방치
    const items = open.map((item) => {
      const age = stats.daysBetween(item.receivedAt, now) ?? 0;
      const overdue = item.nextContactAt ? new Date(item.nextContactAt).getTime() < now.getTime() : false;
      return { id: item.id, name: item.name, source: item.source, status: item.status, ageDays: Math.round(age * 10) / 10, nextContactAt: item.nextContactAt, overdue, stale: !item.nextContactAt && age >= 3, responded: Boolean(item.firstResponseAt) };
    }).sort((left, right) => right.ageDays - left.ageDays);
    const byStatus = [...OPEN_STATUSES].map((status) => ({ status, count: open.filter((item) => item.status === status).length }));
    // ⑤ 놓친 이유
    const lostReasons = stats.pareto([...LOST_REASONS, '미기록'].map((label) => ({ label, count: lost.filter((item) => (item.lostReason ?? '미기록') === label).length })));
    // ⑥ 파이프라인 속도 — 착수율(당겨 잡은 값) × 평균 착수금 × 열린 건 ÷ 주기(접수→착수 중앙값)
    const overallPrior = stats.fitBetaPrior([], { mean: assumptions.engagePriorMean, strength: assumptions.engagePriorStrength });
    const winRate = stats.shrink(converted.length, records.length - open.length, overallPrior);
    const cycleDays = stats.quantile(converted.map((item) => item.convertedAt ? stats.daysBetween(item.receivedAt, item.convertedAt) : null).filter((value): value is number => value !== null), 0.5);
    const money = this.caseMoneyAll();
    const withFee = money.filter((item) => item.money.hasFee);
    const avgFromCases = withFee.length ? withFee.reduce((sum, item) => sum + item.money.retainerDue, 0) / withFee.length : null;
    const avgValue = avgFromCases ?? assumptions.avgRetainer;
    return {
      generatedAt: now.toISOString(), total: records.length, open: open.length, lost: lost.length, converted: converted.length,
      cohorts, stages, speed, pipeline: { byStatus, items: items.slice(0, 40) }, lostReasons, lostReasonOptions: LOST_REASONS,
      bySource: this.groupConversions(records, (item) => item.source, assumptions),
      byKeyword: this.groupConversions(records, (item) => item.keyword, assumptions),
      byCampaign: this.groupConversions(records, (item) => item.campaign, assumptions),
      velocity: {
        open: open.length, winRate, avgValue, avgValueSource: avgFromCases !== null ? 'cases' : assumptions.avgRetainer !== null ? 'assumption' : null,
        cycleDays, value: stats.pipelineVelocity(open.length, winRate, avgValue, cycleDays)
      },
      reference: { speed: 'Clio Legal Trends 2024 — 1시간 안에 응답한 문의가 24시간 넘어 응답한 문의보다 유효 문의가 될 가능성이 약 7배' }
    };
  }

  private caseMoney(fee: CaseFee | undefined, payments: Record<string, unknown>[]): CaseMoney {
    const retainerDue = withVat(fee?.retainer, fee?.vatOnRetainer);
    const contingencyAgreed = withVat(fee?.contingency, fee?.vatOnContingency);
    let retainerPaid = 0; let contingencyPaid = 0; let refunded = 0;
    for (const row of payments) {
      const amount = Number(row.amount ?? 0);
      const toContingency = String(row.kind) === '성공보수';
      if (String(row.direction) === 'refund') { refunded += amount; if (toContingency) contingencyPaid -= amount; else retainerPaid -= amount; }
      else if (toContingency) contingencyPaid += amount; else retainerPaid += amount;
    }
    return { retainerDue, contingencyAgreed, retainerPaid, contingencyPaid, refunded, outstanding: Math.max(0, retainerDue - retainerPaid), hasFee: retainerDue > 0 || contingencyAgreed > 0 };
  }

  private caseMoneyAll(): Array<{ row: Record<string, unknown>; fee: CaseFee | undefined; money: CaseMoney; title: string }> {
    const cases = this.db.prepare('SELECT * FROM case_record WHERE deleted_at IS NULL').all() as Record<string, unknown>[];
    const payments = this.db.prepare('SELECT * FROM payment WHERE deleted_at IS NULL').all() as Record<string, unknown>[];
    return cases.map((row) => {
      const value = this.decrypt<PrivateCase>(row.private_enc, `case|${row.case_id}|private`);
      return { row, fee: value.fee, title: value.title, money: this.caseMoney(value.fee, payments.filter((payment) => payment.case_id === row.case_id)) };
    });
  }

  private payments(payload: Record<string, unknown>): Record<string, unknown> {
    const caseId = requiredString(payload.caseId, '사건 ID');
    const row = this.db.prepare('SELECT * FROM case_record WHERE case_id=? AND deleted_at IS NULL').get(caseId) as Record<string, unknown> | undefined;
    if (!row) throw new LocalVaultError('NOT_FOUND', '사건을 찾지 못했습니다.');
    const rows = this.db.prepare('SELECT * FROM payment WHERE case_id=? AND deleted_at IS NULL ORDER BY paid_at DESC, created_at DESC').all(caseId) as Record<string, unknown>[];
    const value = this.decrypt<PrivateCase>(row.private_enc, `case|${caseId}|private`);
    return {
      items: rows.map((payment) => ({
        paymentId: payment.payment_id, direction: payment.direction, kind: payment.kind, amount: Number(payment.amount), paidAt: payment.paid_at,
        memo: payment.memo_enc ? this.decrypt<{ memo: string }>(payment.memo_enc, `payment|${payment.payment_id}|memo`).memo : null
      })),
      summary: this.caseMoney(value.fee, rows), kinds: PAYMENT_KINDS
    };
  }

  private savePayment(payload: Record<string, unknown>): Record<string, unknown> {
    const caseId = requiredString(payload.caseId, '사건 ID'); const body = objectValue(payload.body);
    if (!this.db.prepare('SELECT 1 FROM case_record WHERE case_id=? AND deleted_at IS NULL').get(caseId)) throw new LocalVaultError('NOT_FOUND', '사건을 찾지 못했습니다.');
    const kind = requiredString(body.kind, '구분', 20);
    if (!(PAYMENT_KINDS as readonly string[]).includes(kind)) throw new LocalVaultError('VALIDATION_FAILED', '구분을 목록에서 골라 주세요.');
    const amount = optionalMoney(body.amount, '금액');
    if (!amount || amount <= 0) throw new LocalVaultError('VALIDATION_FAILED', '금액을 0보다 크게 적어 주세요.');
    const direction = body.direction === 'refund' ? 'refund' : 'in';
    const paidAt = parseReceivedAt(body.paidAt) ?? nowIso();
    const memo = optionalString(body.memo, 500);
    const id = randomUUID(); const at = nowIso();
    this.transaction(() => {
      this.db.prepare('INSERT INTO payment(payment_id,case_id,direction,kind,amount,paid_at,memo_enc,created_at) VALUES(?,?,?,?,?,?,?,?)')
        .run(id, caseId, direction, kind, Math.round(amount), paidAt, memo ? this.encrypt({ memo }, `payment|${id}|memo`) : null, at);
      this.audit(direction === 'refund' ? 'payment.refunded' : 'payment.received', 'case_record', caseId);
    });
    return { paymentId: id };
  }

  private deletePayment(payload: Record<string, unknown>): Record<string, unknown> {
    const id = requiredString(payload.id, '수납 ID'); const reason = requiredString(objectValue(payload.body).reason, '삭제 사유', 500);
    const row = this.db.prepare('SELECT case_id FROM payment WHERE payment_id=? AND deleted_at IS NULL').get(id) as Record<string, unknown> | undefined;
    if (!row) throw new LocalVaultError('NOT_FOUND', '지울 수납 기록을 찾지 못했습니다.');
    this.transaction(() => {
      this.db.prepare('UPDATE payment SET deleted_at=?,delete_reason=? WHERE payment_id=?').run(nowIso(), reason, id);
      this.audit('payment.deleted', 'case_record', String(row.case_id), reason);
    });
    return { paymentId: id, deleted: true };
  }

  /** 마케팅 기준값. 없는 칸은 기본값으로 채워 읽는다. */
  private marketingLimits(): MarketingLimits {
    const raw = (this.db.prepare("SELECT value FROM local_meta WHERE key='marketing_limits'").get() as Record<string, unknown> | undefined)?.value;
    const limits = { ...defaultLimits, ...parseJson<Partial<MarketingLimits>>(raw, {}) };
    // 옛 기본값 30 이 저장돼 있고 사무소가 그 칸을 손댄 적이 없으면 새 기본값을 쓴다.
    // 30 은 상세 팝업 몇 번에 잠기는 값이었다(2026-09-13). 직접 바꾼 값(이력 있음)은 존중한다.
    if (limits.keywordLookupsPerDay === 30) {
      const touched = this.db.prepare("SELECT 1 FROM marketing_limit_log WHERE field='keywordLookupsPerDay' LIMIT 1").get();
      if (!touched) limits.keywordLookupsPerDay = defaultLimits.keywordLookupsPerDay;
    }
    return limits;
  }

  /**
   * 기준값을 고친다. 덮어쓰되 **바뀐 칸마다 이력을 남긴다.**
   * 지난달 성과를 읽으려면 그때 상한이 얼마였는지 알아야 한다.
   */
  private saveMarketingLimits(payload: Record<string, unknown>): Record<string, unknown> {
    const body = objectValue(payload.body);
    const reason = optionalString(body.reason, 300) ?? null;
    const current = this.marketingLimits();
    const money = moneyInRange;
    const ratio = rangeValue;
    const count = (value: unknown, field: string, low: number, high: number): number => {
      const number = Number(value);
      if (!Number.isInteger(number) || number < low || number > high) throw new LocalVaultError('VALIDATION_FAILED', `${field}는 ${low}~${high} 사이 정수로 적어 주세요.`);
      return number;
    };
    const next: MarketingLimits = {
      monthlyBudget: 'monthlyBudget' in body ? money(body.monthlyBudget, '월 마케팅 예산', 100_000_000) : current.monthlyBudget,
      maxBid: 'maxBid' in body ? money(body.maxBid, '입찰가 상한', 1_000_000) : current.maxBid,
      maxMonthCost: 'maxMonthCost' in body ? money(body.maxMonthCost, '월 최대비용', 100_000_000) : current.maxMonthCost,
      maxDailyBudget: 'maxDailyBudget' in body ? ((): number => {
        const value = money(body.maxDailyBudget, '하루 최대', 10_000_000);
        if (value < 70 || value % 10) throw new LocalVaultError('VALIDATION_FAILED', '하루 최대는 70원 이상, 10원 단위로 적어 주세요(네이버 하루 예산 규칙).');
        return value;
      })() : current.maxDailyBudget,
      adPeriodDays: 'adPeriodDays' in body ? count(body.adPeriodDays, '광고 기간(일)', 1, 365) : current.adPeriodDays,
      adPeriodStart: 'adPeriodStart' in body ? ((): string | null => {
        const value = String(body.adPeriodStart ?? '').trim();
        if (!value) return null;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00`))) throw new LocalVaultError('VALIDATION_FAILED', '광고 시작일은 2026-09-28 모양으로 적어 주세요.');
        return value;
      })() : current.adPeriodStart,
      adPeriodBudget: 'adPeriodBudget' in body ? (body.adPeriodBudget === null || body.adPeriodBudget === '' ? null : money(body.adPeriodBudget, '기간 총 한도', 100_000_000)) : current.adPeriodBudget,
      // 세 칸을 모두 직접 보냈을 때만 확정한다 — 한 칸만 고친 저장은 「사무소가 한도를 봤다」가 아니다.
      adLimitsConfirmedAt: body.confirmAdLimits === true
        ? ((): string => {
          const missing = (['maxDailyBudget', 'maxBid', 'maxMonthCost'] as const).filter((field) => !(field in body));
          if (missing.length) throw new LocalVaultError('VALIDATION_FAILED', '광고 한도를 정하려면 하루 최대·클릭 한 번 최대·한 달 최대를 모두 넣어 주세요.');
          return nowIso();
        })()
        : current.adLimitsConfirmedAt,
      bidBasis: 'bidBasis' in body ? ((): MarketingLimits['bidBasis'] => {
        const value = String(body.bidBasis ?? '');
        if (value !== '진입가' && value !== '하루진입가' && value !== '막차가') throw new LocalVaultError('VALIDATION_FAILED', '입찰 기준은 진입가·하루진입가·막차가 중에서 고르세요.');
        return value;
      })() : current.bidBasis,
      exploreShare: 'exploreShare' in body ? ratio(body.exploreShare, '탐색 비율', 0, 0.8) : current.exploreShare,
      concentration: 'concentration' in body ? ratio(body.concentration, '집중 지수', 0.5, 4) : current.concentration,
      moveRate: 'moveRate' in body ? ratio(body.moveRate, '이동률', 0.05, 1) : current.moveRate,
      minShare: 'minShare' in body ? ratio(body.minShare, '최소 잔류 비율', 0, 0.3) : current.minShare,
      fixedMarketingCost: 'fixedMarketingCost' in body ? money(body.fixedMarketingCost, '마케팅 고정비', 100_000_000) : current.fixedMarketingCost,
      officeFixedCost: 'officeFixedCost' in body ? (body.officeFixedCost === null || body.officeFixedCost === '' ? null : money(body.officeFixedCost, '사무소 고정비', 100_000_000)) : current.officeFixedCost,
      reserveMonths: 'reserveMonths' in body ? ratio(body.reserveMonths, '유보 목표 개월', 0, 24) : current.reserveMonths,
      reserveNow: 'reserveNow' in body ? (body.reserveNow === null || body.reserveNow === '' ? null : money(body.reserveNow, '현재 유보', 10_000_000_000)) : current.reserveNow,
      blogHoursPerWeek: 'blogHoursPerWeek' in body ? ratio(body.blogHoursPerWeek, '주당 블로그 시간', 0, 40) : current.blogHoursPerWeek,
      kinAnswersPerWeek: 'kinAnswersPerWeek' in body ? count(body.kinAnswersPerWeek, '주당 지식iN 답변', 0, 200) : current.kinAnswersPerWeek,
      kinFewAnswerMax: 'kinFewAnswerMax' in body ? count(body.kinFewAnswerMax, '답변 적은 글 기준', 1, 50) : current.kinFewAnswerMax,
      keywordCacheHours: 'keywordCacheHours' in body ? count(body.keywordCacheHours, '키워드 보관 시간', 1, 720) : current.keywordCacheHours,
      keywordLookupsPerDay: 'keywordLookupsPerDay' in body ? count(body.keywordLookupsPerDay, '하루 조회 상한', 1, 1000) : current.keywordLookupsPerDay
    };
    // 🔴 두 겹 상한을 스스로 풀지 못하게 한다. 입찰가 상한은 오타 방어이고, 돈을 실제로 막는 것은 월 최대비용이다.
    if (next.maxMonthCost > 0 && next.monthlyBudget > next.maxMonthCost) {
      throw new LocalVaultError('VALIDATION_FAILED', '월 예산이 월 최대비용보다 큽니다. 최대비용을 먼저 올려 주세요.');
    }
    // 하루 최대로 한 달 내내 써도 월 최대비용 안이어야 한다 — 엔진 관문(`adaccount._check_daily`)과 같은 식(30.4일).
    // 기간 총 한도 — 하루 최대로 기간 내내 써도 그 안이어야 한다(엔진 `adaccount._check_daily` 와 같은 식).
    if (next.adPeriodBudget !== null && next.maxDailyBudget * next.adPeriodDays > next.adPeriodBudget
      && (next.maxDailyBudget !== current.maxDailyBudget || next.adPeriodBudget !== current.adPeriodBudget || next.adPeriodDays !== current.adPeriodDays)) {
      throw new LocalVaultError('VALIDATION_FAILED', `하루 최대 ${next.maxDailyBudget.toLocaleString('ko-KR')}원으로 ${next.adPeriodDays}일을 쓰면 ${(next.maxDailyBudget * next.adPeriodDays).toLocaleString('ko-KR')}원이라 기간 총 한도 ${next.adPeriodBudget.toLocaleString('ko-KR')}원을 넘습니다.`);
    }
    // 두 칸 중 하나가 **바뀔 때만** 본다 — 예전에 한 달 최대를 낮게 저장해 둔 사무소가 다른 칸을 고치다 막히면 안 된다.
    if ((next.maxDailyBudget !== current.maxDailyBudget || next.maxMonthCost !== current.maxMonthCost) && next.maxMonthCost > 0 && Math.floor(next.maxDailyBudget * 30.4) > next.maxMonthCost) {
      throw new LocalVaultError('VALIDATION_FAILED', `하루 최대 ${next.maxDailyBudget.toLocaleString('ko-KR')}원으로 한 달(30.4일)을 쓰면 약 ${Math.floor(next.maxDailyBudget * 30.4).toLocaleString('ko-KR')}원이라 한 달 최대 ${next.maxMonthCost.toLocaleString('ko-KR')}원을 넘습니다. 한 달 최대를 함께 올리거나 하루 최대를 낮춰 주세요.`);
    }
    const at = nowIso();
    const changes: Array<{ field: string; before: unknown; after: unknown }> = [];
    for (const key of Object.keys(next) as Array<keyof MarketingLimits>) {
      if (current[key] !== next[key]) changes.push({ field: key, before: current[key], after: next[key] });
    }
    this.transaction(() => {
      this.db.prepare("INSERT INTO local_meta(key,value) VALUES('marketing_limits',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(next));
      const write = this.db.prepare('INSERT INTO marketing_limit_log(log_id,changed_at,actor,field,before_value,after_value,reason) VALUES(?,?,?,?,?,?,?)');
      for (const change of changes) {
        write.run(randomUUID(), at, ownerName, change.field, change.before === null ? null : String(change.before), String(change.after), reason);
      }
      if (changes.length) this.audit('marketing.limits_saved', 'local_meta', 'marketing_limits');
    });
    return { ...next, changed: changes.length, changedAt: at };
  }

  /** 기준값이 언제 어떻게 바뀌었나. 성과를 읽을 때 함께 본다. */
  /**
   * 권고 한 건을 받는다. **여덟 칸이 다 차야 저장한다.**
   *
   * 「상한을 올리세요」만 있는 권고는 채택 여부를 판단할 수 없다. 무엇을 보고
   * 그렇게 말하는지, 틀렸다면 어떻게 아는지까지 함께 받는다. 한 칸이라도 비면
   * 저장하지 않고 무엇이 없는지 말한다 — 조용히 반쪽짜리를 남기지 않는다.
   */
  private saveLimitAdvice(payload: Record<string, unknown>): Record<string, unknown> {
    const body = objectValue(payload.body);
    const limits = this.marketingLimits() as unknown as Record<string, unknown>;
    const field = requiredString(body.field, '대상값', 60);
    if (!(field in limits)) throw new LocalVaultError('VALIDATION_FAILED', `기준값에 없는 칸입니다: ${field}`);
    const text = (value: unknown, label: string, max = 600): string => {
      const found = optionalString(value, max) ?? '';
      if (!found.trim()) throw new LocalVaultError('VALIDATION_FAILED', `${label} 칸이 비어 있습니다. 여덟 칸을 모두 채워야 권고로 올립니다.`);
      return found.trim();
    };
    const sample = Number(body.sampleSize);
    if (!Number.isInteger(sample) || sample < 0) throw new LocalVaultError('VALIDATION_FAILED', '표본 수를 정수로 적어 주세요.');
    const row = {
      adviceId: randomUUID(), createdAt: nowIso(), field,
      currentValue: String(limits[field] ?? ''),
      suggestedValue: text(body.suggestedValue, '권고값', 200),
      evidence: text(body.evidence, '근거자료'),
      calculation: text(body.calculation, '계산'),
      confidence: text(body.confidence, '확신도'),
      counter: text(body.counter, '반대근거'),
      revisit: text(body.revisit, '재검토 시점', 200),
      sampleSize: sample
    };
    this.transaction(() => {
      this.db.prepare(`INSERT INTO limit_advice(advice_id,created_at,field,current_value,suggested_value,evidence,calculation,confidence,counter,revisit,sample_size)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(row.adviceId, row.createdAt, row.field, row.currentValue, row.suggestedValue,
        row.evidence, row.calculation, row.confidence, row.counter, row.revisit, row.sampleSize);
      this.audit('marketing.advice_created', 'limit_advice', row.adviceId);
    });
    return row;
  }

  /** 권고 목록. 기본은 아직 답하지 않은 것만 — 화면이 밀린 카드를 먼저 보여 준다. */
  private limitAdvice(payload: Record<string, unknown>): Record<string, unknown> {
    const decision = optionalString(payload.decision, 20) ?? 'pending';
    const limit = Math.min(Math.max(Number(payload.limit ?? 20) || 20, 1), 200);
    const rows = decision === 'all'
      ? this.db.prepare('SELECT * FROM limit_advice ORDER BY created_at DESC LIMIT ?').all(limit) as Record<string, unknown>[]
      : this.db.prepare('SELECT * FROM limit_advice WHERE decision=? ORDER BY created_at DESC LIMIT ?').all(decision, limit) as Record<string, unknown>[];
    return { items: rows, limits: this.marketingLimits() };
  }

  /**
   * 권고를 채택하거나 기각한다. **채택해도 값을 여기서 바꾸지 않는다** —
   * 기준값 저장은 사람이 누르는 한 통로뿐이다. 여기서는 결말만 적는다.
   */
  private decideLimitAdvice(payload: Record<string, unknown>): Record<string, unknown> {
    const id = requiredString(payload.id, '권고 ID');
    const decision = requiredString(payload.decision, '판정', 20);
    if (decision !== 'accepted' && decision !== 'rejected') throw new LocalVaultError('VALIDATION_FAILED', '채택 또는 기각만 적을 수 있습니다.');
    const reason = optionalString(payload.reason, 300) ?? null;
    if (decision === 'rejected' && !reason) throw new LocalVaultError('VALIDATION_FAILED', '기각 사유를 적어 주세요. 다음 권고 때 같은 말을 되풀이하지 않기 위해 씁니다.');
    const at = nowIso();
    const result = this.db.prepare("UPDATE limit_advice SET decision=?, decided_at=?, decided_reason=? WHERE advice_id=? AND decision='pending'")
      .run(decision, at, reason, id);
    if (Number(result.changes ?? 0) < 1) throw new LocalVaultError('NOT_FOUND', '이미 답한 권고이거나 찾을 수 없습니다.');
    this.audit(`marketing.advice_${decision}`, 'limit_advice', id);
    return { adviceId: id, decision, decidedAt: at, reason };
  }

  private marketingLimitHistory(payload: Record<string, unknown>): Record<string, unknown> {
    const limit = Math.min(Math.max(Number(payload.limit ?? 50) || 50, 1), 500);
    const rows = this.db.prepare('SELECT changed_at, actor, field, before_value, after_value, reason FROM marketing_limit_log ORDER BY changed_at DESC, rowid DESC LIMIT ?').all(limit) as Record<string, unknown>[];
    return { items: rows, current: this.marketingLimits() };
  }

  /**
   * 이번 달 매체 배분 제안.
   *
   * 성과(문의·착수)는 `marketingAnalytics` 가 이미 센다. 여기서는 그 값에
   * **전환율 하한**과 지난달 지출·최소 단위를 붙여 `allocateBudget` 에 넘긴다.
   * 계산은 순수 함수에 두어 시험할 수 있게 하고, 금고는 자료를 모으는 일만 한다.
   *
   * 🔴 상담 1건 가치를 모르면 효율을 지어내지 않는다. 대신 **문의당 비용**으로 순위를 매긴다
   *    — 그래서 비용을 적은 매체는 가치가 없어도 균등(n빵)에서 빠진다. 비용도 문의도 없는
   *    매체만 탐색으로 가고, 탐색 안에서도 문의 실적과 매체 사전값(CHANNEL_PRIOR)으로 가중한다.
   *
   * 🔴 `overrides` 는 **실험용이라 저장하지 않는다**(계약 §12.2). 화면의 슬라이더가
   *    「이 값이면 어떻게 나뉘나」를 물어보는 통로다. 기준값을 실제로 바꾸는 길은
   *    `saveMarketingLimits` 하나뿐이라야 이력이 남는다 — 여기서 저장하면 그 이력이 끊긴다.
   *    돌려주는 `limits` 는 **이번 계산에 실제로 쓴 값**이라 막대와 숫자가 어긋나지 않는다.
   */
  private budgetPlan(payload: Record<string, unknown>): Record<string, unknown> {
    const stored = this.marketingLimits();
    const overrides = objectValue(payload.overrides);
    // 범위는 `saveMarketingLimits` 와 같다. 저장하지 않는다고 해서 아무 값이나 받으면
    // 화면이 저장 못 할 배분을 보여 주게 된다.
    const ratio = rangeValue;
    const money = moneyInRange;
    const limits: MarketingLimits = {
      ...stored,
      monthlyBudget: 'monthlyBudget' in overrides ? money(overrides.monthlyBudget, '월 마케팅 예산', 100_000_000) : stored.monthlyBudget,
      exploreShare: 'exploreShare' in overrides ? ratio(overrides.exploreShare, '탐색 비율', 0, 0.8) : stored.exploreShare,
      moveRate: 'moveRate' in overrides ? ratio(overrides.moveRate, '이동률', 0.05, 1) : stored.moveRate
    };
    // 「같은 값을 넣었다」와 「안 넣었다」는 다르다 — 화면은 실험 중인지를 이 깃발로 안다.
    const overridesApplied = ['monthlyBudget', 'exploreShare', 'moveRate'].some((field) => field in overrides);
    const assumptions = this.analysisAssumptions();
    const days = Math.max(0, Math.round(Number(payload.days ?? 90)) || 0);
    const marketing = this.marketingAnalytics({ days, adSpend: payload.adSpend ?? 0 }) as {
      sources: Array<{ name: string; n: number; converted: number; cost: number | null; cpl: number | null; rate: { low: number }; }>;
    };
    const grouped = this.groupConversions(this.salesRecords(), (item) => item.source, assumptions);
    const undecidedBy = new Map(grouped.rows.map((row) => [row.name, row.undecided] as const));

    // 지난달 실제 지출. 옮길 수 있는 폭(이동률)을 재는 기준이다.
    // 🔴 30일 빼기로 구하면 달 경계에서 틀린다 — 3월 31일의 30일 전은 3월 1일이라 이번 달이 나온다.
    //    달력상 전월을 직접 만든다(KST 기준).
    const nowKst = new Date(Date.now() + 9 * 3_600_000);
    const lastMonthKey = `${nowKst.getUTCFullYear()}-${String(nowKst.getUTCMonth()).padStart(2, '0')}` === `${nowKst.getUTCFullYear()}-00`
      ? `${nowKst.getUTCFullYear() - 1}-12`
      : `${nowKst.getUTCFullYear()}-${String(nowKst.getUTCMonth()).padStart(2, '0')}`;
    const lastMonth = new Map<string, number>();
    for (const row of this.db.prepare('SELECT source, amount FROM channel_cost WHERE month=?').all(lastMonthKey) as Record<string, unknown>[]) {
      lastMonth.set(String(row.source), Number(row.amount ?? 0));
    }

    // 상담 1건 기대가치. 이 사무소는 착수금이 없어 성공보수만으로 계산한다.
    const consultValue = assumptions.avgContingency === null ? null
      : Math.round(assumptions.avgContingency * (grouped.prior.mean ?? 0));

    // 🔴 문의가 없으면 성과 표가 비어 배분도 빈 채로 끝난다. 그러면 화면이 「배분할 매체가 없다」만
    //    말하게 되는데, 사무소가 알아야 하는 것은 「아직 아무 매체도 켜지 않았다」와 그래서 얼마씩
    //    시험해 볼 수 있는지다. 그래서 후보 매체를 항상 깔아 둔다 — 어떤 매체가 후보인지는
    //    계산이 아니라 사무소 사정이라 금고가 정한다.
    const candidates = new Map<string, { n: number; converted: number; cost: number | null; cpl: number | null; low: number }>();
    for (const name of Object.keys(CHANNEL_MIN_UNIT)) candidates.set(name, { n: 0, converted: 0, cost: null, cpl: null, low: 0 });
    for (const row of marketing.sources) {
      // 광고로 살 수 없는 경로는 배분하지 않는다. 성과 비교는 마케팅 분석 표가 따로 한다.
      if (!PAID_CHANNELS.has(row.name)) continue;
      candidates.set(row.name, { n: row.n, converted: row.converted, cost: row.cost, cpl: row.cpl, low: row.rate?.low ?? 0 });
    }
    const sources = [...candidates.entries()].map(([name, cell]) => ({ name, ...cell }));

    const inputs = sources.map((row) => ({
      name: row.name,
      n: row.n,
      converted: row.converted,
      floor: row.low,
      undecided: undecidedBy.get(row.name) ?? row.n === 0,
      lastMonth: lastMonth.get(row.name) ?? 0,
      cpl: row.cpl,
      // 비용은 cpl 과 따로 넘긴다 — 문의당 비용을 전체 평균 쪽으로 당기려면 문의 수와 지출이
      // 각각 필요하다(cpl 은 이미 나눈 값이라 표본 크기를 잃는다).
      cost: row.cost,
      prior: CHANNEL_PRIOR[row.name] ?? DEFAULT_CHANNEL_PRIOR,
      minUnit: CHANNEL_MIN_UNIT[row.name] ?? DEFAULT_MIN_UNIT,
      enabled: true
    }));
    const plan = stats.allocateBudget(inputs, {
      total: limits.monthlyBudget, exploreShare: limits.exploreShare, concentration: limits.concentration,
      moveRate: limits.moveRate, minShare: limits.minShare, consultValue,
      // 문의당 비용을 당길 때 쓰는 강도. 착수율 수축과 같은 값을 쓴다 — 설정 한 칸이 두 곳을
      // 같이 움직여야 화면의 「사전값 강도」가 거짓말을 하지 않는다.
      priorStrength: assumptions.engagePriorStrength
    });
    return {
      ...plan, days, lastMonthKey, consultValue,
      assumptionsNeeded: consultValue === null ? ['평균 성공보수'] : [],
      limits, overridesApplied
    };
  }

  private channelCosts(): Record<string, unknown> {
    return { items: this.db.prepare('SELECT month,source,amount,updated_at FROM channel_cost ORDER BY month DESC, source').all() };
  }

  private saveChannelCost(payload: Record<string, unknown>): Record<string, unknown> {
    const body = objectValue(payload.body);
    const month = requiredString(body.month, '달', 7);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new LocalVaultError('VALIDATION_FAILED', '달은 2026-09 처럼 적어 주세요.');
    const source = requiredString(body.source, '유입 경로', 40);
    const amount = optionalMoney(body.amount, '비용') ?? 0;
    this.transaction(() => {
      if (amount <= 0) this.db.prepare('DELETE FROM channel_cost WHERE month=? AND source=?').run(month, source);
      else this.db.prepare('INSERT INTO channel_cost(month,source,amount,updated_at) VALUES(?,?,?,?) ON CONFLICT(month,source) DO UPDATE SET amount=excluded.amount,updated_at=excluded.updated_at').run(month, source, Math.round(amount), nowIso());
      this.audit('channel_cost.saved', 'channel_cost', `${month}:${source}`);
    });
    return { month, source, amount: amount > 0 ? Math.round(amount) : 0 };
  }

  // ── 플레이스 주간 기록 ───────────────────────────────────────
  // 스마트플레이스는 공개 통계 API 가 없다(2026-09-13 조사). 그래서 사무소가 주 단위로
  // 옮겨 적고, 우리는 그 줄을 추이·회귀로 읽는다. 빠진 주를 세어 「몇 주 밀렸다」고 말한다.

  private placeWeekly(): Record<string, unknown> {
    const items = this.db.prepare('SELECT * FROM place_weekly ORDER BY week_start DESC').all() as Record<string, unknown>[];
    const filled = new Set(items.map((row) => String(row.week_start)));
    // 이번 주는 아직 끝나지 않았다. 지난 월요일부터 8주를 센다.
    const lastMonday = weekShift(mondayOf(localDayKeyOf(new Date())), 1);
    let missingWeeks = 0;
    for (let back = 0; back < 8; back++) if (!filled.has(weekShift(lastMonday, back))) missingWeeks += 1;

    const ordered = [...items].reverse();
    const number = (row: Record<string, unknown>, key: string): number => Number(row[key] ?? 0) || 0;
    const reviewsOf = (row: Record<string, unknown>): number => number(row, 'new_reviews') + number(row, 'photo_reviews');
    const series = {
      weeks: ordered.map((row) => String(row.week_start)),
      views: ordered.map((row) => number(row, 'views')),
      calls: ordered.map((row) => number(row, 'calls')),
      directions: ordered.map((row) => number(row, 'directions')),
      saves: ordered.map((row) => number(row, 'saves')),
      // 리뷰는 글 리뷰와 사진 리뷰를 합한 그 주의 새 리뷰 수다.
      reviews: ordered.map(reviewsOf)
    };
    // 그 주의 새 리뷰(x) 와 그 주의 전화(y). 서로 다른 x 가 셋 미만이면 식을 내지 않는다.
    const fit = stats.linearFit(ordered.map((row) => [reviewsOf(row), number(row, 'calls')] as const));
    return {
      items, latest: items[0] ?? null, missingWeeks, series,
      reviewCallFit: fit ? { n: fit.n, slope: fit.slope, intercept: fit.intercept, r2: fit.r2 } : null,
      reference: PLACE_REFERENCE
    };
  }

  private savePlaceWeekly(payload: Record<string, unknown>): Record<string, unknown> {
    const body = objectValue(payload.body);
    const weekStart = mondayOf(body.week_start ?? body.weekStart);
    const row = {
      week_start: weekStart,
      views: countValue(body.views, '조회'),
      saves: countValue(body.saves, '저장'),
      directions: countValue(body.directions, '길찾기'),
      calls: countValue(body.calls, '전화'),
      new_reviews: countValue(body.new_reviews ?? body.newReviews, '새 리뷰'),
      photo_reviews: countValue(body.photo_reviews ?? body.photoReviews, '사진 리뷰'),
      posts: countValue(body.posts, '소식 글'),
      top_keywords: optionalString(body.top_keywords ?? body.topKeywords, 500) ?? null,
      note: optionalString(body.note, 1000) ?? null,
      updated_at: nowIso()
    };
    this.transaction(() => {
      this.db.prepare(`INSERT INTO place_weekly(week_start,views,saves,directions,calls,new_reviews,photo_reviews,posts,top_keywords,note,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(week_start) DO UPDATE SET views=excluded.views,saves=excluded.saves,directions=excluded.directions,
          calls=excluded.calls,new_reviews=excluded.new_reviews,photo_reviews=excluded.photo_reviews,posts=excluded.posts,
          top_keywords=excluded.top_keywords,note=excluded.note,updated_at=excluded.updated_at`)
        .run(row.week_start, row.views, row.saves, row.directions, row.calls, row.new_reviews, row.photo_reviews,
          row.posts, row.top_keywords, row.note, row.updated_at);
      this.audit('place_weekly.saved', 'place_weekly', weekStart);
    });
    return row;
  }

  private deletePlaceWeekly(payload: Record<string, unknown>): Record<string, unknown> {
    const weekStart = mondayOf(payload.week_start ?? payload.weekStart);
    const result = this.db.prepare('DELETE FROM place_weekly WHERE week_start=?').run(weekStart);
    if (Number(result.changes ?? 0) < 1) throw new LocalVaultError('NOT_FOUND', '그 주의 기록을 찾지 못했습니다.');
    this.audit('place_weekly.deleted', 'place_weekly', weekStart);
    return { deleted: true };
  }

  // ── 지역·소셜 매체 결과 ──────────────────────────────────────
  // 당근·밴드도 광고 API 가 없다. 집행 결과를 기간 단위로 받아 CTR(윌슨 구간)·CPC·CPL 을 낸다.
  // 🔴 분모가 0 이면 비율을 만들지 않는다(null). 0원·0클릭을 「0원짜리 리드」로 적지 않는다.

  private channelResults(payload: Record<string, unknown>): Record<string, unknown> {
    const channel = optionalString(payload.channel, 40);
    const rows = (channel
      ? this.db.prepare('SELECT * FROM channel_results WHERE channel=? ORDER BY period_start DESC, id').all(channel)
      : this.db.prepare('SELECT * FROM channel_results ORDER BY period_start DESC, id').all()) as Record<string, unknown>[];
    const items = rows.map((row) => {
      const spend = Number(row.spend ?? 0) || 0;
      const clicks = Number(row.clicks ?? 0) || 0;
      const leads = Number(row.leads ?? 0) || 0;
      return {
        ...row,
        ctr: stats.wilson(clicks, Number(row.impressions ?? 0) || 0),
        cpc: clicks > 0 ? Math.round(spend / clicks) : null,
        cpl: leads > 0 ? Math.round(spend / leads) : null
      };
    });
    const grouped = new Map<string, { spend: number; impressions: number; clicks: number; leads: number }>();
    for (const row of rows) {
      const name = String(row.channel);
      const cell = grouped.get(name) ?? { spend: 0, impressions: 0, clicks: 0, leads: 0 };
      cell.spend += Number(row.spend ?? 0) || 0;
      cell.impressions += Number(row.impressions ?? 0) || 0;
      cell.clicks += Number(row.clicks ?? 0) || 0;
      cell.leads += Number(row.leads ?? 0) || 0;
      grouped.set(name, cell);
    }
    const byChannel = [...grouped.entries()].map(([name, cell]) => ({
      channel: name, ...cell,
      ctr: stats.wilson(cell.clicks, cell.impressions),
      cpl: cell.leads > 0 ? Math.round(cell.spend / cell.leads) : null,
      minUnit: CHANNEL_RESULT_MIN_UNIT[name] ?? 0,
      rule: (CHANNEL_RESULT_RULES as Record<string, { note?: string; unit: string }>)[name]?.note
        ?? (name === '플레이스광고' ? 'CPC 50~5,000원, 하루 상한 100,000원' : '매체가 정한 최소 단위가 확인되지 않은 항목입니다.')
    })).sort((left, right) => right.spend - left.spend || left.channel.localeCompare(right.channel));
    return { items, byChannel, rules: CHANNEL_RESULT_RULES };
  }

  private saveChannelResult(payload: Record<string, unknown>): Record<string, unknown> {
    const body = objectValue(payload.body);
    const channel = requiredString(body.channel, '매체', 40);
    if (!(CHANNEL_RESULT_CHANNELS as readonly string[]).includes(channel)) {
      throw new LocalVaultError('VALIDATION_FAILED', `매체는 ${CHANNEL_RESULT_CHANNELS.join('·')} 중에서 고르세요.`);
    }
    const periodStart = dayString(body.period_start ?? body.periodStart, '시작일');
    const periodEnd = dayString(body.period_end ?? body.periodEnd, '종료일');
    if (periodEnd < periodStart) throw new LocalVaultError('VALIDATION_FAILED', '종료일이 시작일보다 빠릅니다.');
    const clicks = countValue(body.clicks, '클릭');
    const impressions = countValue(body.impressions, '노출');
    // 클릭이 노출보다 많을 수는 없다. 옮겨 적다 두 칸을 바꿔 넣으면 CTR 이 1을 넘는다.
    if (impressions > 0 && clicks > impressions) throw new LocalVaultError('VALIDATION_FAILED', '클릭이 노출보다 많습니다. 두 칸을 바꿔 적지 않았는지 확인해 주세요.');
    const row = {
      id: optionalString(body.id, 64) ?? randomUUID(),
      channel, period_start: periodStart, period_end: periodEnd,
      spend: optionalMoney(body.spend, '지출') ?? 0,
      impressions, clicks,
      leads: countValue(body.leads, '리드'),
      note: optionalString(body.note, 1000) ?? null,
      updated_at: nowIso()
    };
    this.transaction(() => {
      this.db.prepare(`INSERT INTO channel_results(id,channel,period_start,period_end,spend,impressions,clicks,leads,note,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET channel=excluded.channel,period_start=excluded.period_start,period_end=excluded.period_end,
          spend=excluded.spend,impressions=excluded.impressions,clicks=excluded.clicks,leads=excluded.leads,
          note=excluded.note,updated_at=excluded.updated_at`)
        .run(row.id, row.channel, row.period_start, row.period_end, row.spend, row.impressions, row.clicks, row.leads, row.note, row.updated_at);
      this.audit('channel_result.saved', 'channel_results', row.id);
    });
    return row;
  }

  private deleteChannelResult(payload: Record<string, unknown>): Record<string, unknown> {
    const id = requiredString(payload.id, '기록 ID', 64);
    const result = this.db.prepare('DELETE FROM channel_results WHERE id=?').run(id);
    if (Number(result.changes ?? 0) < 1) throw new LocalVaultError('NOT_FOUND', '그 기록을 찾지 못했습니다.');
    this.audit('channel_result.deleted', 'channel_results', id);
    return { deleted: true };
  }

  /**
   * 이번 달 예산 페이스. 「빠르게 쓰고 있나」는 남은 돈이 아니라 오늘까지 썼어야 할 돈과 견준다.
   *
   * 🔴 달력 기준이다. 30일 빼기로 구하면 달 경계에서 틀린다(budgetPlan 과 같은 이유).
   * 🔴 엔진 광고비가 데모 값이면 더하지 않는다 — 안 쓴 돈을 쓴 것으로 세면 페이스가 거짓이 된다.
   *    화면이 데모임을 알면 `adSpend:null` 로 부른다.
   */
  private budgetPacing(payload: Record<string, unknown>): Record<string, unknown> {
    const limits = this.marketingLimits();
    const nowKst = new Date(Date.now() + 9 * 3_600_000);
    const year = nowKst.getUTCFullYear();
    const monthIndex = nowKst.getUTCMonth();
    const month = `${year}-${String(monthIndex + 1).padStart(2, '0')}`;
    const daysInMonth = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
    const daysElapsed = nowKst.getUTCDate();

    const notes: string[] = [];
    const byChannel = new Map<string, number>();
    for (const row of this.db.prepare('SELECT source, amount FROM channel_cost WHERE month=?').all(month) as Record<string, unknown>[]) {
      byChannel.set(String(row.source), (byChannel.get(String(row.source)) ?? 0) + (Number(row.amount ?? 0) || 0));
    }
    // 집행 기간이 달을 걸치면 시작일이 든 달에 센다. 한 건을 두 달에 나눠 세면 합이 맞지 않는다.
    const resultRows = this.db.prepare('SELECT channel, spend FROM channel_results WHERE substr(period_start,1,7)=?').all(month) as Record<string, unknown>[];
    for (const row of resultRows) {
      byChannel.set(String(row.channel), (byChannel.get(String(row.channel)) ?? 0) + (Number(row.spend ?? 0) || 0));
    }
    if (resultRows.length) notes.push('매체 결과는 집행 시작일이 이번 달인 건만 셉니다.');

    const demoExcluded = payload.adSpend === null;
    const adSpend = demoExcluded ? 0 : Math.max(0, Math.round(Number(payload.adSpend ?? 0)) || 0);
    if (demoExcluded) notes.push('검색광고 비용은 엔진이 아직 실측이 아니라 더하지 않았습니다.');
    else if (adSpend > 0) byChannel.set('검색광고', (byChannel.get('검색광고') ?? 0) + adSpend);

    const spent = [...byChannel.values()].reduce((sum, value) => sum + value, 0);
    const paced = stats.pacing(limits.monthlyBudget, spent, daysElapsed, daysInMonth);
    if (limits.monthlyBudget <= 0) notes.push('월 예산이 0원이라 페이스를 견줄 기준선이 없습니다. 기준값 화면에서 예산을 적어 주세요.');
    if (!byChannel.size) notes.push('이번 달에 기록된 지출이 아직 없습니다.');
    return {
      month, budget: limits.monthlyBudget, spent,
      byChannel: [...byChannel.entries()].map(([channel, value]) => ({ channel, spent: value }))
        .sort((left, right) => right.spent - left.spent || left.channel.localeCompare(right.channel)),
      daysElapsed, daysInMonth, ...paced, demoExcluded, notes
    };
  }

  // ── GA4 ────────────────────────────────────────────────────
  // 🔴 서비스 계정 JSON 은 화면으로 돌려주지 않는다. 여기서 돌려주는 것은 설정 여부와 계정 메일뿐이다.
  // 🔴 미설정·실패를 빈 객체로 감추지 않는다. 왜 비었는지를 `error` 에 적어 화면이 그대로 말하게 한다.

  private ga4LastFetchedAt(): string | null {
    const row = this.db.prepare('SELECT fetched_at FROM ga4_cache ORDER BY fetched_at DESC LIMIT 1').get() as Record<string, unknown> | undefined;
    return row ? String(row.fetched_at) : null;
  }

  private async ga4Config(): Promise<Record<string, unknown>> {
    const blank = { configured: false, propertyId: '', serviceAccountEmail: null, lastFetchedAt: this.ga4LastFetchedAt() };
    if (!this.ga4Store) return { ...blank, error: 'GA4 설정 저장소를 열지 못했습니다. 프로그램을 다시 실행해 주세요.' };
    try {
      const credentials = await this.ga4Store.load();
      if (!credentials) return { ...blank, error: 'GA4 속성 ID 와 서비스 계정 JSON 을 아직 넣지 않았습니다.' };
      return {
        configured: true, propertyId: credentials.propertyId,
        serviceAccountEmail: credentials.serviceAccount.client_email,
        lastFetchedAt: blank.lastFetchedAt, error: null
      };
    } catch (error) {
      return { ...blank, error: error instanceof Error ? error.message : String(error) };
    }
  }

  /** 저장하고 바로 하루치를 불러 연결을 확인한다. 확인에 실패해도 값은 지우지 않고 사유를 돌려준다. */
  private async saveGa4Config(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (!this.ga4Store) throw new LocalVaultError('GA4_STORE_UNAVAILABLE', 'GA4 설정 저장소를 열지 못했습니다. 프로그램을 다시 실행해 주세요.');
    const body = objectValue(payload.body ?? payload);
    let saved: ga4.Ga4Credentials;
    try {
      saved = await this.ga4Store.save({
        propertyId: ga4.normalizePropertyId(body.propertyId),
        serviceAccount: ga4.parseServiceAccount(body.serviceAccountJson ?? body.serviceAccount)
      });
    } catch (error) {
      throw new LocalVaultError('VALIDATION_FAILED', error instanceof Error ? error.message : String(error));
    }
    this.audit('ga4.config_saved', 'ga4', saved.propertyId);
    const base = { configured: true, propertyId: saved.propertyId, serviceAccountEmail: saved.serviceAccount.client_email };
    try {
      await ga4.fetchReport(saved, 1);
      // 자격이 바뀌었으면 예전 응답은 남의 속성 자료일 수 있다. 캐시를 비운다.
      this.db.prepare('DELETE FROM ga4_cache').run();
      return { ...base, lastFetchedAt: null, error: null };
    } catch (error) {
      return { ...base, lastFetchedAt: this.ga4LastFetchedAt(), error: error instanceof Error ? error.message : String(error) };
    }
  }

  private async clearGa4Config(): Promise<Record<string, unknown>> {
    if (this.ga4Store) await this.ga4Store.clear();
    this.db.prepare('DELETE FROM ga4_cache').run();
    this.audit('ga4.config_cleared', 'ga4', 'ga4');
    return { cleared: true };
  }

  private async ga4Report(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const days = Number(payload.days) === 90 ? 90 : 28;
    const refresh = payload.refresh === true;
    const empty = {
      configured: false, fetchedAt: null, cached: false, days,
      channels: [], landing: [], daily: [], totals: { sessions: 0, engaged: 0, conversions: 0 }, thresholded: false
    };
    if (!this.ga4Store) return { ...empty, error: 'GA4 설정 저장소를 열지 못했습니다. 프로그램을 다시 실행해 주세요.' };
    let credentials: ga4.Ga4Credentials | null = null;
    try { credentials = await this.ga4Store.load(); }
    catch (error) { return { ...empty, error: error instanceof Error ? error.message : String(error) }; }
    if (!credentials) return { ...empty, error: 'GA4 속성 ID 와 서비스 계정 JSON 을 아직 넣지 않았습니다. 웹 유입 화면에서 연결해 주세요.' };

    const cached = this.db.prepare('SELECT fetched_at, payload FROM ga4_cache WHERE days=?').get(days) as Record<string, unknown> | undefined;
    const fresh = cached && Date.now() - new Date(String(cached.fetched_at)).getTime() < 3_600_000;
    if (cached && fresh && !refresh) {
      return { configured: true, fetchedAt: String(cached.fetched_at), cached: true, days, ...parseJson<Record<string, unknown>>(cached.payload, {}), error: null };
    }
    try {
      const data = await ga4.fetchReport(credentials, days);
      const fetchedAt = nowIso();
      this.db.prepare('INSERT INTO ga4_cache(days,fetched_at,payload) VALUES(?,?,?) ON CONFLICT(days) DO UPDATE SET fetched_at=excluded.fetched_at,payload=excluded.payload')
        .run(days, fetchedAt, JSON.stringify(data));
      return { configured: true, fetchedAt, cached: false, days, ...data, error: null };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      // 부른 것이 실패했다고 있던 자료를 지우지 않는다. 대신 「언제 것인지」와 실패 사유를 함께 준다.
      if (cached) {
        return { configured: true, fetchedAt: String(cached.fetched_at), cached: true, days, ...parseJson<Record<string, unknown>>(cached.payload, {}), error: reason };
      }
      return { ...empty, configured: true, error: reason };
    }
  }

  private marketingAnalytics(payload: Record<string, unknown>): Record<string, unknown> {
    const days = Math.max(0, Math.round(Number(payload.days ?? 90)) || 0);
    // 네이버 광고비는 엔진이 안다. 화면이 실측일 때만 넘긴다(미리보기 값이면 0). 온라인 경로에 붙인다.
    const adSpend = Math.max(0, Math.round(Number(payload.adSpend ?? 0)) || 0);
    const adChannel = optionalString(payload.adChannel, 40) ?? '온라인';
    const now = Date.now(); const cutoff = days > 0 ? now - days * 86_400_000 : -Infinity;
    const records = this.salesRecords().filter((item) => new Date(item.receivedAt).getTime() >= cutoff);
    const assumptions = this.analysisAssumptions();
    const fromMonth = days > 0 ? kstMonthKey(new Date(cutoff).toISOString()) : null;
    const costs = new Map<string, number>();
    for (const row of this.db.prepare('SELECT month,source,amount FROM channel_cost').all() as Record<string, unknown>[]) {
      if (fromMonth && String(row.month) < fromMonth) continue;
      costs.set(String(row.source), (costs.get(String(row.source)) ?? 0) + Number(row.amount ?? 0));
    }
    if (adSpend > 0) costs.set(adChannel, (costs.get(adChannel) ?? 0) + adSpend);
    const grouped = this.groupConversions(records, (item) => item.source, assumptions);
    const names = new Set([...grouped.rows.map((row) => row.name), ...costs.keys()]);
    const sources = [...names].map((name) => {
      const row = grouped.rows.find((item) => item.name === name);
      const n = row?.n ?? 0; const converted = row?.converted ?? 0; const cost = costs.get(name) ?? null;
      return {
        name, n, consulted: row?.consulted ?? 0, converted, cost,
        cpl: cost !== null && n > 0 ? cost / n : null, cpsc: cost !== null && converted > 0 ? cost / converted : null,
        rate: row?.rate ?? stats.wilson(0, 0), shrunk: row?.shrunk ?? null
      };
    }).sort((left, right) => right.n - left.n || left.name.localeCompare(right.name));
    const totalCost = [...costs.values()].reduce((sum, value) => sum + value, 0);
    const totalConverted = records.filter((item) => item.converted).length;
    return {
      windowDays: days, fromMonth, adSpend, adChannel, prior: grouped.prior, sources,
      keywords: this.groupConversions(records, (item) => item.keyword, assumptions).rows,
      campaigns: this.groupConversions(records, (item) => item.campaign, assumptions).rows,
      share: sources.filter((row) => row.n > 0).map((row) => ({ label: row.name, count: row.n })),
      totals: { inquiries: records.length, converted: totalConverted, cost: totalCost || null, cpl: totalCost && records.length ? totalCost / records.length : null, cpsc: totalCost && totalConverted ? totalCost / totalConverted : null },
      assumptions
    };
  }

  // ── 매체 반응 모델 · 배분 시뮬레이터 (계약 §14.1) ──────────────
  //
  // 금고는 계산하지 않는다. 「어느 달에 어느 매체로 얼마를 썼고, 그 달 그 경로로 문의가 몇 건
  // 왔나」를 모아 `analytics.fitChannelResponses` / `simulateResponseAllocation` 에 넘기고 답을
  // 그대로 돌려준다. 그래서 모델을 고칠 때 금고를 열 일이 없고, 시험이 숫자만으로 값을 잠근다.
  //
  // 🔴 **이번 달은 계수 추정에서 뺀다.** 달이 아직 안 끝나 지출도 문의도 덜 찼는데 그대로 넣으면
  //    체감 곡선이 「적게 써도 잘 나온다」 쪽으로 기운다. 이번 달 지출은 한계 ROI 와 증감의
  //    기준(currentSpend)으로만 쓴다.
  // 🔴 **한 매체를 두 표가 다른 이름으로 적는다.** 집행 결과 표는 「플레이스광고」, 비용 표와
  //    배분은 「플레이스」다. 모델은 한 매체를 한 줄로 봐야 하므로 읽을 때 한 이름으로 모은다
  //    (표의 값은 건드리지 않는다).

  private responseInputs(payload: Record<string, unknown>): {
    channels: stats.ResponseChannel[];
    excluded: Array<{ channel: string; why: string }>;
    months: string[];
    currentMonth: string;
    lastMonth: string;
    assumptions: AnalysisAssumptions;
    dataQuality: { months: number; channelsWithData: number; monthsWithSpend: number; inquiries: number };
    notes: string[];
  } {
    const months = Math.min(Math.max(Math.round(Number(payload.months ?? 12)) || 12, 3), 36);
    const currentMonth = kstMonthNow();
    const lastMonth = monthShift(currentMonth, 1);
    // 끝난 달만 본다. 최근 달이 뒤에 오게 늘어놓는다.
    const window = Array.from({ length: months }, (_unused, index) => monthShift(currentMonth, months - index));
    const notes: string[] = [];

    const spend = new Map<string, Map<string, number>>();
    const addSpend = (channel: string, month: string, amount: number): void => {
      if (!(amount > 0)) return;
      const byMonth = spend.get(channel) ?? new Map<string, number>();
      byMonth.set(month, (byMonth.get(month) ?? 0) + amount);
      spend.set(channel, byMonth);
    };
    for (const row of this.db.prepare('SELECT month, source, amount FROM channel_cost').all() as Record<string, unknown>[]) {
      addSpend(String(row.source), String(row.month), Number(row.amount ?? 0) || 0);
    }
    // 집행 기간이 달을 걸치면 시작일이 든 달에 센다(budgetPacing 과 같은 규칙 — 한 건을 두 달에 나눠 세지 않는다).
    for (const row of this.db.prepare('SELECT channel, period_start, spend FROM channel_results').all() as Record<string, unknown>[]) {
      const name = String(row.channel);
      addSpend(CHANNEL_RESULT_TO_MODEL[name] ?? name, String(row.period_start).slice(0, 7), Number(row.spend ?? 0) || 0);
    }
    // 검색광고비는 엔진이 안다. 화면이 실측일 때만 넘기고(미리보기 값이면 null), 이번 달 온라인 지출에 붙인다.
    const demoExcluded = payload.adSpend === null;
    const adSpend = demoExcluded ? 0 : Math.max(0, Math.round(Number(payload.adSpend ?? 0)) || 0);
    const adChannel = optionalString(payload.adChannel, 40) ?? '온라인';
    if (demoExcluded) notes.push('검색광고 비용은 엔진이 아직 실측이 아니라 더하지 않았습니다.');
    else if (adSpend > 0) {
      addSpend(adChannel, currentMonth, adSpend);
      notes.push(`검색광고 비용 ${adSpend.toLocaleString('ko-KR')}원은 이번 달 ${adChannel} 지출로 더했습니다(이번 달은 계수 추정에 넣지 않습니다).`);
    }

    const records = this.salesRecords();
    const assumptions = this.analysisAssumptions();
    const grouped = this.groupConversions(records, (item) => item.source, assumptions);
    const inquiries = new Map<string, Map<string, number>>();
    for (const item of records) {
      const month = kstMonthKey(item.receivedAt);
      if (!month) continue;
      const byMonth = inquiries.get(item.source) ?? new Map<string, number>();
      byMonth.set(month, (byMonth.get(month) ?? 0) + 1);
      inquiries.set(item.source, byMonth);
    }

    const channels = Object.keys(CHANNEL_MIN_UNIT).map((name) => {
      const spendByMonth = spend.get(name) ?? new Map<string, number>();
      const inquiryByMonth = inquiries.get(name) ?? new Map<string, number>();
      const points = window
        .map((month) => ({ month, spend: Math.round(spendByMonth.get(month) ?? 0), inquiries: inquiryByMonth.get(month) ?? 0 }))
        .filter((point) => point.spend > 0 || point.inquiries > 0);
      const row = grouped.rows.find((item) => item.name === name);
      return {
        channel: name,
        points,
        prior: CHANNEL_PRIOR[name] ?? DEFAULT_CHANNEL_PRIOR,
        // 착수율은 groupConversions 하나에서만 나온다(마케팅·영업 화면이 다른 수를 말하지 않게).
        intakeRate: row ? row.shrunk : grouped.prior.mean,
        intakeInterval: { low: row?.rate.low ?? null, high: row?.rate.high ?? null },
        fee: assumptions.avgRetainer,
        lastSpend: Math.round(spendByMonth.get(lastMonth) ?? 0),
        currentSpend: Math.round(spendByMonth.get(currentMonth) ?? 0),
        minUnit: CHANNEL_MIN_UNIT[name] ?? DEFAULT_MIN_UNIT
      };
    });

    // 모델 밖 — 돈으로 사는 매체가 아닌 유입 경로와, 예산 매체 목록에 없는 이름.
    const excluded: Array<{ channel: string; why: string }> = [];
    for (const row of grouped.rows) {
      if (PAID_CHANNELS.has(row.name) || row.n <= 0) continue;
      excluded.push({ channel: row.name, why: `문의 ${row.n}건이 왔지만 돈을 넣는 매체가 아니라 유입 경로입니다. 성과 비교는 마케팅 분석 표에서 합니다.` });
    }
    for (const name of spend.keys()) {
      if (PAID_CHANNELS.has(name) || excluded.some((row) => row.channel === name)) continue;
      excluded.push({ channel: name, why: `예산 매체 목록(${Object.keys(CHANNEL_MIN_UNIT).join('·')})에 없는 이름이라 배분에서 뺐습니다.` });
    }

    const withSpend = channels.filter((channel) => channel.points.some((point) => point.spend > 0));
    const monthsWithSpend = new Set<string>();
    for (const channel of channels) for (const point of channel.points) if (point.spend > 0) monthsWithSpend.add(point.month);
    const inquiryTotal = channels.reduce((sum, channel) => sum + channel.points.reduce((count, point) => count + point.inquiries, 0), 0);

    notes.push(`이번 달(${currentMonth})은 아직 끝나지 않아 곡선 추정에서 뺐습니다. 끝난 ${window.length}개 달만 썼습니다.`);
    if (assumptions.avgRetainer === null) {
      notes.push('착수금(평균 착수금)을 적지 않아 매출은 계산하지 않았습니다 — 문의·착수까지만 봅니다. 기준값 화면에서 적으면 매출과 ROI 가 함께 나옵니다.');
    }
    if (assumptions.avgContingency !== null) {
      notes.push(`성공보수 ${assumptions.avgContingency.toLocaleString('ko-KR')}원은 확률을 곱하지 않습니다 — 착수 1건당 추가 기대(가정)로 따로 봅니다.`);
    }
    if (!withSpend.length) notes.push('매체별 지출을 적은 달이 없습니다. 「채널 비용」에 지난 달부터 적어 주세요 — 한 달만 있어도 곡선이 섭니다.');

    return {
      channels, excluded, months: window, currentMonth, lastMonth, assumptions,
      dataQuality: { months: window.length, channelsWithData: withSpend.length, monthsWithSpend: monthsWithSpend.size, inquiries: inquiryTotal },
      notes
    };
  }

  /** 매체별 반응 곡선. 계산은 순수 함수가 하고 금고는 자료를 모으는 일만 한다. */
  private channelModel(payload: Record<string, unknown>): Record<string, unknown> {
    const input = this.responseInputs(payload);
    const fitted = stats.fitChannelResponses(input.channels, { priorStrength: input.assumptions.engagePriorStrength });
    const notes = [...input.notes];
    if (fitted.some((fit) => fit.bFitted === false)) {
      notes.push(`가정: b=${stats.RESPONSE_ELASTICITY}(응답 탄력성 관행값, 0.5~0.8 의 가운데). 한 매체에 문의가 있는 지출 달이 ${stats.RESPONSE_ELASTICITY_MIN_MONTHS}개 쌓이면 그 매체만 실측 회귀로 바꿉니다.`);
    }
    return {
      fitted, excluded: input.excluded, months: input.months,
      currentMonth: input.currentMonth, lastMonth: input.lastMonth,
      assumptions: { fee: input.assumptions.avgRetainer, contingency: input.assumptions.avgContingency, b: stats.RESPONSE_ELASTICITY },
      dataQuality: input.dataQuality, notes
    };
  }

  /**
   * 예산을 넣었을 때의 최적 배분과 기대치. **저장하지 않는다** — 슬라이더가 「이 값이면
   * 어떻게 되나」를 물어보는 통로다(budgetPlan 의 overrides 와 같은 규율).
   */
  private simulateAllocation(payload: Record<string, unknown>): Record<string, unknown> {
    const limits = this.marketingLimits();
    const input = this.responseInputs(payload);
    const budget = 'budget' in payload ? moneyInRange(payload.budget, '총예산', 100_000_000) : limits.monthlyBudget;
    const moveRate = 'moveRate' in payload ? rangeValue(payload.moveRate, '이동률', 0.05, 1) : limits.moveRate;
    const lock = Array.isArray(payload.lock) ? payload.lock.map((item) => String(item).slice(0, 40)) : [];
    let spends: Record<string, number> | undefined;
    if (payload.spends !== undefined && payload.spends !== null) {
      spends = {};
      for (const [channel, value] of Object.entries(objectValue(payload.spends))) {
        spends[String(channel).slice(0, 40)] = moneyInRange(value, `${channel} 지출`, 100_000_000);
      }
    }
    const fitted = stats.fitChannelResponses(input.channels, { priorStrength: input.assumptions.engagePriorStrength });
    const result = stats.simulateResponseAllocation(fitted, {
      budget, moveRate, exploreShare: limits.exploreShare, lock, spends
    });
    return {
      ...result,
      notes: [...input.notes, ...result.notes],
      fitted, excluded: input.excluded, dataQuality: input.dataQuality,
      // 이번 계산에 실제로 쓴 값. 막대와 숫자가 어긋나지 않게 그대로 돌려준다.
      limits: { monthlyBudget: budget, exploreShare: limits.exploreShare, moveRate },
      assumptions: { fee: input.assumptions.avgRetainer, contingency: input.assumptions.avgContingency, b: stats.RESPONSE_ELASTICITY },
      overridesApplied: 'budget' in payload || 'moveRate' in payload
    };
  }

  // ── 랜딩 URL 과 UTM (계약 §14.2) ────────────────────────────────
  // 네이버 유입은 utm 을 붙이지 않으면 GA4 에서 (direct) 로 섞인다. 규약을 한 줄에 저장하고,
  // 최종 URL 은 순수 함수 하나(`buildTrackedUrl`)가 만든다 — 화면·엔진 중계·시험이 같은 문자열을 본다.

  private marketingTracking(): Record<string, unknown> {
    const raw = (this.db.prepare("SELECT value FROM local_meta WHERE key='marketing_tracking'").get() as Record<string, unknown> | undefined)?.value;
    const tracking: MarketingTracking = { ...defaultTracking, ...parseJson<Partial<MarketingTracking>>(raw, {}) };
    return {
      ...tracking,
      configured: tracking.landingUrl !== '',
      sampleKeyword: TRACKING_SAMPLE_KEYWORD,
      preview: buildTrackedUrl(tracking.landingUrl, TRACKING_SAMPLE_KEYWORD, tracking)
    };
  }

  private saveMarketingTracking(payload: Record<string, unknown>): Record<string, unknown> {
    const body = objectValue(payload.body);
    const current = { ...defaultTracking, ...parseJson<Partial<MarketingTracking>>(
      (this.db.prepare("SELECT value FROM local_meta WHERE key='marketing_tracking'").get() as Record<string, unknown> | undefined)?.value, {}) };
    const tag = (value: unknown, field: string, fallback: string): string => {
      const text = String(value ?? '').trim().slice(0, 80);
      // 공백·따옴표가 섞이면 GA4 에서 다른 캠페인으로 쪼개진다. 빈 값은 허용(그 칸을 안 붙인다).
      if (text && !/^[\w.\-]+$/.test(text)) throw new LocalVaultError('VALIDATION_FAILED', `${field}는 영문·숫자·-_. 로만 적어 주세요.`);
      return field === 'utm_content' ? text : (text || fallback);
    };
    const landingUrl = ((): string => {
      const text = String(body.landingUrl ?? current.landingUrl ?? '').trim().slice(0, 2000);
      if (!text) return '';
      if (!/^https?:\/\//i.test(text)) throw new LocalVaultError('VALIDATION_FAILED', '랜딩 URL 은 http:// 또는 https:// 로 시작해야 합니다.');
      try { new URL(text); } catch { throw new LocalVaultError('VALIDATION_FAILED', '랜딩 URL 을 주소로 읽지 못했습니다. 주소창의 값을 그대로 붙여 넣어 주세요.'); }
      return text;
    })();
    const next: MarketingTracking = {
      landingUrl,
      source: 'source' in body ? tag(body.source, 'utm_source', defaultTracking.source) : current.source,
      medium: 'medium' in body ? tag(body.medium, 'utm_medium', defaultTracking.medium) : current.medium,
      campaign: 'campaign' in body ? tag(body.campaign, 'utm_campaign', defaultTracking.campaign) : current.campaign,
      termFromKeyword: 'termFromKeyword' in body ? body.termFromKeyword === true : current.termFromKeyword,
      content: 'content' in body ? tag(body.content, 'utm_content', '') : current.content
    };
    this.transaction(() => {
      this.db.prepare("INSERT INTO local_meta(key,value) VALUES('marketing_tracking',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(next));
      this.audit('marketing.tracking_saved', 'local_meta', 'marketing_tracking');
    });
    return {
      ...next,
      configured: next.landingUrl !== '',
      sampleKeyword: TRACKING_SAMPLE_KEYWORD,
      preview: buildTrackedUrl(next.landingUrl, TRACKING_SAMPLE_KEYWORD, next)
    };
  }

  private managementAnalytics(payload: Record<string, unknown>): Record<string, unknown> {
    const now = new Date();
    const adSpend = Math.max(0, Math.round(Number(payload.adSpend ?? 0)) || 0);
    const all = this.caseMoneyAll();
    const payments = this.db.prepare('SELECT * FROM payment WHERE deleted_at IS NULL').all() as Record<string, unknown>[];
    const stageSince = new Map((this.db.prepare("SELECT case_id, MAX(occurred_at) AS at FROM case_event WHERE kind='case.stage_changed' GROUP BY case_id").all() as Record<string, unknown>[])
      .map((row) => [String(row.case_id), String(row.at)] as const));
    const cases = all.map(({ row, money, title }) => {
      const since = stageSince.get(String(row.case_id)) ?? String(row.intake_at);
      const closed = String(row.stage) === '종결';
      return {
        caseId: String(row.case_id), title, diseaseId: String(row.disease_id), stage: String(row.stage), closed,
        intakeAt: String(row.intake_at), agreementAt: String(row.agreement_at), dueAt: row.due_at ? String(row.due_at) : null, updatedAt: String(row.updated_at),
        stageSince: since, stageSinceKnown: stageSince.has(String(row.case_id)), stageDays: Math.round((stats.daysBetween(since, now) ?? 0) * 10) / 10,
        ageDays: Math.round((stats.daysBetween(String(row.agreement_at), now) ?? 0) * 10) / 10, money
      };
    });
    // 달별 흐름 — 약정은 약정일, 수납은 입금일, 신규는 착수일, 종결은 마지막 수정일 기준
    const monthly = new Map<string, { contracted: number; collected: number; refunded: number; newCases: number; closed: number }>();
    const cell = (key: string | null) => { const month = key ?? '미상'; const found = monthly.get(month) ?? { contracted: 0, collected: 0, refunded: 0, newCases: 0, closed: 0 }; monthly.set(month, found); return found; };
    for (const item of cases) {
      cell(kstMonthKey(item.agreementAt)).contracted += item.money.retainerDue;
      cell(kstMonthKey(item.intakeAt)).newCases++;
      if (item.closed) cell(kstMonthKey(item.updatedAt)).closed++;
    }
    for (const payment of payments) {
      const bucket = cell(kstMonthKey(payment.paid_at));
      if (String(payment.direction) === 'refund') bucket.refunded += Number(payment.amount ?? 0); else bucket.collected += Number(payment.amount ?? 0);
    }
    const months = [...monthly.entries()].filter(([month]) => month !== '미상').sort(([left], [right]) => left.localeCompare(right)).slice(-12).map(([month, value]) => ({ month, ...value, net: value.collected - value.refunded }));
    const retainerDue = cases.reduce((sum, item) => sum + item.money.retainerDue, 0);
    const retainerPaid = cases.reduce((sum, item) => sum + item.money.retainerPaid, 0);
    const openCases = cases.filter((item) => !item.closed);
    const totals = {
      cases: cases.length, open: openCases.length, closed: cases.length - openCases.length, withFee: cases.filter((item) => item.money.hasFee).length,
      retainerDue, retainerPaid, outstanding: cases.reduce((sum, item) => sum + item.money.outstanding, 0),
      contingencyOpen: openCases.reduce((sum, item) => sum + item.money.contingencyAgreed, 0),
      contingencyPaid: cases.reduce((sum, item) => sum + item.money.contingencyPaid, 0),
      refunded: cases.reduce((sum, item) => sum + item.money.refunded, 0),
      collectionRate: retainerDue > 0 ? retainerPaid / retainerDue : null
    };
    // 미수 경과 — 약정일부터 며칠 지났나
    const agingEdges = [{ label: '30일 이내', to: 30 }, { label: '31~60일', to: 60 }, { label: '61~90일', to: 90 }, { label: '90일 넘음', to: Infinity }];
    const owing = cases.filter((item) => item.money.outstanding > 0);
    const aging = agingEdges.map((edge, index) => {
      const from = index ? agingEdges[index - 1]!.to : -1;
      const inBucket = owing.filter((item) => item.ageDays > from && item.ageDays <= edge.to);
      return { label: edge.label, count: inBucket.length, amount: inBucket.reduce((sum, item) => sum + item.money.outstanding, 0) };
    });
    // 단계 체류 — 진행 중 사건이 지금 단계에 며칠째인가
    const stageNames = [...new Set(openCases.map((item) => item.stage))];
    const stageAging = stageNames.map((stage) => {
      const inStage = openCases.filter((item) => item.stage === stage);
      return { stage, count: inStage.length, box: stats.boxSummary(inStage.map((item) => item.stageDays)), known: inStage.filter((item) => item.stageSinceKnown).length };
    }).sort((left, right) => right.count - left.count);
    const stale = [...openCases].sort((left, right) => right.stageDays - left.stageDays).slice(0, 8)
      .map((item) => ({ caseId: item.caseId, title: item.title, stage: item.stage, days: item.stageDays, known: item.stageSinceKnown }));
    // 기한 부하 — 앞으로 30일, 주 단위
    const soon = openCases.filter((item) => item.dueAt).map((item) => (new Date(item.dueAt!).getTime() - now.getTime()) / 86_400_000);
    const deadlineLoad = { overdue: soon.filter((value) => value < 0).length, weeks: [0, 7, 14, 21].map((from) => ({ label: `${from + 1}~${from === 21 ? 30 : from + 7}일`, count: soon.filter((value) => value >= from && value < (from === 21 ? 30 : from + 7)).length })) };
    // 질병별 단가 — 약정이 적힌 사건만
    const byDisease = new Map<string, { n: number; retainer: number; contingency: number }>();
    for (const item of cases.filter((entry) => entry.money.hasFee)) {
      const found = byDisease.get(item.diseaseId) ?? { n: 0, retainer: 0, contingency: 0 };
      found.n++; found.retainer += item.money.retainerDue; found.contingency += item.money.contingencyAgreed; byDisease.set(item.diseaseId, found);
    }
    const feeByDisease = [...byDisease.entries()].map(([diseaseId, value]) => ({ diseaseId, n: value.n, avgRetainer: value.retainer / value.n, avgContingency: value.contingency / value.n })).sort((left, right) => right.n - left.n);
    // 처리 기간 — 종결 사건의 착수→종결 일수(질병별)
    const closedDurations = cases.filter((item) => item.closed).map((item) => ({ diseaseId: item.diseaseId, days: stats.daysBetween(item.intakeAt, item.updatedAt) ?? 0 }));
    const cycleByDisease = [...new Set(closedDurations.map((item) => item.diseaseId))].map((diseaseId) => ({ diseaseId, box: stats.boxSummary(closedDurations.filter((item) => item.diseaseId === diseaseId).map((item) => item.days)) }));
    // 획득비 회수 — 마케팅 비용 ÷ 착수 건수를 평균 착수금과 견준다(경영 쪽 연결 지표)
    const marketingCost = (this.db.prepare('SELECT COALESCE(SUM(amount),0) AS total FROM channel_cost').get() as Record<string, unknown>).total as number + adSpend;
    const avgRetainer = totals.withFee ? cases.filter((item) => item.money.hasFee).reduce((sum, item) => sum + item.money.retainerDue, 0) / totals.withFee : null;
    const cac = cases.length && marketingCost > 0 ? marketingCost / cases.length : null;
    return {
      generatedAt: now.toISOString(), totals, months, aging, stageAging, stale, deadlineLoad, feeByDisease, cycleByDisease,
      acquisition: { marketingCost: marketingCost || null, intakes: cases.length, cac, avgRetainer, paybackRatio: cac !== null && avgRetainer ? cac / avgRetainer : null }
    };
  }

  private archiveStatsCache: Record<string, unknown> | null = null;
  private archiveStatsWorker: Worker | null = null;
  private archiveStatsWorkerError: string | null = null;

  private publicArchiveBytes(): number {
    try { return statSync(this.paths.publicArchive).size; } catch { return 0; }
  }

  /** 판례 DB 파일의 서명. 파일이 바뀌면(설치본 갱신) 보관한 집계를 버린다. */
  private publicArchiveSignature(): string {
    try { const info = statSync(this.paths.publicArchive); return `${info.size}:${Math.round(info.mtimeMs)}`; }
    catch { return 'missing'; }
  }

  /**
   * 공개 판례 판정 통계 — 질병판정위원회 단계의 인정/불인정만 센다. 마케팅 판단용 집계이고 개별 사건 예측이 아니다.
   *
   * 🔴 여기서 판례 DB 를 훑지 않는다. 2026-09-13 실측: 4.4GB 를 32번 스캔하며 메인 프로세스를 163초 붙잡아
   *    모든 클릭이 멈췄다. 집계는 `archiveStatsWorker` 가 한 번 하고 결과를 `local_meta` 에 서명과 함께 보관한다.
   *    보관이 없으면 「집계 중」을 돌려주고 워커를 띄운다 — 화면은 `pending` 을 보고 다시 묻는다.
   */
  private archiveStats(): Record<string, unknown> {
    if (this.archiveStatsCache) return this.archiveStatsCache;
    const signature = this.publicArchiveSignature();
    const stored = (this.db.prepare("SELECT value FROM local_meta WHERE key='archive_stats_cache'").get() as Record<string, unknown> | undefined)?.value;
    const saved = parseJson<{ signature?: string; raw?: ArchiveRawStats }>(stored, {});
    if (saved.signature === signature && saved.raw) {
      this.archiveStatsCache = finalizeArchiveStats(saved.raw);
      return this.archiveStatsCache;
    }
    // 작은 판례 파일(시험용 표본·초기 설치)은 한 번 훑는 데 몇십 ms 라 그 자리에서 센다. 큰 파일만 워커로.
    if (this.publicArchiveBytes() <= SYNC_ARCHIVE_LIMIT_BYTES) {
      try {
        const raw = aggregateArchiveRows(this.publicDb.prepare(ARCHIVE_STATS_QUERY).iterate() as Iterable<ArchiveStatsRow>);
        this.db.prepare("INSERT OR REPLACE INTO local_meta(key,value) VALUES('archive_stats_cache',?)").run(JSON.stringify({ signature, raw, computedAt: new Date().toISOString(), ms: null }));
        this.archiveStatsCache = finalizeArchiveStats(raw);
        return this.archiveStatsCache;
      } catch {
        return { available: false, reason: '공개 아카이브에서 판정 통계를 읽지 못했습니다.' };
      }
    }
    this.warmArchiveStats();
    if (this.archiveStatsWorkerError) return { available: false, reason: `공개 아카이브에서 판정 통계를 읽지 못했습니다 — ${this.archiveStatsWorkerError}` };
    return { available: false, pending: true, reason: '공개 판례를 집계하는 중입니다 — 한 번만 하고 보관합니다. 끝나면 자동으로 채워집니다.' };
  }

  /** 앱이 켜지면 부른다. 보관이 없을 때만 워커를 한 번 띄운다(메인 스레드는 건드리지 않는다). */
  warmArchiveStats(): void {
    if (this.archiveStatsCache || this.archiveStatsWorker) return;
    if (this.publicArchiveBytes() <= SYNC_ARCHIVE_LIMIT_BYTES) { this.archiveStats(); return; }
    const signature = this.publicArchiveSignature();
    const stored = (this.db.prepare("SELECT value FROM local_meta WHERE key='archive_stats_cache'").get() as Record<string, unknown> | undefined)?.value;
    if (parseJson<{ signature?: string }>(stored, {}).signature === signature) return;
    let worker: Worker;
    try {
      worker = new Worker(path.join(__dirname, 'archiveStatsWorker.js'), { workerData: { publicArchive: this.paths.publicArchive } });
    } catch (error) {
      this.archiveStatsWorkerError = error instanceof Error ? error.message : String(error);
      return;
    }
    this.archiveStatsWorker = worker;
    worker.once('message', (message: { ok: boolean; raw?: ArchiveRawStats; error?: string; ms?: number }) => {
      if (message.ok && message.raw) {
        this.db.prepare("INSERT OR REPLACE INTO local_meta(key,value) VALUES('archive_stats_cache',?)").run(JSON.stringify({ signature, raw: message.raw, computedAt: new Date().toISOString(), ms: message.ms ?? null }));
        this.archiveStatsCache = finalizeArchiveStats(message.raw);
        this.archiveStatsWorkerError = null;
      } else {
        this.archiveStatsWorkerError = message.error ?? '집계 워커가 결과를 내지 않았습니다.';
      }
      this.archiveStatsWorker = null;
    });
    worker.once('error', (error) => { this.archiveStatsWorkerError = error.message; this.archiveStatsWorker = null; });
    worker.once('exit', () => { if (this.archiveStatsWorker === worker) this.archiveStatsWorker = null; });
  }

  /**
   * AI 에이전트가 읽는 사무소 지표. 이름·연락처·사건명·메모·열린 문의 목록을 넣지 않는다(docs/12 §4-2 분석층).
   * 집계 수와 비율, 금액 합계만 담는다.
   */
  private async analysisSnapshot(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const sales = this.salesAnalytics({}) as Record<string, any>;
    const marketing = this.marketingAnalytics({ days: 0, adSpend: payload.adSpend ?? 0 }) as Record<string, any>;
    const management = this.managementAnalytics({ adSpend: payload.adSpend ?? 0 }) as Record<string, any>;
    const archive = this.archiveStats() as Record<string, any>;
    const place = this.placeWeekly() as Record<string, any>;
    const channels = this.channelResults({}) as Record<string, any>;
    // GA4 는 여기서 바깥으로 나가지 않는다. 이 파일은 자주 다시 쓰이고, 그때마다 구글을 부르면
    // 호출 한도를 쓴다. 보관된 응답이 있으면 그것을, 없으면 「아직 없다」를 적는다.
    const ga4Cache = this.db.prepare('SELECT fetched_at, payload FROM ga4_cache WHERE days=28').get() as Record<string, unknown> | undefined;
    const ga4Payload = ga4Cache ? parseJson<Record<string, any>>(ga4Cache.payload, {}) : null;
    let ga4Configured = false;
    let ga4Reason: string | null = 'GA4 를 아직 연결하지 않았습니다.';
    try {
      const credentials = await this.ga4Store?.load();
      if (credentials) { ga4Configured = true; ga4Reason = ga4Payload ? null : '연결은 했지만 아직 보고서를 한 번도 받지 않았습니다.'; }
    } catch (error) { ga4Reason = error instanceof Error ? error.message : String(error); }
    return {
      generatedAt: new Date().toISOString(),
      note: '이름·연락처·사건명·메모를 넣지 않은 사무소 집계입니다. 표본 수(n)와 구간(low~high)을 함께 읽어야 합니다.',
      sample: { inquiries: sales.total, open: sales.open, lost: sales.lost, converted: sales.converted, cases: management.totals.cases },
      marketing: { sources: marketing.sources, keywords: marketing.keywords, campaigns: marketing.campaigns, totals: marketing.totals, prior: marketing.prior },
      sales: {
        stages: sales.stages, cohorts: sales.cohorts, lostReasons: sales.lostReasons, velocity: sales.velocity,
        speed: { n: sales.speed.n, missing: sales.speed.missing, median: sales.speed.median, p90: sales.speed.p90, within1h: sales.speed.within1h, within24h: sales.speed.within24h, bins: sales.speed.bins },
        pipeline: { byStatus: sales.pipeline.byStatus, stale: sales.pipeline.items.filter((item: any) => item.stale || item.overdue).length }
      },
      management: { totals: management.totals, months: management.months, aging: management.aging, stageAging: management.stageAging, deadlineLoad: management.deadlineLoad, feeByDisease: management.feeByDisease, acquisition: management.acquisition },
      archive: archive.available ? { stage: archive.stage, span: archive.span, byDisease: archive.byDisease, bodyParts: archive.bodyParts, tenureFits: archive.tenureFits.map((item: any) => ({ diseaseId: item.diseaseId, n: item.n, oddsPerDoubling: item.oddsPerDoubling, fit: item.fit, bins: item.bins })), note: archive.note } : archive,
      // 매체 원장. 여기도 집계만 — 플레이스 메모는 사무소가 쓴 자유 문장이라 넣지 않는다.
      place: {
        latest: place.latest
          ? { week_start: place.latest.week_start, views: place.latest.views, saves: place.latest.saves,
              directions: place.latest.directions, calls: place.latest.calls, new_reviews: place.latest.new_reviews,
              photo_reviews: place.latest.photo_reviews, posts: place.latest.posts, top_keywords: place.latest.top_keywords }
          : null,
        missingWeeks: place.missingWeeks, reviewCallFit: place.reviewCallFit, reference: place.reference
      },
      channelResults: { byChannel: channels.byChannel },
      ga4: {
        configured: ga4Configured,
        fetchedAt: ga4Cache ? String(ga4Cache.fetched_at) : null,
        totals: ga4Payload?.totals ?? null,
        channels: (ga4Payload?.channels ?? []).slice(0, 5),
        ...(ga4Reason ? { reason: ga4Reason } : {})
      },
      pacing: this.budgetPacing({ adSpend: payload.adSpend ?? null }),
      assumptions: this.analysisAssumptions(),
      limits: this.marketingLimits(),
      limitChanges: (this.marketingLimitHistory({ limit: 20 }) as { items: unknown[] }).items,
      // 지난번에 기각된 권고와 사유. 같은 말을 다시 올리지 않기 위해 AI 가 먼저 읽는다.
      rejectedAdvice: (this.limitAdvice({ decision: 'rejected', limit: 20 }) as { items: unknown[] }).items
    };
  }

  async request(operation: string, payload: Record<string, unknown> = {}): Promise<unknown> {
    if (this.closed) throw new LocalVaultError('LOCAL_VAULT_CLOSED', '개인금고가 닫혀 있습니다. 프로그램을 다시 실행해 주세요.');
    switch (operation) {
      case 'session': return { actor: { id: actorId, displayName: ownerName, role: 'owner' }, device: { id: 'local-computer', name: process.env.COMPUTERNAME ?? '이 컴퓨터', status: 'active', networkZone: 'local-only' }, vault: { status: 'connected', aLayer: 'local-aes-256-gcm', bLayer: 'windows-dpapi' } };
      case 'dashboard': return this.dashboard();
      // 답변 모델이 붙었는지 화면이 물어본다. 아직 없으면 「없다」고 답한다.
      // 없는데 있는 척하면 화면이 빈 답변을 정상처럼 보여 주게 된다.
      case 'aiStatus': return { state: 'not_configured', model: null, reason: '답변 모델을 아직 연결하지 않았습니다.' };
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
      case 'updateCalendarEvent': return this.updateCalendarEvent(payload);
      case 'documentSettings': return this.documentSettings();
      case 'saveDocumentSettings': return this.saveDocumentSettings(payload);
      case 'deadlines': return this.deadlines();
      case 'archive': return this.archiveResponse(payload);
      case 'archiveAnalytics': return this.archiveResponse({ ...payload, limit: 1, offset: 0 }).facets;
      case 'createArchiveCard': return this.createArchiveCard(payload);
      case 'reviewArchiveItem': return this.reviewArchiveItem(payload);
      case 'structureArchiveItem': throw new LocalVaultError('LOCAL_ARCHIVE_READ_ONLY', '설치된 공공자료는 읽기 전용입니다. 최신 원문은 공식 사이트에서 확인해 주세요.');
      case 'aiBriefing': return this.aiBriefing();
      case 'marketingOverview': return this.marketingOverview(payload);
      case 'exportData': return this.exportData(payload);
      case 'formTemplates': return this.formTemplates(payload);
      case 'saveFormTemplate': return this.saveFormTemplate(payload);
      case 'resetFormTemplate': return this.resetFormTemplate(payload);
      case 'accessOverview': return this.accessOverview();
      case 'saveUser': return this.saveUser(payload);
      case 'removeUser': return this.removeUser(payload);
      case 'setDeviceStatus': return this.setDeviceStatus(payload);
      case 'removeDevice': return this.removeDevice(payload);
      case 'consultationInsight': return this.consultationInsight(payload);
      case 'caseWorkbookOptions': return this.caseWorkbookOptions();
      case 'exportCaseWorkbook': return this.exportCaseWorkbook(payload);
      case 'previewCaseWorkbook': return this.previewCaseWorkbook(payload);
      case 'importCaseWorkbook': return this.importCaseWorkbook(payload);
      case 'salesAnalytics': return this.salesAnalytics(payload);
      case 'marketingAnalytics': return this.marketingAnalytics(payload);
      case 'managementAnalytics': return this.managementAnalytics(payload);
      case 'archiveStats': return this.archiveStats();
      case 'analysisSnapshot': return this.analysisSnapshot(payload);
      case 'payments': return this.payments(payload);
      case 'savePayment': return this.savePayment(payload);
      case 'deletePayment': return this.deletePayment(payload);
      case 'channelCosts': return this.channelCosts();
      case 'saveChannelCost': return this.saveChannelCost(payload);
      case 'marketingLimits': return this.marketingLimits();
      case 'saveMarketingLimits': return this.saveMarketingLimits(payload);
      case 'marketingLimitHistory': return this.marketingLimitHistory(payload);
      case 'budgetPlan': return this.budgetPlan(payload);
      case 'budgetPacing': return this.budgetPacing(payload);
      case 'channelModel': return this.channelModel(payload);
      case 'simulateAllocation': return this.simulateAllocation(payload);
      case 'marketingTracking': return this.marketingTracking();
      case 'saveMarketingTracking': return this.saveMarketingTracking(payload);
      case 'placeWeekly': return this.placeWeekly();
      case 'savePlaceWeekly': return this.savePlaceWeekly(payload);
      case 'deletePlaceWeekly': return this.deletePlaceWeekly(payload);
      case 'channelResults': return this.channelResults(payload);
      case 'saveChannelResult': return this.saveChannelResult(payload);
      case 'deleteChannelResult': return this.deleteChannelResult(payload);
      case 'ga4Config': return this.ga4Config();
      case 'saveGa4Config': return this.saveGa4Config(payload);
      case 'clearGa4Config': return this.clearGa4Config();
      case 'ga4Report': return this.ga4Report(payload);
      case 'limitAdvice': return this.limitAdvice(payload);
      case 'saveLimitAdvice': return this.saveLimitAdvice(payload);
      case 'decideLimitAdvice': return this.decideLimitAdvice(payload);
      case 'analysisAssumptions': return this.analysisAssumptions();
      case 'saveAnalysisAssumptions': return this.saveAnalysisAssumptions(payload);
      case 'localVaultStatus': return this.status();
      case 'backupLocalVault': return this.backup();
      default: throw new LocalVaultError('OPERATION_NOT_ALLOWED', '이 로컬 버전에서 지원하지 않는 작업입니다.');
    }
  }

  close(): void {
    if (this.closed) return; this.closed = true; this.publicDb.close(); this.db.close(); this.key.fill(0);
  }
}

export async function openLocalVault(input: {
  userData: string; documents: string; publicArchive: string; keyProvider: LocalKeyProvider;
  /** GA4 자격 저장소. 운영체제 암호화 저장소를 쓰므로 메인 프로세스가 만들어 넘긴다(시험에서는 없어도 된다). */
  ga4Store?: ga4.Ga4Store;
}): Promise<LocalVault> {
  const root = path.join(path.resolve(input.userData), '개인금고');
  const backups = path.join(path.resolve(input.documents), '치유 업무자료', '백업');
  const paths: LocalVaultPaths = { root, database: path.join(root, 'chiyu-local.sqlite3'), keyVault: path.join(root, 'local-key.vault'), backups, publicArchive: path.resolve(input.publicArchive) };
  if (!existsSync(paths.publicArchive)) throw new LocalVaultError('PUBLIC_ARCHIVE_MISSING', `공공 아카이브 파일을 찾지 못했습니다: ${paths.publicArchive}`);
  await mkdir(root, { recursive: true }); await mkdir(backups, { recursive: true });
  const key = await input.keyProvider.loadOrCreateKey();
  try { return new SqliteLocalVault(paths, key, input.ga4Store ?? null); } catch (error) { key.fill(0); throw error; }
}
