import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {copyFile,mkdir,readFile,rename,stat,writeFile} from 'node:fs/promises';
import path from 'node:path';

const productRoot=path.resolve(import.meta.dirname,'..');
function argValue(name){const exact=`--${name}`;const inline=process.argv.find(value=>value.startsWith(`${exact}=`));if(inline)return inline.slice(exact.length+1);const index=process.argv.indexOf(exact);return index>=0?process.argv[index+1]:undefined}
const workDir=path.resolve(argValue('work-dir')||path.join(productRoot,'.runtime','archive-prestructure-full'));
const structuredWorkDir=path.resolve(argValue('structured-work-dir')||`${workDir}-v15`);
const statusDir=path.resolve(argValue('status-dir')||workDir);
const inputRoot=path.resolve(argValue('input-root')||path.join(productRoot,'..','운영','data','precedents'));
const waitForPid=Number(argValue('wait-for-pid')||0);
const sampleSize=Number(argValue('sample-size')||0);
const sources=argValue('sources');
const auditModel=argValue('audit-model')||'openrouter/z-ai/glm-5.3-flash';
const pnpmCli=path.join(process.env.APPDATA||'', 'npm','node_modules','pnpm','bin','pnpm.mjs');
const opencodeCommand=process.platform==='win32'&&process.env.APPDATA?path.join(process.env.APPDATA,'npm','node_modules','opencode-ai','bin','opencode.exe'):'opencode';
const statusFile=path.join(statusDir,'pipeline-status.json');
const logFile=path.join(statusDir,'pipeline-complete.log');
const opencodeRuntimeRoot=path.join(structuredWorkDir,'opencode-runtime');
const opencodeConfigHome=path.join(opencodeRuntimeRoot,'config');
const opencodeEnvironment={...process.env,XDG_CONFIG_HOME:opencodeConfigHome,XDG_DATA_HOME:path.join(opencodeRuntimeRoot,'data'),XDG_CACHE_HOME:path.join(opencodeRuntimeRoot,'cache'),XDG_STATE_HOME:path.join(opencodeRuntimeRoot,'state'),OPENCODE_CONFIG_DIR:path.join(opencodeConfigHome,'opencode')};
const sleep=milliseconds=>new Promise(resolve=>setTimeout(resolve,milliseconds));

for(const candidate of [workDir,structuredWorkDir,statusDir,inputRoot])if(!candidate.toLowerCase().startsWith(path.dirname(productRoot).toLowerCase()))throw new Error(`PIPELINE_PATH_OUTSIDE_WORKSPACE:${candidate}`);
await mkdir(workDir,{recursive:true});await mkdir(structuredWorkDir,{recursive:true});await mkdir(statusDir,{recursive:true});
async function recordStatus(phase,extra={},options={}){const value={phase,updated_at:new Date().toISOString(),process_id:process.pid,crawl_work_dir:workDir,structured_work_dir:structuredWorkDir,status_dir:statusDir,input_root:inputRoot,...extra};const temp=`${statusFile}.${process.pid}.tmp`;await writeFile(temp,`${JSON.stringify(value,null,2)}\n`,'utf8');await rename(temp,statusFile);if(options.log!==false)await writeFile(logFile,`[${value.updated_at}] ${phase} ${JSON.stringify(extra)}\n`,{encoding:'utf8',flag:'a'})}
async function processExists(pid){if(!Number.isInteger(pid)||pid<=0)return false;try{process.kill(pid,0);return true}catch{return false}}
async function readJson(file){return JSON.parse(await readFile(file,'utf8'))}
async function runPnpm(args){await recordStatus('running-command',{command:'pnpm',args});return new Promise((resolveRun,reject)=>{const child=spawn(process.execPath,[pnpmCli,...args],{cwd:productRoot,windowsHide:true,stdio:['ignore','pipe','pipe']});child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');child.stdout.on('data',chunk=>writeFile(logFile,chunk,{encoding:'utf8',flag:'a'}));child.stderr.on('data',chunk=>writeFile(logFile,chunk,{encoding:'utf8',flag:'a'}));child.once('error',reject);child.once('exit',code=>code===0?resolveRun():reject(new Error(`PIPELINE_COMMAND_FAILED:pnpm:${code}`)))})}
async function commandOutput(command,args,timeoutMs=30_000,env=process.env){return new Promise(resolveRun=>{const child=spawn(command,args,{cwd:productRoot,env,windowsHide:true,stdio:['ignore','pipe','pipe']});let stdout='';let stderr='';const timer=setTimeout(()=>child.kill(),timeoutMs);child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');child.stdout.on('data',chunk=>{stdout+=chunk});child.stderr.on('data',chunk=>{stderr+=chunk});child.once('error',error=>{clearTimeout(timer);resolveRun({code:-1,stdout,stderr:`${stderr}\n${error.message}`})});child.once('exit',code=>{clearTimeout(timer);resolveRun({code:code??-1,stdout,stderr})})})}
async function hasAuditCredential(){if(!auditModel.startsWith('openrouter/'))return true;if(String(process.env.OPENROUTER_API_KEY??'').trim())return true;const auth=await commandOutput(opencodeCommand,['auth','list'],30_000,opencodeEnvironment);return auth.code===0&&/openrouter/i.test(auth.stdout)&&!/0 credentials/i.test(auth.stdout)}
async function sha256(file){const hash=createHash('sha256');for await(const chunk of createReadStream(file))hash.update(chunk);return hash.digest('hex')}
function classifyAuditBlocker(message){if(/Model\s+[^\r\n]+\s+is not supported|OPENCODE_AUDIT_MODEL_UNAVAILABLE/i.test(message))return{phase:'validated-archive-awaiting-audit-model',reason:message};if(/Cannot connect to API|Unable to connect/i.test(message))return{phase:'validated-archive-awaiting-audit-network',reason:message};return null}
async function latestAuditBlocker(){try{const summary=await readJson(path.join(structuredWorkDir,'owl_audit_summary.json'));if(summary.status==='blocked'){const blocker=classifyAuditBlocker(String(summary.blocker_reason??''));if(blocker)return blocker}}catch{/* 감사 요약 파일이 아직 없거나 기록 중입니다. */}try{const lines=(await readFile(path.join(structuredWorkDir,'owl_audit_failures.jsonl'),'utf8')).split(/\r?\n/).filter(Boolean);for(let index=lines.length-1;index>=0;index-=1){const blocker=classifyAuditBlocker(String(JSON.parse(lines[index]).error??''));if(blocker)return blocker}}catch{/* 감사 실패 파일이 아직 없거나 기록 중입니다. */}return null}

try{
  if(waitForPid>0){await recordStatus('waiting-for-crawl',{crawler_pid:waitForPid});while(await processExists(waitForPid)){let crawlProgress={};try{const progress=await readJson(path.join(workDir,'progress.json'));crawlProgress={crawl_status:progress.status??null,completed_keys:Number(progress.completed_keys??0),manifest:Number(progress.manifest??0),structured:Number(progress.counts?.structured??0),failed:Number(progress.counts?.failed??0),last_key:progress.last?.key??null}}catch{/* 첫 진행 파일이 생기기 전입니다. */}await recordStatus('waiting-for-crawl',{crawler_pid:waitForPid,...crawlProgress},{log:false});await sleep(15_000)}}
  const progress=await readJson(path.join(workDir,'progress.json'));
  if(progress.status!=='finished')throw new Error(`CRAWL_DID_NOT_FINISH:${progress.status??'missing'}:${progress.last?.index??0}/${progress.manifest??0}`);
  await stat(pnpmCli);
  const sharedCache=path.join(workDir,'cache');
  const structureArgs=['archive:prestructure','--','--network','--work-dir',structuredWorkDir,'--cache-dir',sharedCache,'--audit-limit','1000','--delay-ms','450','--max-retries','6'];if(sampleSize>0)structureArgs.push('--sample-size',String(Math.floor(sampleSize)));if(sources)structureArgs.push('--sources',sources);
  await recordStatus('reparsing-source-cache-v15',{crawler_pid:waitForPid,cache_dir:sharedCache});
  await runPnpm(structureArgs);
  const retryArgs=[...structureArgs];retryArgs.splice(3,0,'--retry-failures');
  await runPnpm(retryArgs);
  await runPnpm(['archive:finalize','--','--work-dir',structuredWorkDir,'--structure-version','source-parse-v15']);
  const finalized=await readJson(path.join(structuredWorkDir,'finalize-summary.json'));
  if(finalized.unresolved_failures!==0||finalized.written!==finalized.manifest)throw new Error(`FINAL_ARCHIVE_INCOMPLETE:${finalized.written}/${finalized.manifest}:failures=${finalized.unresolved_failures}`);
  const auditCandidates=await readJson(path.join(structuredWorkDir,'owl_audit_candidate_summary.json'));const expectedAuditRecords=Math.min(1000,Number(auditCandidates.eligible??0));if(auditCandidates.selection!=='deterministic-source-risk-stratified-v1'||auditCandidates.selected!==expectedAuditRecords)throw new Error(`OWL_AUDIT_CANDIDATE_SELECTION_INVALID:${JSON.stringify(auditCandidates)}`);
  const source=path.join(structuredWorkDir,'archive_structure.jsonl');const destination=path.join(inputRoot,'archive_structure.jsonl');
  await runPnpm(['archive:quality','--','--input',source,'--output',path.join(structuredWorkDir,'quality-final.json'),'--cache-dir',sharedCache,'--structure-version','source-parse-v15','--expected-records',String(finalized.manifest),'--strict']);
  const sourceHash=await sha256(source);const sourceSize=(await stat(source)).size;
  while(!await hasAuditCredential()){await recordStatus('validated-archive-awaiting-audit-auth',{records:finalized.written,bytes:sourceSize,sha256:sourceHash,candidate_archive:source,audit_model:auditModel,audit_model_identity:'Z.ai GLM-5.3-Flash (formerly Ox Alpha)',owl_audit:'waiting-for-model-credential',credential_environment:'OPENROUTER_API_KEY'});await sleep(60_000)}
  let auditAttempt=0;let auditBlocked=false;
  for(;;){try{auditAttempt+=1;await recordStatus('running-ox-alpha-audit',{records:finalized.written,audit_model:auditModel,audit_attempt:auditAttempt});await runPnpm(['archive:audit:ox','--','--work-dir',structuredWorkDir,'--max-records','1000','--model',auditModel]);break}catch(error){const blocker=await latestAuditBlocker();if(blocker){auditBlocked=true;await recordStatus(blocker.phase,{records:finalized.written,bytes:sourceSize,sha256:sourceHash,candidate_archive:source,audit_model:auditModel,owl_audit:'blocked',audit_attempt:auditAttempt,error:blocker.reason});break}await recordStatus('retrying-ox-alpha-audit',{records:finalized.written,audit_model:auditModel,audit_attempt:auditAttempt,error:error instanceof Error?error.message:String(error)});await sleep(Math.min(60_000,5_000*2**Math.min(auditAttempt-1,4)))}}
  if(!auditBlocked){
  const auditSummaryFile=path.join(structuredWorkDir,'owl_audit_summary.json');const auditSummary=await readJson(auditSummaryFile);if(auditSummary.status!=='complete'||auditSummary.model!==auditModel||auditSummary.valid_completed_records!==expectedAuditRecords)throw new Error(`OWL_AUDIT_SUMMARY_INVALID:${expectedAuditRecords}:${JSON.stringify(auditSummary)}`);const auditResults=path.resolve(String(auditSummary.result_file??''));if(!auditResults.toLowerCase().startsWith(`${structuredWorkDir.toLowerCase()}${path.sep}`))throw new Error(`OWL_AUDIT_RESULT_PATH_INVALID:${auditResults}`);
  const auditRows=(await readFile(auditResults,'utf8')).split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line));const invalidAuditVerdict=auditRows.some(row=>!['ok','fix','uncertain'].includes(row.verdict)||row.verdict==='ok'&&(row.issue!=='없음'||row.rule_hint!=='없음')||row.verdict!=='ok'&&(row.issue==='없음'||row.rule_hint==='없음'));if(auditRows.length!==expectedAuditRecords||invalidAuditVerdict)throw new Error(`OWL_AUDIT_RESULTS_INVALID:${auditRows.length}/${expectedAuditRecords}`);const auditFixes=auditRows.filter(row=>row.verdict==='fix').length;const auditUncertain=auditRows.filter(row=>row.verdict==='uncertain').length;
  const auditStatus={records:finalized.written,bytes:sourceSize,sha256:sourceHash,candidate_archive:source,audit_model:auditModel,owl_audit:'complete',owl_audited_records:auditSummary.valid_completed_records,owl_audit_fix_records:auditFixes,owl_audit_uncertain_records:auditUncertain,owl_audit_results:auditResults,owl_audit_summary:auditSummaryFile,repaired_invalid_audit_lines:auditSummary.repaired_invalid_existing_lines??0,repaired_duplicate_audit_lines:auditSummary.repaired_duplicate_existing_lines??0};
  if(auditFixes||auditUncertain){
    await recordStatus('validated-archive-awaiting-audit-review',auditStatus);
  }else{
    const staging=`${destination}.${process.pid}.tmp`;await copyFile(source,staging);const stagingHash=await sha256(staging);if(sourceHash!==stagingHash)throw new Error('FINAL_ARCHIVE_COPY_HASH_MISMATCH');
    await recordStatus('publishing-validated-audited-archive',{...auditStatus,destination});
    await rename(staging,destination);const destinationHash=await sha256(destination);if(sourceHash!==destinationHash)throw new Error('FINAL_ARCHIVE_DESTINATION_HASH_MISMATCH');
    await runPnpm(['archive:promote','--','--work-dir',structuredWorkDir]);
    await recordStatus('structured-data-ready-ox-audited',{...auditStatus,destination});
  }
  }
}catch(error){await recordStatus('failed',{error:error instanceof Error?error.stack??error.message:String(error)});process.exitCode=1}
