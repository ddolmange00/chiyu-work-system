import { describe, expect, it } from 'vitest';
import { parseLocalTenureQuery, parseLocalTenureValue } from '../src/main/localVault.js';

describe('local tenure normalization', () => {
  it('normalizes years, split month spelling, ranges and qualifiers', () => {
    expect(parseLocalTenureValue('12년')).toMatchObject({ months: 144, band: '10–19년', monthValues: [144] });
    expect(parseLocalTenureValue('10년 11개월')).toMatchObject({ months: 131, text: '10년 11개월' });
    expect(parseLocalTenureValue('약 3개 월간')).toMatchObject({ months: 3, band: '1년 미만' });
    const range = parseLocalTenureValue('10~15년');
    expect(range).toMatchObject({ months: 120, text: '10년–15년' });
    expect(range?.monthValues).toContain(180);
  });

  it('parses exact, range and inequality searches without mistaking a calendar year', () => {
    expect(parseLocalTenureQuery('어깨 12년 용접공')).toEqual({ minMonths: 144, maxMonths: 155, label: '12년대', residualQuery: '어깨 용접공' });
    expect(parseLocalTenureQuery('근무기간 10년 11개월')).toMatchObject({ minMonths: 131, maxMonths: 131 });
    expect(parseLocalTenureQuery('직력 10년 이상')).toMatchObject({ minMonths: 120, maxMonths: 960 });
    expect(parseLocalTenureQuery('노출기간 10~15년')).toMatchObject({ minMonths: 120, maxMonths: 180 });
    expect(parseLocalTenureQuery('2021년 질병판정')).toBeNull();
  });
});
