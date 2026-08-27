import type { LegacyWorkbookRow } from './workbook.js';

export type LegacyFormFieldDefinition = {
  fieldKey: string;
  sourceHeader?: string;
  sensitivityTier?: string;
};

export type LegacyFormDefinition = {
  sourceSheet?: string;
  fields?: LegacyFormFieldDefinition[];
};

export type LegacyMappedValue = string | number | boolean | null;

export type LegacyFormMappingSummary = {
  fieldCount: number;
  matchedFieldCount: number;
  missingSourceHeaders: string[];
  populatedFieldCount: number;
  outcomeReadyRows: number;
};

const protectedTiers = new Set(['B1', 'B2']);
const sheetHeaderAliases: Record<string, Record<string, string>> = {
  '근골격계': { 접수일: '접수일자' },
  '직업성 암': { 담당자연락처: '공단담당자연락처' }
};

// 기존 로우데이터 양식에는 판단 아카이브 전용 열이 없을 수 있지만,
// 사용자가 열을 추가해 작성한 경우에는 표준 이름과 주요 별칭을 자동으로 읽습니다.
// 법조항은 원문에 실제로 적힌 경우에만 다음 투영 단계에서 보존합니다.
const optionalArchiveSourceHeaders: Record<string, string[]> = {
  'archive.procedure_stage': ['판단 절차', '절차 단계', '판단이 나온 절차 단계'],
  'archive.outcome': ['최종 판단 결과', '최종 처분·판단 결과'],
  'archive.decided_on': ['처분·선고일', '결정일', '판단일'],
  'archive.case_title': ['비식별 사례 제목', '사례 제목'],
  'archive.body_part': ['비교 신체 부위', '검색 부위'],
  'archive.occupation': ['비교 직종', '검색 직종'],
  'archive.tenure_band': ['직력 구간', '근속기간 구간'],
  'archive.benefit_type': ['보험급여·청구 유형', '급여 유형'],
  'archive.summary': ['비식별 사실·쟁점 요약', '사건 요약', '사례 요약'],
  'archive.decision_reason': ['판단 이유', '판단근거', '판정 이유', '결정 이유', '처분 이유'],
  'archive.favorable_factors': ['인정·유리 요인', '인정 유리 요인', '인정요인', '유리요인'],
  'archive.unfavorable_factors': ['불인정·불리 요인', '불인정 불리 요인', '불인정요인', '불리요인'],
  'archive.evidence_strategy': ['입증 전략·확보 증거', '입증 전략', '확보 증거'],
  'archive.medical_issue': ['의학 쟁점', '의학적 쟁점'],
  'archive.reason_codes': ['판단 키워드·코드', '판단 키워드', '판단 코드'],
  'archive.legal_citations': ['관련 법률 조항', '관련법률조항', '법률 조항', '법조항', '관련 법조문', '참조조문'],
  'archive.next_check': ['다음 착수에서 먼저 확인할 점', '다음 확인사항'],
  'archive.source_reference': ['결정문·자료 참조 위치', '자료 참조 위치', '원문 위치']
};

export function normalizeLegacyHeader(value: string): string {
  return value.replace(/[\s·/]+/g, '').trim();
}

export function canonicalLegacyHeader(value: string, sheetName?: string): string {
  const normalized = normalizeLegacyHeader(value);
  return sheetName ? sheetHeaderAliases[sheetName]?.[normalized] ?? normalized : normalized;
}

function sourceHeaders(field: LegacyFormFieldDefinition): string[] {
  return field.sourceHeader ? [field.sourceHeader] : optionalArchiveSourceHeaders[field.fieldKey] ?? [];
}

export function legacySourceHeaders(field: LegacyFormFieldDefinition): string[] {
  return sourceHeaders(field);
}

function sourceFields(definition: LegacyFormDefinition): LegacyFormFieldDefinition[] {
  return (definition.fields ?? []).filter((field) => sourceHeaders(field).length > 0 && !protectedTiers.has(field.sensitivityTier ?? ''));
}

export function mapLegacyFormValues(row: LegacyWorkbookRow, definition: LegacyFormDefinition): Record<string, LegacyMappedValue> {
  const grouped = new Map<string, Array<LegacyWorkbookRow['columns'][number]>>();
  for (const column of row.columns) {
    const key = canonicalLegacyHeader(column.header, row.sheetName);
    grouped.set(key, [...(grouped.get(key) ?? []), column]);
  }
  const used = new Map<string, number>();
  const values: Record<string, LegacyMappedValue> = {};
  for (const field of definition.fields ?? []) {
    if (protectedTiers.has(field.sensitivityTier ?? '')) continue;
    for (const header of sourceHeaders(field)) {
      const key = canonicalLegacyHeader(header, row.sheetName);
      const index = used.get(key) ?? 0;
      const column = grouped.get(key)?.[index];
      if (!column) continue;
      used.set(key, index + 1);
      if (column.value !== null && String(column.value).trim()) values[field.fieldKey] = column.value;
      break;
    }
  }
  return values;
}

export function summarizeLegacyFormMapping(rows: LegacyWorkbookRow[], definition: LegacyFormDefinition): LegacyFormMappingSummary {
  const fields = sourceFields(definition);
  const headers = new Set(rows.flatMap((row) => (row.headers ?? row.columns.map((column) => column.header)).map((header) => canonicalLegacyHeader(header, row.sheetName))));
  const missingSourceHeaders = [...new Set(fields.filter((field) => !sourceHeaders(field).some((header) => headers.has(canonicalLegacyHeader(header, definition.sourceSheet)))).map((field) => sourceHeaders(field)[0]!))];
  const mappedRows = rows.map((row) => mapLegacyFormValues(row, definition));
  const outcomeReadyRows = mappedRows.filter((values) => Boolean(values['archive.outcome'] ?? values['decision.outcome'])).length;
  return {
    fieldCount: fields.length,
    matchedFieldCount: fields.length - missingSourceHeaders.length,
    missingSourceHeaders,
    populatedFieldCount: mappedRows.reduce((sum, values) => sum + Object.keys(values).length, 0),
    outcomeReadyRows
  };
}
