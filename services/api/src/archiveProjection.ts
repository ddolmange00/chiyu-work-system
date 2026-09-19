import { randomUUID } from 'node:crypto';
import { inferArchiveReasonCodes } from '@chiyu/domain';
import { scanPii } from '@chiyu/security';
import type { PoolClient } from 'pg';
import type { Identity } from './db.js';

const archiveDiseaseLabels: Record<string, string> = { msk: '근골격계', hl: '소음성 난청', cva: '뇌심혈관', pneu: '진폐', copd: 'COPD', ca: '직업성 암', acc: '업무상 사고·기타', mh: '정신질환' };

const formText = (values: Record<string, unknown>, ...keys: string[]): string => {
  for (const key of keys) {
    const raw = values[key];
    if (typeof raw === 'string' && raw.trim()) return raw.trim();
    if (typeof raw === 'number') return String(raw);
  }
  return '';
};

const splitArchiveList = (value: string): string[] => [...new Set(value.split(/[\n,;]+/).map((item) => item.replace(/^[-•·\s]+/, '').trim()).filter(Boolean))].slice(0, 24);
const inferLegalCitations = (value: string): string[] => [...new Set([...value.matchAll(/(?:「([^」]{2,80})」|([가-힣A-Za-z·]{2,60}법(?:\s+(?:시행령|시행규칙))?))\s*(제\d+조(?:의\d+)?(?:\s*제\d+항)?)/g)].map((match) => `${match[1] ?? match[2]} ${match[3]}`.replace(/\s+/g, ' ').trim()))].slice(0, 24);

const isFavorableOutcome = (outcome: string): boolean => /(승인|인정|인용|취소|변경|파기)/.test(outcome) && !/(불인정|불승인|부지급|기각|각하)/.test(outcome);
const isUnfavorableOutcome = (outcome: string): boolean => /(불인정|불승인|부지급|기각|각하)/.test(outcome);

export type ArchiveProjectionInput = {
  identity: Identity;
  caseRow: { case_id: string; disease_id?: string | null; facts?: Record<string, unknown> | null };
  values: Record<string, unknown>;
  schemaId: string;
  schemaVersion: number;
  submissionId: string;
};

export type ArchiveProjectionPlan =
  | { status: 'not_ready'; message: string }
  | { status: 'blocked_pii'; message: string }
  | {
      status: 'ready';
      sourceId: string;
      title: string;
      summary: string;
      diseaseId: string | null;
      bodyPart: string | null;
      outcome: string;
      reasonCodes: string[];
      decisionReason: string | null;
      legalCitations: string[];
      decidedOn: string | null;
      benefitType: string | null;
      occupation: string | null;
      sourcePayload: Record<string, unknown>;
      contentStatus: 'review_pending';
    };

export function prepareCaseArchiveProjection(input: ArchiveProjectionInput): ArchiveProjectionPlan {
  const { identity, caseRow, values, schemaId, schemaVersion, submissionId } = input;
  const outcome = formText(values, 'archive.outcome', 'decision.outcome');
  if (!outcome) return { status: 'not_ready', message: '최종 처분·판단 결과를 입력하면 자체 아카이브 검수 기록이 생성됩니다.' };

  const procedureStage = formText(values, 'archive.procedure_stage', 'assessment.target_stage') || '사건 운영';
  const decidedOn = formText(values, 'archive.decided_on', 'decision.date') || null;
  const bodyPart = formText(values, 'archive.body_part', 'msk.body_part', 'other.body_part') || String(caseRow.facts?.body_part ?? '').trim() || null;
  const occupation = formText(values, 'archive.occupation', 'msk.occupation', 'other.occupation') || null;
  const tenureBand = formText(values, 'archive.tenure_band', 'msk.tenure', 'other.tenure') || null;
  const explicitFavorable = formText(values, 'archive.favorable_factors');
  const explicitUnfavorable = formText(values, 'archive.unfavorable_factors');
  const evidenceStrategy = formText(values, 'archive.evidence_strategy');
  const medicalIssue = formText(values, 'archive.medical_issue');
  const decisionReason = formText(values, 'archive.decision_reason', 'decision.reason', 'case.memo');
  const favorable = explicitFavorable || (isFavorableOutcome(outcome) ? decisionReason : '');
  const unfavorable = explicitUnfavorable || (isUnfavorableOutcome(outcome) ? decisionReason : '');
  const summary = formText(values, 'archive.summary') || [decisionReason, evidenceStrategy, medicalIssue].filter(Boolean).join(' ').slice(0, 1800) || `${archiveDiseaseLabels[caseRow.disease_id ?? ''] ?? '업무상 재해'} ${outcome} 결과 기록`;
  const explicitTitle = formText(values, 'archive.case_title');
  const title = explicitTitle || [bodyPart, archiveDiseaseLabels[caseRow.disease_id ?? ''], outcome, '사례'].filter(Boolean).join(' · ');
  const explicitCodes = splitArchiveList(formText(values, 'archive.reason_codes')).filter((code) => /^[A-Za-z0-9_가-힣· -]{2,80}$/.test(code));
  const reasonCodes = [...new Set([...explicitCodes, ...inferArchiveReasonCodes([decisionReason, favorable, unfavorable, evidenceStrategy, medicalIssue].join(' '))])].slice(0, 24);
  const legalCitations = [...new Set([...splitArchiveList(formText(values, 'archive.legal_citations')), ...inferLegalCitations(decisionReason)])].slice(0, 24);
  const sourceReference = formText(values, 'archive.source_reference') || null;
  const nextCheck = formText(values, 'archive.next_check') || null;
  const piiCheck = scanPii([title, summary, bodyPart, occupation, tenureBand, procedureStage, outcome, decisionReason, favorable, unfavorable, evidenceStrategy, medicalIssue, nextCheck, sourceReference, ...reasonCodes, ...legalCitations].filter(Boolean).join(' '));
  if (!piiCheck.safe) return { status: 'blocked_pii', message: '사건 진행정보는 저장했지만 자체 아카이브 기록에는 직접식별정보가 감지되어 반영하지 않았습니다.' };

  return {
    status: 'ready', sourceId: `CASE-${caseRow.case_id}`, title, summary, diseaseId: caseRow.disease_id ?? null, bodyPart, outcome, reasonCodes,
    decisionReason: decisionReason || null, legalCitations, decidedOn, benefitType: formText(values, 'archive.benefit_type') || null, occupation,
    sourcePayload: { card_type: '사건 결과 기록', procedure_stage: procedureStage, case_id: caseRow.case_id, source_submission_id: submissionId, schema_id: schemaId, schema_version: schemaVersion, projection_version: 'case-outcome-v1', why_win: favorable || null, why_lose: unfavorable || null, watch: nextCheck, evidence_strategy: evidenceStrategy || null, medical_issue: medicalIssue || null, source_reference: sourceReference, occupation, tenure_band: tenureBand, created_by: identity.actorId },
    contentStatus: 'review_pending'
  };
}

export async function projectCaseSubmissionToArchive(client: PoolClient, input: ArchiveProjectionInput) {
  const plan = prepareCaseArchiveProjection(input);
  if (plan.status !== 'ready') return plan;
  const archiveId = randomUUID();
  const saved = await client.query(`insert into archive_item(archive_id,office_id,source_layer,source_type,source_id,title,summary,disease_id,body_part,outcome,reason_codes,reviewed,sensitivity_tier,source_payload,decision_order,decision_reason,legal_citations,content_status,decided_on,benefit_type,occupation)
    values($1,$2,'office','office_case_record',$3,$4,$5,$6,$7,$8,$9,false,'C',$10,$8,$11,$12,'review_pending',$13::date,$14,$15)
    on conflict(source_layer,source_id) do update set title=excluded.title,summary=excluded.summary,disease_id=excluded.disease_id,body_part=excluded.body_part,outcome=excluded.outcome,reason_codes=excluded.reason_codes,reviewed=false,source_payload=excluded.source_payload,decision_order=excluded.decision_order,decision_reason=excluded.decision_reason,legal_citations=excluded.legal_citations,content_status='review_pending',decided_on=excluded.decided_on,benefit_type=excluded.benefit_type,occupation=excluded.occupation
    returning archive_id,title,content_status,reviewed`, [archiveId, input.identity.officeId, plan.sourceId, plan.title, plan.summary, plan.diseaseId, plan.bodyPart, plan.outcome, plan.reasonCodes, plan.sourcePayload, plan.decisionReason, plan.legalCitations, plan.decidedOn, plan.benefitType, plan.occupation]);
  return { status: 'review_pending' as const, message: '사건 진행정보와 자체 아카이브 검수 기록을 함께 저장했습니다.', item: saved.rows[0] };
}
