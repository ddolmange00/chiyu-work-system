// 엑셀을 읽는 규칙 자체는 @chiyu/case-workbook 하나에만 둔다.
// 여기에는 서버에만 해당하는 판정(주민번호가 있는 줄은 서버가 받지 않는다)만 남긴다.
// 규칙을 두 곳에 두면 데스크톱만 고쳐지고 서버가 조용히 옛 규칙으로 읽는다.
import { parseCaseWorkbook, maskName, maskPhone, type CaseWorkbookRow } from '@chiyu/case-workbook';

export type LegacyWorkbookRow = CaseWorkbookRow & { errors: string[] };

// 서버는 B1 봉투를 다루지 않으므로 주민번호가 적힌 줄을 그대로 받지 않는다.
function serverRowErrors(row: CaseWorkbookRow): string[] {
  const errors: string[] = [];
  if (!row.displayName) errors.push('성명 누락');
  if (!/^0\d{8,10}$/.test(row.phone)) errors.push('연락처 형식 오류');
  if (row.rrn) errors.push('주민번호가 있는 행은 데스크톱 B1 봉투가 필요합니다.');
  return errors;
}

export function parseLegacyWorkbook(bytes: Uint8Array): { rows: LegacyWorkbookRow[]; sheetSummary: Array<{ sheet: string; rows: number; ready: number; invalid: number }> } {
  const parsed = parseCaseWorkbook(bytes);
  const rows: LegacyWorkbookRow[] = parsed.rows.map((row) => ({ ...row, errors: serverRowErrors(row) }));
  const sheetSummary = parsed.sheetSummary.map((summary) => {
    const sheetRows = rows.filter((row) => row.sheetName === summary.sheet);
    return {
      sheet: summary.sheet,
      rows: sheetRows.length,
      ready: sheetRows.filter((row) => !row.errors.length).length,
      invalid: sheetRows.filter((row) => row.errors.length).length
    };
  });
  // 아예 없는 시트도 예전처럼 「읽지 못함」으로 알린다.
  for (const skipped of parsed.skippedSheets) sheetSummary.push({ sheet: skipped.sheet, rows: 0, ready: 0, invalid: 1 });
  return { rows, sheetSummary };
}

export function maskImportPreview(row: LegacyWorkbookRow) {
  return {
    sheet: row.sheetName, rowNumber: row.rowNumber, displayName: maskName(row.displayName), phone: maskPhone(row.phone),
    caseReference: row.caseReference, caseTitle: row.caseTitle, diseaseId: row.diseaseId, stage: row.agencyStage, errors: row.errors
  };
}
