import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildApp } from '../../services/api/src/app.js';
import { pool } from '../../services/api/src/db.js';

const app=buildApp();
const owner={'x-device-token':'chiyu-demo-owner-device-2026'};
const staff={'x-device-token':'chiyu-demo-staff-device-2026'};
const createdWatchIds:string[]=[];const createdCandidateIds:string[]=[];const createdArchiveIds:string[]=[];
beforeAll(async()=>app.ready());
afterAll(async()=>{if(createdArchiveIds.length)await pool.query('delete from archive_item where archive_id=any($1::uuid[])',[createdArchiveIds]);if(createdCandidateIds.length)await pool.query('delete from marketing_candidate where candidate_id=any($1::uuid[])',[createdCandidateIds]);if(createdWatchIds.length)await pool.query('delete from marketing_news_watch where watch_id=any($1::uuid[])',[createdWatchIds]);await app.close();await pool.end()});

it('returns marketing summary, banner ledger, and watch conditions',async()=>{
  const response=await app.inject({method:'GET',url:'/v1/marketing',headers:owner});
  expect(response.statusCode).toBe(200);
  expect(response.json()).toMatchObject({canManage:true,summary:{ad_cost:1070000}});
  expect(response.json().banners.length).toBeGreaterThanOrEqual(3);
  expect(response.json().watches.length).toBeGreaterThanOrEqual(3);
});

it('allows only the owner to register news watch conditions',async()=>{
  const body={source:`테스트기관-${Date.now()}`,keyword:'산업안전'};
  const forbidden=await app.inject({method:'POST',url:'/v1/marketing/watches',headers:{...staff,'idempotency-key':randomUUID()},payload:body});
  expect(forbidden.statusCode).toBe(403);
  const key=randomUUID();
  const first=await app.inject({method:'POST',url:'/v1/marketing/watches',headers:{...owner,'idempotency-key':key},payload:body});
  const replay=await app.inject({method:'POST',url:'/v1/marketing/watches',headers:{...owner,'idempotency-key':key},payload:body});
  expect(first.statusCode).toBe(201);
  expect(replay.json()).toEqual(first.json());
  createdWatchIds.push(first.json().watch.watch_id);
});

it('saves a reviewed news item as an idempotent human-review candidate',async()=>{
  const marketing=(await app.inject({method:'GET',url:'/v1/marketing',headers:owner})).json();
  const body={kind:'keyword',newsId:marketing.news[0].news_id,label:`검토키워드-${Date.now()}`};
  const key=randomUUID();
  const first=await app.inject({method:'POST',url:'/v1/marketing/candidates',headers:{...staff,'idempotency-key':key},payload:body});
  const replay=await app.inject({method:'POST',url:'/v1/marketing/candidates',headers:{...staff,'idempotency-key':key},payload:body});
  expect(first.statusCode).toBe(201);
  expect(replay.json()).toEqual(first.json());
  createdCandidateIds.push(first.json().candidate.candidate_id);
});

it('serves each restored analysis screen and protects revenue details',async()=>{
  for(const url of ['/v1/deadlines','/v1/archive/analytics','/v1/analytics/cases']){
    const response=await app.inject({method:'GET',url,headers:staff});
    expect(response.statusCode, url).toBe(200);
  }
  const forbidden=await app.inject({method:'GET',url:'/v1/analytics/revenue',headers:staff});
  expect(forbidden.statusCode).toBe(403);
  const allowed=await app.inject({method:'GET',url:'/v1/analytics/revenue',headers:owner});
  expect(allowed.statusCode).toBe(200);
  expect(allowed.json()).toMatchObject({summary:{billed:5500000,received:2750000}});
});

it('keeps public and office archive facets in separate statistical populations',async()=>{
  const office=await app.inject({method:'GET',url:'/v1/archive?dataset=office&limit=10',headers:owner});
  expect(office.statusCode).toBe(200);
  expect(office.json().items.every((item:{source_layer:string})=>item.source_layer==='office')).toBe(true);
  expect(office.json().facets.summary.total).toBe(office.json().datasets.office);
  const publicData=await app.inject({method:'GET',url:'/v1/archive?dataset=public&limit=10',headers:owner});
  expect(publicData.statusCode).toBe(200);
  expect(publicData.json().items.every((item:{source_layer:string})=>item.source_layer==='public')).toBe(true);
  expect(publicData.json().facets.summary.total).toBe(publicData.json().datasets.public);
  expect(publicData.json().statistics).toEqual(expect.objectContaining({classified:expect.any(Number),favorable:expect.any(Number),unfavorable:expect.any(Number)}));
});

it('recalculates disease facet counts inside the selected procedure stage',async()=>{
  const response=await app.inject({method:'GET',url:'/v1/archive?dataset=public&stage=심사&limit=10',headers:owner});
  expect(response.statusCode).toBe(200);const body=response.json();
  expect(body.total).toBeGreaterThan(0);
  expect(body.facets.diseases.reduce((sum:number,row:{count:number})=>sum+Number(row.count),0)).toBe(body.total);
  expect(body.facets.diseases.some((row:{disease_id:string})=>row.disease_id==='미분류')).toBe(true);
});

it('groups the primary archive sources into disease decisions and appeals',async()=>{
  const disease=await app.inject({method:'GET',url:'/v1/archive?dataset=public&referenceGroup=disease&mode=results&limit=20',headers:owner});
  expect(disease.statusCode).toBe(200);const diseaseBody=disease.json();
  expect(diseaseBody.total).toBeGreaterThan(0);
  expect(diseaseBody.items.every((item:{procedure_stage:string})=>item.procedure_stage==='질병판정')).toBe(true);
  const appeal=await app.inject({method:'GET',url:'/v1/archive?dataset=public&referenceGroup=appeal&mode=results&limit=20',headers:owner});
  expect(appeal.statusCode).toBe(200);const appealBody=appeal.json();
  expect(appealBody.total).toBeGreaterThan(0);
  expect(appealBody.items.every((item:{procedure_stage:string})=>['심사','재심사'].includes(item.procedure_stage))).toBe(true);
});

it('searches structured body-part fields and corrects the common shoulder typo',async()=>{
  const response=await app.inject({method:'GET',url:'/v1/archive?dataset=public&mode=compact&q=어꺠&limit=20',headers:owner});
  expect(response.statusCode).toBe(200);const body=response.json();
  expect(body.items.some((item:{body_part?:string})=>item.body_part==='어깨')).toBe(true);
  expect(body.facets).toEqual(expect.objectContaining({tenureBands:expect.any(Array)}));
  expect(body.facets.sourceTypes).toEqual([]);
  expect(body.statistics.favorableReasons).toEqual([]);
});

it('shows only source-grounded work tenure and never mistakes calendar years for tenure',async()=>{
  const tenureResponse=await app.inject({method:'GET',url:'/v1/archive?dataset=public&referenceGroup=disease&mode=results&q=15년&limit=20',headers:owner});
  expect(tenureResponse.statusCode).toBe(200);const tenureBody=tenureResponse.json();
  expect(tenureBody.items.some((item:{decision_reason?:string})=>item.decision_reason?.includes('&ldquo;'))).toBe(false);
  expect(tenureBody.items.every((item:{tenure_text?:string;structure_version?:string})=>!item.tenure_text||item.structure_version==='source-parse-v15')).toBe(true);
  const yearResponse=await app.inject({method:'GET',url:'/v1/archive?dataset=public&referenceGroup=disease&mode=results&q=2015년&limit=20',headers:owner});
  expect(yearResponse.statusCode).toBe(200);const yearBody=yearResponse.json();
  expect(yearBody.items.some((item:{tenure_band?:string})=>item.tenure_band==='015년')).toBe(false);
});

it('serves Law Open Data precedents with a public reader URL instead of an authenticated API URL',async()=>{
  const response=await app.inject({method:'GET',url:'/v1/archive?dataset=public&sourceType=law_prec_comwel&limit=1',headers:owner});
  expect(response.statusCode).toBe(200);const body=response.json();
  const precedent=body.items[0];const sequence=precedent.source_id.split(':').at(-1);
  expect(sequence).toMatch(/^\d+$/);
  expect(precedent.source_url).toBe(`https://www.law.go.kr/LSW/precInfoP.do?precSeq=${sequence}`);
  expect(precedent.source_url).not.toContain('/DRF/lawService.do');
});

it('creates a de-identified office knowledge card and requires human review',async()=>{
  const payload={title:'반복 중량물 작업의 신체부담 판단 기준',summary:'반복 작업의 횟수와 중량, 작업 자세를 객관 자료로 교차 확인한 비식별 판단 기록입니다.',diseaseId:'msk',bodyPart:'어깨',outcome:'인정',procedureStage:'최초 신청',cardType:'인정 요인',favorableReason:'공정표와 동료 진술이 작업 부담을 같은 방향으로 뒷받침했습니다.',watch:'하루 작업 횟수와 중량을 공정표와 동료 진술로 교차 확인합니다.',reasonCodes:['WORK_LOAD','MEDICAL_EVIDENCE'],legalCitations:['산업재해보상보험법 제37조']};
  const pii=await app.inject({method:'POST',url:'/v1/archive/office-cards',headers:{...owner,'idempotency-key':randomUUID()},payload:{...payload,watch:'010-1234-5678 고객에게 작업 횟수를 확인합니다.'}});
  expect(pii.statusCode).toBe(422);
  const key=randomUUID();const created=await app.inject({method:'POST',url:'/v1/archive/office-cards',headers:{...owner,'idempotency-key':key},payload});
  expect(created.statusCode).toBe(201);createdArchiveIds.push(created.json().item.archive_id);
  expect(created.json().item).toMatchObject({content_status:'review_pending',reviewed:false});
  const replay=await app.inject({method:'POST',url:'/v1/archive/office-cards',headers:{...owner,'idempotency-key':key},payload});
  expect(replay.json()).toEqual(created.json());
  const reviewed=await app.inject({method:'POST',url:`/v1/archive/${created.json().item.archive_id}/review`,headers:owner,payload:{}});
  expect(reviewed.statusCode).toBe(200);expect(reviewed.json().item).toMatchObject({content_status:'human_reviewed',reviewed:true});
});
