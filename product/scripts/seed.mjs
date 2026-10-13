import { createCipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import pg from 'pg';
import { buildDefaultForms } from './lib/default-forms.mjs';
import { DEFAULT_NEWS_WATCHES } from './lib/default-news-watches.mjs';

// 이 시드는 공개된 데모 기기 토큰(아래 devices)으로 운영자·직원 기기를 만든다. 운영 DB에 돌면 누구나 아는
// 값으로 운영자 권한이 열리므로, 데모·시험 환경이 아니면 시작하지 않는다. 운영 초기 데이터는 seed-core.mjs 를 쓴다.
if (!['demo', 'test'].includes(process.env.APP_ENV ?? 'demo')) {
  throw new Error('SEED_ONLY_FOR_DEMO: 데모 시드는 APP_ENV=demo 또는 test 에서만 실행합니다. 운영 DB에는 seed-core.mjs 를 쓰세요.');
}

const ids = {
  office: '10000000-0000-4000-8000-000000000001',
  owner: '20000000-0000-4000-8000-000000000001',
  staff: '20000000-0000-4000-8000-000000000002',
  reviewer: '20000000-0000-4000-8000-000000000003',
  ownerDevice: '30000000-0000-4000-8000-000000000001',
  staffDevice: '30000000-0000-4000-8000-000000000002',
  pendingDevice: '30000000-0000-4000-8000-000000000003',
  customerA: '50000000-0000-4000-8000-000000000001',
  customerB: '50000000-0000-4000-8000-000000000002',
  caseA: '60000000-0000-4000-8000-000000000001',
  caseB: '60000000-0000-4000-8000-000000000002',
  caseC: '60000000-0000-4000-8000-000000000003'
};

const aKey = Buffer.from(process.env.A_LAYER_KEY_B64 ?? '', 'base64');
const indexKey = Buffer.from(process.env.BLIND_INDEX_KEY_B64 ?? '', 'base64');
if (aKey.length !== 32 || indexKey.length !== 32) throw new Error('DEMO_KEYS_MUST_BE_32_BYTES');

function encrypt(value, aad) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', aKey, nonce);
  cipher.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return { v: 1, kid: 'demo-a1', nonce: nonce.toString('base64'), ct: ct.toString('base64'), tag: cipher.getAuthTag().toString('base64') };
}
const tokenHash = (value) => createHash('sha256').update(value).digest('hex');
const phoneIndex = (value) => createHmac('sha256', indexKey).update(value.replace(/\D/g, '')).digest('hex');

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  await client.query('BEGIN');
  await client.query('insert into office(office_id,name) values($1,$2) on conflict do nothing', [ids.office, '치유 노무사사무소 데모']);
  for (const actor of [
    [ids.owner, '김치유 대표', 'owner'], [ids.staff, '최하늘 실무자', 'staff'], [ids.reviewer, '윤가람 검수자', 'reviewer']
    // 시드는 「정해진 상태로 되돌리는 일」이다. do nothing 이면 한 번 어긋난 값이 영영 안 고쳐진다.
  ]) await client.query(`insert into actor(actor_id,office_id,display_name,role,active) values($1,$2,$3,$4,true)
    on conflict (actor_id) do update set display_name=excluded.display_name,role=excluded.role,active=true`, [actor[0], ids.office, actor[1], actor[2]]);

  const devices = [
    [ids.ownerDevice, ids.owner, '대표 노트북', process.env.DEMO_DEVICE_TOKEN, 'active', 'office'],
    [ids.staffDevice, ids.staff, '상담실 PC', 'chiyu-demo-staff-device-2026', 'active', 'office'],
    [ids.pendingDevice, ids.staff, '새 테스트 노트북', 'chiyu-demo-pending-device-2026', 'pending', 'unknown']
  ];
  for (const row of devices) await client.query(`insert into device(device_id,office_id,actor_id,name,token_hash,status,network_zone,last_seen_at)
    values($1,$2,$3,$4,$5,$6,$7,now())
    on conflict (device_id) do update set status=excluded.status,actor_id=excluded.actor_id,token_hash=excluded.token_hash`,
    [row[0], ids.office, row[1], row[2], tokenHash(String(row[3])), row[4], row[5]]);

  const inquiries = [
    ['40000000-0000-4000-8000-000000000001','이도윤','010-2457-7314','온라인','용접공','msk','착수 검토','engagement_review','2026-08-21T07:30:00Z',ids.owner,'어깨 통증과 반복작업 상담'],
    ['40000000-0000-4000-8000-000000000002','강은서','010-9281-1182','소개','배송기사','acc','새 문의','new','2026-08-21T08:00:00Z',ids.staff,'출퇴근 사고 경로 확인 필요'],
    ['40000000-0000-4000-8000-000000000003','문지후','010-6305-4097','현수막','조선소 도장','hl','새 문의','new',null,null,'소음성 난청 문의'],
    ['40000000-0000-4000-8000-000000000004','조하린','010-3110-8820','온라인','요양보호사','acc','상담 완료','consulted','2026-08-22T02:00:00Z',ids.staff,'추가 의사 확인 예정'],
    ['40000000-0000-4000-8000-000000000005','배지안','010-4220-2051','광고','생산직','msk','미착수','not_engaged',null,ids.owner,'본인이 진행 보류 요청']
  ];
  for (const row of inquiries) {
    const inquiryId = row[0]; const phone = row[2];
    await client.query(`insert into inquiry(inquiry_id,office_id,display_name_enc,display_alias,phone_enc,phone_last4,phone_bidx,source,occupation_hint,disease_hint,consultation_note_enc,status,next_contact_at,assigned_actor_id,created_by,created_at)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,now()-($16::int || ' hours')::interval) on conflict (inquiry_id) do update set status=excluded.status,next_contact_at=excluded.next_contact_at,assigned_actor_id=excluded.assigned_actor_id`, [
      inquiryId, ids.office, encrypt(row[1], `${ids.office}|inquiry|display_name|${inquiryId}`), `${String(row[1])[0]}○○`, encrypt(phone, `${ids.office}|inquiry|phone|${inquiryId}`), String(phone).slice(-4), phoneIndex(phone), row[3], row[4], row[5], encrypt(row[10], `${ids.office}|inquiry|note|${inquiryId}`), row[7], row[8], row[9], ids.owner, inquiries.indexOf(row) * 5
    ]);
  }

  for (const customer of [
    [ids.customerA,'박서현','010-5512-8801'], [ids.customerB,'장민우','010-1812-4760']
  ]) await client.query(`insert into customer(customer_id,office_id,legal_name_enc,display_alias,phone_enc,phone_last4,phone_bidx)
    values($1,$2,$3,$4,$5,$6,$7) on conflict do nothing`, [customer[0], ids.office, encrypt(customer[1], `${ids.office}|customer|legal_name|${customer[0]}`), `${String(customer[1])[0]}○○`, encrypt(customer[2], `${ids.office}|customer|phone|${customer[0]}`), String(customer[2]).slice(-4), phoneIndex(customer[2])]);

  const cases = [
    [ids.caseA,ids.customerA,'회전근개 파열 업무상 질병','msk','불복 준비',ids.owner,'불복서류 확인','2026-08-21T08:00:00Z',{body_part:'어깨',load_type:'반복',tenure_band:'10+'}],
    [ids.caseB,ids.customerB,'요추 추간판탈출증','msk','특진 예정',ids.owner,'특진 일정 안내','2026-08-25T01:00:00Z',{body_part:'허리',load_type:'중량물'}],
    [ids.caseC,ids.customerA,'손목 반복작업 질환','msk','서류 수집',ids.staff,'근무표 재요청','2026-08-22T05:00:00Z',{body_part:'손목'}]
  ];
  for (const row of cases) await client.query(`insert into case_record(case_id,office_id,customer_id,title,disease_id,stage,assigned_actor_id,next_action,due_at,facts)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict do nothing`, [row[0], ids.office, row[1], row[2], row[3], row[4], row[5], row[6], row[7], row[8]]);

  const payments = [
    ['96000000-0000-4000-8000-000000000001',ids.caseA,'invoice',3300000,'2026-08-10',null,'due',null,'착수금 청구'],
    ['96000000-0000-4000-8000-000000000002',ids.caseA,'receipt',1650000,'2026-08-10','2026-08-10','paid','계좌이체','착수금 1차 수납'],
    ['96000000-0000-4000-8000-000000000003',ids.caseB,'invoice',2200000,'2026-08-18',null,'overdue',null,'착수금 청구'],
    ['96000000-0000-4000-8000-000000000004',ids.caseC,'receipt',1100000,'2026-08-20','2026-08-20','paid','카드','중도금 수납']
  ];
  for (const row of payments) await client.query(`insert into payment_record(payment_id,office_id,case_id,kind,amount,due_on,paid_on,status,method,memo)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict do nothing`, [row[0],ids.office,...row.slice(1)]);

  const archives = [
    ['public','판례','PUB-2023-65115','회전근개 파열 업무상 재해 인정 사례','작업 자세와 중량물 취급 빈도, 기존 질환과 업무 기여도를 구분해 판단했습니다.','msk','어깨','인정',['반복작업','업무기여도'],true],
    ['public','판정례','PUB-2024-00831','요추 질환 신체부담 부족 판단 사례','실제 공정과 자세, 노출 강도 자료가 부족했던 점이 주된 이유였습니다.','msk','허리','불인정',['신체부담','자료부족'],true],
    ['office','자체 lesson','LESSON-001','특진 전 확인해야 할 자료','기존 영상, 최근 진료기록, 작업 내용 변화와 회신 상태를 먼저 확인합니다.','msk','어깨',null,['특진','체크리스트'],true],
    ['public','판정례','PUB-2025-11402','출퇴근 경로 일탈 판단 사례','통상 경로와 일탈 중단 사유를 시간순으로 나누어 판단했습니다.','acc',null,'인정',['출퇴근','경로'],true]
  ];
  for (const row of archives) await client.query(`insert into archive_item(office_id,source_layer,source_type,source_id,title,summary,disease_id,body_part,outcome,reason_codes,reviewed)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) on conflict do nothing`, [row[0] === 'office' ? ids.office : null, ...row]);
  await client.query(`update archive_item set decision_reason=coalesce(decision_reason,summary),content_status='human_reviewed',
    source_payload=source_payload||jsonb_build_object('card_type','절차 체크리스트','procedure_stage','사건 운영','watch',summary)
    where source_layer='office' and source_id='LESSON-001'`);

  const keywords = [
    ['산재 노무사','핵심',4820,164,420000,7,3,'유지'],['산재 상담','핵심',3910,121,380000,5,2,'비용 확인'],
    ['출퇴근 산재','재해유형',1720,68,160000,3,2,'유지'],['어깨 산재','상병·부위',980,37,110000,2,1,'관찰']
  ];
  for (const row of keywords) await client.query(`insert into marketing_keyword(office_id,keyword,group_name,impressions,clicks,cost,inquiries,engagements,status)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict do nothing`, [ids.office, ...row]);

  const banners = [
    ['부산진구','부암교차로 시민게시대',1,'posted','2026-08-01','2026-08-31',180000,'어깨산재-v3',3,'https://map.naver.com/'],
    ['동래구','미남교차로 동측 게시대',1,'reserved','2026-09-01','2026-09-30',165000,'출퇴근산재-v1',0,'https://map.naver.com/'],
    ['사상구','서부시외버스터미널 앞',2,'available',null,null,140000,null,0,'https://map.naver.com/']
  ];
  for (const row of banners) await client.query(`insert into marketing_banner(office_id,district,location_name,priority,status,starts_on,ends_on,monthly_cost,creative_version,inquiries,map_url)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) on conflict do nothing`, [ids.office, ...row]);

  const news = [
    ['고용노동부','산재보험 적용 대상 확대 관련 개정안 안내','적용 대상과 시행 시점을 확인할 수 있는 공식 자료입니다.',['산재보험','제도변경'],'2026-08-21T00:20:00Z'],
    ['근로복지공단','출퇴근 재해 인정 기준 주요 사례 안내','통상 경로와 일탈·중단 판단을 설명하는 안내 자료입니다.',['출퇴근재해','인정기준'],'2026-08-20T23:40:00Z'],
    ['연합뉴스','폭염 속 업무상 질병 신청 증가','계절성 업무상 질병과 사업장 예방조치를 다룹니다.',['업무상질병','폭염'],'2026-08-20T09:10:00Z']
  ];
  for (const row of news) await client.query(`insert into news_item(source,title,summary,keywords,published_at) values($1,$2,$3,$4,$5) on conflict do nothing`, row);

  for (const watch of DEFAULT_NEWS_WATCHES) await client.query(`insert into marketing_news_watch(office_id,source,keyword,created_by,last_checked_at)
    values($1,$2,$3,$4,now()-interval '12 minutes') on conflict do nothing`, [ids.office,watch.source,watch.keyword,ids.owner]);

  const form = { schemaId:'inquiry.intake', version:1, title:'문의·상담 기본 접수', status:'published', fields:[
    {fieldKey:'contact.display_name',label:'문의자 표시 이름',type:'short_text',requiredAt:'intake_complete',sensitivityTier:'A',llmAllowed:false,retentionPolicy:'inquiry_1y'},
    {fieldKey:'contact.phone',label:'연락처',type:'short_text',requiredAt:'intake_complete',sensitivityTier:'A',llmAllowed:false,retentionPolicy:'inquiry_1y'},
    {fieldKey:'inquiry.note',label:'상담 개요',type:'long_text',requiredAt:'never',sensitivityTier:'A',llmAllowed:false,retentionPolicy:'inquiry_1y'}
  ]};
  await client.query(`insert into form_schema(office_id,schema_id,version,title,status,definition,content_hash,created_by)
    values($1,$2,1,$3,'published',$4,$5,$6) on conflict do nothing`, [ids.office, form.schemaId, form.title, form, createHash('sha256').update(JSON.stringify(form)).digest('hex'), ids.owner]);
  const defaultForms=buildDefaultForms();
  for (const diseaseForm of defaultForms) {
    await client.query(`insert into form_schema(office_id,schema_id,version,title,status,definition,content_hash,created_by)
      values($1,$2,$3,$4,'published',$5,$6,$7) on conflict do nothing`, [ids.office,diseaseForm.schemaId,diseaseForm.version,
      diseaseForm.title,diseaseForm,createHash('sha256').update(JSON.stringify(diseaseForm)).digest('hex'),ids.owner]);
  }
  const musculoskeletalForm=defaultForms.find((item)=>item.schemaId==='case.musculoskeletal');
  if(!musculoskeletalForm)throw new Error('DEFAULT_MUSCULOSKELETAL_FORM_MISSING');
  const exampleSubmissionId='97000000-0000-4000-8000-000000000001';
  const exampleAssessment={
    'msk.body_part':'어깨','msk.diagnosis':'회전근개 파열','msk.occupation':'중량물 취급 생산직','msk.tenure':'12년',
    'assessment.target_stage':'심사·재심사','assessment.diagnosis_direction':'유리','assessment.diagnosis_evidence':'MRI 판독과 정형외과 진단서가 확보됨',
    'assessment.work_exposure_direction':'유리','assessment.work_exposure_evidence':'12년간 어깨 높이 반복작업과 중량물 취급 기록이 있음',
    'assessment.timeline_direction':'중립','assessment.timeline_evidence':'증상 악화 시점은 확인했으나 근무표와 진료기록의 날짜 대조가 필요함',
    'assessment.medical_direction':'유리','assessment.medical_evidence':'최근 MRI와 진료기록이 있으나 과거 영상 비교가 필요함',
    'assessment.corroboration_direction':'미확인','assessment.corroboration_evidence':'동료 진술과 작업영상은 아직 확보 전',
    'assessment.alternative_direction':'불리','assessment.alternative_evidence':'동일 부위의 과거 치료력이 있어 자연경과와 업무상 악화를 구분해야 함',
    'assessment.adverse_evidence':'사업주는 자동화 이후 부담작업이 감소했다고 주장할 가능성이 있음',
    'assessment.legal_fit_direction':'유리','assessment.legal_fit_evidence':'반복동작·중량·부자연스러운 자세 항목을 작업공정표로 구체화할 수 있음'
  };
  await client.query(`insert into case_form_submission(submission_id,office_id,case_id,schema_id,schema_version,payload_enc,content_hash,created_by,device_id,idempotency_key)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9,'seed-case-assessment-current') on conflict do nothing`,[exampleSubmissionId,ids.office,ids.caseA,musculoskeletalForm.schemaId,musculoskeletalForm.version,encrypt(JSON.stringify(exampleAssessment),`${ids.office}|case_form_submission|payload|${exampleSubmissionId}`),createHash('sha256').update(JSON.stringify(exampleAssessment)).digest('hex'),ids.owner,ids.ownerDevice]);
  await client.query('COMMIT');
  console.log('demo seed ready');
} catch (error) {
  await client.query('ROLLBACK');
  throw error;
} finally {
  await client.end();
}
