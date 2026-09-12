// 공공 판례 아카이브(149,008건)를 읽는 한 벌의 코드.
//
// 이 파일이 생기기 전에는 같은 조회가 두 곳에 있었다 — 데스크톱 금고와 서버. 그중 서버 쪽은
// PostgreSQL 안의 낡은 사본(source-parse-v6)을 읽고 있어, 화면마다 다른 결과가 나올 수 있었다.
// 설계가 정한 대로 **공공 아카이브의 정본은 읽기 전용 SQLite 하나**이고, 이 파일이 그것을 읽는
// 유일한 통로다. 데스크톱과 서버가 이 파일을 함께 쓴다.
//
// 이 파일은 `node:sqlite`를 쓰므로 화면(렌더러)에서 import 하지 않는다.
//
// 이 꾸러미는 원본 .ts 가 아니라 dist/ 의 컴파일 결과를 내보낸다.
// Node 는 node_modules 안의 .ts 는 타입 제거를 거부한다
// (ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING). 개발 실행은 심볼릭 링크라
// 실제 경로가 node_modules 밖이어서 통과했지만, asar 로 굽는 순간 그 안이 되어
// 설치본이 켜지자마자 죽었다(2026-09-11 실측). 그래서 컴파일해 싣는다.
// 굽는 일은 @chiyu/desktop 의 build:deps 가 build 앞에서 대신한다.
// `packages/domain/src/index.ts` 가 이 파일을 다시 내보내지 않는 이유가 그것이다.
import { DatabaseSync } from 'node:sqlite';

export type ArchiveRow = Record<string, unknown>;
export type SqlInput = string | number | null;

export type ArchiveFilters = {
  sourceSite: string[]; stage: string[]; diseaseId: string[]; outcome: string[]; bodyPart: string[];
  tenureBand: string[]; benefitType: string[]; contentStatus: string[]; cardType: string[];
  claimantType: string[]; reasonCode: string[]; reviewed: string;
};

export type ArchiveTenureQuery = { minMonths: number; maxMonths: number; label: string };
export type ArchiveQueryText = { textQuery: string; tenure: ArchiveTenureQuery | null };

export type ArchiveRequest = {
  dataset: 'all' | 'public' | 'office';
  filters: ArchiveFilters;
  query: ArchiveQueryText;
  limit: number;
  offset: number;
};

/** 이 저장소가 어떤 보조 표·색인을 갖췄는지. 없으면 본문 표를 직접 훑는다. */
export type ArchiveCapabilities = {
  hasFacetTable: boolean;
  hasTenureIndex: boolean;
  hasSummaryFlags: boolean;
  /** 판단 쟁점 색인 표가 있는지. 없으면 쟁점으로 좁히는 조건을 화면에 내지 않는다. */
  hasReasonIndex: boolean;
  /** 청구인 구분 열이 있는지. 예전에 만든 아카이브 파일에는 없다. */
  hasClaimantType: boolean;
};

export function detectArchiveCapabilities(db: DatabaseSync): ArchiveCapabilities {
  const has = (name: string) => Boolean(db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type IN ('table','index') AND name=?").get(name));
  const columnsOf = (table: string) =>
    new Set((db.prepare(`PRAGMA table_info(${table})`).all() as Array<Record<string, unknown>>).map((row) => String(row.name)));
  const columns = columnsOf('archive_facet');
  // 실제로 훑을 표에 그 열이 있어야 질의가 선다. 표가 갈리니 열도 그 표에서 확인한다.
  const scanColumns = has('archive_facet') ? columns : columnsOf('archive_item');
  return {
    hasFacetTable: has('archive_facet'),
    hasTenureIndex: has('archive_tenure_month'),
    hasSummaryFlags: columns.has('has_reason') && columns.has('has_legal'),
    hasReasonIndex: has('archive_reason'),
    hasClaimantType: scanColumns.has('claimant_type')
  };
}

export const emptyArchiveFilters = (): ArchiveFilters => ({
  sourceSite: [], stage: [], diseaseId: [], outcome: [], bodyPart: [],
  tenureBand: [], benefitType: [], contentStatus: [], cardType: [], claimantType: [], reasonCode: [], reviewed: ''
});

function sqlList(column: string, values: string[], bindings: SqlInput[]): string {
  if (!values.length) return '';
  bindings.push(...values);
  return `${column} IN (${values.map(() => '?').join(',')})`;
}

const ftsMatch = (textQuery: string) => textQuery.split(/\s+/).filter(Boolean)
  .map((token) => `"${token.replace(/"/g, '""')}"`).join(' AND ');

/** 검색 조건을 SQL 조각으로 만든다. 공공(읽기 전용)과 자체(금고)는 표 이름과 전문검색 조인이 다르다. */
export function buildArchiveWhere(
  filters: ArchiveFilters,
  query: ArchiveQueryText,
  isPublic: boolean,
  capabilities: ArchiveCapabilities
): { joins: string; where: string; bindings: SqlInput[] } {
  const bindings: SqlInput[] = [];
  const clauses: string[] = [];
  let joins = '';
  if (query.textQuery) {
    joins = isPublic ? 'JOIN archive_fts ON archive_fts.rowid=a.rowid' : 'JOIN office_archive_fts f ON f.archive_id=a.archive_id';
    clauses.push(isPublic ? 'archive_fts MATCH ?' : 'office_archive_fts MATCH ?');
    bindings.push(ftsMatch(query.textQuery));
  }
  if (query.tenure) {
    clauses.push(isPublic && capabilities.hasTenureIndex
      ? 'a.archive_id IN (SELECT m.archive_id FROM archive_tenure_month m WHERE m.months BETWEEN ? AND ?)'
      : 'EXISTS (SELECT 1 FROM json_each(a.tenure_month_values_json) tenure_value WHERE CAST(tenure_value.value AS INTEGER) BETWEEN ? AND ?)');
    bindings.push(query.tenure.minMonths, query.tenure.maxMonths);
  }
  const columns: Array<[string, string[]]> = [
    ['a.source_site', filters.sourceSite], ['a.procedure_stage', filters.stage], ['a.disease_id', filters.diseaseId],
    ['a.outcome', filters.outcome], ['a.body_part', filters.bodyPart], ['a.tenure_band', filters.tenureBand],
    ['a.benefit_type', filters.benefitType], ['a.content_status', filters.contentStatus], ['a.card_type', filters.cardType]
  ];
  for (const [column, values] of columns) {
    const clause = sqlList(column, values, bindings);
    if (clause) clauses.push(clause);
  }
  // 청구인 구분은 공공 자료에만 기록된다. 자체 사건에는 그 개념이 없으므로
  // 이 조건이 걸리면 자체 자료는 결과에서 빠져야 한다 — 남겨 두면 사업주 사건을 찾는데 우리 사건이 섞인다.
  if (filters.claimantType.length) {
    if (isPublic && capabilities.hasClaimantType) {
      const clause = sqlList('a.claimant_type', filters.claimantType, bindings);
      if (clause) clauses.push(clause);
    } else {
      clauses.push('1=0');
    }
  }
  // 쟁점은 자료 하나에 여럿 붙는다. 여러 개를 고르면 「그중 아무거나」가 아니라
  // 「고른 것을 모두 가진 자료」로 좁힌다 — 조건을 더할수록 결과가 넓어지면 필터가 아니다.
  for (const code of filters.reasonCode) {
    if (isPublic && capabilities.hasReasonIndex) {
      clauses.push('a.archive_id IN (SELECT r.archive_id FROM archive_reason r WHERE r.code=?)');
    } else {
      clauses.push("EXISTS (SELECT 1 FROM json_each(a.reason_codes_json) reason_code WHERE reason_code.value=?)");
    }
    bindings.push(code);
  }
  if (filters.reviewed === 'true' || filters.reviewed === 'false') {
    clauses.push('a.reviewed=?');
    bindings.push(filters.reviewed === 'true' ? 1 : 0);
  }
  return { joins, where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', bindings };
}

/** 집계·정렬은 좁은 동반 표에서 한다. 본문 표는 화면에 낼 행만 읽는다. */
export function archiveScanTable(table: string, isPublic: boolean, capabilities: ArchiveCapabilities): string {
  return isPublic && capabilities.hasFacetTable ? 'archive_facet' : table;
}

export function archiveCountExpression(joins: string): string {
  const trimmed = joins.trim();
  // 전문검색 조인은 rowid·archive_id 동등 조인이라 1:1 이다. 중복이 없으므로
  // COUNT(DISTINCT) 대신 COUNT(*) 로 세면 색인만으로 끝난다.
  if (!trimmed || /^JOIN (?:archive_fts ON archive_fts\.rowid=a\.rowid|office_archive_fts f ON f\.archive_id=a\.archive_id)$/.test(trimmed)) return 'COUNT(*)';
  return 'COUNT(DISTINCT a.archive_id)';
}

const parseJson = <T>(value: unknown, fallback: T): T => {
  if (typeof value !== 'string' || !value) return fallback;
  try { return JSON.parse(value) as T; } catch { return fallback; }
};

/** 저장 형태(JSON 문자열)를 화면이 쓰는 형태로 편다. */
export function presentArchiveRow(row: ArchiveRow): ArchiveRow {
  const payload = parseJson<Record<string, unknown>>(row.payload_json, {});
  return {
    ...payload, ...row,
    reviewed: Boolean(row.reviewed),
    reason_codes: parseJson<string[]>(row.reason_codes_json, []),
    legal_citations: parseJson<string[]>(row.legal_citations_json, []),
    tenure_month_values: parseJson<number[]>(row.tenure_month_values_json, []),
    document_sections: parseJson<unknown[]>(row.document_sections_json, []),
    work_profile: parseJson<Record<string, unknown>>(row.work_profile_json, {}),
    extraction_warnings: parseJson<string[]>(row.extraction_warnings_json, []),
    structure_version: row.structure_version || 'source-parse-v15',
    reason_codes_json: undefined, legal_citations_json: undefined, tenure_month_values_json: undefined,
    document_sections_json: undefined, work_profile_json: undefined, extraction_warnings_json: undefined, payload_json: undefined
  };
}

export function queryArchiveRows(
  db: DatabaseSync, table: string, isPublic: boolean,
  request: ArchiveRequest, capabilities: ArchiveCapabilities, fetchLimit: number
): { rows: ArchiveRow[]; total: number } {
  const built = buildArchiveWhere(request.filters, request.query, isPublic, capabilities);
  const scanTable = archiveScanTable(table, isPublic, capabilities);
  const countExpression = archiveCountExpression(built.joins);
  const total = Number((db.prepare(`SELECT ${countExpression} AS count FROM ${scanTable} a ${built.joins} ${built.where}`).get(...built.bindings) as Record<string, unknown>).count);
  const sortExpression = scanTable === 'archive_facet'
    ? 'a.has_reason DESC,COALESCE(a.decided_on,a.collected_at) DESC,a.title'
    : "CASE WHEN a.decision_reason IS NULL OR a.decision_reason='' THEN 1 ELSE 0 END,COALESCE(a.decided_on,a.collected_at) DESC,a.title";
  const identifierSql = countExpression === 'COUNT(*)'
    ? `SELECT a.archive_id AS archive_id FROM ${scanTable} a ${built.joins} ${built.where} ORDER BY ${sortExpression} LIMIT ?`
    : `SELECT a.archive_id AS archive_id FROM ${scanTable} a ${built.joins} ${built.where} GROUP BY a.archive_id ORDER BY ${sortExpression} LIMIT ?`;
  const identifiers = (db.prepare(identifierSql).all(...built.bindings, fetchLimit) as Array<Record<string, unknown>>).map((row) => String(row.archive_id));
  const rowsById = new Map<string, ArchiveRow>();
  if (identifiers.length) {
    const slots = identifiers.map(() => '?').join(',');
    for (const row of db.prepare(`SELECT * FROM ${table} WHERE archive_id IN (${slots})`).all(...identifiers) as ArchiveRow[]) {
      rowsById.set(String((row as Record<string, unknown>).archive_id), row);
    }
  }
  const rows = identifiers.flatMap((id) => { const row = rowsById.get(id); return row ? [row] : []; });
  return { rows: rows.map(presentArchiveRow), total };
}

/** 목록을 정렬하거나 본문을 읽지 않고 현재 조건의 건수만 센다. */
export function countArchiveRows(
  db: DatabaseSync, table: string, isPublic: boolean,
  request: ArchiveRequest, capabilities: ArchiveCapabilities
): number {
  const built = buildArchiveWhere(request.filters, request.query, isPublic, capabilities);
  const scanTable = archiveScanTable(table, isPublic, capabilities);
  return Number((db.prepare(`SELECT ${archiveCountExpression(built.joins)} AS count
    FROM ${scanTable} a ${built.joins} ${built.where}`).get(...built.bindings) as Record<string, unknown>).count);
}

export function archiveFacetRows(
  db: DatabaseSync, table: string, isPublic: boolean,
  request: ArchiveRequest, capabilities: ArchiveCapabilities, column: string, key: string
): Array<Record<string, unknown>> {
  const built = buildArchiveWhere(request.filters, request.query, isPublic, capabilities);
  const sql = `SELECT a.${column} AS value,${archiveCountExpression(built.joins)} AS count
    FROM ${archiveScanTable(table, isPublic, capabilities)} a ${built.joins} ${built.where}${built.where ? ' AND' : ' WHERE'}
    a.${column} IS NOT NULL AND a.${column}<>'' GROUP BY a.${column} ORDER BY count DESC,value LIMIT 80`;
  return (db.prepare(sql).all(...built.bindings) as Array<Record<string, unknown>>)
    .map((row) => ({ [key]: row.value, count: Number(row.count) }));
}

const archiveFacetColumns: Array<{ column: string; key: string }> = [
  { column: 'procedure_stage', key: 'stage' },
  { column: 'disease_id', key: 'disease_id' },
  { column: 'outcome', key: 'outcome' },
  { column: 'body_part', key: 'body_part' },
  { column: 'tenure_band', key: 'tenure_band' },
  { column: 'benefit_type', key: 'benefit_type' },
  { column: 'source_type', key: 'source_type' },
  { column: 'card_type', key: 'card_type' },
  { column: 'source_site', key: 'source_site' },
  { column: 'claimant_type', key: 'claimant_type' }
];

/** 필터로 좁힌 행을 한 번만 읽어 화면의 모든 분류와 요약을 함께 계산한다. */
export function archiveFacetBundleRows(
  db: DatabaseSync, table: string, isPublic: boolean,
  request: ArchiveRequest, capabilities: ArchiveCapabilities
): { facets: Record<string, Array<Record<string, unknown>>>; summary: Record<string, number> } {
  const built = buildArchiveWhere(request.filters, request.query, isPublic, capabilities);
  const useFlags = isPublic && capabilities.hasSummaryFlags;
  const selectColumns = archiveFacetColumns.map(({ column, key }) =>
    column === 'claimant_type' && !capabilities.hasClaimantType ? `NULL AS ${key}` : `a.${column} AS ${key}`);
  const sql = `SELECT ${selectColumns.join(',')},a.reviewed,
    ${useFlags ? 'a.has_reason' : "CASE WHEN a.decision_reason IS NOT NULL AND a.decision_reason<>'' THEN 1 ELSE 0 END"} AS has_reason,
    ${useFlags ? 'a.has_legal' : "CASE WHEN a.legal_citations_json IS NOT NULL AND a.legal_citations_json<>'[]' THEN 1 ELSE 0 END"} AS has_legal
    FROM ${archiveScanTable(table, isPublic, capabilities)} a ${built.joins} ${built.where}`;
  const counts = Object.fromEntries(archiveFacetColumns.map(({ key }) => [key, new Map<string, number>()])) as Record<string, Map<string, number>>;
  const summary = { total: 0, reviewed: 0, metadata_only: 0, with_reason: 0, with_legal: 0, decision_ready: 0 };
  for (const row of db.prepare(sql).iterate(...built.bindings) as Iterable<Record<string, unknown>>) {
    summary.total += 1;
    const reviewed = Number(row.reviewed) === 1;
    if (reviewed) summary.reviewed += 1;
    if (row.content_status === 'metadata_only') summary.metadata_only += 1;
    if (Number(row.has_reason) === 1) summary.with_reason += 1;
    if (Number(row.has_legal) === 1) summary.with_legal += 1;
    if (reviewed && row.outcome !== null && row.outcome !== '') summary.decision_ready += 1;
    for (const { key } of archiveFacetColumns) {
      const value = row[key];
      if (value === null || value === undefined || value === '') continue;
      const normalized = String(value);
      const countMap = counts[key]!;
      countMap.set(normalized, (countMap.get(normalized) ?? 0) + 1);
    }
  }
  const facets = Object.fromEntries(archiveFacetColumns.map(({ key }) => [key,
    [...counts[key]!].map(([value, count]) => ({ [key]: value, count }))
      .sort((a, b) => Number(b.count) - Number(a.count) || String(a[key]).localeCompare(String(b[key]), 'ko')).slice(0, 80)
  ]));
  return { facets, summary };
}

/**
 * 판단 쟁점별 자료 수. 쟁점은 자료 하나에 여럿 붙어 있어 다른 분류처럼 열 하나로 셀 수 없다.
 * 색인 표가 있으면 그것을 읽고, 없으면 JSON 을 펼쳐 센다(느리므로 화면은 색인이 있을 때만 쓴다).
 */
export function archiveReasonFacetRows(
  db: DatabaseSync, table: string, isPublic: boolean,
  request: ArchiveRequest, capabilities: ArchiveCapabilities
): Array<Record<string, unknown>> {
  // 공공 쟁점 선택지는 전체 아카이브의 안정된 분류표다. 현재 검색 결과와 매번 다시
  // 결합하면 98만여 쟁점 행을 반복 조회해 필터 한 번에 수 초가 걸린다. 실제 결과를
  // 좁히는 조건은 buildArchiveWhere 에 그대로 남고, 여기서는 선택지별 전체 건수만 읽는다.
  if (isPublic && capabilities.hasReasonIndex) {
    return (db.prepare(`SELECT code AS value,COUNT(*) AS count FROM archive_reason
      GROUP BY code ORDER BY count DESC,value LIMIT 60`).all() as Array<Record<string, unknown>>)
      .map((row) => ({ reason_code: String(row.value), count: Number(row.count) }));
  }
  const built = buildArchiveWhere(request.filters, request.query, isPublic, capabilities);
  const source = ', json_each(a.reason_codes_json) code';
  const value = 'code.value';
  const sql = `SELECT ${value} AS value, COUNT(*) AS count
    FROM ${archiveScanTable(table, isPublic, capabilities)} a ${built.joins} ${source} ${built.where}
    GROUP BY ${value} ORDER BY count DESC, value LIMIT 60`;
  return (db.prepare(sql).all(...built.bindings) as Array<Record<string, unknown>>)
    .map((row) => ({ reason_code: String(row.value), count: Number(row.count) }));
}

export function archiveSummaryRow(
  db: DatabaseSync, table: string, isPublic: boolean,
  request: ArchiveRequest, capabilities: ArchiveCapabilities
): Record<string, number> {
  const built = buildArchiveWhere(request.filters, request.query, isPublic, capabilities);
  const useFlags = isPublic && capabilities.hasSummaryFlags;
  const sql = `SELECT ${archiveCountExpression(built.joins)} AS total,
    COALESCE(SUM(CASE WHEN a.reviewed=1 THEN 1 ELSE 0 END),0) AS reviewed,
    COALESCE(SUM(CASE WHEN a.content_status='metadata_only' THEN 1 ELSE 0 END),0) AS metadata_only,
    COALESCE(SUM(CASE WHEN ${useFlags ? 'a.has_reason=1' : "a.decision_reason IS NOT NULL AND a.decision_reason<>''"} THEN 1 ELSE 0 END),0) AS with_reason,
    COALESCE(SUM(CASE WHEN ${useFlags ? 'a.has_legal=1' : "a.legal_citations_json IS NOT NULL AND a.legal_citations_json<>'[]'"} THEN 1 ELSE 0 END),0) AS with_legal,
    COALESCE(SUM(CASE WHEN a.reviewed=1 AND a.outcome IS NOT NULL AND a.outcome<>'' THEN 1 ELSE 0 END),0) AS decision_ready
    FROM ${archiveScanTable(table, isPublic, capabilities)} a ${built.joins} ${built.where}`;
  const row = db.prepare(sql).get(...built.bindings) as Record<string, unknown>;
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [key, Number(value)]));
}

export function mergeArchiveFacets(groups: Array<Array<Record<string, unknown>>>, key: string): Array<Record<string, unknown>> {
  const counts = new Map<string, number>();
  for (const group of groups) for (const row of group) counts.set(String(row[key]), (counts.get(String(row[key])) ?? 0) + Number(row.count));
  return [...counts].map(([value, count]) => ({ [key]: value, count }))
    .sort((a, b) => Number(b.count) - Number(a.count) || String(a[key]).localeCompare(String(b[key]), 'ko'));
}

/** 공공 아카이브를 읽기 전용으로 연다. 이 파일 밖에서 이 저장소에 쓰기로 열지 않는다. */
export function openPublicArchive(filename: string): { db: DatabaseSync; capabilities: ArchiveCapabilities; count: number } {
  const db = new DatabaseSync(filename, { readOnly: true });
  const capabilities = detectArchiveCapabilities(db);
  const count = Number((db.prepare('SELECT COUNT(*) AS count FROM archive_item').get() as Record<string, unknown>).count);
  return { db, capabilities, count };
}
