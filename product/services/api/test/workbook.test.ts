import { expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { parseLegacyWorkbook } from '../src/workbook.js';

function workbookBytes(): Buffer {
  const workbook = XLSX.utils.book_new();
  const blankRows = (count: number) => Array.from({ length: count }, () => [] as unknown[]);
  const makeSheet = (headerRow: number, headers: string[], values: unknown[]) =>
    XLSX.utils.aoa_to_sheet([...blankRows(headerRow - 1), headers, values]);

  XLSX.utils.book_append_sheet(workbook, makeSheet(5, ['연번', '성명', '연락처', '접수일', '처분결과'], ['G-01', '가명', '010-1234-5678', '2026-01-02', '']), '근골격계');
  XLSX.utils.book_append_sheet(workbook, makeSheet(6, ['연번', '성명', '연락처'], ['N-01', '가명', '010-2345-6789']), '난청');
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([['연번'], ['IGNORED-01']]), '전체');
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
}

it('keeps physical headers and reads only supported disease sheets', () => {
  const parsed = parseLegacyWorkbook(workbookBytes());

  expect(parsed.rows).toHaveLength(2);
  expect(parsed.rows.map((row) => row.sheetName)).toEqual(['난청', '근골격계']);
  expect(parsed.rows.find((row) => row.sheetName === '근골격계')?.headers).toContain('처분결과');
  expect(parsed.rows.some((row) => row.sheetName === '전체')).toBe(false);
  expect(parsed.sheetSummary.find((summary) => summary.sheet === '근골격계')).toMatchObject({ rows: 1, ready: 1, invalid: 0 });
});
