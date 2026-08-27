import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const productRoot=path.resolve(import.meta.dirname,'..');const pnpmCli=path.join(process.env.APPDATA??'','npm','node_modules','pnpm','bin','pnpm.mjs');const root=await mkdtemp(path.join(os.tmpdir(),'chiyu-audit-selection-'));
const sources=['law_prec','law_iaciac','comwel_court_web'];const risks=['suspicious','empty','multiple','low'];const records=[];
for(const source of sources)for(const risk of risks)for(let index=0;index<5;index+=1){
  const profile={occupation:null,occupationConfidence:'medium',occupationEvidence:[],tenureMonths:36,tenureConfidence:'medium',tenureEvidence:[{quote:'3년 동안 근무하였다.'}],tenureCandidates:[{months:36,searchEligible:true,evidence:[{quote:'3년 동안 근무하였다.'}]}]};const warnings=[];let major='청구인은 제조업에서 3년 동안 근무하였다.';
  if(risk==='suspicious')warnings.push('suspicious-occupation-omitted:오탐');if(risk==='empty'){warnings.push('official-source-has-no-decision-body');major=''}if(risk==='multiple')profile.tenureCandidates.push({months:84,searchEligible:true,evidence:[{quote:'7년 경력'}]});if(risk==='low')profile.tenureConfidence='low';
  records.push({source,source_id:`${risk}-${index}`,structure_version:'source-parse-v15',title:`${source} ${risk} ${index}`,url:null,occupation:null,tenure_text:'3년',tenure_months:36,tenure_month_values:[36],decision_order:'',decision_reason:major,major_content_text:major,work_profile:profile,document_sections:[],extraction_warnings:warnings,source_bytes:100});
}
for(const source of sources)records.push({source,source_id:'withdrawn-unavailable',structure_version:'source-parse-v15',title:`${source} 취하`,url:null,occupation:null,tenure_text:null,tenure_months:null,tenure_month_values:[],decision_order:'',decision_reason:'',major_content_text:'',work_profile:{occupation:null,occupationConfidence:'low',occupationEvidence:[],tenureMonths:null,tenureConfidence:'low',tenureEvidence:[],tenureCandidates:[]},document_sections:[],extraction_warnings:['official-decision-unavailable:withdrawn'],source_bytes:0});
function run(workDir){const result=spawnSync(process.execPath,[pnpmCli,'archive:finalize','--','--work-dir',workDir,'--structure-version','source-parse-v15','--audit-limit','12'],{cwd:productRoot,encoding:'utf8',windowsHide:true});if(result.status!==0)throw new Error(`AUDIT_SELECTION_FINALIZE_FAILED:${result.status}:${result.stderr}:${result.stdout}`)}
async function prepare(workDir,values){await mkdir(workDir,{recursive:true});await writeFile(path.join(workDir,'archive_structure.full.jsonl'),`${values.map(row=>JSON.stringify(row)).join('\n')}\n`,'utf8');await writeFile(path.join(workDir,'summary.json'),JSON.stringify({manifest:values.length,completed_keys:values.length}),'utf8')}
try{
  const first=path.join(root,'first');const second=path.join(root,'second');await prepare(first,records);await prepare(second,[...records].reverse());run(first);run(second);
  const firstCandidates=await readFile(path.join(first,'owl_audit_candidates.jsonl'),'utf8');const secondCandidates=await readFile(path.join(second,'owl_audit_candidates.jsonl'),'utf8');if(firstCandidates!==secondCandidates)throw new Error('AUDIT_SELECTION_NOT_DETERMINISTIC');
  const selected=firstCandidates.split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line));const summary=JSON.parse(await readFile(path.join(first,'owl_audit_candidate_summary.json'),'utf8'));
  if(selected.length!==12||Object.keys(summary.by_stratum).length!==12||Object.values(summary.by_source).some(count=>count!==4))throw new Error(`AUDIT_SELECTION_NOT_STRATIFIED:${JSON.stringify(summary)}`);
  if(new Set(selected.map(row=>`${row.source}:${row.source_id}`)).size!==12||selected.some(row=>!row.audit_stratum||!Array.isArray(row.audit_reasons)||row.source_id==='withdrawn-unavailable'))throw new Error('AUDIT_SELECTION_CANDIDATE_INVALID');
  process.stdout.write('archive Ox Alpha candidate selection self-test passed: deterministic 12-stratum sample balanced all sources and unresolved pattern classes\n');
}finally{const resolved=path.resolve(root);const prefix=path.resolve(os.tmpdir())+path.sep;if(resolved.startsWith(prefix)&&path.basename(resolved).startsWith('chiyu-audit-selection-'))await rm(resolved,{recursive:true,force:true})}
