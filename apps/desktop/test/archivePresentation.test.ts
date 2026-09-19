import { describe, expect, it } from 'vitest';
import { displaySummary, displayTitle, type ArchiveItem } from '../src/renderer/IntegratedArchive.js';

const item = (patch: Partial<ArchiveItem>): ArchiveItem => ({
  archive_id: 'public:test',
  source_layer: 'public',
  source_type: 'comwel_jilbyung_web',
  source_id: 'comwel_jilbyung_web:test',
  title: '우측 어깨 파열 / 좌측 손목 파열 / 경추 추간판 탈출증',
  summary: '우측 어깨 파열 / 좌측 손목 파열 / 경추 추간판 탈출증',
  outcome: '일부인정',
  disease_group: '근골격계',
  reason_codes: [],
  reviewed: false,
  legal_citations: [],
  content_status: 'metadata_only',
  ...patch
});

describe('질병판정 자료 표시', () => {
  it('여러 신청 상병을 첫 상병과 건수로 줄여 제목에 표시한다', () => {
    expect(displayTitle(item({}))).toBe('우측 어깨 파열 외 2개 상병');
  });

  it('상병 목록을 그대로 복제한 요약을 판정 메타 요약으로 바꾼다', () => {
    expect(displaySummary(item({}))).toBe('근골격계 3개 신청 상병에 대한 판정자료입니다. 판단 결과는 일부인정입니다.');
  });

  it('원문에서 추출한 판단 요약은 그대로 보존한다', () => {
    expect(displaySummary(item({ summary: '장기간 신체부담작업으로 업무관련성이 인정되었습니다.' }))).toBe('장기간 신체부담작업으로 업무관련성이 인정되었습니다.');
  });
});
