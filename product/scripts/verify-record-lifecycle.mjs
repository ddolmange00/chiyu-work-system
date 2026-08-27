import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access, mkdtemp, rm } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const productRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const desktopRuntimePath=process.env.CHIIYU_TEST_DESKTOP_RUNTIME||path.join(productRoot,'apps','desktop','dist-main','main','embeddedServer.js');
const runtime=await import(pathToFileURL(desktopRuntimePath).href);
const{createEmbeddedServerSecrets,prepareEmbeddedDatabase,resolveEmbeddedServerPaths,runProcess,stopEmbeddedPostgres}=runtime;
const testRoot=await mkdtemp(path.join(os.tmpdir(),'chiyu-record-lifecycle-'));
const resourcesRoot=process.env.CHIIYU_TEST_RESOURCES_ROOT||path.join(productRoot,'.runtime','embedded');
const paths=resolveEmbeddedServerPaths({localAppData:testRoot,resourcesRoot,dataRootOverride:path.join(testRoot,'server')});
let secrets={...createEmbeddedServerSecrets(),ownerDeviceToken:'chiyu-demo-owner-device-2026'};let apiProcess=null;let apiLog='';

const freePort=()=>new Promise((resolve,reject)=>{const server=net.createServer();server.once('error',reject);server.listen(0,'127.0.0.1',()=>{const address=server.address();const port=typeof address==='object'&&address?address.port:0;server.close(error=>error?reject(error):resolve(port))})});
const runNode=(scriptPath,environment,cwd)=>new Promise((resolve,reject)=>{const child=spawn(process.execPath,[scriptPath],{cwd,env:{...process.env,...environment,NODE_ENV:'production'},windowsHide:true,stdio:['ignore','pipe','pipe']});let stdout='';let stderr='';child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');child.stdout.on('data',chunk=>{stdout+=chunk});child.stderr.on('data',chunk=>{stderr+=chunk});child.once('error',reject);child.once('exit',code=>code===0?resolve():reject(new Error(`NODE_SCRIPT_FAILED:${path.basename(scriptPath)}:${code}\n${stderr.slice(-4000)}\n${stdout.slice(-4000)}`)))});
const waitForApi=async(apiBase)=>{const deadline=Date.now()+90_000;while(Date.now()<deadline){try{const response=await fetch(`${apiBase}/health/ready`,{signal:AbortSignal.timeout(1500)});if(response.ok&&(await response.json()).status==='ready')return}catch{}await new Promise(resolve=>setTimeout(resolve,500))}throw new Error('RECORD_API_READY_TIMEOUT')};
const jsonRequest=async(apiBase,pathName,{method='GET',headers={},body}={})=>{const response=await fetch(`${apiBase}${pathName}`,{method,headers:{'X-Device-Token':secrets.ownerDeviceToken,...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});const payload=await response.json().catch(()=>null);return{response,payload}};

const pgPort=await freePort();const apiPort=await freePort();
try{
  await access(path.join(resourcesRoot,'postgresql','bin','postgres.exe'));await access(path.join(resourcesRoot,'server','dist','src','server.js'));
  const prepared=await prepareEmbeddedDatabase({paths,pgPort,apiPort,apiHost:'127.0.0.1',loadSecrets:async()=>secrets,saveSecrets:async value=>{secrets=value},saveOwnerDeviceToken:async token=>{if(token!==secrets.ownerDeviceToken)throw new Error('OWNER_TOKEN_MISMATCH')},runNodeScript:runNode,onStatus:detail=>process.stdout.write(`[record] ${detail}\n`)});
  secrets=prepared.secrets;
  apiProcess=spawn(process.execPath,[path.join(paths.serverRuntimeDir,'dist','src','server.js')],{cwd:paths.serverRuntimeDir,env:{...process.env,...prepared.environment,API_HOST:'127.0.0.1',NODE_ENV:'production'},windowsHide:true,stdio:['ignore','pipe','pipe']});
  apiProcess.stdout.setEncoding('utf8');apiProcess.stderr.setEncoding('utf8');apiProcess.stdout.on('data',chunk=>{apiLog+=chunk});apiProcess.stderr.on('data',chunk=>{apiLog+=chunk});
  const apiBase=`http://127.0.0.1:${apiPort}`;await waitForApi(apiBase);const contentHeaders={'Content-Type':'application/json'};
  const publicBefore=await runProcess(path.join(paths.postgresRuntimeDir,'bin','psql.exe'),['-h','127.0.0.1','-p',String(pgPort),'-U','chiyu_owner','-d','chiyu_demo','-tAc',"select count(*) from archive_item where source_layer='public'"],{env:{...process.env,PGPASSWORD:secrets.dbPassword}});
  if(publicBefore.code!==0)throw new Error(`PUBLIC_BASELINE_FAILED:${publicBefore.stderr}`);

  const inquiryPhone=`010${String(Date.now()).slice(-8)}`;
  const created=await jsonRequest(apiBase,'/v1/inquiries',{method:'POST',headers:{...contentHeaders,'Idempotency-Key':randomUUID()},body:{displayName:'문의 검증',phone:inquiryPhone,source:'기타',occupationHint:'조립공',diseaseHint:'msk',consultationNote:'수정 전'}});
  if(created.response.status!==201)throw new Error(`INQUIRY_CREATE_FAILED:${created.response.status}:${JSON.stringify(created.payload)}`);const inquiryId=created.payload.inquiryId;
  const edited=await jsonRequest(apiBase,`/v1/inquiries/${inquiryId}`,{method:'PATCH',headers:contentHeaders,body:{displayName:'문의 수정 검증',phone:inquiryPhone,source:'소개',occupationHint:'용접공',diseaseHint:'hl',consultationNote:'수정 후',nextContactAt:null}});
  if(!edited.response.ok)throw new Error(`INQUIRY_UPDATE_FAILED:${edited.response.status}:${JSON.stringify(edited.payload)}`);
  const inquiryList=await jsonRequest(apiBase,'/v1/inquiries');const shownInquiry=inquiryList.payload.items.find(item=>item.inquiry_id===inquiryId);
  if(shownInquiry?.display_name!=='문의 수정 검증'||shownInquiry?.source!=='소개'||shownInquiry?.consultation_note!=='수정 후')throw new Error(`INQUIRY_UPDATE_INVALID:${JSON.stringify(shownInquiry)}`);
  const inquiryDeleted=await jsonRequest(apiBase,`/v1/inquiries/${inquiryId}`,{method:'DELETE',headers:contentHeaders,body:{reason:'테스트용 기록'}});
  if(!inquiryDeleted.response.ok)throw new Error(`INQUIRY_DELETE_FAILED:${inquiryDeleted.response.status}:${JSON.stringify(inquiryDeleted.payload)}`);
  if((await jsonRequest(apiBase,'/v1/inquiries')).payload.items.some(item=>item.inquiry_id===inquiryId))throw new Error('DELETED_INQUIRY_VISIBLE');

  const casePhone=`010${String(Date.now()+1).slice(-8)}`;
  const engagement=await jsonRequest(apiBase,'/v1/inquiries',{method:'POST',headers:{...contentHeaders,'Idempotency-Key':randomUUID()},body:{displayName:'착수 검증',phone:casePhone,source:'온라인',occupationHint:'생산직',diseaseHint:'msk',consultationNote:'착수 검증'}});
  if(engagement.response.status!==201)throw new Error(`ENGAGEMENT_INQUIRY_CREATE_FAILED:${engagement.response.status}:${JSON.stringify(engagement.payload)}`);const engagementInquiryId=engagement.payload.inquiryId;
  const reviewed=await jsonRequest(apiBase,`/v1/inquiries/${engagementInquiryId}/status`,{method:'PATCH',headers:contentHeaders,body:{status:'engagement_review'}});if(!reviewed.response.ok)throw new Error(`ENGAGEMENT_REVIEW_FAILED:${reviewed.response.status}:${JSON.stringify(reviewed.payload)}`);
  const converted=await jsonRequest(apiBase,`/v1/inquiries/${engagementInquiryId}/convert`,{method:'POST',headers:{...contentHeaders,'Idempotency-Key':randomUUID()},body:{contractConfirmed:true,privacyNoticeConfirmed:true,sensitiveDataBasisConfirmed:true,legalName:'착수 검증',phone:casePhone,ageBand:'40대',residenceRegion:'부산진구',occupation:'생산직',workplace:'검증사업장',caseTitle:'수정 전 착수 사건',diseaseId:'msk',caseFacts:{bodyPart:'어깨',workPeriod:'10년',incidentOutline:'반복 작업'}}});
  if(!converted.response.ok)throw new Error(`CASE_CREATE_FAILED:${converted.response.status}:${JSON.stringify(converted.payload)}`);const{caseId,customerId}=converted.payload;
  const dueAt=new Date(Date.now()+5*86400000).toISOString();
  const caseEdited=await jsonRequest(apiBase,`/v1/cases/${caseId}`,{method:'PATCH',headers:contentHeaders,body:{legalName:'착수 수정 검증',phone:casePhone,ageBand:'50대',residenceRegion:'동래구',occupation:'용접공',workplace:'수정사업장',title:'수정된 착수 사건',diseaseId:'msk',stage:'서류 수집',nextAction:'작업영상 확인',dueAt,caseFacts:{bodyPart:'양측 어깨',workPeriod:'12년',incidentOutline:'중량물 반복 작업'}}});
  if(!caseEdited.response.ok)throw new Error(`CASE_UPDATE_FAILED:${caseEdited.response.status}:${JSON.stringify(caseEdited.payload)}`);
  const caseDetail=await jsonRequest(apiBase,`/v1/cases/${caseId}`);
  if(!caseDetail.response.ok||caseDetail.payload.title!=='수정된 착수 사건'||caseDetail.payload.display_name!=='착수 수정 검증'||caseDetail.payload.facts?.body_part!=='양측 어깨'||caseDetail.payload.next_action!=='작업영상 확인')throw new Error(`CASE_UPDATE_INVALID:${JSON.stringify(caseDetail.payload)}`);
  const calendar=await jsonRequest(apiBase,'/v1/calendar/events',{method:'POST',headers:{...contentHeaders,'Idempotency-Key':randomUUID()},body:{title:'삭제 연동 일정',startsAt:dueAt,priority:'high',caseId}});if(calendar.response.status!==201)throw new Error(`CASE_CALENDAR_CREATE_FAILED:${calendar.response.status}:${JSON.stringify(calendar.payload)}`);const eventId=calendar.payload.event_id;
  const caseDeleted=await jsonRequest(apiBase,`/v1/cases/${caseId}`,{method:'DELETE',headers:contentHeaders,body:{reason:'잘못 입력한 기록'}});if(!caseDeleted.response.ok)throw new Error(`CASE_DELETE_FAILED:${caseDeleted.response.status}:${JSON.stringify(caseDeleted.payload)}`);
  const deletedDetail=await jsonRequest(apiBase,`/v1/cases/${caseId}`);if(deletedDetail.response.status!==404)throw new Error(`DELETED_CASE_VISIBLE:${deletedDetail.response.status}:${JSON.stringify(deletedDetail.payload)}`);

  const state=await runProcess(path.join(paths.postgresRuntimeDir,'bin','psql.exe'),['-h','127.0.0.1','-p',String(pgPort),'-U','chiyu_owner','-d','chiyu_demo','-tAc',`select json_build_object(
    'deletedInquiries',(select count(*) from inquiry where inquiry_id in ('${inquiryId}'::uuid,'${engagementInquiryId}'::uuid) and deleted_at is not null),
    'deletedCases',(select count(*) from case_record where case_id='${caseId}'::uuid and deleted_at is not null),
    'deletedCustomers',(select count(*) from customer where customer_id='${customerId}'::uuid and deleted_at is not null),
    'cancelledEvents',(select count(*) from calendar_event where event_id='${eventId}'::uuid and status='cancelled'),
    'activeInquiries',(select count(*) from inquiry where deleted_at is null),'activeCases',(select count(*) from case_record where deleted_at is null),'activeCustomers',(select count(*) from customer where deleted_at is null),
    'updateEvents',(select count(*) from case_event where case_id='${caseId}'::uuid and kind='case.updated'),'deleteEvents',(select count(*) from case_event where case_id='${caseId}'::uuid and kind='case.deleted'),
    'deleteAudits',(select count(*) from audit_log where action in ('inquiry.delete','case.delete') and object_id in ('${inquiryId}','${caseId}')))::text`],{env:{...process.env,PGPASSWORD:secrets.dbPassword}});
  if(state.code!==0)throw new Error(`RECORD_STATE_QUERY_FAILED:${state.stderr}`);const result=JSON.parse(state.stdout.trim());
  if(Number(result.deletedInquiries)!==2||Number(result.deletedCases)!==1||Number(result.deletedCustomers)!==1||Number(result.cancelledEvents)!==1||Number(result.activeInquiries)!==0||Number(result.activeCases)!==0||Number(result.activeCustomers)!==0||Number(result.updateEvents)!==1||Number(result.deleteEvents)!==1||Number(result.deleteAudits)!==2)throw new Error(`RECORD_STATE_INVALID:${JSON.stringify(result)}`);
  const publicAfter=await runProcess(path.join(paths.postgresRuntimeDir,'bin','psql.exe'),['-h','127.0.0.1','-p',String(pgPort),'-U','chiyu_owner','-d','chiyu_demo','-tAc',"select count(*) from archive_item where source_layer='public'"],{env:{...process.env,PGPASSWORD:secrets.dbPassword}});if(publicAfter.code!==0||publicAfter.stdout.trim()!==publicBefore.stdout.trim())throw new Error(`PUBLIC_ARCHIVE_CHANGED:${publicBefore.stdout.trim()}:${publicAfter.stdout.trim()}`);
  process.stdout.write(`${JSON.stringify({ready:true,publicArchiveCount:Number(publicAfter.stdout.trim()),recordLifecycle:result})}\n`);
}catch(error){if(apiLog)process.stderr.write(apiLog.slice(-12000));throw error}finally{
  if(apiProcess&&apiProcess.exitCode===null){const exited=new Promise(resolve=>apiProcess.once('exit',resolve));apiProcess.kill();await exited}
  await stopEmbeddedPostgres({paths}).catch(error=>process.stderr.write(`${String(error)}\n`));const prefix=`${path.resolve(os.tmpdir())}${path.sep}`.toLowerCase();const resolved=path.resolve(testRoot);if(!`${resolved}${path.sep}`.toLowerCase().startsWith(prefix)||!path.basename(resolved).startsWith('chiyu-record-lifecycle-'))throw new Error(`INVALID_RECORD_TEST_CLEANUP:${resolved}`);await rm(resolved,{recursive:true,force:true});
}
