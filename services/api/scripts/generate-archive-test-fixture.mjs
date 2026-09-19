import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as XLSX from 'xlsx';

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const productRoot = path.resolve(apiRoot, '..', '..');
const workspaceRoot = path.resolve(productRoot, '..');
const inputPath = path.join(workspaceRoot, '치유 로우데이터.xlsx');
const backupRoot = path.join(productRoot, 'backups');

const sheetMeta = {
  전체: { headerRow: 5 },
  난청: { headerRow: 5 },
  근골격계: { headerRow: 4 },
  진폐최초: { headerRow: 4 },
  COPD: { headerRow: 4 },
  '직업성 암': { headerRow: 4 },
  기타: { headerRow: 4 }
};

const normalizeHeader = (value) => String(value ?? '').replace(/[\s/]+/g, '').trim();
const claimDates = ['2026-07-01', '2026-07-15', '2026-08-01', '2026-08-15', '2026-09-01', '2026-09-15', '2026-10-01', '2026-10-15', '2026-11-01', '2026-11-15'];

function headerIndex(headers, names, occurrence = 0) {
  const candidates = Array.isArray(names) ? names : [names];
  for (const name of candidates) {
    const target = normalizeHeader(name);
    const exact = headers.reduce((indexes, header, index) => {
      if (normalizeHeader(header) === target) indexes.push(index);
      return indexes;
    }, []);
    if (exact[occurrence] !== undefined) return exact[occurrence];
  }
  for (const name of candidates) {
    const target = normalizeHeader(name);
    const partial = headers.reduce((indexes, header, index) => {
      const normalized = normalizeHeader(header);
      if (normalized.includes(target) || target.includes(normalized)) indexes.push(index);
      return indexes;
    }, []);
    if (partial[occurrence] !== undefined) return partial[occurrence];
  }
  return -1;
}

function setHeader(row, headers, names, value, occurrence = 0) {
  const index = headerIndex(headers, names, occurrence);
  if (index >= 0) row[index] = value;
}

function blankRow(columnCount) {
  return Array.from({ length: columnCount }, () => null);
}

function fillCommon(row, headers, item) {
  setHeader(row, headers, '연번', item.reference);
  setHeader(row, headers, ['성명', '재해자명'], item.name);
  setHeader(row, headers, '연락처', item.phone);
  setHeader(row, headers, '영업담당자', '가상테스트담당');
  setHeader(row, headers, '영업 경로', '테스트데이터');
  setHeader(row, headers, '약정일자', item.contractDate);
  setHeader(row, headers, '담당자', '가상테스트담당');
  setHeader(row, headers, '소속/대리인', '치유 테스트팀');
  setHeader(row, headers, ['접수일자', '접수일'], item.intakeDate);
  setHeader(row, headers, '진행상황', '처분완료');
  setHeader(row, headers, '지사', '가상 테스트지사');
  setHeader(row, headers, '공단 담당자', '가상 검토담당');
  setHeader(row, headers, '공단 담당자 연락처', '내부 테스트 연락망');
  setHeader(row, headers, '비고', item.note);
}

function fillHearing(row, headers, item) {
  fillCommon(row, headers, item);
  setHeader(row, headers, '초진병원', '가상 이비인후과');
  setHeader(row, headers, '1차 초진', item.firstExamDate);
  setHeader(row, headers, '특진병원', '가상 대학병원');
  setHeader(row, headers, '진찰요구서', item.requestDate);
  setHeader(row, headers, '전문조사기관', '가상 전문조사기관');
  setHeader(row, headers, '전문조사 진찰요구서', item.researchRequestDate);
  for (let index = 1; index <= 4; index += 1) setHeader(row, headers, `${index}차 특진`, item.specialDates[index - 1]);
  setHeader(row, headers, '기도', item.airConduction, 0);
  setHeader(row, headers, '골도', item.boneConduction, 0);
  setHeader(row, headers, '어음', item.speech, 0);
  setHeader(row, headers, 'ABR', item.abr, 0);
  setHeader(row, headers, '임피던스', item.impedance, 0);
  setHeader(row, headers, '특이사항', item.note, 0);
  setHeader(row, headers, '조사 일정', item.investigationDate);
  setHeader(row, headers, '재특진병원', '가상 재특진병원');
  for (let index = 1; index <= 4; index += 1) setHeader(row, headers, `${index}차 재특진`, item.reexamDates[index - 1]);
  setHeader(row, headers, '기도', item.reexamAirConduction, 1);
  setHeader(row, headers, '골도', item.reexamBoneConduction, 1);
  setHeader(row, headers, '어음', item.reexamSpeech, 1);
  setHeader(row, headers, 'ABR', item.reexamAbr, 1);
  setHeader(row, headers, '임피던스', item.reexamImpedance, 1);
  setHeader(row, headers, '특이사항', item.reexamNote, 1);
  setHeader(row, headers, '처분결과', item.outcome);
  setHeader(row, headers, '처분일자', item.decisionDate);
}

function fillMusculoskeletal(row, headers, item) {
  fillCommon(row, headers, item);
  setHeader(row, headers, '전문조사/지사조사', '지사조사');
  setHeader(row, headers, '전문조사 진찰요구서', item.requestDate);
  setHeader(row, headers, '전문조사 일정', item.investigationDate);
  setHeader(row, headers, '부위', item.bodyPart);
  setHeader(row, headers, '상병명', item.diagnosis);
  setHeader(row, headers, '직종', item.occupation);
  setHeader(row, headers, '직력', item.tenure);
  setHeader(row, headers, '질판위', '가상 질판위원회');
  setHeader(row, headers, '질판위 접수', item.committeeFiledDate);
  setHeader(row, headers, '질판위 심의', item.committeeHearingDate);
  setHeader(row, headers, '접수지연사유/불승인사유 (비고)', item.reason);
  setHeader(row, headers, '처분결과', item.outcome);
  setHeader(row, headers, '요양 승인/불승인 일자', item.decisionDate);
  setHeader(row, headers, '장해승인일자', item.disabilityDate);
  setHeader(row, headers, '의료기관명', '가상 재활의학과');
  setHeader(row, headers, '요양관할지사', '가상 테스트지사');
  setHeader(row, headers, '요양시작일', item.careStartDate);
  setHeader(row, headers, '요양종결일', item.careEndDate);
  setHeader(row, headers, '청구주기', '월 1회');
  for (let index = 1; index <= 10; index += 1) setHeader(row, headers, `${index}차 신청`, claimDates[index - 1]);
}

function fillOther(row, headers, item) {
  fillCommon(row, headers, item);
  setHeader(row, headers, '사건종류', item.caseKind);
  setHeader(row, headers, '부위', item.bodyPart);
  setHeader(row, headers, '상병명', item.diagnosis);
  setHeader(row, headers, '직종', item.occupation);
  setHeader(row, headers, '직력', item.tenure);
  setHeader(row, headers, '전문조사/지사조사', '지사조사');
  setHeader(row, headers, '전문조사 진찰요구서', item.requestDate);
  setHeader(row, headers, '전문조사 일정', item.investigationDate);
  setHeader(row, headers, '질판위', '가상 질판위원회');
  setHeader(row, headers, '질판위 접수', item.committeeFiledDate);
  setHeader(row, headers, '질판위 심의', item.committeeHearingDate);
  setHeader(row, headers, '접수지연사유/불승인사유 (비고)', item.reason);
  setHeader(row, headers, '처분결과', item.outcome);
  setHeader(row, headers, '요양 승인/불승인 일자', item.decisionDate);
  setHeader(row, headers, '장해승인일자', item.disabilityDate);
  setHeader(row, headers, '의료기관명', '가상 종합병원');
  setHeader(row, headers, '요양관할지사', '가상 테스트지사');
  setHeader(row, headers, '요양시작일', item.careStartDate);
  setHeader(row, headers, '요양종결일', item.careEndDate);
  setHeader(row, headers, '청구주기', '월 1회');
  for (let index = 1; index <= 10; index += 1) setHeader(row, headers, `${index}차 신청`, claimDates[index - 1]);
}

const seedTestCases = {
  난청: [
    {
      reference: 'N-TEST-01', name: '가상 난청 승인사례', phone: '010-9000-1001', contractDate: '2026-06-01', intakeDate: '2026-06-05',
      firstExamDate: '2026-06-07', requestDate: '2026-06-10', researchRequestDate: '2026-06-12', specialDates: ['2026-06-15', '2026-06-22', '2026-06-29', '2026-07-06'],
      airConduction: '45', boneConduction: '30', speech: '78', abr: '정상', impedance: 'A형', note: '반복 소음 노출과 검사 기록이 일관되고, 산업재해보상보험법 제37조 및 같은 법 시행령 제34조의 업무상 재해 인정기준에 부합합니다.', investigationDate: '2026-07-10',
      reexamDates: ['2026-07-15', '2026-07-22', '2026-07-29', '2026-08-05'], reexamAirConduction: '44', reexamBoneConduction: '29', reexamSpeech: '80', reexamAbr: '정상', reexamImpedance: 'A형', reexamNote: '재검에서도 유사 소견입니다.',
      outcome: '인정', decisionDate: '2026-08-20', note: '반복 소음 노출과 검사 기록이 일관되고, 산업재해보상보험법 제37조 및 같은 법 시행령 제34조의 업무상 재해 인정기준에 부합합니다.'
    },
    {
      reference: 'N-TEST-02', name: '가상 난청 불승인사례', phone: '010-9000-1002', contractDate: '2026-06-02', intakeDate: '2026-06-06',
      firstExamDate: '2026-06-08', requestDate: '2026-06-11', researchRequestDate: '2026-06-13', specialDates: ['2026-06-16', '2026-06-23', '2026-06-30', '2026-07-07'],
      airConduction: '25', boneConduction: '20', speech: '92', abr: '정상', impedance: 'A형', note: '청력 검사 수치가 인정기준에 미달하고 업무상 소음 노출과의 인과관계 자료도 부족하여, 산업재해보상보험법 제37조 및 같은 법 시행령 제34조의 요건을 충족하지 못합니다.', investigationDate: '2026-07-11',
      reexamDates: ['2026-07-16', '2026-07-23', '2026-07-30', '2026-08-06'], reexamAirConduction: '24', reexamBoneConduction: '19', reexamSpeech: '93', reexamAbr: '정상', reexamImpedance: 'A형', reexamNote: '재검에서도 기준 미달입니다.',
      outcome: '불승인', decisionDate: '2026-08-21', note: '청력 검사 수치가 인정기준에 미달하고 업무상 소음 노출과의 인과관계 자료도 부족하여, 산업재해보상보험법 제37조 및 같은 법 시행령 제34조의 요건을 충족하지 못합니다.'
    }
  ],
  근골격계: [
    {
      reference: 'G-TEST-01', name: '가상 어깨 인정사례', phone: '010-9000-1003', contractDate: '2026-06-03', intakeDate: '2026-06-07',
      bodyPart: '양측 어깨', diagnosis: '회전근개 파열', occupation: '가상 조립작업자', tenure: '12년', requestDate: '2026-06-10', investigationDate: '2026-06-15',
      committeeFiledDate: '2026-06-20', committeeHearingDate: '2026-07-05', reason: '반복 작업량과 의학적 소견이 같은 방향으로 확인되고, 산업재해보상보험법 제37조 및 같은 법 시행령 제34조의 업무상 질병 인정기준에 부합합니다.', outcome: '인정', decisionDate: '2026-07-20', disabilityDate: '2026-08-05', careStartDate: '2026-07-21', careEndDate: '2026-08-20', note: '가상 인정 테스트 데이터'
    },
    {
      reference: 'G-TEST-02', name: '가상 무릎 불승인사례', phone: '010-9000-1004', contractDate: '2026-06-04', intakeDate: '2026-06-08',
      bodyPart: '오른쪽 무릎', diagnosis: '반월상 연골 손상', occupation: '가상 물류작업자', tenure: '8년', requestDate: '2026-06-11', investigationDate: '2026-06-16',
      committeeFiledDate: '2026-06-21', committeeHearingDate: '2026-07-06', reason: '업무부담 자료가 부족하고 퇴행성 소견이 주된 원인으로 확인되어, 산업재해보상보험법 제37조 및 같은 법 시행령 제34조의 업무상 질병 인정기준을 충족하지 못합니다.', outcome: '불승인', decisionDate: '2026-07-21', disabilityDate: '2026-08-06', careStartDate: '2026-07-22', careEndDate: '2026-08-21', note: '가상 불승인 테스트 데이터'
    }
  ],
  기타: [
    {
      reference: 'K-TEST-01', name: '가상 출퇴근 인정사례', phone: '010-9000-1005', contractDate: '2026-06-05', intakeDate: '2026-06-09', caseKind: '출퇴근재해',
      bodyPart: '왼쪽 발목', diagnosis: '발목 인대 손상', occupation: '가상 사무직', tenure: '5년', requestDate: '2026-06-12', investigationDate: '2026-06-17',
      committeeFiledDate: '2026-06-22', committeeHearingDate: '2026-07-07', reason: '통상적인 출퇴근 경로와 사고 시각이 객관 자료로 확인되어, 산업재해보상보험법 제37조 및 같은 법 시행령 제35조의 출퇴근 재해 인정요건에 부합합니다.', outcome: '인정', decisionDate: '2026-07-22', disabilityDate: '2026-08-07', careStartDate: '2026-07-23', careEndDate: '2026-08-22', note: '가상 인정 테스트 데이터'
    },
    {
      reference: 'K-TEST-02', name: '가상 사고 불승인사례', phone: '010-9000-1006', contractDate: '2026-06-06', intakeDate: '2026-06-10', caseKind: '업무상사고',
      bodyPart: '허리', diagnosis: '요추 염좌', occupation: '가상 현장관리자', tenure: '3년', requestDate: '2026-06-13', investigationDate: '2026-06-18',
      committeeFiledDate: '2026-06-23', committeeHearingDate: '2026-07-08', reason: '사고 발생 시점과 업무 수행 사이의 객관 자료가 부족하여, 산업재해보상보험법 제37조 및 같은 법 시행령 제35조의 출퇴근 재해 인정요건을 충족하지 못합니다.', outcome: '불승인', decisionDate: '2026-07-23', disabilityDate: '2026-08-08', careStartDate: '2026-07-24', careEndDate: '2026-08-23', note: '가상 불승인 테스트 데이터'
    }
  ]
};

const fixtureReasons = {
  난청: {
    favorable: '반복 소음 노출과 검사 기록이 일관되고, 산업재해보상보험법 제37조와 산업재해보상보험법 시행령 제34조의 업무상 재해 인정기준에 부합합니다.',
    unfavorable: '청력 검사 수치가 인정기준에 미달하고 업무상 소음 노출과의 인과관계 자료도 부족하여, 산업재해보상보험법 제37조와 산업재해보상보험법 시행령 제34조의 요건을 충족하지 못합니다.'
  },
  근골격계: {
    favorable: '반복 작업량과 의학적 소견이 같은 방향으로 확인되고, 산업재해보상보험법 제37조와 산업재해보상보험법 시행령 제34조의 업무상 질병 인정기준에 부합합니다.',
    unfavorable: '업무부담 자료가 부족하고 퇴행성 소견이 주된 원인으로 확인되어, 산업재해보상보험법 제37조와 산업재해보상보험법 시행령 제34조의 업무상 질병 인정기준을 충족하지 못합니다.'
  },
  기타: {
    favorable: '통상적인 출퇴근 경로와 사고 시각이 객관 자료로 확인되어, 산업재해보상보험법 제37조와 산업재해보상보험법 시행령 제35조의 출퇴근 재해 인정요건에 부합합니다.',
    unfavorable: '사고 발생 시점과 업무 수행 사이의 객관 자료가 부족하여, 산업재해보상보험법 제37조와 산업재해보상보험법 시행령 제35조의 출퇴근 재해 인정요건을 충족하지 못합니다.'
  }
};

function makeFixtureVariants(sheetName, prefix, count, favorableCount, phoneOffset) {
  const label = sheetName === '난청' ? '난청' : sheetName === '근골격계' ? '근골격계' : '기타';
  return Array.from({ length: count }, (_, index) => {
    const favorable = index < favorableCount;
    const outcome = favorable ? '인정' : '불승인';
    const seed = seedTestCases[sheetName][favorable ? 0 : 1];
    const number = String(index + 1).padStart(2, '0');
    const reason = fixtureReasons[sheetName][favorable ? 'favorable' : 'unfavorable'];
    return {
      ...seed,
      reference: `${prefix}-TEST-${number}`,
      name: `가상 ${label} ${outcome}사례 ${number}`,
      phone: `010-9000-${String(1000 + phoneOffset + index).padStart(4, '0')}`,
      outcome,
      reason,
      note: reason,
      contractDate: `2026-06-${String((index % 20) + 1).padStart(2, '0')}`,
      intakeDate: `2026-06-${String((index % 20) + 5).padStart(2, '0')}`,
      decisionDate: `2026-08-${String((index % 20) + 1).padStart(2, '0')}`
    };
  });
}

const testCases = {
  난청: makeFixtureVariants('난청', 'N', 10, 5, 1),
  근골격계: makeFixtureVariants('근골격계', 'G', 25, 12, 11),
  기타: makeFixtureVariants('기타', 'K', 15, 8, 36)
};

function makeCaseRow(sheetName, headers, item) {
  const row = blankRow(headers.length);
  if (sheetName === '난청') fillHearing(row, headers, item);
  if (sheetName === '근골격계') fillMusculoskeletal(row, headers, item);
  if (sheetName === '기타') fillOther(row, headers, item);
  return row;
}

function setCellValue(sheet, rowIndex, columnIndex, value) {
  const address = XLSX.utils.encode_cell({ r: rowIndex, c: columnIndex });
  const previous = sheet[address] ?? {};
  if (value === null || value === undefined || value === '') {
    delete previous.v;
    delete previous.w;
    delete previous.f;
    delete previous.t;
    if (Object.keys(previous).length > 0) sheet[address] = previous;
    else delete sheet[address];
    return;
  }
  sheet[address] = { ...previous, v: value, t: typeof value === 'number' ? 'n' : 's' };
  delete sheet[address].w;
  delete sheet[address].f;
}

function rowValues(sheet, rowIndex, maxColumn) {
  return Array.from({ length: maxColumn + 1 }, (_, columnIndex) => {
    const cell = sheet[XLSX.utils.encode_cell({ r: rowIndex, c: columnIndex })];
    return cell?.v ?? null;
  });
}

function replaceDataRows(workbook, sheetName, dataRows) {
  const sheet = workbook.Sheets[sheetName];
  const meta = sheetMeta[sheetName];
  if (!sheet || !meta) throw new Error(`FIXTURE_SHEET_NOT_FOUND:${sheetName}`);
  const range = XLSX.utils.decode_range(sheet['!ref']);
  const headers = rowValues(sheet, meta.headerRow, range.e.c);
  for (let rowIndex = meta.headerRow + 1; rowIndex <= range.e.r; rowIndex += 1) {
    for (let columnIndex = range.s.c; columnIndex <= range.e.c; columnIndex += 1) setCellValue(sheet, rowIndex, columnIndex, null);
  }
  for (const [offset, row] of dataRows.entries()) {
    const rowIndex = meta.headerRow + 1 + offset;
    for (let columnIndex = 0; columnIndex < headers.length; columnIndex += 1) setCellValue(sheet, rowIndex, columnIndex, row[columnIndex] ?? null);
  }
  range.e.r = meta.headerRow + dataRows.length;
  sheet['!ref'] = XLSX.utils.encode_range(range);
  return { headers, rows: dataRows.length };
}

function replaceSummaryRows(workbook, summaryRows) {
  const sheet = workbook.Sheets.전체;
  const range = XLSX.utils.decode_range(sheet['!ref']);
  const headers = rowValues(sheet, sheetMeta.전체.headerRow, range.e.c);
  for (let rowIndex = sheetMeta.전체.headerRow + 1; rowIndex <= range.e.r; rowIndex += 1) {
    for (let columnIndex = range.s.c; columnIndex <= range.e.c; columnIndex += 1) setCellValue(sheet, rowIndex, columnIndex, null);
  }
  for (const [offset, item] of summaryRows.entries()) {
    const rowIndex = sheetMeta.전체.headerRow + 1 + offset;
    setHeader(item, headers, '연번', item.reference);
    setHeader(item, headers, '성명', item.name);
    setHeader(item, headers, '사건종류', item.caseKind);
    setHeader(item, headers, '영업담당자', '가상테스트담당');
    setHeader(item, headers, '영업경로', '테스트데이터');
    setHeader(item, headers, '담당자', '가상테스트담당');
    setHeader(item, headers, '약정일자', item.contractDate);
    setHeader(item, headers, '접수일자', item.intakeDate);
    setHeader(item, headers, '진행경과', '처분완료');
    setHeader(item, headers, '지사', '가상 테스트지사');
    setHeader(item, headers, '공단 담당자', '가상 검토담당');
    setHeader(item, headers, '비고', item.note);
    setHeader(item, headers, '연락처', item.phone);
    for (let columnIndex = 0; columnIndex < headers.length; columnIndex += 1) setCellValue(sheet, rowIndex, columnIndex, item[columnIndex] ?? null);
  }
  range.e.r = sheetMeta.전체.headerRow + summaryRows.length;
  sheet['!ref'] = XLSX.utils.encode_range(range);
}

function updateSummaryCounts(workbook) {
  const sheet = workbook.Sheets.전체;
  const range = XLSX.utils.decode_range(sheet['!ref']);
  const statusHeaders = rowValues(sheet, 0, range.e.c);
  const outcomeHeaders = rowValues(sheet, 2, range.e.c);
  for (let columnIndex = 0; columnIndex < statusHeaders.length; columnIndex += 1) {
    const label = String(statusHeaders[columnIndex] ?? '').trim();
    const total = Object.values(testCases).flat().length;
    const value = ['약정완료', '접수완료'].includes(label) ? total : 0;
    setCellValue(sheet, 1, columnIndex, label ? value : null);
  }
  for (let columnIndex = 0; columnIndex < outcomeHeaders.length; columnIndex += 1) {
    const label = String(outcomeHeaders[columnIndex] ?? '').trim();
    const favorable = Object.values(testCases).flat().filter((item) => item.outcome === '인정').length;
    const unfavorable = Object.values(testCases).flat().filter((item) => item.outcome === '불승인').length;
    const value = ['승인', '인정'].includes(label) ? favorable : ['불승인', '불인정'].includes(label) ? unfavorable : 0;
    setCellValue(sheet, 3, columnIndex, label ? value : null);
  }
}

const inputBytes = await readFile(inputPath);
const workbook = XLSX.read(inputBytes, { type: 'buffer', cellDates: true, cellFormula: false, cellHTML: false, bookVBA: false, dense: false, cellStyles: true });
if (workbook.SheetNames.length !== Object.keys(sheetMeta).length) throw new Error(`FIXTURE_SHEET_COUNT_UNEXPECTED:${workbook.SheetNames.join(',')}`);

const timestamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
const backupPath = path.join(backupRoot, `치유 로우데이터_원본_${timestamp}.xlsx`);
await mkdir(backupRoot, { recursive: true });
await copyFile(inputPath, backupPath);

for (const [sheetName, items] of Object.entries(testCases)) {
  const sheet = workbook.Sheets[sheetName];
  const range = XLSX.utils.decode_range(sheet['!ref']);
  const headers = rowValues(sheet, sheetMeta[sheetName].headerRow, range.e.c);
  replaceDataRows(workbook, sheetName, items.map((item) => makeCaseRow(sheetName, headers, item)));
}

replaceDataRows(workbook, '진폐최초', []);
replaceDataRows(workbook, 'COPD', []);
replaceDataRows(workbook, '직업성 암', []);
replaceSummaryRows(workbook, Object.values(testCases).flat().map((item) => ({ ...item, caseKind: item.caseKind ?? '가상 재해 사례' })));
updateSummaryCounts(workbook);

const output = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx', compression: true, cellDates: true, cellStyles: true });
await writeFile(inputPath, output);

console.log(JSON.stringify({ inputPath, backupPath, generatedRows: Object.values(testCases).reduce((sum, rows) => sum + rows.length, 0), sheets: Object.fromEntries(Object.entries(testCases).map(([sheet, rows]) => [sheet, rows.length])) }, null, 2));
