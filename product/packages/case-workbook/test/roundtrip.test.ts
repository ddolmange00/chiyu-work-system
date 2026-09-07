import { describe, expect, it } from 'vitest';
import { buildDefaultForms } from '@chiyu/case-forms';
import { buildCaseWorkbook, mapRowToFormValues, matchWorkbookHeaders, parseCaseWorkbook, normalizeHeader } from '@chiyu/case-workbook';

// 양식에 칸을 더하거나 열 이름을 바꾸면 엑셀 왕복이 조용히 깨진다.
// 실제로 두 번 깨졌다 — 추출은 칸 이름, 삽입은 엑셀 열 이름을 써서 값이 사라졌고,
// 의뢰인 열과 양식 칸이 같은 이름을 내 「연번」 열이 두 번 생겼다.
// 그래서 재해 전부를 매번 왕복시켜 본다.
const forms = buildDefaultForms();

function sampleValues(form: (typeof forms)[number]) {
  const values: Record<string, string> = {};
  for (const field of form.fields) {
    if (['B1', 'B2'].includes(field.sensitivityTier ?? '')) continue;
    values[field.fieldKey] = field.type === 'date' ? '2024-03-15'
      : field.type === 'boolean' ? 'Y'
      : field.options?.length ? String(field.options[0])
      : `값 ${field.fieldKey}`;
  }
  return values;
}

describe.each(forms.map((form) => [form.sourceSheet, form] as const))('%s 양식', (_sheet, form) => {
  const values = sampleValues(form);
  const built = buildCaseWorkbook({
    mode: 'disease', diseaseId: form.diseaseId,
    records: [{ diseaseId: form.diseaseId, caseReference: 'X-001', displayName: '홍길동', phone: '01012345678', values }]
  });
  const parsed = parseCaseWorkbook(new Uint8Array(built.bytes));

  it('내보낸 열을 모두 다시 양식 칸에 맞춘다', () => {
    expect(matchWorkbookHeaders(parsed.rows).flatMap((report) => report.unmatchedFileColumns)).toEqual([]);
  });

  it('같은 제목의 열을 두 번 만들지 않는다', () => {
    const headers = parsed.rows[0]!.headers.map(normalizeHeader);
    expect(headers.length).toBe(new Set(headers).size);
  });

  it('내보냈다가 다시 넣어도 값이 그대로다', () => {
    const after = mapRowToFormValues(parsed.rows[0]!, form);
    const lost = Object.keys(values).filter((key) => after[key] === undefined);
    const changed = Object.keys(values).filter((key) => after[key] !== undefined && String(after[key]).trim() !== String(values[key]).trim());
    // 연번은 의뢰인 기록에서 채우므로 표본값이 아니라 그 값이 돌아온다.
    expect({ lost, changed }).toEqual({ lost: [], changed: ['case.reference'] });
    expect(after['case.reference']).toBe('X-001');
  });
});

it('분석용에는 사람을 특정하는 열이 남지 않는다', () => {
  const records = forms.map((form) => ({
    diseaseId: form.diseaseId, caseReference: `X-${form.diseaseId}`,
    displayName: '홍길동', phone: '01012345678', values: sampleValues(form)
  }));
  const built = buildCaseWorkbook({ mode: 'analysis', records });
  expect(built.sheets.map((sheet) => sheet.sheet)).toEqual(forms.map((form) => form.sourceSheet));

  // 「빼도록 짰다」가 아니라 「빠졌다」를 본다 — 만든 파일을 도로 읽어 열 제목을 확인한다.
  const parsed = parseCaseWorkbook(new Uint8Array(built.bytes));
  const personal = /성명|이름|주민|연락처|전화|주소/;
  const leaked = [...new Set(parsed.rows.flatMap((row) => row.headers))].filter((header) => personal.test(header));
  expect(leaked).toEqual([]);
  // 사람 이름과 연락처가 값으로도 새지 않아야 한다.
  expect(parsed.rows.every((row) => !row.displayName && !row.phone)).toBe(true);
  expect(parsed.rows.length).toBe(forms.length);
});

it('사람을 특정하는 칸이 분석용에 섞이면 파일을 만들지 않는다', () => {
  const broken = [{ diseaseId: 'zz', sourceSheet: '시험', fields: [{ fieldKey: 'x.name', label: '성명', analysisAllowed: true }] }];
  expect(() => buildCaseWorkbook({ mode: 'disease', diseaseId: 'zz', forms: broken, records: [] })).not.toThrow();
  expect(() => buildCaseWorkbook({ mode: 'analysis', forms: broken, records: [] })).toThrow(/ANALYSIS_EXPORT_BLOCKED/);
});
