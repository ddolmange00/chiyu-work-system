import { expect, it } from 'vitest';
import { mapLegacyFormValues, summarizeLegacyFormMapping } from '../src/importMapping.js';

const row = {
  sheetName: '근골격계',
  rowNumber: 6,
  headerRow: 5,
  headers: ['연번', '접수일', '처분결과', '주민번호'],
  displayName: '가명',
  phone: '01012345678',
  rrn: '',
  caseReference: 'G-01',
  caseTitle: '근골격계 사건',
  diseaseId: 'msk',
  source: '소개',
  contractDate: null,
  agencyStage: '특진중',
  columns: [
    { index: 1, header: '연번', value: 'G-01' },
    { index: 2, header: '접수일', value: '2026-01-02' },
    { index: 3, header: '처분결과', value: '불승인' },
    { index: 4, header: '주민번호', value: '900101-1234567' }
  ],
  errors: []
};

const definition = {
  sourceSheet: '근골격계',
  fields: [
    { fieldKey: 'case.filed_date', sourceHeader: '접수일자', sensitivityTier: 'A' },
    { fieldKey: 'decision.outcome', sourceHeader: '처분결과', sensitivityTier: 'A' },
    { fieldKey: 'protected.rrn', sourceHeader: '주민번호', sensitivityTier: 'B1' },
    { fieldKey: 'msk.diagnosis', sourceHeader: '상병명', sensitivityTier: 'A' }
  ]
};

it('maps sheet-specific aliases and excludes protected source fields', () => {
  expect(mapLegacyFormValues(row, definition)).toEqual({
    'case.filed_date': '2026-01-02',
    'decision.outcome': '불승인'
  });
});

it('reports missing source headers without silently treating them as mapped', () => {
  expect(summarizeLegacyFormMapping([row], definition)).toMatchObject({
    fieldCount: 3,
    matchedFieldCount: 2,
    missingSourceHeaders: ['상병명'],
    populatedFieldCount: 2,
    outcomeReadyRows: 1
  });
});

it('maps optional archive factors and legal citations when the raw sheet provides them', () => {
  const archiveRow = {
    ...row,
    headers: [...row.headers, '판단 절차', '비교 신체 부위', '직력 구간', '보험급여·청구 유형', '비식별 사실·쟁점 요약', '인정·유리 요인', '관련 법률 조항'],
    columns: [
      ...row.columns,
      { index: 5, header: '판단 절차', value: '질병판정' },
      { index: 6, header: '비교 신체 부위', value: '우측 어깨' },
      { index: 7, header: '직력 구간', value: '10–20년' },
      { index: 8, header: '보험급여·청구 유형', value: '요양급여 최초 신청' },
      { index: 9, header: '비식별 사실·쟁점 요약', value: '14년간 반복적인 상지 거상 작업을 수행한 사례' },
      { index: 10, header: '인정·유리 요인', value: '반복 작업과 의학적 소견이 일치함' },
      { index: 11, header: '관련 법률 조항', value: '산업재해보상보험법 제37조' }
    ]
  };
  const archiveDefinition = {
    fields: [
      { fieldKey: 'archive.procedure_stage', sensitivityTier: 'C' },
      { fieldKey: 'archive.body_part', sensitivityTier: 'C' },
      { fieldKey: 'archive.tenure_band', sensitivityTier: 'C' },
      { fieldKey: 'archive.benefit_type', sensitivityTier: 'C' },
      { fieldKey: 'archive.summary', sensitivityTier: 'C' },
      { fieldKey: 'archive.favorable_factors', sensitivityTier: 'C' },
      { fieldKey: 'archive.legal_citations', sensitivityTier: 'C' }
    ]
  };
  expect(mapLegacyFormValues(archiveRow, archiveDefinition)).toEqual({
    'archive.procedure_stage': '질병판정',
    'archive.body_part': '우측 어깨',
    'archive.tenure_band': '10–20년',
    'archive.benefit_type': '요양급여 최초 신청',
    'archive.summary': '14년간 반복적인 상지 거상 작업을 수행한 사례',
    'archive.favorable_factors': '반복 작업과 의학적 소견이 일치함',
    'archive.legal_citations': '산업재해보상보험법 제37조'
  });
});
