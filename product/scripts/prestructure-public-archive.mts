import {createHash} from 'node:crypto';
import {createReadStream,createWriteStream} from 'node:fs';
import {appendFile, mkdir, open, readFile, rename, stat, unlink, writeFile} from 'node:fs/promises';
import {basename, dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import readline from 'node:readline';
import {archiveKoreanDiseaseName,archiveSearchableTenureMonths,lawOpenDataJsonToArchiveHtml,parseArchiveDecisionHtml, type ArchiveDocumentSection} from '../packages/domain/src/archiveKnowledge.ts';

type SourceRecord={source?:string;source_id?:string|number;layer?:string;url?:string;title?:string;result?:string;case_no?:string;order?:string;reason?:string;decision_reason?:string;document_sections?:ArchiveDocumentSection[];major_content_text?:string;[key:string]:unknown};
type ManifestRecord=SourceRecord&{source:string;source_id:string;_file:string};
type Counts={seen:number;skipped:number;structured:number;failed:number;cached:number;fetched:number;withTenure:number;withOccupation:number;warnings:number;sourceBytes:number};
type SourceResponse={body:string;bytes:number;status:number;contentType:string};

class OfficialSourceResponseError extends Error{
  readonly response:SourceResponse;
  constructor(message:string,response:SourceResponse){super(message);this.name='OfficialSourceResponseError';this.response=response}
}

const scriptDir=dirname(fileURLToPath(import.meta.url));
const productRoot=join(scriptDir,'..');
const defaultInputRoot=join(productRoot,'..','운영','data','precedents');
const defaultWorkDir=join(productRoot,'.runtime','archive-prestructure');
const manifestFiles=['court_scourt.jsonl','court_web.jsonl','court.jsonl','jaesim.jsonl','jilbyung.jsonl','simsa.jsonl'];
const enhancementFiles=['jaesim_body.jsonl','jilbyung_reason.jsonl'];
const allowedHosts=new Set(['jilbyungcase.comwel.or.kr','simsacase.comwel.or.kr','sanjaecase.comwel.or.kr','www.law.go.kr']);
const sha=(value:string)=>createHash('sha256').update(value).digest('hex');
const now=()=>new Date().toISOString();
const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
const officialSystemErrorBody=(value:string)=>/(?:<title>\s*시스템\s*오류\b|시스템\s*오류가\s*발생하였습니다)/i.test(value);
const persistableUnavailableStatus=(status:number)=>[400,404,410,500].includes(status);

function argValue(name:string){const exact=`--${name}`;const inline=process.argv.find(value=>value.startsWith(`${exact}=`));if(inline)return inline.slice(exact.length+1);const index=process.argv.indexOf(exact);return index>=0?process.argv[index+1]:undefined;}
function argFlag(name:string,defaultValue=false){const value=argValue(name);if(value!==undefined)return !/^(?:0|false|no)$/i.test(value);return process.argv.includes(`--${name}`)||defaultValue;}
function argNumber(name:string,defaultValue:number){const value=Number(argValue(name));return Number.isFinite(value)&&value>=0?value:defaultValue;}
const fromProductRoot=(value:string)=>resolve(productRoot,value);
const inputRoot=fromProductRoot(argValue('input-root')||defaultInputRoot);
const workDir=fromProductRoot(argValue('work-dir')||defaultWorkDir);
const outputFile=argValue('output')?fromProductRoot(argValue('output')!):join(workDir,'archive_structure.full.jsonl');
const failureFile=join(workDir,'failures.jsonl');
const auditFile=join(workDir,'owl_audit_candidates.jsonl');
const progressFile=join(workDir,'progress.json');
const cacheDir=argValue('cache-dir')?fromProductRoot(argValue('cache-dir')!):join(workDir,'cache');
const network=argFlag('network');
const retryFailures=argFlag('retry-failures');
const structureVersion='source-parse-v15';
const sampleSize=Math.floor(argNumber('sample-size',0));
const auditLimit=Math.floor(argNumber('audit-limit',1000));
const maxRetries=Math.max(1,Math.min(8,Math.floor(argNumber('max-retries',4))));
const delayMs=Math.max(250,Math.floor(argNumber('delay-ms',450)));
const lawOc=argValue('law-oc')||process.env.CHIIYU_LAW_OC||'test';
const sourceFilter=new Set(String(argValue('sources')||'').split(',').map(value=>value.trim()).filter(Boolean));

async function readJsonLines(file:string,onRow:(row:SourceRecord)=>void|Promise<void>){
  try{await stat(file)}catch{return}
  const input=readline.createInterface({input:createReadStream(file,{encoding:'utf8'}),crlfDelay:Infinity});let lineNo=0;
  for await(const line of input){lineNo+=1;if(!line.trim())continue;try{await onRow(JSON.parse(line))}catch(error){throw new Error(`${basename(file)}:${lineNo}: ${error instanceof Error?error.message:String(error)}`)}}
}

function recordKey(record:Pick<ManifestRecord,'source'|'source_id'>){return`${record.source}:${record.source_id}`}
function safeSource(value:string){return value.replace(/[^a-z0-9_-]/gi,'_').slice(0,80)}
function escapeHtml(value:unknown){return String(value??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;').replace(/\r\n?/g,'\n').replace(/\n/g,'<br/>')}
function readablePlainText(value:unknown){return String(value??'').replace(/(?<!\d)([1-9]\d?[.]\s*)(?=[가-힣])/g,'\n$1').replace(/(?<![가-힣])([가나다라마바사아자차카타파하][.]\s*)(?=[가-힣])/g,'\n$1')}

async function loadManifest(){
  const byKey=new Map<string,ManifestRecord>();
  for(const name of manifestFiles){
    await readJsonLines(join(inputRoot,name),row=>{
      const source=String(row.source??'').trim();const sourceId=String(row.source_id??'').trim();
      if(!source||!sourceId||(sourceFilter.size&&!sourceFilter.has(source)))return;
      const item={...row,source,source_id:sourceId,_file:name};byKey.set(recordKey(item),item);
    });
  }
  let items=[...byKey.values()];
  if(sampleSize>0)items=items.sort((a,b)=>sha(recordKey(a)).localeCompare(sha(recordKey(b)))).slice(0,sampleSize);
  return items;
}

async function loadEnhancements(){
  const byKey=new Map<string,SourceRecord&{_file:string}>();
  for(const name of enhancementFiles){
    await readJsonLines(join(inputRoot,name),row=>{
      const source=String(row.source??'').trim();const sourceId=String(row.source_id??'').trim();if(source&&sourceId)byKey.set(`${source}:${sourceId}`,{...row,_file:name});
    });
  }
  return byKey;
}

async function loadKeyCheckpoint(file:string,requiredVersion?:string){
  const keys=new Set<string>();let lines=0;let invalidLines=0;
  try{await stat(file)}catch{return{keys,lines,invalidLines}}
  const input=readline.createInterface({input:createReadStream(file,{encoding:'utf8'}),crlfDelay:Infinity});
  for await(const line of input){if(!line.trim())continue;lines+=1;try{const row=JSON.parse(line);if(requiredVersion&&row.structure_version!==requiredVersion)continue;const source=String(row.source??'');const sourceId=String(row.source_id??'');if(source&&sourceId)keys.add(`${source}:${sourceId}`)}catch{invalidLines+=1}}
  return{keys,lines,invalidLines};
}

async function endsWithNewline(file:string){const handle=await open(file,'r');try{const info=await handle.stat();if(!info.size)return true;const buffer=Buffer.alloc(1);await handle.read(buffer,0,1,info.size-1);return buffer[0]===10}catch{return true}finally{await handle.close()}}
async function loadOutputCheckpoint(file:string,requiredVersion:string){
  const checkpoint=await loadKeyCheckpoint(file,requiredVersion);let duplicates=0;let wrongVersion=0;let fallbackLines=0;const eligibleKeys=new Set<string>();
  try{const input=readline.createInterface({input:createReadStream(file,{encoding:'utf8'}),crlfDelay:Infinity});for await(const line of input){if(!line.trim())continue;try{const row=JSON.parse(line);if(row.structure_version!==requiredVersion){wrongVersion+=1;continue}if(String(row.structure_origin??'').startsWith('manifest-fallback:')){fallbackLines+=1;continue}const source=String(row.source??'');const sourceId=String(row.source_id??'');const key=source&&sourceId?`${source}:${sourceId}`:'';if(key&&eligibleKeys.has(key))duplicates+=1;else if(key)eligibleKeys.add(key)}catch{/* loadKeyCheckpoint에서 집계합니다. */}}
  }catch{return{...checkpoint,duplicates,wrongVersion,repaired:false}}
  const missingNewline=!(await endsWithNewline(file));
  if(!checkpoint.invalidLines&&!duplicates&&!wrongVersion&&!fallbackLines){if(missingNewline)await appendFile(file,'\n','utf8');return{...checkpoint,keys:eligibleKeys,duplicates,wrongVersion,fallbackLines,repaired:missingNewline}}
  const temp=`${file}.${process.pid}.repair`;const output=createWriteStream(temp,{encoding:'utf8',flags:'wx'});const written=new Set<string>();
  try{const input=readline.createInterface({input:createReadStream(file,{encoding:'utf8'}),crlfDelay:Infinity});for await(const line of input){if(!line.trim())continue;try{const row=JSON.parse(line);if(row.structure_version!==requiredVersion||String(row.structure_origin??'').startsWith('manifest-fallback:'))continue;const source=String(row.source??'');const sourceId=String(row.source_id??'');const key=source&&sourceId?`${source}:${sourceId}`:'';if(!key||written.has(key))continue;written.add(key);if(!output.write(`${JSON.stringify(row)}\n`))await once(output,'drain')}catch{/* 손상 줄은 제거합니다. */}}await new Promise<void>((resolveWrite,reject)=>{output.end(resolveWrite);output.once('error',reject)});await rename(temp,file)}catch(error){output.destroy();await unlink(temp).catch(()=>undefined);throw error}
  return{keys:written,lines:written.size,invalidLines:checkpoint.invalidLines,duplicates,wrongVersion,fallbackLines,repaired:true};
}

async function loadAuditCheckpoint(file:string){
  const rows=new Map<string,SourceRecord>();let invalidLines=0;let duplicateLines=0;
  try{const input=readline.createInterface({input:createReadStream(file,{encoding:'utf8'}),crlfDelay:Infinity});for await(const line of input){if(!line.trim())continue;try{const row=JSON.parse(line) as SourceRecord;const source=String(row.source??'');const sourceId=String(row.source_id??'');if(!source||!sourceId){invalidLines+=1;continue}const key=`${source}:${sourceId}`;if(rows.has(key))duplicateLines+=1;else rows.set(key,row)}catch{invalidLines+=1}}}catch{return{keys:new Set<string>(),invalidLines,duplicateLines,repaired:false}}
  const missingNewline=rows.size>0&&!(await endsWithNewline(file));if(invalidLines||duplicateLines||missingNewline){const temp=`${file}.${process.pid}.repair`;await writeFile(temp,[...rows.values()].map(row=>JSON.stringify(row)).join('\n')+(rows.size?'\n':''),'utf8');await rename(temp,file)}
  return{keys:new Set(rows.keys()),invalidLines,duplicateLines,repaired:Boolean(invalidLines||duplicateLines||missingNewline)};
}

function localHtml(local:SourceRecord&{_file:string},record:ManifestRecord){
  const decidedOn=String(record.decided_on??'').trim();const meta=decidedOn?`<table><tr><th>결정일</th><td>${escapeHtml(decidedOn)}</td></tr></table>`:'';
  if(Array.isArray(local.document_sections)&&local.document_sections.length){
    return`${meta}<div class="order">${local.document_sections.map(section=>`<h1>${escapeHtml(section.heading)}</h1><p>${escapeHtml(section.text)}</p>`).join('')}</div>`;
  }
  const order=readablePlainText(local.order??'');const reason=readablePlainText(local.decision_reason??local.reason??local.major_content_text??'');
  return`${meta}<div class="order"><h1>주문</h1><p>${escapeHtml(order)}</p><h1>이유</h1><p>${escapeHtml(reason)}</p></div>`;
}

function fetchTarget(record:ManifestRecord){
  if(record.source==='law_prec'||record.source==='law_prec_comwel')return{url:`https://www.law.go.kr/DRF/lawService.do?OC=${encodeURIComponent(lawOc)}&target=prec&ID=${encodeURIComponent(record.source_id)}&type=JSON`,kind:'law-prec-json'} as const;
  if(record.source==='law_iaciac')return{url:`https://www.law.go.kr/DRF/lawService.do?OC=${encodeURIComponent(lawOc)}&target=iaciac&ID=${encodeURIComponent(record.source_id)}&type=JSON`,kind:'law-iaciac-json'} as const;
  const url=String(record.url??'').trim();if(!url)throw new Error('SOURCE_URL_MISSING');return{url,kind:'html'} as const;
}

function assertAllowedUrl(value:string){const url=new URL(value);if(url.protocol!=='https:'||!allowedHosts.has(url.hostname))throw new Error(`SOURCE_HOST_NOT_ALLOWED:${url.hostname}`);return url}

async function fetchWithRetry(urlValue:string){
  const url=assertAllowedUrl(urlValue);let lastError:unknown;
  for(let attempt=1;attempt<=maxRetries;attempt+=1){
    try{
      const response=await fetch(url,{headers:{'User-Agent':'Mozilla/5.0 ChiyuPublicArchiveStructurer/1.0','Referer':`${url.protocol}//${url.hostname}/`},signal:AbortSignal.timeout(30_000)});
      const body=await response.text();const bytes=Buffer.byteLength(body);const sourceResponse={body,bytes,status:response.status,contentType:response.headers.get('content-type')??''};
      if(!response.ok)throw new OfficialSourceResponseError(`HTTP_${response.status}`,sourceResponse);
      if(officialSystemErrorBody(body))throw new OfficialSourceResponseError(`SOURCE_OFFICIAL_UNAVAILABLE_HTTP_${response.status}`,sourceResponse);
      if(bytes<100)throw new Error('SOURCE_BODY_TOO_SMALL');if(bytes>3_000_000)throw new Error('SOURCE_BODY_TOO_LARGE');
      return sourceResponse;
    }catch(error){lastError=error;if(attempt<maxRetries)await sleep(Math.min(12_000,600*2**(attempt-1)))}
  }
  throw lastError instanceof Error?lastError:new Error(String(lastError));
}

function compactSections(sections:ArchiveDocumentSection[]){return sections.map(section=>({...section,text:section.text.slice(0,48_000)})).slice(0,20)}
function suspiciousOccupation(value:string|null){return Boolean(value&&(/(?:미만이고|이상이고|이후|이전|등에서|공간\s*내|직력|경력|근무기간|노출기간|재직기간)/.test(value)||value.length>80))}
function sourceText(value:unknown,max=500){return String(value??'').replace(/\s+/g,' ').trim().slice(0,max)}
function diseaseSource(record:ManifestRecord){return record.source==='comwel_jilbyung_web'||record.layer==='jilbyung'}
function canonicalDiseaseText(value:string){return sourceText(value,500).toLocaleLowerCase('ko-KR').replace(/[\s,，/·ㆍ-]+/g,'')}
function displayArchiveTitle(record:ManifestRecord,koreanDiseaseName:string|null){
  const original=sourceText(record.title,500)||sourceText(record.case_no,500)||`${record.source} 공개자료`;
  const hangul=(original.match(/[가-힣]/g)??[]).length;const latin=(original.match(/[A-Za-z]/g)??[]).length;
  if(!diseaseSource(record)||latin<=hangul||/^(?:COVID-?19|COPD|CRPS)$/i.test(original))return original;
  return koreanDiseaseName||sourceText(record.disease_type,500)||sourceText(record.disease_group,500)||'업무상질병 판정';
}

async function cachePath(record:ManifestRecord){const folder=join(cacheDir,safeSource(record.source));await mkdir(folder,{recursive:true});return join(folder,`${sha(recordKey(record))}.source`)}
async function atomicJson(file:string,value:unknown){const temp=`${file}.${process.pid}.tmp`;await writeFile(temp,`${JSON.stringify(value,null,2)}\n`,'utf8');await rename(temp,file)}

const counts:Counts={seen:0,skipped:0,structured:0,failed:0,cached:0,fetched:0,withTenure:0,withOccupation:0,warnings:0,sourceBytes:0};
const bySource:Record<string,Counts>={};
const sourceCounts=(source:string)=>bySource[source]??=( {seen:0,skipped:0,structured:0,failed:0,cached:0,fetched:0,withTenure:0,withOccupation:0,warnings:0,sourceBytes:0} );
function bump(source:string,key:keyof Counts,amount=1){counts[key]+=amount;sourceCounts(source)[key]+=amount}

await mkdir(workDir,{recursive:true});await mkdir(cacheDir,{recursive:true});
const [manifest,enhancements,completedCheckpoint,failureCheckpoint,auditCheckpoint]=await Promise.all([loadManifest(),loadEnhancements(),loadOutputCheckpoint(outputFile,structureVersion),loadKeyCheckpoint(failureFile),loadAuditCheckpoint(auditFile)]);
const completed=completedCheckpoint.keys;const failedKeys=failureCheckpoint.keys;const existingFailures=failureCheckpoint.lines;
const auditKeys=auditCheckpoint.keys;let auditCount=auditKeys.size;let consecutiveNetworkRequests=0;
process.stdout.write(`archive prestructure start: manifest=${manifest.length} completed=${completed.size} failed=${failedKeys.size} local=${enhancements.size} network=${network} sample=${sampleSize||'all'} invalid-checkpoint-lines=${completedCheckpoint.invalidLines+failureCheckpoint.invalidLines+auditCheckpoint.invalidLines} removed-fallback-lines=${completedCheckpoint.fallbackLines??0} repaired-output=${completedCheckpoint.repaired} repaired-audit=${auditCheckpoint.repaired}\n`);

for(let index=0;index<manifest.length;index+=1){
  const record=manifest[index]!;const key=recordKey(record);bump(record.source,'seen');
  if(completed.has(key)||(!retryFailures&&failedKeys.has(key))){bump(record.source,'skipped');continue}
  let raw='';let html='';let origin='';let fetched=false;let cached=false;let cachedUnavailableRaw:string|null=null;let sourceBytes=0;let sourceHttpStatus:number|null=null;let sourceFallbackWarning:string|null=null;let sourceUnavailable=false;
  try{
    const local=enhancements.get(key);
    if(local){html=localHtml(local,record);raw=JSON.stringify(local);origin=`local:${local._file}`;sourceBytes=Buffer.byteLength(raw);await writeFile(await cachePath(record),raw,'utf8')}
    else{
      const target=fetchTarget(record);const file=await cachePath(record);
      try{
        raw=await readFile(file,'utf8');
        if(network&&officialSystemErrorBody(raw)){cachedUnavailableRaw=raw;throw new Error('CACHED_OFFICIAL_SOURCE_UNAVAILABLE')}
        cached=true;bump(record.source,'cached');
        if(officialSystemErrorBody(raw)){sourceUnavailable=true;origin=`cache-unavailable:${new URL(target.url).hostname}`;sourceFallbackWarning='official-source-unavailable:cached-system-error'}
      }catch{
        if(!network){bump(record.source,'skipped');continue}
        try{
          if(consecutiveNetworkRequests>0)await sleep(delayMs);
          const response=await fetchWithRetry(target.url);raw=response.body;sourceBytes=response.bytes;await writeFile(file,raw,'utf8');fetched=true;consecutiveNetworkRequests+=1;bump(record.source,'fetched');
        }catch(error){
          if(error instanceof OfficialSourceResponseError&&(persistableUnavailableStatus(error.response.status)||officialSystemErrorBody(error.response.body))&&error.response.bytes>=100&&error.response.bytes<=3_000_000){
            raw=error.response.body;html=raw;sourceBytes=error.response.bytes;sourceHttpStatus=error.response.status;sourceUnavailable=true;origin=`official-unavailable:${new URL(target.url).hostname}:http-${error.response.status}`;sourceFallbackWarning=`official-source-unavailable:http-${error.response.status}`;await writeFile(file,raw,'utf8');fetched=true;consecutiveNetworkRequests+=1;bump(record.source,'fetched');
          }else if(cachedUnavailableRaw){
            raw=cachedUnavailableRaw;html=raw;sourceBytes=Buffer.byteLength(raw);sourceUnavailable=true;cached=true;origin=`cache-unavailable:${new URL(target.url).hostname}`;sourceFallbackWarning='official-source-unavailable:cached-system-error';bump(record.source,'cached');
          }else if(retryFailures){
            raw=JSON.stringify(record);html=localHtml({...record,_file:record._file},record);origin=`manifest-fallback:${record._file}`;sourceBytes=Buffer.byteLength(raw);sourceFallbackWarning=`official-source-fetch-failed:${error instanceof Error?error.message:String(error)}`;
          }else throw error;
        }
      }
      if(!sourceBytes)sourceBytes=Buffer.byteLength(raw);if(!origin)origin=cached?`cache:${new URL(target.url).hostname}`:new URL(target.url).hostname;
      if(!html)html=target.kind==='html'?raw:lawOpenDataJsonToArchiveHtml(raw,target.kind==='law-prec-json'?'prec':'iaciac');
    }
    const parsed=parseArchiveDecisionHtml(html,String(record.result??'')||null,{decidedOn:String(record.decided_on??'')||null});
    const extractionWarnings=[...parsed.extractionWarnings,...(sourceFallbackWarning?[sourceFallbackWarning]:[])];
    if(!parsed.orderText&&!parsed.reasoningText&&parsed.majorContentText.length<80){
      extractionWarnings.push('official-source-has-no-decision-body');
      if(/소송제기\s*후\s*취하된\s*사건으로\s*판결\s*내용이\s*없음/.test(html))extractionWarnings.push('official-decision-unavailable:withdrawn');
      else if(/【연관판결】/.test(html)&&!/【(?:주문|이유|판시사항|판결요지)】/.test(html))extractionWarnings.push('official-decision-unavailable:related-judgment-only');
      else if(/<div\b[^>]*class=["'][^"']*\border\b[^"']*["'][^>]*>\s*<\/div>/i.test(html))extractionWarnings.push('official-decision-unavailable:empty-published-body');
    }
    if(suspiciousOccupation(parsed.occupation)){
      extractionWarnings.push(`suspicious-occupation-omitted:${parsed.occupation}`);parsed.occupation=null;parsed.workProfile.occupation=null;parsed.workProfile.occupationEvidence=[];parsed.workProfile.occupationConfidence='none';
    }
    const sourceTitle=sourceText(record.title,500);const parsedDiseaseName=parsed.diseaseProfile.diseaseName;const sourceDiseaseName=diseaseSource(record)?sourceTitle||parsedDiseaseName:parsedDiseaseName;
    const titleKoreanDisease=diseaseSource(record)?archiveKoreanDiseaseName(sourceTitle):null;const koreanDiseaseName=titleKoreanDisease||archiveKoreanDiseaseName(parsed.diseaseProfile.koreanDiseaseName??'')||archiveKoreanDiseaseName(parsedDiseaseName??'');const title=displayArchiveTitle(record,koreanDiseaseName);
    const sourceHash=sha(raw);const structuredAt=now();const structure={
      source:record.source,source_id:record.source_id,layer:record.layer??null,title,source_title:sourceTitle,case_no:record.case_no??'',url:record.url??null,
      year:record.year??null,disease_name:sourceDiseaseName,disease_name_ko:koreanDiseaseName,disease_type:record.disease_type??null,disease_group:record.disease_group??null,body_part:record.body_part??null,benefit_type:record.benefit_type??null,
      disease_profile:parsed.diseaseProfile,claimant_name:null,claimant_name_status:diseaseSource(record)?'redacted_by_official_source':'not_published',license:record.license??null,fetched_at:record.fetched_at??null,
      structure_version:structureVersion,structured_at:structuredAt,structure_origin:origin,source_content_hash:sourceHash,source_bytes:sourceBytes,
      document_type:record.source==='law_prec'||record.source==='law_prec_comwel'?'court':record.source==='law_iaciac'?'review':parsed.documentType,
      decision_order:parsed.orderText,decision_reason:parsed.reasoningText,legal_citations:parsed.legalCitations,reason_codes:parsed.reasonCodes,
      result:parsed.outcome??record.result??null,decided_on:parsed.decidedOn??record.decided_on??null,occupation:parsed.occupation,tenure_text:parsed.tenureText,tenure_band:parsed.tenureBand,
      tenure_months:parsed.workProfile.tenureMonths,tenure_month_values:archiveSearchableTenureMonths(parsed.workProfile),tenure_kind:parsed.workProfile.tenureKind,occupation_confidence:parsed.workProfile.occupationConfidence,tenure_confidence:parsed.workProfile.tenureConfidence,
      work_profile:parsed.workProfile,document_sections:compactSections(parsed.sections),major_content_text:parsed.majorContentText,extraction_warnings:extractionWarnings,
      fetch_status:sourceUnavailable?'unavailable':cached?'cached':fetched?'fetched':'local',source_http_status:sourceHttpStatus
    };
    await appendFile(outputFile,`${JSON.stringify(structure)}\n`,'utf8');completed.add(key);bump(record.source,'structured');bump(record.source,'sourceBytes',sourceBytes);
    if(parsed.tenureText)bump(record.source,'withTenure');if(parsed.occupation)bump(record.source,'withOccupation');if(extractionWarnings.length)bump(record.source,'warnings');
    const workSignals=/(입사|퇴사|근로관계|근무력|직업력|담당업무|직종|종사기간|노출기간)/.test(parsed.majorContentText);
    const needsAudit=extractionWarnings.length>0||(workSignals&&(!parsed.tenureText||!parsed.occupation))||parsed.workProfile.tenureConfidence==='low'||parsed.workProfile.occupationConfidence==='low';
    if(needsAudit&&!auditKeys.has(key)&&auditCount<auditLimit){
      await appendFile(auditFile,`${JSON.stringify({source:record.source,source_id:record.source_id,title,source_title:sourceTitle,url:record.url??null,document_type:structure.document_type,disease_name:sourceDiseaseName,disease_name_ko:koreanDiseaseName,disease_profile:parsed.diseaseProfile,occupation:parsed.occupation,tenure_text:parsed.tenureText,tenure_months:parsed.workProfile.tenureMonths,tenure_candidates:parsed.workProfile.tenureCandidates??[],occupation_confidence:parsed.workProfile.occupationConfidence,tenure_confidence:parsed.workProfile.tenureConfidence,evidence:{disease:parsed.diseaseProfile.evidence,occupation:parsed.workProfile.occupationEvidence,tenure:parsed.workProfile.tenureEvidence},warnings:extractionWarnings,source_excerpt:parsed.majorContentText.slice(0,6000)})}\n`,'utf8');auditCount+=1;
      auditKeys.add(key);
    }
  }catch(error){
    bump(record.source,'failed');const message=error instanceof Error?error.message:String(error);
    await appendFile(failureFile,`${JSON.stringify({failed_at:now(),source:record.source,source_id:record.source_id,title:record.title??'',url:record.url??null,error:message,retryable:!/QUALITY_|PARSE_/.test(message)})}\n`,'utf8');
    failedKeys.add(key);
  }
  const processed=counts.structured+counts.failed;
  if(processed%25===0||index===manifest.length-1){
    await atomicJson(progressFile,{status:index===manifest.length-1?'finished':'running',updated_at:now(),process_id:process.pid,input_root:inputRoot,work_dir:workDir,cache_dir:cacheDir,output_file:outputFile,network,sample_size:sampleSize,delay_ms:delayMs,manifest:manifest.length,completed_keys:completed.size,existing_failures:existingFailures,audit_candidates:auditCount,counts,by_source:bySource,last:{index:index+1,key}});
    process.stdout.write(`progress ${index+1}/${manifest.length}: structured=${counts.structured} failed=${counts.failed} skipped=${counts.skipped} tenure=${counts.withTenure} occupation=${counts.withOccupation}\n`);
  }
}

await atomicJson(join(workDir,'summary.json'),{finished_at:now(),input_root:inputRoot,work_dir:workDir,cache_dir:cacheDir,output_file:outputFile,network,sample_size:sampleSize,manifest:manifest.length,completed_keys:completed.size,audit_candidates:auditCount,counts,by_source:bySource});
process.stdout.write(`archive prestructure complete: structured=${counts.structured} failed=${counts.failed} skipped=${counts.skipped} output=${outputFile}\n`);
