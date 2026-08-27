import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline';
import { createGunzip } from 'node:zlib';
import pg from 'pg';
import { insertArchiveBatch } from './lib/public-archive-upsert.mjs';

const productRoot=join(dirname(fileURLToPath(import.meta.url)),'..');
const legacyRoot=process.env.CHIIYU_PUBLIC_DATA_ROOT
  ? join(process.env.CHIIYU_PUBLIC_DATA_ROOT)
  : join(productRoot,'..','운영','data');
const connectionString=process.env.DATABASE_URL;
if(!connectionString)throw new Error('DATABASE_URL_REQUIRED');

const sha=(value)=>createHash('sha256').update(value).digest('hex');
const text=(value,max=1800)=>String(value??'').replace(/\s+/g,' ').trim().slice(0,max);
const longText=(value,max)=>String(value??'').replace(/\r\n?/g,'\n').replace(/[ \t]+/g,' ').replace(/ *\n */g,'\n').replace(/\n{3,}/g,'\n\n').trim().slice(0,max);
const splitList=(value,max=24)=>[...new Set((Array.isArray(value)?value:String(value??'').split(/[\n,;]+/)).map(item=>text(item,180)).filter(Boolean))].slice(0,max);
const reasonRules=[['APPEAL_REJECTED',/상고.*기각|상고이유|상고심절차/],['CAUSATION',/상당인과|인과관계|업무관련/],['WORK_LOAD',/반복작업|중량물|신체부담|부자연스러운 자세|작업 자세/],['ALTERNATIVE_CAUSE',/퇴행|기왕증|자연경과|업무 외 원인/],['MEDICAL_EVIDENCE',/진단|MRI|의학|소견|영상/],['EVIDENCE_GAP',/자료.{0,8}부족|증거.{0,8}부족|입증.{0,8}부족/],['TIMELINE',/발병|악화|시간적|시점/],['WORKER_STATUS',/근로자|근로관계/],['NOISE_EXPOSURE',/소음|청력|난청/],['OVERWORK',/과로|업무시간|휴일/]];
const inferReasons=(value)=>reasonRules.filter(([,pattern])=>pattern.test(value)).map(([code])=>code);
const inferLegalCitations=(value)=>[...new Set([...String(value??'').matchAll(/(?:「([^」]{2,80})」|([가-힣A-Za-z· ]{2,60}법))\s*(제\d+조(?:의\d+)?(?:\s*제\d+항)?)/g)].map(match=>`${match[1]??match[2]} ${match[3]}`.replace(/\s+/g,' ').trim()))].slice(0,24);
const inferTenure=(...values)=>{const source=values.map(value=>String(value??'')).join(' ');for(const match of source.matchAll(/(?:약\s*)?(?<!\d)(\d{1,3}(?:\.\d+)?)(?!\d)\s*(년|개월)(?:\s*(?:이상|미만|동안|간))?/g)){const amount=Number(match[1]);const unit=match[2];if(!Number.isFinite(amount)||amount<=0||amount>(unit==='년'?80:960))continue;const months=unit==='년'?amount*12:amount;return{text:match[0].replace(/\s+/g,' ').trim(),band:months<12?'1년 미만':months<60?'1–4년':months<120?'5–9년':months<240?'10–19년':'20년 이상'}}return{text:null,band:null}};
const validTenureMonths=(value)=>{const months=Number(value);return Number.isInteger(months)&&months>=1&&months<=960?months:null};
const extractionProfile=(source)=>source==='law_iaciac'?'law-open-iaciac-v1':source==='law_prec'||source==='law_prec_comwel'?'law-open-prec-v1':source==='comwel_jilbyung_web'?'comwel-disease-v1':source==='comwel_simsa_web'?'comwel-review-v1':source==='comwel_court_web'?'comwel-court-v1':'public-generic-v1';
const publicSourceUrl=(record,source,rawId)=>{
  if(source==='law_prec'||source==='law_prec_comwel')return`https://www.law.go.kr/LSW/precInfoP.do?precSeq=${encodeURIComponent(rawId)}`;
  if(source==='law_iaciac'){const query=text(record.case_no||record['사건번호']||rawId,120);return`https://www.law.go.kr/LSW/decsnDocSc.do?menuId=11&subMenuId=713&tabMenuId=715&query=${encodeURIComponent(query)}`;}
  return text(record.url,1000)||null;
};
const asDate=(value)=>{
  const raw=text(value,30);if(!raw)return null;
  const normalized=raw.replace(/\./g,'-').replace(/-+$/,'');
  const match=normalized.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if(!match)return null;
  const year=Number(match[1]),month=Number(match[2]),day=Number(match[3]);
  if(year<1900||year>2100||month<1||month>12||day<1||day>31)return null;
  const date=new Date(Date.UTC(year,month-1,day));
  if(date.getUTCFullYear()!==year||date.getUTCMonth()!==month-1||date.getUTCDate()!==day)return null;
  return `${year}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`;
};
const diseaseId=(record)=>{
  const value=text(`${record.disease_group??''} ${record.disease_type??''} ${record.disease_name??''} ${record.title??''}`,500).toLowerCase();
  if(/난청|청력|hearing/.test(value))return 'hl';
  if(/copd|만성폐쇄성/.test(value))return 'copd';
  if(/진폐/.test(value))return 'pneu';
  if(/암|cancer|종양/.test(value))return 'ca';
  if(/근골|회전근개|척추|요추|경추|어깨|무릎|손목/.test(value))return 'msk';
  if(/뇌|심혈관|심근|뇌경색/.test(value))return 'cva';
  if(/정신|우울|적응장애|외상후/.test(value))return 'mh';
  if(/사고|출퇴근/.test(value))return 'acc';
  return null;
};

function normalizeArchive(record,file){
  const source=text(record.source||record.origin||basename(file,'.jsonl'),100);
  const rawId=text(record.source_id||record['판례정보일련번호']||record.case_no||record['사건번호']||sha(JSON.stringify(record)),180);
  const sourceId=`${source}:${rawId}`;
  const title=text(record.title||record['사건명']||record.case_no||record['사건번호']||`${source} 공개자료`,500);
  const summary=text(record['판결요지']||record.reason_line||record.why||record.issue||record['판시사항']||record.order||record.disease_name||title);
  const decisionOrder=longText(record.decision_order||record.order||record['주문'],6000)||null;
  // reason_line은 과거 수집기가 원문 한 문장만 잘라 만든 요약이므로 원문 판단으로 승격하지 않습니다.
  const decisionReason=longText(record.decision_reason||record.reason||record.why||record['판례내용']||record['판결요지'],48000)||null;
  const legalCitations=[...new Set([...splitList(record.legal_citations),...splitList(record['참조조문']),...inferLegalCitations(`${decisionOrder??''} ${decisionReason??''}`)])].slice(0,24);
  const reasonCodes=[...new Set([...splitList(record.reason_codes,24),...inferReasons(`${decisionOrder??''} ${decisionReason??''}`)])].slice(0,24);
  const reviewed=false;
  const explicitTenure=record.tenure_text??(Number.isFinite(Number(record.tenure_years))&&Number(record.tenure_years)>0?`${record.tenure_years}년`:record.tenure_years);
  const tenure=inferTenure(explicitTenure);
  const tenureMonths=validTenureMonths(record.tenure_months??record.work_profile?.tenureMonths);
  const tenureMonthValues=[...new Set([...(Array.isArray(record.tenure_month_values)?record.tenure_month_values:[]),...(Array.isArray(record.work_profile?.tenureCandidates)?record.work_profile.tenureCandidates.filter(candidate=>candidate?.searchEligible!==false).flatMap(candidate=>Array.isArray(candidate?.searchMonths)&&candidate.searchMonths.length?candidate.searchMonths:[candidate?.months]):[]),tenureMonths].map(validTenureMonths).filter(value=>value!==null))].sort((a,b)=>a-b);
  const occupation=text(record.occupation??record.work_profile?.occupation,160)||null;
  const safePayload={layer:record.layer??null,year:record.year??null,category:record.category??null,
    occupation,tenure_band:text(record.tenure_band,80)||tenure.band,tenure_text:text(record.tenure_text,80)||tenure.text,
    tenure_months:tenureMonths,tenure_month_values:tenureMonthValues,tenure_kind:record.tenure_kind??record.work_profile?.tenureKind??null,
    occupation_confidence:record.occupation_confidence??record.work_profile?.occupationConfidence??null,tenure_confidence:record.tenure_confidence??record.work_profile?.tenureConfidence??null,conditions:record.conditions??null,
    source_title:record.source_title??record.title??null,disease_name:record.disease_name??null,disease_name_ko:record.disease_name_ko??null,disease_type:record.disease_type??null,disease_group:record.disease_group??null,
    disease_profile:record.disease_profile&&typeof record.disease_profile==='object'?record.disease_profile:null,claimant_name_status:record.claimant_name_status??null,instance:record.instance??null,
    card_type:record.card_type??null,procedure_stage:record.procedure_stage??null,case_id:record.case_id??null,
    watch:record.watch??null,why_win:record.why_win??null,why_lose:record.why_lose??null,
    issues:record.issue??record['판시사항']??null,data_from:record.data_from??null,case_type:record.case_type??null,legacy_reason_excerpt:record.reason_line??null,
    document_sections:Array.isArray(record.document_sections)?record.document_sections:null,major_content_text:record.major_content_text??null,
    work_profile:record.work_profile&&typeof record.work_profile==='object'?record.work_profile:null,extraction_warnings:Array.isArray(record.extraction_warnings)?record.extraction_warnings:null,
    structure_version:record.structure_version??null,structured_at:record.structured_at??null,structure_origin:record.structure_origin??null,document_type:record.document_type??null,
    source_content_hash:record.source_content_hash??null,source_bytes:record.source_bytes??null,fetch_status:record.fetch_status??null,source_http_status:record.source_http_status??null,
    extraction_profile:extractionProfile(source),source_fields:Object.keys(record).sort()};
  const normalized={office_id:null,source_layer:'public',source_type:source,source_id:sourceId,title,summary,
    disease_id:diseaseId(record),body_part:text(record.body_part,80)||null,outcome:text(record.result||record.decision||record['판결유형'],80)||null,
    reason_codes:reasonCodes,
    reviewed,sensitivity_tier:'C',source_url:publicSourceUrl(record,source,rawId),
    case_no:text(record.case_no||record['사건번호'],120)||null,decided_on:asDate(record.decided_on||record['선고일자']),court:text(record.court||record.agency||record['법원명'],160)||null,
    benefit_type:text(record.benefit_type,120)||null,license:text(record.license,80)||null,
    collected_at:asDate(record.fetched_at||record.updated_at),decision_order:decisionOrder,decision_reason:decisionReason,
    legal_citations:legalCitations,content_status:reviewed?'human_reviewed':decisionReason||decisionOrder?'source_extracted':'metadata_only',content_hash:'',
    occupation,tenure_months:tenureMonths,tenure_month_values:tenureMonthValues,source_payload:safePayload};
  normalized.content_hash=sha(JSON.stringify(normalized));return normalized;
}

async function mergeLessons(client){
  const file=join(legacyRoot,'precedents','lessons.jsonl');const input=readline.createInterface({input:createReadStream(file,{encoding:'utf8'}),crlfDelay:Infinity});let total=0;let matched=0;
  for await(const line of input){if(!line.trim())continue;const record=JSON.parse(line);total++;
    const source=record.origin==='jaesim'?'law_iaciac':record.origin==='jilbyung'?'comwel_jilbyung_web':null;if(!source)continue;
    const explicitTenure=record.tenure_text??(Number.isFinite(Number(record.tenure_years))&&Number(record.tenure_years)>0?`${record.tenure_years}년`:record.tenure_years);const tenure=inferTenure(explicitTenure);const payload={occupation:text(record.occupation,80)||null,tenure_band:text(record.tenure_band,80)||tenure.band,tenure_text:tenure.text,conditions:Array.isArray(record.conditions)?record.conditions:null,watch:text(record.watch,1200)||null,why_win:text(record.why_win,1800)||null,why_lose:text(record.why_lose,1800)||null,derived_structure:'public-lessons-v1'};
    const result=await client.query(`update archive_item set disease_id=coalesce(disease_id,$2),body_part=coalesce(body_part,nullif($3,'')),benefit_type=coalesce(benefit_type,nullif($4,'')),
      reason_codes=array(select distinct code from unnest(reason_codes||$5::text[]) code),source_payload=source_payload||jsonb_strip_nulls($6::jsonb)
      where source_layer='public' and source_id=$1`,[`${source}:${text(record.source_id,180)}`,diseaseId(record),text(record.body_part,80),text(record.benefit_type,120),splitList(record.reason_codes,24),JSON.stringify(payload)]);
    matched+=result.rowCount;
  }
  process.stdout.write(`archive lessons merged: ${matched}/${total}\n`);return{total,matched};
}

async function importArchives(client){
  // 목록 메타데이터를 먼저 넣고 같은 source_id의 원문·판단 이유를 나중에 병합한다.
  let structureFile='archive_structure.jsonl';
  try{await stat(join(legacyRoot,'precedents',structureFile))}catch{try{await stat(join(legacyRoot,'precedents','archive_structure.jsonl.gz'));structureFile='archive_structure.jsonl.gz'}catch{/* 아래 공통 누락 처리에서 원본 이름으로 표시합니다. */}}
  const files=['court_scourt.jsonl','court_web.jsonl','court.jsonl','jaesim.jsonl','jaesim_body.jsonl','jilbyung.jsonl','jilbyung_reason.jsonl','simsa.jsonl',structureFile];
  let total=0;
  for(const name of files){
    const file=join(legacyRoot,'precedents',name);try{await stat(file)}catch{process.stdout.write(`archive ${name}: skipped (not present)\n`);continue}const source=createReadStream(file);const input=readline.createInterface({input:name.endsWith('.gz')?source.pipe(createGunzip()):source,crlfDelay:Infinity});
    let batch=[];let count=0;
    for await(const line of input){if(!line.trim())continue;batch.push(normalizeArchive(JSON.parse(line),file));count++;if(batch.length===250){await insertArchiveBatch(client,batch);batch=[];}}
    await insertArchiveBatch(client,batch);total+=count;process.stdout.write(`archive ${name}: ${count}\n`);
  }
  const lessons=await mergeLessons(client);return{lines:total,lessons};
}

async function insertSpotBatch(client,rows){
  if(!rows.length)return;
  const columns=['source','source_id','name','sido','sigungu','address','latitude','longitude','price_krw','faces','usage','institution','telephone','data_as_of','source_url','content_hash'];
  const values=[];const tuples=rows.map((row,rowIndex)=>`(${columns.map((column,columnIndex)=>{values.push(row[column]);return `$${rowIndex*columns.length+columnIndex+1}`}).join(',')})`);
  await client.query(`insert into banner_spot(${columns.join(',')}) values ${tuples.join(',')}
    on conflict(source,source_id) do update set name=excluded.name,sido=excluded.sido,sigungu=excluded.sigungu,address=excluded.address,
    latitude=excluded.latitude,longitude=excluded.longitude,price_krw=excluded.price_krw,faces=excluded.faces,usage=excluded.usage,
    institution=excluded.institution,telephone=excluded.telephone,data_as_of=excluded.data_as_of,
    source_url=excluded.source_url,content_hash=excluded.content_hash`,values);
}

async function importSpots(client){
  const file=join(legacyRoot,'spots.json');const source=JSON.parse(await readFile(file,'utf8'));let batch=[];let total=0;
  for(const item of source.items??[]){
    if(!/상업|일반/.test(String(item.usage??'')))continue;
    const identity=`${item.name}|${item.addr}|${item.lat}|${item.lng}`;
    const parsedPrice=Number(item.price);const parsedFaces=Number(item.faces);
    const row={source:'data.go.kr:15129434',source_id:sha(identity),name:text(item.name,240),sido:text(item.sido,80),sigungu:text(item.sigungu,80),
      address:text(item.addr,500)||null,latitude:Number(item.lat),longitude:Number(item.lng),price_krw:Number.isFinite(parsedPrice)&&parsedPrice>=0&&parsedPrice<=100_000_000?parsedPrice:null,
      faces:Number.isInteger(parsedFaces)&&parsedFaces>=0&&parsedFaces<=100?parsedFaces:null,usage:text(item.usage,80)||null,institution:text(item.inst,200)||null,
      telephone:text(item.tel,80)||null,data_as_of:asDate(item.dataAsOf),source_url:source.source??'https://www.data.go.kr/data/15129434/standard.do',content_hash:''};
    row.content_hash=sha(JSON.stringify(row));batch.push(row);total++;if(batch.length===250){await insertSpotBatch(client,batch);batch=[];}
  }
  await insertSpotBatch(client,batch);process.stdout.write(`banner spots: ${total}\n`);return total;
}

const client=new pg.Client({connectionString});await client.connect();
try{await client.query('BEGIN');const archives=await importArchives(client);const spots=await importSpots(client);await client.query('COMMIT');
  process.stdout.write(`public import complete: ${archives.lines} archive lines / ${archives.lessons.matched} structured lessons merged / ${spots} commercial spots\n`);
}catch(error){await client.query('ROLLBACK');throw error;}finally{await client.end();}
