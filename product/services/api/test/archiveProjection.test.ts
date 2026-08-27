import { expect, it } from 'vitest';
import { prepareCaseArchiveProjection } from '../src/archiveProjection.js';

const base = {
  identity: { officeId: '10000000-0000-4000-8000-000000000001', actorId: '20000000-0000-4000-8000-000000000001', deviceId: '30000000-0000-4000-8000-000000000001', role: 'owner' as const, displayName: '운영자', deviceName: '테스트', networkZone: 'office' as const },
  caseRow: { case_id: '60000000-0000-4000-8000-000000000010', disease_id: 'msk', facts: { body_part: '어깨' } },
  schemaId: 'case.musculoskeletal',
  schemaVersion: 3,
  submissionId: '70000000-0000-4000-8000-000000000010'
};

it('keeps imported cases out of the archive until an outcome exists', () => {
  expect(prepareCaseArchiveProjection({ ...base, values: { 'msk.body_part': '어깨' } })).toMatchObject({
    status: 'not_ready'
  });
});

it('builds a review-pending archive plan from a non-PII outcome', () => {
  expect(prepareCaseArchiveProjection({
    ...base,
    values: { 'archive.outcome': '불승인', 'archive.decision_reason': '업무 부담 자료가 부족했습니다.' }
  })).toMatchObject({
    status: 'ready',
    title: expect.stringContaining('불승인'),
    outcome: '불승인',
    contentStatus: 'review_pending'
  });
});

it('derives outcome factors from the imported reason and keeps cited laws', () => {
  expect(prepareCaseArchiveProjection({
    ...base,
    values: {
      'archive.outcome': '인정',
      'decision.reason': '반복 작업과 의학적 소견이 일치했습니다. 산업재해보상보험법 제37조와 산업재해보상보험법 시행령 제34조를 적용했습니다.'
    }
  })).toMatchObject({
    status: 'ready',
    decisionReason: expect.stringContaining('반복 작업'),
    legalCitations: ['산업재해보상보험법 제37조', '산업재해보상보험법 시행령 제34조'],
    sourcePayload: { why_win: expect.stringContaining('반복 작업'), why_lose: null }
  });
});

it('uses the imported case memo when the legacy decision reason column is empty', () => {
  expect(prepareCaseArchiveProjection({
    ...base,
    values: { 'archive.outcome': '불승인', 'case.memo': '객관적인 업무부담 자료가 부족했습니다.' }
  })).toMatchObject({
    status: 'ready',
    decisionReason: '객관적인 업무부담 자료가 부족했습니다.',
    sourcePayload: { why_win: null, why_lose: '객관적인 업무부담 자료가 부족했습니다.' }
  });
});

it('treats approval as a favorable outcome for imported records', () => {
  expect(prepareCaseArchiveProjection({
    ...base,
    values: { 'archive.outcome': '승인', 'decision.reason': '검사 결과와 업무 노출 기록이 일치했습니다.' }
  })).toMatchObject({
    status: 'ready',
    sourcePayload: { why_win: '검사 결과와 업무 노출 기록이 일치했습니다.', why_lose: null }
  });
});
