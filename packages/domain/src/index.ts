export function appealDue(knownAt: string): string {
  const date = new Date(`${knownAt}T00:00:00.000Z`);
  if (Number.isNaN(date.valueOf())) throw new Error('INVALID_DATE');
  date.setUTCDate(date.getUTCDate() + 90);
  return date.toISOString().slice(0, 10);
}

export function shouldShowRate(decidedCount: number): boolean {
  if (!Number.isInteger(decidedCount) || decidedCount < 0) throw new Error('INVALID_SAMPLE_COUNT');
  return decidedCount >= 5;
}

export const TASK_PRIORITY = { appeal: 1, special_exam: 2, committee: 2, no_response: 3, appointment: 3, stalled: 4, benefit_review: 5 } as const;

const questionOrder = {
  msk: ['body_part', 'tenure_band', 'load_type', 'load_hours', 'aware_dx'],
  hl: ['noise_years', 'noise_place', 'exam_stage', 'protector']
} as const;

const questions: Record<string, string> = {
  body_part: '불편하거나 다친 부위가 어디인가요?', tenure_band: '그 일 하신 지 얼마나 되셨어요?',
  load_type: '주로 반복, 중량물, 불편한 자세 중 어느 부담이 컸나요?', load_hours: '하루 노출시간은 어느 정도였나요?',
  aware_dx: '처음 진단을 받은 시점은 언제인가요?', noise_years: '소음 작업을 몇 년 하셨나요?',
  noise_place: '주된 소음 공정과 장소는 어디인가요?', exam_stage: '청력검사나 특진 단계가 있나요?', protector: '보호구 착용 방식은 어땠나요?'
};

export function nextQuestion(diseaseId: string, facts: Record<string, unknown>): string | null {
  const order = questionOrder[diseaseId as keyof typeof questionOrder];
  if (!order) return null;
  const missing = order.find((key) => facts[key] === undefined || facts[key] === '');
  return missing ? questions[missing] ?? null : null;
}

export function maskDisplayName(name: string): string {
  const chars = [...name.trim()];
  if (chars.length < 2) return '○';
  return `${chars[0]}${'○'.repeat(Math.max(1, chars.length - 1))}`;
}

export function formatKoreanMobile(phone: string): string {
  const digits = phone.replace(/\D/g, '').slice(0, 11);
  if (digits.length <= 3) return digits;
  if (digits.length <= 7) return `${digits.slice(0, 3)}-${digits.slice(3)}`;
  return `${digits.slice(0, 3)}-${digits.slice(3, 7)}-${digits.slice(7)}`;
}


// 재해 유형별 사건 진행 단계.
//
// 출처는 사무소가 준 「산재 프로세스 정리본」(sources/치유 프로그램 수정 및 기능 개발 요청사항.pdf 4쪽)
// 하나뿐이다. 여기 없는 단계를 지어내지 않는다. 승인/불승인 뒤 두 갈래(보상금 지급 검토 ·
// 심사 재심사 검토)는 둘 다 목록에 두고, 해당하는 쪽을 고른다.
const CASE_PROCESS_TAIL = ['승인·불승인 결정', '평균임금·보상금 지급 검토', '심사·재심사 검토', '종결'] as const;
const CASE_PROCESS_HEAD = ['상담', '약정', '산재 접수'] as const;

export const CASE_PROCESSES = {
  accident: { label: '업무상 사고', stages: [...CASE_PROCESS_HEAD, '의학자문', ...CASE_PROCESS_TAIL] },
  hearing: { label: '소음성 난청', stages: [...CASE_PROCESS_HEAD, '특별진찰 예정', '특별진찰 중', '전문예정', '전문완료', '재특진', ...CASE_PROCESS_TAIL] },
  review: { label: '전문조사·질병판정위원회', stages: [...CASE_PROCESS_HEAD, '전문조사 예정', '전문조사 완료', '질병판정위원회', ...CASE_PROCESS_TAIL] },
  pneumoconiosis: { label: '진폐', stages: [...CASE_PROCESS_HEAD, '정밀검사 예정', '정밀완료', ...CASE_PROCESS_TAIL] }
} as const;

export type CaseProcessId = keyof typeof CASE_PROCESSES;

// 정리본이 이름을 대는 재해는 그대로 잇는다. COPD·정신질환은 정리본에 없어서
// 같은 질병판정위원회를 거치는 review 계열로 둔다.
// 2026-09-08 사무소 판정: 이대로 둔다(질병판정위원회 계열 유지).
const DISEASE_PROCESS: Record<string, CaseProcessId> = {
  acc: 'accident', etc: 'accident', hl: 'hearing', pneu: 'pneumoconiosis',
  msk: 'review', cva: 'review', ca: 'review', copd: 'review', mh: 'review'
};

export function caseProcessFor(diseaseId: string): { id: CaseProcessId; label: string; stages: readonly string[] } {
  const id = DISEASE_PROCESS[diseaseId] ?? 'review';
  return { id, label: CASE_PROCESSES[id].label, stages: CASE_PROCESSES[id].stages };
}

/** 지금 단계가 그 재해의 진행표에서 몇 번째인지. 표에 없는 값이면 -1 이다(옛 자료·손으로 쓴 값). */
export function caseStageIndex(diseaseId: string, stage: string): number {
  return caseProcessFor(diseaseId).stages.indexOf(stage.trim());
}

export * from './archiveKnowledge.js';
