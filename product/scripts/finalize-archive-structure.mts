import {createReadStream,createWriteStream} from 'node:fs';
import {mkdir,readFile,rename,stat,unlink,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import readline from 'node:readline';
import {archiveStructuredSummary} from '../packages/domain/src/archiveKnowledge.ts';

type StructureRecord={source?:string;source_id?:string;summary?:string;structure_version?:string;title?:string;source_title?:string;disease_name?:string|null;disease_name_ko?:string|null;disease_profile?:Record<string,unknown>;url?:string|null;tenure_text?:string|null;tenure_months?:number|null;occupation?:string|null;extraction_warnings?:unknown[];major_content_text?:string;decision_order?:string;decision_reason?:string;work_profile?:Record<string,unknown>;[key:string]:unknown};
type RankedAuditCandidate={rank:string;stratum:string;value:Record<string,unknown>};
const productRoot=resolve(dirname(fileURLToPath(import.meta.url)),'..');
function argValue(name:string){const exact=`--${name}`;const inline=process.argv.find(value=>value.startsWith(`${exact}=`));if(inline)return inline.slice(exact.length+1);const index=process.argv.indexOf(exact);return index>=0?process.argv[index+1]:undefined}
function argFlag(name:string){const value=argValue(name);if(value!==undefined)return !/^(?:0|false|no)$/i.test(value);return process.argv.includes(`--${name}`)}
const fromProductRoot=(value:string)=>resolve(productRoot,value);
const workDir=fromProductRoot(argValue('work-dir')||join('.runtime','archive-prestructure-full'));
const inputFile=argValue('input')?fromProductRoot(argValue('input')!):join(workDir,'archive_structure.full.jsonl');
const outputFile=argValue('output')?fromProductRoot(argValue('output')!):join(workDir,'archive_structure.jsonl');
const allowFailures=argFlag('allow-failures');
const expectedVersion=argValue('structure-version')||'source-parse-v15';
const auditLimit=Math.max(0,Math.floor(Number(argValue('audit-limit')??1000)||0));const auditFile=join(workDir,'owl_audit_candidates.jsonl');

const workPrefix=`${workDir.toLowerCase()}\\`;
if(!`${inputFile.toLowerCase()}`.startsWith(workPrefix)||!`${outputFile.toLowerCase()}`.startsWith(workPrefix))throw new Error('FINALIZE_PATH_OUTSIDE_WORK_DIR');
await stat(inputFile);await mkdir(dirname(outputFile),{recursive:true});
let summary:{manifest?:number;completed_keys?:number}|null=null;
try{summary=JSON.parse(await readFile(join(workDir,'summary.json'),'utf8'))}catch{/* 실행 중간 산출물도 --allow-failures로 검수할 수 있습니다. */}
let failureCount=0;const unresolvedFailureKeys=new Set<string>();
try{const input=readline.createInterface({input:createReadStream(join(workDir,'failures.jsonl'),{encoding:'utf8'}),crlfDelay:Infinity});for await(const line of input){if(!line.trim())continue;failureCount+=1;try{const failure=JSON.parse(line) as StructureRecord;const source=String(failure.source??'').trim();const sourceId=String(failure.source_id??'').trim();if(source&&sourceId)unresolvedFailureKeys.add(`${source}:${sourceId}`)}catch{/* 손상된 실패 이력은 전체 건수에는 남기되 미해결 키로 만들 수 없습니다. */}}}catch{/* 실패 파일이 없으면 0건입니다. */}

let summarized=0;const tempFile=`${outputFile}.${process.pid}.tmp`;const output=createWriteStream(tempFile,{encoding:'utf8',flags:'wx'});const keys=new Set<string>();
const bySource:Record<string,{records:number;withTenure:number;withOccupation:number;warnings:number}>={};
let inputLines=0;let written=0;let invalid=0;let duplicates=0;let wrongVersion=0;
const auditBuckets=new Map<string,RankedAuditCandidate[]>();const auditBucketLimit=Math.max(1,Math.ceil(Math.max(1,auditLimit)/8));let auditEligible=0;
function addAuditCandidate(record:StructureRecord,key:string){
  if(!auditLimit)return;const warnings=Array.isArray(record.extraction_warnings)?record.extraction_warnings.map(String):[];const profile=record.work_profile&&typeof record.work_profile==='object'?record.work_profile:{};
  if(warnings.some(warning=>/^official-decision-unavailable:/i.test(warning)))return;
  const diseaseProfile=record.disease_profile&&typeof record.disease_profile==='object'?record.disease_profile:{};const diseaseCandidates=Array.isArray(diseaseProfile.candidates)?diseaseProfile.candidates:[];
  const tenureCandidates=Array.isArray(profile.tenureCandidates)?profile.tenureCandidates:[];const body=[record.major_content_text,record.decision_order,record.decision_reason].map(value=>String(value??'')).join(' ');const workSignals=/(입사|퇴사|근로관계|근무력|근무기간|직업력|담당업무|직종|종사기간|노출기간|재직기간|경력기간)/.test(body);
  const sourceTitle=String(record.source_title??'');const titleHangul=(sourceTitle.match(/[가-힣]/g)??[]).length;const titleLatin=(sourceTitle.match(/[A-Za-z]/g)??[]).length;
  const reasons:string[]=[];if(warnings.some(warning=>/suspicious-|candidate-|ambiguous|excluded/i.test(warning)))reasons.push('parser-suspicion');if(warnings.includes('official-source-has-no-decision-body'))reasons.push('empty-official-body');if(record.source==='comwel_jilbyung_web'&&titleLatin>titleHangul&&!record.disease_name_ko)reasons.push('english-disease-without-korean-source-name');if(diseaseCandidates.length>1)reasons.push('multiple-disease-candidates');if(tenureCandidates.length>1)reasons.push('multiple-tenure-candidates');if(profile.tenureConfidence==='low')reasons.push('low-tenure-confidence');if(profile.occupationConfidence==='low')reasons.push('low-occupation-confidence');if(workSignals&&!record.tenure_text)reasons.push('work-signal-without-tenure');if(workSignals&&!record.occupation)reasons.push('work-signal-without-occupation');if(warnings.length)reasons.push('other-warning');if(!reasons.length)return;
  auditEligible+=1;const primary=reasons[0]!;const stratum=`${String(record.source??'unknown')}:${primary}`;const rank=createHash('sha256').update(`${stratum}:${key}`).digest('hex');const evidence={occupation:Array.isArray(profile.occupationEvidence)?profile.occupationEvidence:[],tenure:Array.isArray(profile.tenureEvidence)?profile.tenureEvidence:[]};
  const value={source:record.source,source_id:record.source_id,title:record.title??'',source_title:record.source_title??'',url:record.url??null,decided_on:record.decided_on??null,disease_name:record.disease_name??null,disease_name_ko:record.disease_name_ko??null,disease_candidates:diseaseCandidates,occupation:record.occupation??null,tenure_text:record.tenure_text??null,tenure_months:record.tenure_months??null,tenure_candidates:tenureCandidates,occupation_confidence:profile.occupationConfidence??null,tenure_confidence:profile.tenureConfidence??null,evidence:{disease:Array.isArray(diseaseProfile.evidence)?diseaseProfile.evidence:[],...evidence},warnings,audit_stratum:stratum,audit_reasons:reasons,source_excerpt:body.slice(0,6000)};
  const bucket=auditBuckets.get(stratum)??[];bucket.push({rank,stratum,value});bucket.sort((a,b)=>a.rank.localeCompare(b.rank));if(bucket.length>auditBucketLimit)bucket.pop();auditBuckets.set(stratum,bucket);
}
const input=readline.createInterface({input:createReadStream(inputFile,{encoding:'utf8'}),crlfDelay:Infinity});
for await(const line of input){
  if(!line.trim())continue;inputLines+=1;let record:StructureRecord;
  try{record=JSON.parse(line)}catch{invalid+=1;continue}
  const source=String(record.source??'').trim();const sourceId=String(record.source_id??'').trim();
  if(!source||!sourceId){invalid+=1;continue}
  if(record.structure_version!==expectedVersion){wrongVersion+=1;continue}
  const key=`${source}:${sourceId}`;if(keys.has(key)){duplicates+=1;continue}keys.add(key);
  unresolvedFailureKeys.delete(key);
  const sourceCount=bySource[source]??={records:0,withTenure:0,withOccupation:0,warnings:0};sourceCount.records+=1;
  if(Number.isInteger(record.tenure_months)&&Number(record.tenure_months)>0)sourceCount.withTenure+=1;
  if(String(record.occupation??'').trim())sourceCount.withOccupation+=1;
  if(Array.isArray(record.extraction_warnings)&&record.extraction_warnings.length)sourceCount.warnings+=1;
  addAuditCandidate(record,key);
  record.summary=archiveStructuredSummary(record as never);
  if(String(record.summary??'').trim())summarized+=1;
  if(!output.write(`${JSON.stringify(record)}\n`))await once(output,'drain');written+=1;
}
await new Promise<void>((resolve,reject)=>{output.end(resolve);output.once('error',reject)});
if(!written)throw new Error('ARCHIVE_FINAL_OUTPUT_EMPTY');
if(unresolvedFailureKeys.size&&!allowFailures){await unlink(tempFile);throw new Error(`ARCHIVE_FAILURES_REMAIN:${unresolvedFailureKeys.size}: rerun with --retry-failures before finalizing`)}
if(summary?.completed_keys&&written!==summary.completed_keys&&!allowFailures)throw new Error(`ARCHIVE_FINAL_COUNT_MISMATCH:${written}/${summary.completed_keys}`);
await rename(tempFile,outputFile);
const auditStrata=[...auditBuckets.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([stratum,items])=>({stratum,items}));const selectedAudit:RankedAuditCandidate[]=[];
for(let round=0;selectedAudit.length<auditLimit;round+=1){let added=0;for(const bucket of auditStrata){const item=bucket.items[round];if(item){selectedAudit.push(item);added+=1;if(selectedAudit.length>=auditLimit)break}}if(!added)break}
const auditTemp=`${auditFile}.${process.pid}.tmp`;await writeFile(auditTemp,selectedAudit.map(item=>JSON.stringify(item.value)).join('\n')+(selectedAudit.length?'\n':''),'utf8');await rename(auditTemp,auditFile);
const auditByStratum=Object.fromEntries(auditStrata.map(bucket=>[bucket.stratum,selectedAudit.filter(item=>item.stratum===bucket.stratum).length]).filter(([,count])=>Number(count)>0));const auditBySource:Record<string,number>={};for(const item of selectedAudit){const source=String(item.value.source??'unknown');auditBySource[source]=(auditBySource[source]??0)+1}
await writeFile(join(workDir,'owl_audit_candidate_summary.json'),`${JSON.stringify({generated_at:new Date().toISOString(),input_file:inputFile,selection:'deterministic-source-risk-stratified-v1',eligible:auditEligible,selected:selectedAudit.length,limit:auditLimit,by_source:auditBySource,by_stratum:auditByStratum},null,2)}\n`,'utf8');
const report={finished_at:new Date().toISOString(),summarized,input_file:inputFile,output_file:outputFile,expected_version:expectedVersion,manifest:summary?.manifest??null,completed_keys:summary?.completed_keys??null,input_lines:inputLines,written,invalid_lines:invalid,duplicates_skipped:duplicates,wrong_version_skipped:wrongVersion,failure_history_lines:failureCount,unresolved_failures:unresolvedFailureKeys.size,by_source:bySource};
await writeFile(join(workDir,'finalize-summary.json'),`${JSON.stringify(report,null,2)}\n`,'utf8');
process.stdout.write(`${JSON.stringify(report)}\n`);
