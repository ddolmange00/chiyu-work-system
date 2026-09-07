export type CaseWorkbookColumn = { index: number; header: string; value: string | number | boolean | null };

export type CaseWorkbookRow = {
  sheetName: string; rowNumber: number; headerRow: number;
  displayName: string; phone: string; rrn: string;
  caseReference: string; caseTitle: string; diseaseId: string;
  source: string; contractDate: string | null; agencyStage: string;
  headers: string[]; columns: CaseWorkbookColumn[];
};

export type CaseWorkbookSheetSummary = { sheet: string; diseaseId: string; headerRow: number; rows: number };
export type CaseWorkbookSkippedSheet = { sheet: string; reason: string };

export type CaseWorkbookHeaderReport = {
  sheet: string;
  matched: Array<{ column: string; field: string }>;
  unmatchedFileColumns: string[];
  unusedFormFields: string[];
  identityColumns: string[];
};

export type CaseImportReviewRow = {
  sheet: string; rowNumber: number; diseaseId: string;
  caseReference: string; caseTitle: string;
  displayName: string; phone: string;
  hasRrn: boolean; reasons: string[]; needsReview: boolean;
};

export type CaseFormFieldLike = {
  fieldKey: string; label?: string; sourceHeader?: string;
  sensitivityTier?: string; analysisAllowed?: boolean;
};

export type CaseFormLike = {
  diseaseId: string; sourceSheet: string;
  fields: CaseFormFieldLike[];
};

export type CaseExportRecord = {
  diseaseId: string;
  caseReference?: string; displayName?: string; phone?: string;
  values?: Record<string, string | number | boolean | null | undefined>;
};

export type CaseExportMode = 'disease' | 'all' | 'analysis';

export type CaseWorkbookBuildResult = {
  bytes: Buffer;
  sheets: Array<{ sheet: string; diseaseId: string; columns: number; rows: number }>;
  omittedProtected: number;
  mode: CaseExportMode;
};

export declare const sheetMeta: Record<string, { headerRow: number; diseaseId: string }>;
export declare const sheetByDisease: Map<string, string>;
export declare const identityColumns: Array<{ key: string; header: string; personal: boolean }>;

export declare function normalizeHeader(value: unknown): string;
export declare function canonicalHeader(value: unknown, sheetName?: string): string;
export declare function sourceHeadersFor(field: CaseFormFieldLike): string[];

export declare function parseCaseWorkbook(bytes: Uint8Array): {
  rows: CaseWorkbookRow[];
  sheetSummary: CaseWorkbookSheetSummary[];
  skippedSheets: CaseWorkbookSkippedSheet[];
};

export declare function matchWorkbookHeaders(rows: CaseWorkbookRow[], forms?: CaseFormLike[]): CaseWorkbookHeaderReport[];
export declare function mapRowToFormValues(row: CaseWorkbookRow, form: CaseFormLike): Record<string, string | number | boolean>;
export declare function reviewImportRows(rows: CaseWorkbookRow[]): CaseImportReviewRow[];
export declare function maskName(value: unknown): string;
export declare function maskPhone(value: unknown): string;

export declare function buildCaseWorkbook(input: {
  mode?: CaseExportMode;
  diseaseId?: string;
  forms?: CaseFormLike[];
  records?: CaseExportRecord[];
}): CaseWorkbookBuildResult;
