import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const productRoot=path.resolve(import.meta.dirname,'..');const pnpmCli=path.join(process.env.APPDATA??'','npm','node_modules','pnpm','bin','pnpm.mjs');
const root=await mkdtemp(path.join(os.tmpdir(),'chiyu-prestructure-resume-'));const inputRoot=path.join(root,'input');const workDir=path.join(root,'work');
function run(args){const result=spawnSync(process.execPath,[pnpmCli,...args],{cwd:productRoot,encoding:'utf8',windowsHide:true});if(result.status!==0)throw new Error(`command failed (${result.status}): ${args.join(' ')}\n${String(result.stderr??'').slice(-4000)}\n${String(result.stdout??'').slice(-4000)}`)}
function lines(value){return value.split(/\r?\n/).filter(line=>line.trim())}
try{
  await mkdir(inputRoot,{recursive:true});
  const manifest=[
    {source:'law_iaciac',source_id:'resume-1',title:'재개 검증 1',case_no:'재개1',result:'인정'},
    {source:'law_iaciac',source_id:'resume-2',title:'재개 검증 2',case_no:'재개2',result:'불인정'},
    {source:'comwel_court_web',source_id:'cached-system-error',title:'공식 원문 오류 검증',case_no:'오류1',result:'',url:'https://sanjaecase.comwel.or.kr:1/service/dataView?id=cached-system-error'},
    {source:'comwel_jilbyung_web',source_id:'korean-title-list',layer:'jilbyung',title:'좌측 무릎관절증 / 좌측 팔꿈치 외측상과염 / 우측 팔꿈치 외측상과염',case_no:'질병1',result:'일부인정'},
    {source:'comwel_jilbyung_web',source_id:'mixed-title',layer:'jilbyung',title:"Bell's palsy(Lt.) 벨마비",case_no:'질병2',result:'인정'}
  ];
  const enhancements=manifest.slice(0,2).map((record,index)=>({...record,document_sections:[{heading:'이유',text:`청구인은 제조 공정에 입사하여 ${index+3}년 동안 근무하였다.`}]}));
  const diseaseEnhancements=[
    {...manifest[3],document_sections:[{heading:'주문',text:'신청인이 요양급여 신청한 상병‘좌측 무릎관절증’은 업무상 질병으로 인정되며, ‘좌측 팔꿈치 외측상과염, 우측 팔꿈치 외측상과염’은 인정되지 아니한다.'}]},
    {...manifest[4],document_sections:[{heading:'주문',text:'신청 상병 ‘벨마비’는 업무상 질병으로 인정한다.'}]}
  ];
  await writeFile(path.join(inputRoot,'jaesim.jsonl'),`${manifest.slice(0,3).map(row=>JSON.stringify(row)).join('\n')}\n`,'utf8');
  await writeFile(path.join(inputRoot,'jilbyung.jsonl'),`${manifest.slice(3).map(row=>JSON.stringify(row)).join('\n')}\n`,'utf8');
  await writeFile(path.join(inputRoot,'jaesim_body.jsonl'),`${enhancements.map(row=>JSON.stringify(row)).join('\n')}\n`,'utf8');
  await writeFile(path.join(inputRoot,'jilbyung_reason.jsonl'),`${diseaseEnhancements.map(row=>JSON.stringify(row)).join('\n')}\n`,'utf8');
  const unavailableKey='comwel_court_web:cached-system-error';const unavailableCacheDir=path.join(workDir,'cache','comwel_court_web');await mkdir(unavailableCacheDir,{recursive:true});
  await writeFile(path.join(unavailableCacheDir,`${createHash('sha256').update(unavailableKey).digest('hex')}.source`),'<html lang="ko"><head><title>시스템 오류 - 근로복지공단 산재판례서비스</title></head><body><p>시스템 오류가 발생하였습니다. 관리자에게 문의하시기 바랍니다.</p></body></html>','utf8');
  run(['archive:prestructure','--','--input-root',inputRoot,'--work-dir',workDir,'--audit-limit','1000','--network','--max-retries','0','--delay-ms','0']);
  const outputFile=path.join(workDir,'archive_structure.full.jsonl');const auditFile=path.join(workDir,'owl_audit_candidates.jsonl');
  const originalOutput=lines(await readFile(outputFile,'utf8'));const originalAudit=lines(await readFile(auditFile,'utf8'));
  if(originalOutput.length!==5||originalAudit.length!==3)throw new Error(`FIXTURE_PRESTRUCTURE_INVALID:${originalOutput.length}:${originalAudit.length}`);
  const unavailable=originalOutput.map(line=>JSON.parse(line)).find(row=>`${row.source}:${row.source_id}`===unavailableKey);
  if(unavailable?.fetch_status!=='unavailable'||unavailable?.structure_origin!=='cache-unavailable:sanjaecase.comwel.or.kr'||unavailable?.disease_name_ko!==null||!unavailable?.extraction_warnings?.includes('official-source-unavailable:cached-system-error')||!unavailable?.extraction_warnings?.includes('official-source-has-no-decision-body'))throw new Error(`CACHED_OFFICIAL_UNAVAILABLE_INVALID:${JSON.stringify(unavailable)}`);
  const disease=originalOutput.map(line=>JSON.parse(line)).find(row=>row.source_id==='korean-title-list');
  if(disease?.disease_name_ko!=='좌측 무릎관절증 / 좌측 팔꿈치 외측상과염 / 우측 팔꿈치 외측상과염'||String(disease?.disease_name_ko??'').includes(',,'))throw new Error(`KOREAN_DISEASE_TITLE_INVALID:${JSON.stringify(disease)}`);
  const mixedTitle=originalOutput.map(line=>JSON.parse(line)).find(row=>row.source_id==='mixed-title');
  if(mixedTitle?.title!=='벨마비'||mixedTitle?.disease_name_ko!=='벨마비'||mixedTitle?.disease_name!=="Bell's palsy(Lt.) 벨마비")throw new Error(`MIXED_DISEASE_TITLE_INVALID:${JSON.stringify(mixedTitle)}`);
  const fallback={...JSON.parse(originalOutput[1]),structure_origin:'manifest-fallback:jaesim.jsonl',extraction_warnings:['official-source-fetch-failed:HTTP_503']};
  await writeFile(outputFile,`${originalOutput[0]}\n${JSON.stringify(fallback)}\n{"source":"truncated"`,'utf8');
  await writeFile(auditFile,`${originalAudit[0]}\n${originalAudit[0]}\n${originalAudit[2]}\n{"source":"truncated"`,'utf8');
  run(['archive:prestructure','--','--input-root',inputRoot,'--work-dir',workDir,'--audit-limit','1000']);
  const repairedOutput=lines(await readFile(outputFile,'utf8')).map(line=>JSON.parse(line));const repairedAudit=lines(await readFile(auditFile,'utf8')).map(line=>JSON.parse(line));
  const outputKeys=new Set(repairedOutput.map(row=>`${row.source}:${row.source_id}`));const auditKeys=new Set(repairedAudit.map(row=>`${row.source}:${row.source_id}`));
  if(repairedOutput.length!==5||outputKeys.size!==5||repairedAudit.length!==3||auditKeys.size!==3)throw new Error(`RESUME_REPAIR_INVALID:${repairedOutput.length}:${outputKeys.size}:${repairedAudit.length}:${auditKeys.size}`);
  await writeFile(path.join(workDir,'archive_structure.jsonl'),'stale partial output','utf8');
  run(['archive:finalize','--','--work-dir',workDir,'--structure-version','source-parse-v15']);
  const finalized=lines(await readFile(path.join(workDir,'archive_structure.jsonl'),'utf8')).map(line=>JSON.parse(line));const summary=JSON.parse(await readFile(path.join(workDir,'finalize-summary.json'),'utf8'));
  if(finalized.length!==5||summary.written!==5||summary.unresolved_failures!==0)throw new Error(`FINALIZE_AFTER_RESUME_INVALID:${JSON.stringify(summary)}`);
  process.stdout.write('archive prestructure resume self-test passed: truncated output, non-source fallback, cached official unavailability, Korean and mixed disease-title preservation, and duplicate/corrupt audit checkpoints were repaired before exact continuation\n');
}finally{
  const resolved=path.resolve(root);const tempPrefix=path.resolve(os.tmpdir())+path.sep;if(resolved.startsWith(tempPrefix)&&path.basename(resolved).startsWith('chiyu-prestructure-resume-'))await rm(resolved,{recursive:true,force:true});
}
