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

export * from './archiveKnowledge.js';
