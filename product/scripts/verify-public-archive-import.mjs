import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { insertArchiveBatch } from './lib/public-archive-upsert.mjs';

const productRoot=path.resolve(import.meta.dirname,'..');
const postgresBin=path.join(productRoot,'.runtime','embedded','postgresql','bin');
const tempPrefix=path.join(os.tmpdir(),'chiyu-archive-import-selftest-');
const testRoot=await mkdtemp(tempPrefix);const dataDir=path.join(testRoot,'data');const logFile=path.join(testRoot,'postgres.log');
let started=false;let client;

function run(executable,args){
  // Windows에서 pg_ctl이 시작한 postgres가 부모의 캡처 파이프를 상속하면
  // spawnSync가 서버 종료까지 기다립니다. 검증 출력은 전용 로그 파일을 사용합니다.
  const result=spawnSync(path.join(postgresBin,executable),args,{windowsHide:true,stdio:'ignore'});
  if(result.status!==0){let detail='';try{detail=readFileSync(logFile,'utf8').slice(-4000)}catch{}throw new Error(`${executable} failed (${result.status})${detail?`\n${detail}`:''}`)}
}
async function freePort(){return new Promise((resolve,reject)=>{const server=net.createServer();server.once('error',reject);server.listen(0,'127.0.0.1',()=>{const address=server.address();const port=typeof address==='object'&&address?address.port:0;server.close(error=>error?reject(error):resolve(port))})})}
  function row(overrides={}){return{office_id:null,source_layer:'public',source_type:'fixture',source_id:'fixture:authority',title:'Cerebral infarction / Heriplegia / Dysarthria and anarthria',summary:'검증',disease_id:'msk',body_part:'어깨',outcome:null,reason_codes:['OLD_REASON'],reviewed:false,sensitivity_tier:'C',source_url:'https://example.invalid/source',case_no:null,decided_on:null,court:null,benefit_type:null,license:'fixture',collected_at:null,decision_order:'과거 주문',decision_reason:'과거 오탐 판단',legal_citations:['과거 오탐 법조문'],content_status:'source_extracted',content_hash:'old',occupation:'과거 오탐 직종',tenure_months:180,tenure_month_values:[180],source_payload:{structure_version:'source-parse-v8',source_title:'과거 제목',disease_name:'과거 상병',disease_name_ko:'과거 한국어 상병',disease_profile:{diseaseName:'과거 상병'},claimant_name_status:'unknown',occupation:'과거 오탐 직종',tenure_text:'15년',tenure_band:'10–19년',work_profile:{tenureMonths:180},major_content_text:'과거 오탐',fetch_status:'fetched',source_http_status:200,unrelated_keep:'보존'},...overrides}}

try{
  const port=await freePort();
  run('initdb.exe',['-D',dataDir,'-U','postgres','--encoding=UTF8','--locale-provider=builtin','--builtin-locale=C.UTF-8','--auth=trust']);
  run('pg_ctl.exe',['-D',dataDir,'-l',logFile,'-o',`-p ${port} -h 127.0.0.1`,'-w','-t','30','start']);started=true;
  client=new pg.Client({connectionString:`postgres://postgres@127.0.0.1:${port}/postgres`});await client.connect();
  await client.query(`create table archive_item(
    office_id uuid,source_layer text not null,source_type text not null,source_id text not null,title text not null,summary text not null,disease_id text,body_part text,outcome text,
    reason_codes text[] not null,reviewed boolean not null,sensitivity_tier text not null,source_url text,case_no text,decided_on date,court text,benefit_type text,license text,collected_at date,
    decision_order text,decision_reason text,legal_citations text[] not null,content_status text not null,content_hash text not null,occupation text,tenure_months integer,
    tenure_month_values integer[] not null,source_payload jsonb not null,
    archive_content_search tsvector generated always as(to_tsvector('simple'::regconfig,coalesce(title,'')||' '||coalesce(summary,'')||' '||coalesce(case_no,'')||' '||coalesce(body_part,'')||' '||coalesce(occupation,'')||' '||coalesce(decision_order,'')||' '||coalesce(decision_reason,'')||' '||coalesce(source_payload->>'major_content_text',''))) stored,
    unique(source_layer,source_id))`);await client.query('create index archive_import_selftest_search_idx on archive_item using gin(archive_content_search)');await client.query('create index archive_import_selftest_tenure_idx on archive_item using gin(tenure_month_values)');
  await insertArchiveBatch(client,[row()]);
  await insertArchiveBatch(client,[row({title:'뇌경색증',reason_codes:[],decision_order:null,decision_reason:null,legal_citations:[],content_status:'metadata_only',content_hash:'v12-empty',occupation:null,tenure_months:null,tenure_month_values:[],source_payload:{structure_version:'source-parse-v15',source_title:'Cerebral infarction',disease_name:'Cerebral infarction',disease_name_ko:'뇌경색증',disease_profile:{diseaseName:'Cerebral infarction',koreanDiseaseName:'뇌경색증',evidence:[{heading:'주문',quote:'신청 상병 Cerebral infarction'}]},claimant_name_status:'redacted_by_official_source',document_sections:[],work_profile:{occupation:null,tenureMonths:null,tenureCandidates:[]},extraction_warnings:['official-source-has-no-decision-body'],fetch_status:'unavailable',source_http_status:500}})]);
  const cleared=(await client.query(`select title,occupation,tenure_months,tenure_month_values,decision_order,decision_reason,reason_codes,legal_citations,content_status,source_payload from archive_item where source_id='fixture:authority'`)).rows[0];
  if(cleared.occupation!==null||cleared.tenure_months!==null||cleared.tenure_month_values.length||cleared.decision_order!==null||cleared.decision_reason!==null||cleared.reason_codes.length||cleared.legal_citations.length||cleared.content_status!=='metadata_only')throw new Error(`V9_AUTHORITATIVE_CLEAR_FAILED:${JSON.stringify(cleared)}`);
  if(cleared.title!=='뇌경색증'||cleared.source_payload.structure_version!=='source-parse-v15'||cleared.source_payload.fetch_status!=='unavailable'||cleared.source_payload.source_http_status!==500||cleared.source_payload.unrelated_keep!=='보존'||cleared.source_payload.disease_name_ko!=='뇌경색증'||cleared.source_payload.claimant_name_status!=='redacted_by_official_source'||'tenure_text'in cleared.source_payload||'major_content_text'in cleared.source_payload)throw new Error(`V12_PAYLOAD_REPLACEMENT_FAILED:${JSON.stringify(cleared)}`);
  await insertArchiveBatch(client,[row({source_id:'fixture:rich',reason_codes:['WORK_LOAD'],decision_order:'신청을 인정한다.',decision_reason:'자동차 부품 조립 업무를 10년 11개월 수행하였다.',legal_citations:['산업재해보상보험법 제37조'],content_hash:'v12-rich',occupation:'자동차 부품 조립원',tenure_months:131,tenure_month_values:[24,131],source_payload:{structure_version:'source-parse-v15',occupation:'자동차 부품 조립원',tenure_text:'10년 11개월',tenure_band:'10–19년',major_content_text:'자동차 부품 조립원으로 현 사업장에서 10년 11개월 근무하였다.',work_profile:{occupation:'자동차 부품 조립원',occupationEvidence:[{heading:'인정 사실',quote:'자동차 부품 조립원으로 근무하였다.'}],tenureMonths:131,tenureEvidence:[{heading:'인정 사실',quote:'현 사업장에서 10년 11개월 근무하였다.'}],tenureCandidates:[{text:'2년',months:24,searchEligible:true,evidence:[{heading:'직업력',quote:'과거 도장공으로 2년간 근무하였다.'}]},{text:'10년 11개월',months:131,searchEligible:true,evidence:[{heading:'인정 사실',quote:'현 사업장에서 10년 11개월 근무하였다.'}]}]},document_sections:[{heading:'인정 사실',text:'자동차 부품 조립 업무를 10년 11개월 수행하였다.'}],extraction_warnings:[]}})]);
  const rich=(await client.query(`select occupation,tenure_months,tenure_month_values,source_payload->>'tenure_text' tenure_text from archive_item where source_id='fixture:rich'`)).rows[0];
  if(rich.occupation!=='자동차 부품 조립원'||rich.tenure_months!==131||JSON.stringify(rich.tenure_month_values)!=='[24,131]'||rich.tenure_text!=='10년 11개월')throw new Error(`V9_RICH_IMPORT_FAILED:${JSON.stringify(rich)}`);
  const searched=(await client.query(`select occupation,tenure_month_values,source_payload->'work_profile'->'occupationEvidence' occupation_evidence,source_payload->'work_profile'->'tenureCandidates' tenure_candidates from archive_item where archive_content_search@@plainto_tsquery('simple',$1) and tenure_month_values&&$2::integer[]`,['자동차 부품 조립원',[24]])).rows[0];
  if(!searched||searched.occupation!=='자동차 부품 조립원'||!searched.tenure_month_values.includes(24)||searched.occupation_evidence?.[0]?.quote!=='자동차 부품 조립원으로 근무하였다.'||searched.tenure_candidates?.[0]?.evidence?.[0]?.quote!=='과거 도장공으로 2년간 근무하였다.')throw new Error(`V9_EVIDENCE_SEARCH_FAILED:${JSON.stringify(searched)}`);
  process.stdout.write('public archive import self-test passed: v10 Korean display title, disease provenance, occupation, all tenure candidates, full-text index, and source evidence were searchable; stale v8 structured false positives were cleared\n');
}finally{
  if(client)await client.end().catch(()=>undefined);
  if(started)spawnSync(path.join(postgresBin,'pg_ctl.exe'),['-D',dataDir,'-w','-t','30','-m','fast','stop'],{encoding:'utf8',windowsHide:true});
  const resolved=path.resolve(testRoot);const expectedPrefix=path.resolve(os.tmpdir())+path.sep;
  if(resolved.startsWith(expectedPrefix)&&path.basename(resolved).startsWith('chiyu-archive-import-selftest-'))await rm(resolved,{recursive:true,force:true});
}
