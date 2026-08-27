import { createHash } from 'node:crypto';
import pg from 'pg';
import { buildDefaultForms } from './lib/default-forms.mjs';
import { DEFAULT_NEWS_WATCHES } from './lib/default-news-watches.mjs';

const ids={office:'10000000-0000-4000-8000-000000000001',owner:'20000000-0000-4000-8000-000000000001',ownerDevice:'30000000-0000-4000-8000-000000000001'};
const deviceToken=String(process.env.DEMO_DEVICE_TOKEN??'');
if(deviceToken.length<16)throw new Error('OWNER_DEVICE_TOKEN_REQUIRED');
const tokenHash=(value)=>createHash('sha256').update(value).digest('hex');
const contentHash=(value)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

const client=new pg.Client({connectionString:process.env.DATABASE_URL});await client.connect();
try{
  await client.query('BEGIN');

  // 구버전 설치본에만 존재했던 고정 예시 레코드를 정확한 식별자로 제거한다.
  await client.query(`delete from case_form_submission where submission_id='97000000-0000-4000-8000-000000000001'`);
  await client.query(`delete from payment_record where payment_id::text like '96000000-0000-4000-8000-00000000000%'`);
  await client.query(`delete from archive_item where source_id in ('PUB-2023-65115','PUB-2024-00831','PUB-2025-11402','LESSON-001')`);
  await client.query(`delete from case_record where case_id::text like '60000000-0000-4000-8000-00000000000%'`);
  await client.query(`delete from customer where customer_id::text like '50000000-0000-4000-8000-00000000000%'`);
  await client.query(`delete from inquiry where inquiry_id::text like '40000000-0000-4000-8000-00000000000%'`);
  await client.query(`delete from device where device_id in ('30000000-0000-4000-8000-000000000002','30000000-0000-4000-8000-000000000003')`);
  await client.query(`delete from actor where actor_id in ('20000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000003')`);
  await client.query(`delete from marketing_keyword where office_id=$1 and keyword in ('산재 노무사','산재 상담','출퇴근 산재','어깨 산재')`,[ids.office]);
  await client.query(`delete from marketing_banner where office_id=$1 and location_name in ('부암교차로 시민게시대','미남교차로 동측 게시대','서부시외버스터미널 앞')`,[ids.office]);
  await client.query(`delete from news_item where title in ('산재보험 적용 대상 확대 관련 개정안 안내','출퇴근 재해 인정 기준 주요 사례 안내','폭염 속 업무상 질병 신청 증가')`);

  await client.query(`insert into office(office_id,name) values($1,'치유 노무사사무소') on conflict(office_id) do update set name=case when office.name='치유 노무사사무소 데모' then excluded.name else office.name end`,[ids.office]);
  await client.query(`insert into actor(actor_id,office_id,display_name,role) values($1,$2,'사무소 운영자','owner') on conflict(actor_id) do update set display_name=case when actor.display_name='김치유 대표' then excluded.display_name else actor.display_name end`,[ids.owner,ids.office]);
  await client.query(`insert into device(device_id,office_id,actor_id,name,token_hash,status,network_zone,last_seen_at) values($1,$2,$3,'이 컴퓨터',$4,'active','office',now()) on conflict(device_id) do update set token_hash=excluded.token_hash,status='active',last_seen_at=now(),name=case when device.name='대표 노트북' then excluded.name else device.name end`,[ids.ownerDevice,ids.office,ids.owner,tokenHash(deviceToken)]);

  for(const watch of DEFAULT_NEWS_WATCHES)await client.query(`insert into marketing_news_watch(office_id,source,keyword,created_by) values($1,$2,$3,$4) on conflict do nothing`,[ids.office,watch.source,watch.keyword,ids.owner]);

  const intakeForm={schemaId:'inquiry.intake',version:1,title:'문의·상담 기본 접수',status:'published',fields:[
    {fieldKey:'contact.display_name',label:'문의자 표시 이름',type:'short_text',requiredAt:'intake_complete',sensitivityTier:'A',llmAllowed:false,retentionPolicy:'inquiry_1y'},
    {fieldKey:'contact.phone',label:'연락처',type:'short_text',requiredAt:'intake_complete',sensitivityTier:'A',llmAllowed:false,retentionPolicy:'inquiry_1y'},
    {fieldKey:'inquiry.note',label:'상담 개요',type:'long_text',requiredAt:'never',sensitivityTier:'A',llmAllowed:false,retentionPolicy:'inquiry_1y'}
  ]};
  await client.query(`insert into form_schema(office_id,schema_id,version,title,status,definition,content_hash,created_by) values($1,$2,1,$3,'published',$4,$5,$6) on conflict do nothing`,[ids.office,intakeForm.schemaId,intakeForm.title,intakeForm,contentHash(intakeForm),ids.owner]);
  for(const form of buildDefaultForms())await client.query(`insert into form_schema(office_id,schema_id,version,title,status,definition,content_hash,created_by) values($1,$2,$3,$4,'published',$5,$6,$7) on conflict do nothing`,[ids.office,form.schemaId,form.version,form.title,form,contentHash(form),ids.owner]);

  await client.query('COMMIT');
  process.stdout.write('core seed ready: public-data-only initial workspace\n');
}catch(error){await client.query('ROLLBACK');throw error}finally{await client.end()}
