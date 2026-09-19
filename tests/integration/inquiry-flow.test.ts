import { afterAll, beforeAll, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { buildApp } from '../../services/api/src/app.js';
import { pool } from '../../services/api/src/db.js';

const app=buildApp();const headers={'x-device-token':'chiyu-demo-owner-device-2026'};let inquiryId='';let caseId='';let archiveId='';let phone='';let agreementAt='';
beforeAll(async()=>{await app.ready()});afterAll(async()=>{
  if(archiveId)await pool.query('delete from archive_item where archive_id=$1',[archiveId]);
  if(inquiryId)await pool.query("update inquiry set status='closed' where inquiry_id=$1",[inquiryId]);
  if(caseId)await pool.query("update case_record set stage='테스트 종료',closed_at=now() where case_id=$1",[caseId]);
  await app.close();await pool.end();
});

it('creates inquiry without customer or case',async()=>{
  const before=await pool.query('select (select count(*) from customer)::int customers,(select count(*) from case_record)::int cases');
  phone=`010${String(Date.now()).slice(-8)}`;
  const response=await app.inject({method:'POST',url:'/v1/inquiries',headers:{...headers,'idempotency-key':randomUUID()},payload:{displayName:'테스트문의자',phone,source:'기타',diseaseHint:'msk',consultationNote:'착수 흐름 통합 검증'}});
  expect(response.statusCode).toBe(201);const body=response.json();inquiryId=body.inquiryId;expect(body).toMatchObject({customerCreated:false,caseCreated:false});
  const visible=(await app.inject({method:'GET',url:'/v1/inquiries',headers})).json().items.find((item:{inquiry_id:string})=>item.inquiry_id===inquiryId);
  expect(visible).toMatchObject({display_name:'테스트문의자',phone_display:`${phone.slice(0,3)}-${phone.slice(3,7)}-${phone.slice(7)}`,consultation_note:'착수 흐름 통합 검증',pii_masked:false});
  agreementAt=visible.created_at;
  const after=await pool.query('select (select count(*) from customer)::int customers,(select count(*) from case_record)::int cases');expect(after.rows[0]).toEqual(before.rows[0]);
});

it('rejects conversion before engagement review',async()=>{
  const response=await app.inject({method:'POST',url:`/v1/inquiries/${inquiryId}/convert`,headers:{...headers,'idempotency-key':randomUUID()},payload:{contractConfirmed:true,privacyNoticeConfirmed:true,sensitiveDataBasisConfirmed:true,legalName:'테스트문의자',contractDate:'2026-08-21',caseTitle:'가명 테스트 사건',diseaseId:'msk'}});
  expect(response.statusCode).toBe(409);
});

it('converts exactly once after all gates',async()=>{
  await app.inject({method:'PATCH',url:`/v1/inquiries/${inquiryId}/status`,headers,payload:{status:'engagement_review'}});
  const key=randomUUID();const payload={contractConfirmed:true,privacyNoticeConfirmed:true,sensitiveDataBasisConfirmed:true,legalName:'테스트문의자',phone,ageBand:'40대',residenceRegion:'부산진구',occupation:'용접공',workplace:'테스트산업',contractDate:'2026-08-21',caseTitle:'가명 테스트 사건',diseaseId:'msk',caseFacts:{bodyPart:'양측 어깨',workPeriod:'12년',incidentOutline:'반복 작업 중 증상 발생'}};
  const first=await app.inject({method:'POST',url:`/v1/inquiries/${inquiryId}/convert`,headers:{...headers,'idempotency-key':key},payload});
  const second=await app.inject({method:'POST',url:`/v1/inquiries/${inquiryId}/convert`,headers:{...headers,'idempotency-key':key},payload});
  expect(first.statusCode).toBe(200);expect(second.json()).toEqual(first.json());
  caseId=first.json().caseId;
  const detail=(await app.inject({method:'GET',url:`/v1/cases/${caseId}`,headers})).json();
  expect(detail).toMatchObject({display_name:'테스트문의자',phone_display:`${phone.slice(0,3)}-${phone.slice(3,7)}-${phone.slice(7)}`,age_band:'40대',residence_region:'부산진구',occupation:'용접공',workplace:'테스트산업'});
  expect(new Date(detail.agreement_at).toISOString()).toBe(new Date(agreementAt).toISOString());
  expect(new Date(detail.intake_at).getTime()).toBeGreaterThanOrEqual(new Date(detail.agreement_at).getTime());
  expect(detail.facts).toMatchObject({body_part:'양측 어깨',work_period:'12년',incident_outline:'반복 작업 중 증상 발생'});
  const inquiries=(await app.inject({method:'GET',url:'/v1/inquiries',headers})).json().items;
  expect(inquiries.some((item:{inquiry_id:string})=>item.inquiry_id===inquiryId)).toBe(false);
  const dashboard=(await app.inject({method:'GET',url:'/v1/dashboard',headers})).json();
  expect(dashboard.recentInquiries.some((item:{inquiry_id:string})=>item.inquiry_id===inquiryId)).toBe(false);
  const caseRow=(await app.inject({method:'GET',url:'/v1/cases',headers})).json().items.find((item:{case_id:string})=>item.case_id===caseId);
  expect(caseRow).toMatchObject({agreement_at:detail.agreement_at,intake_at:detail.intake_at});
  const reopen=await app.inject({method:'PATCH',url:`/v1/inquiries/${inquiryId}/status`,headers,payload:{status:'engagement_review'}});
  expect(reopen.statusCode).toBe(409);
});

it('projects a saved case outcome into one review-pending office archive record',async()=>{
  const detail=(await app.inject({method:'GET',url:`/v1/cases/${caseId}`,headers})).json();
  expect(detail.form.version).toBeGreaterThanOrEqual(3);
  const values={'archive.procedure_stage':'최초 신청','archive.outcome':'인정','archive.decided_on':'2026-08-22','archive.case_title':'12년 반복 작업과 양측 어깨 상병 인정 사례','archive.body_part':'양측 어깨','archive.occupation':'용접공','archive.tenure_band':'10–20년','archive.summary':'장기간 반복 작업과 의학적 소견을 함께 검토한 비식별 사건 기록입니다.','archive.decision_reason':'반복 작업의 신체부담과 의학적 소견이 상당인과관계를 뒷받침했습니다.','archive.favorable_factors':'공정표와 의학 소견이 업무 부담을 같은 방향으로 뒷받침했습니다.','archive.reason_codes':'WORK_LOAD, MEDICAL_EVIDENCE','archive.legal_citations':'산업재해보상보험법 제37조','archive.next_check':'작업 횟수와 중량을 공정표로 먼저 확인합니다.'};
  const submissionKey=randomUUID();const submissionPayload={schemaId:detail.form.schema_id,schemaVersion:detail.form.version,values};
  const saved=await app.inject({method:'POST',url:`/v1/cases/${caseId}/form-submissions`,headers:{...headers,'idempotency-key':submissionKey},payload:submissionPayload});
  expect(saved.statusCode).toBe(201);expect(saved.json().archiveProjection).toMatchObject({status:'review_pending',item:{content_status:'review_pending',reviewed:false}});archiveId=saved.json().archiveProjection.item.archive_id;
  const replay=await app.inject({method:'POST',url:`/v1/cases/${caseId}/form-submissions`,headers:{...headers,'idempotency-key':submissionKey},payload:submissionPayload});
  expect(replay.statusCode).toBe(201);expect(replay.json()).toEqual(saved.json());
  const projected=await pool.query(`select source_layer,source_type,source_id,outcome,decision_reason,legal_citations,source_payload->>'case_id' case_id from archive_item where archive_id=$1`,[archiveId]);
  expect(projected.rows[0]).toMatchObject({source_layer:'office',source_type:'office_case_record',source_id:`CASE-${caseId}`,outcome:'인정',case_id:caseId});
  expect(projected.rows[0].legal_citations).toContain('산업재해보상보험법 제37조');
});
