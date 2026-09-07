// 열 이름을 양식 칸에 맞추는 규칙은 @chiyu/case-workbook 하나에만 둔다.
// 이 파일은 서버가 쓰던 이름을 그대로 유지하기 위한 통로다.
import {
  canonicalHeader, normalizeHeader, sourceHeadersFor, mapRowToFormValues,
  type CaseFormFieldLike, type CaseFormLike
} from '@chiyu/case-workbook';
import type { LegacyWorkbookRow } from './workbook.js';

export type LegacyFormFieldDefinition = CaseFormFieldLike;
export type LegacyFormDefinition = { sourceSheet?: string; fields?: LegacyFormFieldDefinition[] };
export type LegacyMappedValue = string | number | boolean | null;

export type LegacyFormMappingSummary = {
  fieldCount: number;
  matchedFieldCount: number;
  missingSourceHeaders: string[];
  populatedFieldCount: number;
  outcomeReadyRows: number;
};

const protectedTiers = new Set(['B1', 'B2']);

export function normalizeLegacyHeader(value: string): string {
  return normalizeHeader(value);
}

export function canonicalLegacyHeader(value: string, sheetName?: string): string {
  return canonicalHeader(value, sheetName);
}

export function legacySourceHeaders(field: LegacyFormFieldDefinition): string[] {
  return sourceHeadersFor(field);
}

export function mapLegacyFormValues(row: LegacyWorkbookRow, definition: LegacyFormDefinition): Record<string, LegacyMappedValue> {
  return mapRowToFormValues(row, { diseaseId: row.diseaseId, sourceSheet: definition.sourceSheet ?? row.sheetName, fields: definition.fields ?? [] } as CaseFormLike);
}

function sourceFields(definition: LegacyFormDefinition): LegacyFormFieldDefinition[] {
  return (definition.fields ?? []).filter((field) => sourceHeadersFor(field).length > 0 && !protectedTiers.has(field.sensitivityTier ?? ''));
}

export function summarizeLegacyFormMapping(rows: LegacyWorkbookRow[], definition: LegacyFormDefinition): LegacyFormMappingSummary {
  const fields = sourceFields(definition);
  const headers = new Set(rows.flatMap((row) => (row.headers ?? row.columns.map((column) => column.header)).map((header) => canonicalHeader(header, row.sheetName))));
  const missingSourceHeaders = [...new Set(
    fields
      .filter((field) => !sourceHeadersFor(field).some((header) => headers.has(canonicalHeader(header, definition.sourceSheet))))
      .map((field) => sourceHeadersFor(field)[0]!)
  )];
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
