import { describe, expect, it } from 'vitest';
import { appealDue, formatKoreanMobile, maskDisplayName, nextQuestion, shouldShowRate } from '../src/index.js';

describe('core domain rules', () => {
  it('calculates D-90 from known date', () => expect(appealDue('2026-06-01')).toBe('2026-08-30'));
  it('hides small sample rates', () => { expect(shouldShowRate(4)).toBe(false); expect(shouldShowRate(5)).toBe(true); });
  it('asks one missing fact', () => expect(nextQuestion('msk', { body_part: '어깨' })).toBe('그 일 하신 지 얼마나 되셨어요?'));
  it('creates an alias without keeping the middle characters', () => expect(maskDisplayName('김치유')).toBe('김○○'));
  it('formats a partially typed Korean mobile number', () => {
    expect(formatKoreanMobile('0101234')).toBe('010-1234');
    expect(formatKoreanMobile('01012345678')).toBe('010-1234-5678');
    expect(formatKoreanMobile('010-1234-56789')).toBe('010-1234-5678');
  });
});
