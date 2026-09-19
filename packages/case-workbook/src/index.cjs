'use strict';
// 사건 엑셀의 삽입·추출을 한 곳에서 처리한다.
// 데스크톱(개인금고)과 서버가 같은 규칙을 쓰도록 공용 패키지로 둔다.
// 열 이름을 맞추는 규칙이 두 곳에 흩어지면 한쪽만 고쳐지고 나머지가 조용히 어긋난다.

const XLSX = require('xlsx');
const { buildDefaultForms } = require('@chiyu/case-forms');

// 노무사님 로우데이터의 시트 구성. headerRow 는 실물 파일의 제목 줄 수를 반영한 기본값이며,
// 파일마다 제목 줄이 늘거나 줄 수 있어 실제로는 아래 findHeaderRow 가 먼저 찾아본다.
const sheetMeta = {
  '난청': { headerRow: 6, diseaseId: 'hl' },
  '근골격계': { headerRow: 5, diseaseId: 'msk' },
  '진폐최초': { headerRow: 5, diseaseId: 'pneu' },
  'COPD': { headerRow: 5, diseaseId: 'copd' },
  '직업성 암': { headerRow: 5, diseaseId: 'ca' },
  '기타': { headerRow: 5, diseaseId: 'acc' }
};

const sheetByDisease = new Map(Object.entries(sheetMeta).map(([sheet, meta]) => [meta.diseaseId, sheet]));

// 같은 뜻인데 파일마다 다르게 적히는 열 이름. 띄어쓰기·가운뎃점은 normalizeHeader 가 이미 지우므로
// 여기에는 글자 자체가 다른 것만 적는다.
const sheetHeaderAliases = {
  '근골격계': { 접수일: '접수일자' },
  '직업성 암': { 담당자연락처: '공단담당자연락처' }
};

// 로우데이터에는 없지만 사용자가 판단 아카이브용 열을 손수 추가해 적는 경우가 있어 함께 읽는다.
const optionalArchiveSourceHeaders = {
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

// 사람을 특정하는 열은 양식 칸이 아니라 의뢰인 기록에서 온다.
// 그래서 추출할 때 따로 붙이고, 분석용에서는 통째로 뺀다.
const identityColumns = [
  { key: 'caseReference', header: '연번', personal: false },
  { key: 'displayName', header: '성명', personal: true },
  { key: 'phone', header: '연락처', personal: true }
];

const protectedTiers = new Set(['B1', 'B2']);

function normalizeHeader(value) {
  return String(value ?? '').replace(/[\s·/]+/g, '').trim();
}

function canonicalHeader(value, sheetName) {
  const normalized = normalizeHeader(value);
  if (!sheetName) return normalized;
  const aliases = sheetHeaderAliases[sheetName];
  return (aliases && aliases[normalized]) || normalized;
}

function sourceHeadersFor(field) {
  if (field.sourceHeader) return [field.sourceHeader];
  return optionalArchiveSourceHeaders[field.fieldKey] ?? [];
}

// 파일에 적을 열 이름. 로우데이터에 쓰던 이름이 있으면 그것을 그대로 쓴다.
// 그래야 내보낸 파일을 노무사님이 쓰던 파일과 같은 양식으로 이어 쓸 수 있다.
function exportHeaderFor(field) {
  return sourceHeadersFor(field)[0] ?? field.label ?? field.fieldKey;
}

// 한 양식 안에서 「어떤 열 이름이 어떤 칸인가」를 한 번만 정해 두고
// 삽입·열맞추기가 같은 표를 쓰게 한다. 두 곳이 각자 판단하면 왕복에서 어긋난다.
// 우선순위는 로우데이터 열 이름이 먼저, 칸 이름은 남는 경우에만.
function formHeaderPlan(form, sheetName) {
  const reserved = new Set();
  for (const field of form.fields ?? []) {
    for (const header of sourceHeadersFor(field)) reserved.add(canonicalHeader(header, sheetName));
  }
  const claimed = new Set();
  const plan = new Map();
  for (const field of form.fields ?? []) {
    const keys = sourceHeadersFor(field).map((header) => canonicalHeader(header, sheetName)).filter(Boolean);
    const labelKey = canonicalHeader(field.label, sheetName);
    if (labelKey && !reserved.has(labelKey) && !claimed.has(labelKey) && !keys.includes(labelKey)) {
      claimed.add(labelKey);
      keys.push(labelKey);
    }
    plan.set(field.fieldKey, keys);
  }
  return plan;
}

const cleanPhone = (value) => String(value ?? '').replace(/\D/g, '');
const cleanRrn = (value) => String(value ?? '').replace(/[^0-9]/g, '');

function displayValue(value) {
  if (value === undefined || value === null || value === '') return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  return String(value).trim();
}

function dateValue(value) {
  if (value instanceof Date && !Number.isNaN(value.valueOf())) return value.toISOString().slice(0, 10);
  if (typeof value === 'number') {
    const parsed = XLSX.SSF.parse_date_code(value);
    if (parsed) return `${parsed.y}-${String(parsed.m).padStart(2, '0')}-${String(parsed.d).padStart(2, '0')}`;
  }
  const raw = String(value ?? '').trim().replace(/[./]/g, '-').replace(/-+$/, '');
  const match = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (!match) return null;
  return `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`;
}

// 제목 줄 수는 파일마다 다르다. 「연번」이나 「성명」이 있고 채워진 칸이 여럿인 줄을 헤더로 본다.
// 못 찾으면 실물 로우데이터 기준 기본값으로 돌아간다.
function findHeaderRow(matrix, fallbackRow) {
  const limit = Math.min(matrix.length, 16);
  for (let index = 0; index < limit; index += 1) {
    const row = matrix[index] ?? [];
    const filled = row.filter((cell) => normalizeHeader(cell)).length;
    if (filled < 4) continue;
    const names = row.map(normalizeHeader);
    if (names.includes('연번') || names.includes('성명') || names.includes('재해자명')) return index + 1;
  }
  return fallbackRow;
}

function findColumn(headers, ...aliases) {
  const normalized = headers.map(normalizeHeader);
  return normalized.findIndex((header) => aliases.some((alias) => header === normalizeHeader(alias) || (header && header.includes(normalizeHeader(alias)))));
}

// ── 삽입: 파일 읽기 ────────────────────────────────────────────────
function parseCaseWorkbook(bytes) {
  const workbook = XLSX.read(bytes, { type: 'array', cellDates: true, cellFormula: false, cellHTML: false, bookVBA: false, dense: true });
  const rows = [];
  const sheetSummary = [];
  const skippedSheets = [];

  for (const [sheetName, meta] of Object.entries(sheetMeta)) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) { skippedSheets.push({ sheet: sheetName, reason: '파일에 이 시트가 없습니다.' }); continue; }
    const matrix = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: null, blankrows: true });
    const headerRow = findHeaderRow(matrix, meta.headerRow);
    const headers = matrix[headerRow - 1] ?? [];
    const headerNames = headers.map((header) => String(header ?? '').trim());
    if (!headerNames.filter(Boolean).length) { skippedSheets.push({ sheet: sheetName, reason: '열 제목 줄을 찾지 못했습니다.' }); continue; }

    const nameIndex = findColumn(headers, '성명', '재해자명');
    const phoneIndex = findColumn(headers, '연락처');
    const rrnIndex = findColumn(headers, '주민번호');
    const referenceIndex = findColumn(headers, '연번');
    const caseKindIndex = findColumn(headers, '사건종류', '사건명');
    const sourceIndex = findColumn(headers, '영업경로');
    const contractIndex = findColumn(headers, '약정일자');
    const stageIndex = findColumn(headers, '진행상황', '진행경과');

    let sheetRows = 0;
    for (let index = headerRow; index < matrix.length; index += 1) {
      const values = matrix[index] ?? [];
      const displayName = String(values[nameIndex] ?? '').trim();
      const phone = cleanPhone(values[phoneIndex]);
      const reference = String(values[referenceIndex] ?? '').trim();
      if (!displayName && !phone && !reference) continue;

      const rrn = cleanRrn(values[rrnIndex]);
      const columns = headerNames
        .map((header, columnIndex) => ({ index: columnIndex + 1, header, value: displayValue(values[columnIndex]) }))
        .filter((column) => column.header && column.value !== null);

      rows.push({
        sheetName, rowNumber: index + 1, headerRow, displayName, phone, rrn,
        caseReference: reference,
        caseTitle: String(values[caseKindIndex] ?? `${sheetName} ${reference || '사건'}`).trim(),
        diseaseId: meta.diseaseId,
        source: String(values[sourceIndex] ?? '기타').trim() || '기타',
        contractDate: dateValue(values[contractIndex]),
        agencyStage: String(values[stageIndex] ?? '약정완료').trim() || '약정완료',
        headers: headerNames.filter(Boolean),
        columns
      });
      sheetRows += 1;
    }
    sheetSummary.push({ sheet: sheetName, diseaseId: meta.diseaseId, headerRow, rows: sheetRows });
  }

  if (!rows.length) {
    throw new Error(`NO_IMPORTABLE_ROWS:${JSON.stringify({ sheetNames: workbook.SheetNames, skippedSheets })}`);
  }
  return { rows, sheetSummary, skippedSheets };
}

// ── 삽입: 열 맞추기 결과 ───────────────────────────────────────────
// 맞추지 못한 열을 조용히 버리면 사용자는 무엇이 안 들어갔는지 영영 모른다.
// 그래서 양쪽 방향을 모두 돌려준다.
function matchWorkbookHeaders(rows, forms = buildDefaultForms()) {
  const formBySheet = new Map(forms.map((form) => [form.sourceSheet, form]));
  const bySheet = new Map();
  for (const row of rows) {
    if (!bySheet.has(row.sheetName)) bySheet.set(row.sheetName, new Set());
    for (const header of row.headers) bySheet.get(row.sheetName).add(header);
  }

  const report = [];
  for (const [sheetName, headerSet] of bySheet) {
    const form = formBySheet.get(sheetName);
    const sheetHeaders = [...headerSet];
    if (!form) {
      report.push({ sheet: sheetName, matched: [], unmatchedFileColumns: sheetHeaders, unusedFormFields: [], identityColumns: [] });
      continue;
    }
    const plan = formHeaderPlan(form, sheetName);
    const formHeaderKeys = new Map();
    for (const field of form.fields) {
      for (const key of plan.get(field.fieldKey) ?? []) if (!formHeaderKeys.has(key)) formHeaderKeys.set(key, field);
    }
    const identityKeys = new Set(identityColumns.map((column) => normalizeHeader(column.header)).concat(['주민번호', '재해자명']));

    const matched = [];
    const unmatchedFileColumns = [];
    const identityMatched = [];
    for (const header of sheetHeaders) {
      const key = canonicalHeader(header, sheetName);
      if (formHeaderKeys.has(key)) matched.push({ column: header, field: formHeaderKeys.get(key).label });
      else if (identityKeys.has(key)) identityMatched.push(header);
      else unmatchedFileColumns.push(header);
    }
    const presentKeys = new Set(sheetHeaders.map((header) => canonicalHeader(header, sheetName)));
    const unusedFormFields = form.fields
      .filter((field) => (plan.get(field.fieldKey) ?? []).length && !(plan.get(field.fieldKey) ?? []).some((key) => presentKeys.has(key)))
      .map((field) => field.label);

    report.push({ sheet: sheetName, matched, unmatchedFileColumns, unusedFormFields, identityColumns: identityMatched });
  }
  return report;
}

// 한 줄의 값을 양식 칸으로 옮긴다. 보호 등급 칸(주민번호 등)은 이 경로로 옮기지 않는다.
function mapRowToFormValues(row, form) {
  const grouped = new Map();
  for (const column of row.columns) {
    const key = canonicalHeader(column.header, row.sheetName);
    grouped.set(key, [...(grouped.get(key) ?? []), column]);
  }
  const plan = formHeaderPlan(form, row.sheetName);
  const used = new Map();
  const values = {};
  for (const field of form.fields ?? []) {
    if (protectedTiers.has(field.sensitivityTier ?? '')) continue;
    for (const key of plan.get(field.fieldKey) ?? []) {
      const index = used.get(key) ?? 0;
      const column = (grouped.get(key) ?? [])[index];
      if (!column) continue;
      used.set(key, index + 1);
      if (column.value !== null && String(column.value).trim()) values[field.fieldKey] = column.value;
      break;
    }
  }
  return values;
}

// ── 삽입: 확정 전에 사람이 봐야 할 줄 ───────────────────────────────
function reviewImportRows(rows) {
  const seen = new Map();
  for (const row of rows) {
    if (!row.caseReference) continue;
    const key = `${row.sheetName} ${row.caseReference}`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  return rows.map((row) => {
    const reasons = [];
    if (!row.displayName) reasons.push('성명이 비어 있습니다.');
    if (!row.caseReference) reasons.push('연번이 없습니다.');
    else if ((seen.get(`${row.sheetName} ${row.caseReference}`) ?? 0) > 1) reasons.push(`연번 ${row.caseReference}이(가) 같은 시트에 두 번 이상 있습니다.`);
    if (row.phone && !/^0\d{8,10}$/.test(row.phone)) reasons.push('연락처 형식이 맞지 않습니다.');
    if (!row.phone) reasons.push('연락처가 비어 있습니다.');
    if (row.rrn && row.rrn.length !== 13) reasons.push(`주민번호가 13자리가 아닙니다(${row.rrn.length}자리).`);
    return {
      sheet: row.sheetName, rowNumber: row.rowNumber, diseaseId: row.diseaseId,
      caseReference: row.caseReference, caseTitle: row.caseTitle,
      displayName: maskName(row.displayName), phone: maskPhone(row.phone),
      hasRrn: Boolean(row.rrn), reasons, needsReview: reasons.length > 0
    };
  });
}

function maskName(value) {
  const chars = [...String(value ?? '')];
  if (!chars.length) return '(성명 없음)';
  return chars.length > 1 ? `${chars[0]}${'○'.repeat(chars.length - 1)}` : '○';
}

function maskPhone(value) {
  const digits = cleanPhone(value);
  return digits.length >= 4 ? `${digits.slice(0, 3)}-****-${digits.slice(-4)}` : '(연락처 없음)';
}

// ── 추출: 파일 만들기 ──────────────────────────────────────────────
// mode 세 가지
//   disease  재해 하나를 그 시트 양식 그대로
//   all      재해 전부를 한 통합문서로
//   analysis 사람을 특정하는 열을 뺀 분석용
function exportColumnsFor(form, mode) {
  const analysis = mode === 'analysis';
  const identity = identityColumns.filter((column) => !(analysis && column.personal));
  // 의뢰인 기록에서 붙이는 열(연번·성명·연락처)과 이름이 같은 양식 칸은 빼야 한다.
  // 두 번 적으면 파일에 같은 제목의 열이 나란히 생기고, 읽을 때 어느 쪽을 볼지 알 수 없다.
  const identityHeaders = new Set(identity.map((column) => normalizeHeader(column.header)));
  const fields = form.fields.filter((field) => {
    if (protectedTiers.has(field.sensitivityTier ?? '')) return false;   // 봉투 안 정보는 파일로 내보내지 않는다
    if (analysis && field.analysisAllowed !== true) return false;        // 분석용 허용 여부는 양식이 정한다
    if (identityHeaders.has(normalizeHeader(exportHeaderFor(field)))) return false;
    return true;
  });
  return { identity, fields };
}

function buildCaseWorkbook(input) {
  const mode = input.mode ?? 'all';
  const forms = input.forms ?? buildDefaultForms();
  const records = input.records ?? [];
  const targetForms = mode === 'disease'
    ? forms.filter((form) => form.diseaseId === input.diseaseId)
    : forms;
  if (!targetForms.length) throw new Error(`UNKNOWN_DISEASE:${String(input.diseaseId ?? '')}`);

  const workbook = XLSX.utils.book_new();
  const sheets = [];
  let omittedProtected = 0;

  for (const form of targetForms) {
    const { identity, fields } = exportColumnsFor(form, mode);
    const header = [...identity.map((column) => column.header), ...fields.map(exportHeaderFor)];

    // 같은 제목의 열이 두 번 생기면 다시 읽을 때 어느 쪽이 참인지 알 수 없다.
    // 양식에 칸을 새로 넣다가 이름이 겹치는 일이 실제로 있어, 파일을 만들기 전에 막는다.
    const seenHeaders = new Set();
    const duplicated = header.filter((label) => {
      const key = normalizeHeader(label);
      if (seenHeaders.has(key)) return true;
      seenHeaders.add(key);
      return false;
    });
    if (duplicated.length) throw new Error(`DUPLICATE_EXPORT_COLUMN:${form.sourceSheet}:${duplicated.join(',')}`);

    // 분석용인데 사람을 특정하는 열이 남아 있으면 파일을 만들지 않는다.
    // 「빼도록 짰다」가 아니라 「빠졌음을 확인했다」여야 한다.
    if (mode === 'analysis') {
      const leaked = header.filter((label) => /성명|이름|주민|연락처|전화|주소/.test(label));
      if (leaked.length) throw new Error(`ANALYSIS_EXPORT_BLOCKED:${leaked.join(',')}`);
    }

    const body = records
      .filter((record) => record.diseaseId === form.diseaseId)
      .map((record) => {
        const values = record.values ?? {};
        omittedProtected += form.fields.filter((field) => protectedTiers.has(field.sensitivityTier ?? '') && values[field.fieldKey]).length;
        return [
          ...identity.map((column) => record[column.key] ?? ''),
          ...fields.map((field) => {
            const value = values[field.fieldKey];
            return value === undefined || value === null ? '' : value;
          })
        ];
      });

    const sheet = XLSX.utils.aoa_to_sheet([header, ...body]);
    sheet['!cols'] = header.map((label) => ({ wch: Math.min(28, Math.max(8, [...String(label)].length * 2 + 2)) }));
    XLSX.utils.book_append_sheet(workbook, sheet, form.sourceSheet);
    sheets.push({ sheet: form.sourceSheet, diseaseId: form.diseaseId, columns: header.length, rows: body.length });
  }

  const bytes = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx', compression: true });
  return { bytes, sheets, omittedProtected, mode };
}

module.exports = {
  sheetMeta, sheetByDisease, identityColumns,
  normalizeHeader, canonicalHeader, sourceHeadersFor,
  parseCaseWorkbook, matchWorkbookHeaders, mapRowToFormValues, reviewImportRows,
  maskName, maskPhone, buildCaseWorkbook
};
