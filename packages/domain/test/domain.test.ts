import { describe, expect, it } from 'vitest';
import { appealDue, caseProcessFor, caseStageIndex, formatKoreanMobile, maskDisplayName, nextQuestion, shouldShowRate } from '../src/index.js';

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

describe('재해 유형별 진행 단계', () => {
  it('정리본이 이름을 댄 네 계열을 그대로 잇는다', () => {
    expect(caseProcessFor('acc').id).toBe('accident');
    expect(caseProcessFor('hl').id).toBe('hearing');
    expect(caseProcessFor('pneu').id).toBe('pneumoconiosis');
    for (const id of ['msk', 'cva', 'ca']) expect(caseProcessFor(id).id).toBe('review');
  });

  it('난청만 특별진찰·재특진을 거치고 진폐만 정밀검사를 거친다', () => {
    expect(caseProcessFor('hl').stages).toContain('특별진찰 예정');
    expect(caseProcessFor('hl').stages).toContain('재특진');
    expect(caseProcessFor('pneu').stages).toContain('정밀검사 예정');
    expect(caseProcessFor('pneu').stages).not.toContain('질병판정위원회');
    expect(caseProcessFor('msk').stages).toContain('질병판정위원회');
    expect(caseProcessFor('acc').stages).toContain('의학자문');
  });

  it('모든 계열이 상담에서 시작해 종결로 끝난다', () => {
    for (const id of ['acc', 'hl', 'msk', 'cva', 'ca', 'pneu', 'copd', 'mh']) {
      const stages = caseProcessFor(id).stages;
      expect(stages[0]).toBe('상담');
      expect(stages.at(-1)).toBe('종결');
      expect(stages).toContain('산재 접수');
      expect(new Set(stages).size).toBe(stages.length);   // 같은 단계가 두 번 나오면 진행표가 꼬인다
    }
  });

  it('지금 단계가 몇 번째인지 알려 주고, 표에 없는 옛 값은 -1 로 구분한다', () => {
    expect(caseStageIndex('hl', '특별진찰 중')).toBe(4);
    expect(caseStageIndex('msk', '질병판정위원회')).toBe(5);
    expect(caseStageIndex('msk', '초기 검토')).toBe(-1);     // 엑셀에서 온 옛 값
    expect(caseStageIndex('msk', ' 산재 접수 ')).toBe(2);     // 앞뒤 공백은 무시한다
  });

  // 정리본에 없는 재해는 지어내지 않고 질병판정위원회 계열로 둔다(사무소 확인 대기).
  it('정리본에 없는 재해도 빈 표를 주지 않는다', () => {
    expect(caseProcessFor('copd').id).toBe('review');
    expect(caseProcessFor('mh').id).toBe('review');
    expect(caseProcessFor('알수없는코드').stages.length).toBeGreaterThan(0);
  });
});
