import { describe, expect, it } from 'vitest';
import { ConvertInquirySchema, CreateInquirySchema, DeleteRecordSchema, UpdateCaseSchema, UpdateInquirySchema } from '../src/index.js';

describe('inquiry contracts', () => {
  it('normalizes formatted phone input before persistence', () => {
    expect(CreateInquirySchema.parse({ displayName: '홍길동', phone: '010 1234-5678', source: '온라인' }).phone).toBe('01012345678');
  });

  it('accepts Naver search as an inquiry source', () => {
    expect(CreateInquirySchema.parse({ displayName: '홍길동', phone: '010-1234-5678', source: '네이버 검색' }).source).toBe('네이버 검색');
  });

  it('accepts the staged engagement details used by the customer form', () => {
    const value = ConvertInquirySchema.parse({
      contractConfirmed: true, privacyNoticeConfirmed: true, sensitiveDataBasisConfirmed: true,
      legalName: '홍길동', phone: '010-1234-5678', ageBand: '40대', residenceRegion: '부산진구',
      occupation: '용접공', workplace: '치유산업', contractDate: '2026-08-21',
      caseTitle: '홍길동 · 근골격계 초기 검토', diseaseId: 'msk',
      caseFacts: { bodyPart: '양측 어깨', workPeriod: '12년', incidentOutline: '반복 작업 중 증상 발생' }
    });
    expect(value.phone).toBe('01012345678');
    expect(value.caseFacts?.bodyPart).toBe('양측 어깨');
  });

  it('accepts inquiry edits that clear the next contact date', () => {
    expect(UpdateInquirySchema.parse({ nextContactAt: null, consultationNote: '' })).toEqual({ nextContactAt: null, consultationNote: '' });
  });

  it('validates the complete customer and case edit payload', () => {
    const value=UpdateCaseSchema.parse({legalName:'홍길동',phone:'010-1234-5678',ageBand:'40대',residenceRegion:'부산진구',occupation:'용접공',workplace:'치유산업',title:'어깨 사건',diseaseId:'msk',stage:'서류 수집',nextAction:'작업영상 확인',dueAt:null,caseFacts:{bodyPart:'양측 어깨',workPeriod:'12년',incidentOutline:'반복 작업'}});
    expect(value.phone).toBe('01012345678');
    expect(value.caseFacts.workPeriod).toBe('12년');
  });

  it('requires a bounded deletion reason', () => {
    expect(DeleteRecordSchema.parse({reason:'잘못 입력한 기록'}).reason).toBe('잘못 입력한 기록');
    expect(()=>DeleteRecordSchema.parse({reason:'오류'})).toThrow();
  });
});
