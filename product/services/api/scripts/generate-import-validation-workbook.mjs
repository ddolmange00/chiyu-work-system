import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as XLSX from 'xlsx';
import { buildDefaultForms } from '../../../scripts/lib/default-forms.mjs';

const productRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const outputDir = path.join(productRoot, 'outputs', 'archive-import-validation');
const outputPath = path.join(outputDir, '치유_예시데이터_입력검수.xlsx');

const archiveHeaders = [
  '판단 절차', '최종 판단 결과', '처분·선고일', '비식별 사례 제목', '비교 신체 부위',
  '비교 직종', '직력 구간', '보험급여·청구 유형', '비식별 사실·쟁점 요약', '판단 이유',
  '인정·유리 요인', '불인정·불리 요인', '입증 전략·확보 증거', '의학 쟁점',
  '판단 키워드·코드', '관련 법률 조항', '다음 착수에서 먼저 확인할 점', '결정문·자료 참조 위치'
];

const baseHeaders = ['연번', '성명', '연락처', '사건종류', '영업 경로', '약정일자', '담당자', '접수일자', '진행상황', '처분결과'];
// 정오 UTC를 사용해 XLSX 직렬화와 KST 파싱을 왕복해도 날짜가 전날로 밀리지 않게 합니다.
const asDate = (value) => new Date(`${value}T12:00:00Z`);
const common = (id, name, phone, kind, decidedOn, archive) => ({
  연번: id,
  성명: name,
  연락처: phone,
  사건종류: kind,
  '영업 경로': '기타',
  약정일자: asDate('2025-01-10'),
  담당자: '검수 담당',
  접수일자: asDate('2025-01-15'),
  진행상황: '종결',
  처분결과: archive['최종 판단 결과'],
  '처분·선고일': asDate(decidedOn),
  ...archive
});

const examples = {
  난청: [common('EX-HL-001', '예시난청', '010-0000-1001', '소음성 난청', '2025-11-03', {
    '판단 절차': '질병판정', '최종 판단 결과': '인정', '비식별 사례 제목': '22년 소음 노출과 양측 감각신경성 난청 인정 사례',
    '비교 신체 부위': '양측 귀', '비교 직종': '금속 가공원', '직력 구간': '20년 이상', '보험급여·청구 유형': '장해급여',
    '비식별 사실·쟁점 요약': '금속 절삭 공정에서 22년간 지속적인 소음에 노출되었고 순음청력검사와 작업환경 자료의 일치 여부가 쟁점이 된 합성 사례입니다.',
    '판단 이유': '장기간의 소음 노출 이력과 반복 검사 결과가 일치하고 업무 외 원인 자료가 뚜렷하지 않아 업무관련성이 인정되었습니다.',
    '인정·유리 요인': '22년 소음 노출, 작업환경측정자료, 반복 청력검사 결과의 일관성', '불인정·불리 요인': '보호구 착용 기간 일부 미확인',
    '입증 전략·확보 증거': '공정별 소음측정표와 동료 진술, 과거 건강검진 청력 수치를 시간순으로 정리했습니다.', '의학 쟁점': '노인성 난청과 소음성 난청의 기여도 구분',
    '판단 키워드·코드': 'NOISE_EXPOSURE, MEDICAL_EVIDENCE, LONG_TENURE', '관련 법률 조항': '산업재해보상보험법 제37조',
    '다음 착수에서 먼저 확인할 점': '보호구 착용 전후 기간과 과거 청력검사 원본을 우선 확인합니다.', '결정문·자료 참조 위치': '합성 결정문 3쪽'
  })],
  근골격계: [
    common('EX-MSK-001', '예시어깨', '010-0000-1002', '회전근개 파열', '2026-01-19', {
      '판단 절차': '질병판정', '최종 판단 결과': '인정', '비식별 사례 제목': '14년 반복 상지 거상 작업과 우측 어깨 상병 인정 사례',
      '비교 신체 부위': '우측 어깨', '비교 직종': '조립 작업자', '직력 구간': '10–20년', '보험급여·청구 유형': '요양급여 최초 신청',
      '비식별 사실·쟁점 요약': '14년간 어깨 위 높이의 반복 조립작업을 수행했고 작업강도와 영상 소견의 관련성이 쟁점이 된 합성 사례입니다.',
      '판단 이유': '상지 거상 빈도와 작업 기간이 상당하고 MRI 소견 및 전문의 의견이 업무부담과 일치하여 상당인과관계가 인정되었습니다.',
      '인정·유리 요인': '14년 반복 작업, 상지 거상 영상, MRI 소견, 전문의 업무관련성 의견', '불인정·불리 요인': '경미한 퇴행성 변화',
      '입증 전략·확보 증거': '실제 공정 영상에서 시간당 상지 거상 횟수를 산출하고 동료 진술로 작업기간을 보강했습니다.', '의학 쟁점': '퇴행성 변화보다 반복 작업이 악화에 기여했는지 여부',
      '판단 키워드·코드': 'REPETITIVE_MOTION, WORK_LOAD, MEDICAL_EVIDENCE', '관련 법률 조항': '산업재해보상보험법 제37조; 산업재해보상보험법 시행령 제34조',
      '다음 착수에서 먼저 확인할 점': '양측 어깨 증상 시작 시점과 공정 변경 전후의 작업강도를 확인합니다.', '결정문·자료 참조 위치': '합성 판정서 4쪽',
      부위: '우측 어깨', 상병명: '회전근개 파열', 직종: '조립 작업자', 직력: '14년', 질판위: '예'
    }),
    common('EX-MSK-002', '예시손목', '010-0000-1003', '손목 건초염', '2026-02-02', {
      '판단 절차': '심사', '최종 판단 결과': '불승인', '비식별 사례 제목': '3년 포장 작업과 우측 손목 상병 불승인 사례',
      '비교 신체 부위': '우측 손목', '비교 직종': '포장 작업자', '직력 구간': '1–5년', '보험급여·청구 유형': '요양급여 최초 신청',
      '비식별 사실·쟁점 요약': '간헐적인 포장 작업 3년과 손목 건초염 사이의 업무부담 정도가 쟁점이 된 합성 사례입니다.',
      '판단 이유': '반복 횟수와 중량을 확인할 객관적 자료가 부족하고 증상 발생 전 업무 공백이 길어 업무관련성이 충분히 입증되지 않았습니다.',
      '인정·유리 요인': '손목 사용 작업이 일부 확인됨', '불인정·불리 요인': '작업량 자료 부족, 업무 공백, 기왕증 자료 존재',
      '입증 전략·확보 증거': '작업일지와 생산량 자료가 누락되어 동료 진술만 제출되었습니다.', '의학 쟁점': '기왕증의 자연경과와 단기간 업무의 기여도',
      '판단 키워드·코드': 'INSUFFICIENT_EVIDENCE, ALTERNATIVE_CAUSE', '관련 법률 조항': '산업재해보상보험법 제37조',
      '다음 착수에서 먼저 확인할 점': '일별 생산량과 손목 반복동작 횟수를 객관 자료로 확보합니다.', '결정문·자료 참조 위치': '합성 심사결정서 5쪽',
      부위: '우측 손목', 상병명: '손목 건초염', 직종: '포장 작업자', 직력: '3년', 질판위: '아니오'
    })
  ],
  진폐최초: [common('EX-PNEU-001', '예시진폐', '010-0000-1004', '진폐 최초 신청', '2025-10-14', {
    '판단 절차': '질병판정', '최종 판단 결과': '인정', '비식별 사례 제목': '25년 분진 노출과 진폐 인정 사례',
    '비교 신체 부위': '폐', '비교 직종': '광업 작업자', '직력 구간': '20년 이상', '보험급여·청구 유형': '진폐보상연금',
    '비식별 사실·쟁점 요약': '분진 사업장에서 25년간 근무한 뒤 흉부 영상 이상이 확인된 합성 사례입니다.', '판단 이유': '분진 노출 직력과 흉부 영상 및 폐기능검사 결과가 진폐 인정기준에 부합했습니다.',
    '인정·유리 요인': '25년 분진 직력, 흉부 영상, 폐기능검사', '불인정·불리 요인': '일부 사업장 근무기록 누락',
    '입증 전략·확보 증거': '고용보험 이력과 동료 진술로 누락된 분진 직력을 보강했습니다.', '의학 쟁점': '영상형과 심폐기능 장해 정도',
    '판단 키워드·코드': 'DUST_EXPOSURE, LONG_TENURE, MEDICAL_EVIDENCE', '관련 법률 조항': '산업재해보상보험법 제91조의2',
    '다음 착수에서 먼저 확인할 점': '전체 분진사업장 직력과 정밀진단 원본을 확인합니다.', '결정문·자료 참조 위치': '합성 판정결과 2쪽',
    정밀결과: '진폐병형 확인', 급수: '예시 11급'
  })],
  COPD: [common('EX-COPD-001', '예시COPD', '010-0000-1005', 'COPD', '2025-12-08', {
    '판단 절차': '재심사', '최종 판단 결과': '변경인정', '비식별 사례 제목': '18년 분진 노출과 COPD 변경인정 사례',
    '비교 신체 부위': '폐', '비교 직종': '건설 작업자', '직력 구간': '10–20년', '보험급여·청구 유형': '요양급여',
    '비식별 사실·쟁점 요약': '터널 및 콘크리트 절단 작업 18년의 분진 노출과 흡연력의 상대적 기여도가 쟁점이 된 합성 사례입니다.', '판단 이유': '흡연력이 있으나 장기간 고농도 분진 노출과 폐기능 저하 양상이 확인되어 업무 기여가 상당하다고 판단했습니다.',
    '인정·유리 요인': '18년 고농도 분진 노출, 폐기능검사 추이', '불인정·불리 요인': '과거 흡연력',
    '입증 전략·확보 증거': '공정별 분진 발생 자료와 사업장별 작업기간을 재구성했습니다.', '의학 쟁점': '흡연과 직업성 분진 노출의 기여도',
    '판단 키워드·코드': 'DUST_EXPOSURE, ALTERNATIVE_CAUSE, MEDICAL_EVIDENCE', '관련 법률 조항': '산업재해보상보험법 시행령 제34조',
    '다음 착수에서 먼저 확인할 점': '흡연 중단 시점과 분진 노출 강도 자료를 함께 확인합니다.', '결정문·자료 참조 위치': '합성 재심사결정서 6쪽',
    '1차 율': '58%', '1차 량': '1.65L', 급수: '예시 등급'
  })],
  '직업성 암': [common('EX-CA-001', '예시암', '010-0000-1006', '직업성 폐암', '2025-09-29', {
    사건명: '직업성 폐암', '판단 절차': '심사', '최종 판단 결과': '기각', '비식별 사례 제목': '11년 도장 작업과 폐암 심사 기각 사례',
    '비교 신체 부위': '폐', '비교 직종': '도장 작업자', '직력 구간': '10–20년', '보험급여·청구 유형': '요양급여 최초 신청',
    '비식별 사실·쟁점 요약': '도장 작업 11년 중 유해물질별 노출량과 폐암 발병 사이의 관련성이 쟁점이 된 합성 사례입니다.', '판단 이유': '노출 물질과 기간은 일부 확인되었으나 누적 노출량을 뒷받침할 자료가 부족하여 기존 처분이 유지되었습니다.',
    '인정·유리 요인': '도장 업무 수행과 일부 물질 노출 확인', '불인정·불리 요인': '누적 노출량 자료 부족, 잠복기 자료 불충분',
    '입증 전략·확보 증거': '물질안전보건자료는 확보했으나 과거 작업환경측정자료가 누락되었습니다.', '의학 쟁점': '유해물질별 발암성 및 잠복기 충족 여부',
    '판단 키워드·코드': 'CHEMICAL_EXPOSURE, INSUFFICIENT_EVIDENCE, LATENCY', '관련 법률 조항': '산업재해보상보험법 제37조',
    '다음 착수에서 먼저 확인할 점': '물질별 사용량, 환기상태, 보호구와 잠복기를 먼저 정리합니다.', '결정문·자료 참조 위치': '합성 심사결정서 7쪽'
  })],
  기타: [common('EX-ACC-001', '예시허리', '010-0000-1007', '업무상 사고', '2026-02-18', {
    '판단 절차': '행정소송', '최종 판단 결과': '취소', '비식별 사례 제목': '7년 배송 업무 중 허리 부상 처분취소 사례',
    '비교 신체 부위': '허리', '비교 직종': '배송 작업자', '직력 구간': '5–10년', '보험급여·청구 유형': '요양급여',
    '비식별 사실·쟁점 요약': '배송 중 중량물 이동 직후 허리 통증이 발생했고 사고 경위와 기존 질환의 영향이 쟁점이 된 합성 사례입니다.', '판단 이유': '사고 직후 진료기록과 현장기록이 일치하고 기존 질환만으로 급격한 증상 악화를 설명하기 어려워 부지급 처분이 취소되었습니다.',
    '인정·유리 요인': '사고 직후 진료, 현장기록, 동료 진술의 일치', '불인정·불리 요인': '기존 요추 질환',
    '입증 전략·확보 증거': '배송기록과 CCTV 시간, 초진기록을 하나의 시간선으로 정리했습니다.', '의학 쟁점': '기왕증의 자연경과와 사고로 인한 급성 악화 구분',
    '판단 키워드·코드': 'TEMPORAL_LINK, CORROBORATION, PREEXISTING_CONDITION', '관련 법률 조항': '산업재해보상보험법 제37조',
    '다음 착수에서 먼저 확인할 점': '사고 직전·직후 작업기록과 최초 진술의 일치 여부를 확인합니다.', '결정문·자료 참조 위치': '합성 판결문 8쪽',
    부위: '허리', 상병명: '요추 추간판 탈출증', 직종: '배송 작업자', 직력: '7년'
  })]
};

function unique(values) {
  return [...new Set(values.filter((value) => typeof value === 'string' && value.trim()))];
}

function addCellStyle(sheet, rowIndex, columnCount, style) {
  for (let columnIndex = 0; columnIndex < columnCount; columnIndex++) {
    const address = XLSX.utils.encode_cell({ r: rowIndex, c: columnIndex });
    if (sheet[address]) sheet[address].s = style;
  }
}

function makeDataSheet(form) {
  const rows = examples[form.sourceSheet];
  if (!rows?.length) throw new Error(`EXAMPLE_ROWS_MISSING:${form.sourceSheet}`);
  const populatedHeaders = unique(rows.flatMap((row) => Object.keys(row)));
  const headers = unique([...baseHeaders, ...archiveHeaders, ...populatedHeaders]);
  const headerRow = form.sourceSheet === '난청' ? 6 : 5;
  const prelude = [
    [`${form.sourceSheet} 입력 검수 예시`],
    ['개인정보가 없는 합성 데이터입니다. 노란 데이터 행을 수정하거나 그대로 가져오기 검수에 사용할 수 있습니다.'],
    [`앱 인식 시트: ${form.sourceSheet} · 헤더 위치: ${headerRow}행 · 예시 ${rows.length}행`],
    ['검수 순서: 자료 가져오기 → 이 파일 선택 → 준비행 수 확인 → 원장 확정 → 자체 데이터 아카이브 확인']
  ];
  while (prelude.length < headerRow - 1) prelude.push([]);
  const matrix = [...prelude, headers, ...rows.map((row) => headers.map((header) => row[header] ?? null))];
  const sheet = XLSX.utils.aoa_to_sheet(matrix, { cellDates: true });
  sheet['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: Math.min(headers.length - 1, 7) } }];
  sheet['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: headerRow - 1, c: 0 }, e: { r: headerRow - 1 + rows.length, c: headers.length - 1 } }) };
  sheet['!freeze'] = { xSplit: 3, ySplit: headerRow, topLeftCell: `D${headerRow + 1}`, activePane: 'bottomRight', state: 'frozen' };
  sheet['!cols'] = headers.map((header, columnIndex) => {
    const contentWidth = Math.max(header.length + 2, ...rows.map((row) => String(row[header] ?? '').length + 1));
    const narrative = columnIndex >= headers.indexOf('비식별 사실·쟁점 요약');
    return { wch: Math.min(narrative ? 42 : 24, Math.max(11, contentWidth)) };
  });
  sheet['!rows'] = [
    { hpt: 28 }, { hpt: 22 }, { hpt: 20 }, { hpt: 28 }, ...(headerRow === 6 ? [{ hpt: 8 }] : []),
    { hpt: 30 }, ...rows.map(() => ({ hpt: 58 }))
  ];
  addCellStyle(sheet, 0, headers.length, { font: { name: '맑은 고딕', sz: 16, bold: true, color: { rgb: 'FFFFFF' } }, fill: { patternType: 'solid', fgColor: { rgb: '173F37' } }, alignment: { vertical: 'center' } });
  addCellStyle(sheet, headerRow - 1, headers.length, { font: { name: '맑은 고딕', sz: 10, bold: true, color: { rgb: 'FFFFFF' } }, fill: { patternType: 'solid', fgColor: { rgb: '2F6B5F' } }, alignment: { horizontal: 'center', vertical: 'center', wrapText: true } });
  for (let rowIndex = headerRow; rowIndex < headerRow + rows.length; rowIndex++) {
    addCellStyle(sheet, rowIndex, headers.length, { font: { name: '맑은 고딕', sz: 10, color: { rgb: '24322F' } }, fill: { patternType: 'solid', fgColor: { rgb: 'FFF7D6' } }, alignment: { vertical: 'top', wrapText: true } });
  }
  for (const address of Object.keys(sheet)) {
    if (address.startsWith('!')) continue;
    const cell = sheet[address];
    if (cell.t === 'd') cell.z = 'yyyy-mm-dd';
  }
  return sheet;
}

function makeGuideSheet() {
  const rows = [
    ['치유 예시데이터 입력 검수', ''],
    ['목적', '합성 사례를 가져와 로우데이터 파싱, 사건 저장, 자체 아카이브 구조화를 한 번에 확인합니다.'],
    ['개인정보', '모든 이름·연락처·사건번호·판단문은 검수용 합성 값이며 주민번호·주소·계좌번호는 포함하지 않았습니다.'],
    ['사용 방법 1', '앱의 사무소 운영 → 자료 가져오기·내보내기에서 이 파일을 선택합니다.'],
    ['사용 방법 2', '전체 7행, 준비 7행, 확인 필요 0행으로 표시되는지 확인합니다.'],
    ['사용 방법 3', '준비행 원장 확정을 누른 뒤 고객 7명, 사건 7건, 자체 아카이브 7건 생성 여부를 확인합니다.'],
    ['검색 검수', '자체 데이터 아카이브에서 어깨, 질병판정, 10–20년, 인정 조건을 선택하면 EX-MSK-001 사례가 보여야 합니다.'],
    ['원문 검수', '오른쪽 상세에서 사건 요약, 판단 이유, 유리·불리 요인, 법률 조항, 자료 참조 위치가 분리되어 보여야 합니다.'],
    ['시트 구성', '난청 1행 · 근골격계 2행 · 진폐최초 1행 · COPD 1행 · 직업성 암 1행 · 기타 1행'],
    ['주의', '검수 후 필요하지 않은 합성 고객·사건은 실제 운영 데이터와 섞이지 않도록 별도 시험 환경에서 사용합니다.']
  ];
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  sheet['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 1 } }];
  sheet['!cols'] = [{ wch: 18 }, { wch: 100 }];
  sheet['!rows'] = [{ hpt: 34 }, ...rows.slice(1).map(() => ({ hpt: 34 }))];
  addCellStyle(sheet, 0, 2, { font: { name: '맑은 고딕', sz: 18, bold: true, color: { rgb: 'FFFFFF' } }, fill: { patternType: 'solid', fgColor: { rgb: '173F37' } }, alignment: { vertical: 'center' } });
  for (let rowIndex = 1; rowIndex < rows.length; rowIndex++) {
    const label = sheet[XLSX.utils.encode_cell({ r: rowIndex, c: 0 })];
    const value = sheet[XLSX.utils.encode_cell({ r: rowIndex, c: 1 })];
    if (label) label.s = { font: { name: '맑은 고딕', sz: 10, bold: true, color: { rgb: '173F37' } }, fill: { patternType: 'solid', fgColor: { rgb: 'E8F2EE' } }, alignment: { vertical: 'top', wrapText: true } };
    if (value) value.s = { font: { name: '맑은 고딕', sz: 10, color: { rgb: '24322F' } }, alignment: { vertical: 'top', wrapText: true } };
  }
  return sheet;
}

const workbook = XLSX.utils.book_new();
workbook.Props = { Title: '치유 예시데이터 입력 검수', Subject: '산재 사건 로우데이터 가져오기 검수', Author: '치유 노무사사무소', Company: '치유 노무사사무소', Comments: '개인정보가 없는 합성 검수 자료' };
XLSX.utils.book_append_sheet(workbook, makeGuideSheet(), '사용안내');
for (const form of buildDefaultForms()) XLSX.utils.book_append_sheet(workbook, makeDataSheet(form), form.sourceSheet);
await mkdir(outputDir, { recursive: true });
const bytes = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx', compression: true, cellDates: true, cellStyles: true, bookSST: true });
await writeFile(outputPath, bytes);
process.stdout.write(`${JSON.stringify({ outputPath, bytes: bytes.length, sheets: workbook.SheetNames, rows: Object.values(examples).reduce((sum, rows) => sum + rows.length, 0) })}\n`);
