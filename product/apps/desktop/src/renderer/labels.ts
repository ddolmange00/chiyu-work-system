// 화면 공통 이름표. 여러 화면이 같은 이름을 쓰도록 한 곳에 둔다.

export const statusLabels: Record<string, string> = { new: '새 문의', consulted: '상담 완료', engagement_review: '착수 검토', converted: '착수 전환', not_engaged: '미착수', closed: '종료', posted: '게시 중', reserved: '예약', available: '공석', expired: '만료', review: '검토 대기', overdue: '기한 경과', urgent: '임박', planned: '예정', due: '미수', paid: '수납 완료', refunded: '환불', active: '정상', completed: '완료' };

export const diseaseLabels: Record<string, string> = { msk: '근골격계', hl: '소음성 난청', cva: '뇌심혈관', pneu: '진폐', copd: 'COPD', ca: '직업성 암', acc: '업무상 사고', mh: '정신질환', etc: '기타' };

export const inquirySources = ['지인소개', '영업', '워킹', '홍보', '온라인', '지하철', '기타'];

/** 놓친 이유. 금고(localVault.ts LOST_REASONS)와 같은 목록이다 — docs/05 lost_reason 을 사무소 말로 옮긴 것. */
export const LOST_REASON_OPTIONS = ['가격', '대상 아님', '보류', '타사 선택', '연락 두절', '기타'] as const;

/** 저장값(UTC ISO)을 datetime-local 입력칸이 받는 이 컴퓨터 시각 「YYYY-MM-DDTHH:mm」으로. */
export function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const time = new Date(iso).getTime();
  if (!Number.isFinite(time)) return '';
  return new Date(time - new Date(time).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}
