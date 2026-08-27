import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';

const productRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const desktopRuntime = await import(pathToFileURL(path.join(productRoot, 'apps', 'desktop', 'dist-main', 'main', 'embeddedServer.js')).href);
const { createEmbeddedServerSecrets, prepareEmbeddedDatabase, resolveEmbeddedServerPaths, runProcess, stopEmbeddedPostgres } = desktopRuntime;
const testRoot = await mkdtemp(path.join(os.tmpdir(), 'chiyu-embedded-verify-'));
const resourcesRoot = path.join(productRoot, '.runtime', 'embedded');
const paths = resolveEmbeddedServerPaths({ localAppData: testRoot, resourcesRoot, dataRootOverride: path.join(testRoot, 'server') });
let secrets = { ...createEmbeddedServerSecrets(), ownerDeviceToken: 'chiyu-demo-owner-device-2026' };
let apiProcess = null;
let webProcess = null;
let browser = null;
let apiError = '';
let webError = '';

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

function runNode(scriptPath, environment, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath], {
      cwd,
      env: { ...process.env, ...environment, NODE_ENV: 'production' },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.once('error', reject);
    child.once('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`NODE_SCRIPT_FAILED:${path.basename(scriptPath)}:${code}\n${stderr.slice(-4000)}\n${stdout.slice(-4000)}`));
    });
  });
}

async function waitForApi(apiBase) {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${apiBase}/health/ready`, { signal: AbortSignal.timeout(1500) });
      if (response.ok && (await response.json()).status === 'ready') return;
    } catch { /* 준비 중 */ }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error('EMBEDDED_API_READY_TIMEOUT');
}

async function waitForWeb(url) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try { if ((await fetch(url, { signal: AbortSignal.timeout(1500) })).ok) return; } catch { /* 준비 중 */ }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error('EMBEDDED_WEB_READY_TIMEOUT');
}

const pgPort = await freePort();
const apiPort = await freePort();
try {
  await access(path.join(resourcesRoot, 'postgresql', 'bin', 'postgres.exe'));
  await access(path.join(resourcesRoot, 'server', 'dist', 'src', 'server.js'));
  const prepared = await prepareEmbeddedDatabase({
    paths,
    pgPort,
    apiPort,
    apiHost: '127.0.0.1',
    loadSecrets: async () => secrets,
    saveSecrets: async (value) => { secrets = value; },
    saveOwnerDeviceToken: async (token) => {
      if (!secrets || token !== secrets.ownerDeviceToken) throw new Error('OWNER_DEVICE_TOKEN_MISMATCH');
    },
    runNodeScript: runNode,
    onStatus: (detail) => process.stdout.write(`[embedded] ${detail}\n`)
  });
  secrets = prepared.secrets;
  const restarted = await prepareEmbeddedDatabase({
    paths,
    pgPort,
    apiPort,
    apiHost: '127.0.0.1',
    loadSecrets: async () => secrets,
    saveSecrets: async (value) => { secrets = value; },
    saveOwnerDeviceToken: async (token) => {
      if (!secrets || token !== secrets.ownerDeviceToken) throw new Error('OWNER_DEVICE_TOKEN_MISMATCH_ON_RESTART');
    },
    runNodeScript: runNode
  });
  if (restarted.initialized) throw new Error('EMBEDDED_DATABASE_REINITIALIZED_ON_RESTART');
  apiProcess = spawn(process.execPath, [path.join(paths.serverRuntimeDir, 'dist', 'src', 'server.js')], {
    cwd: paths.serverRuntimeDir,
    env: { ...process.env, ...prepared.environment, API_HOST: '127.0.0.1', NODE_ENV: 'production' },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  apiProcess.stdout.setEncoding('utf8');
  apiProcess.stdout.on('data',(chunk)=>{apiError+=chunk});
  apiProcess.stderr.setEncoding('utf8');
  apiProcess.stderr.on('data', (chunk) => { apiError += chunk; });
  const apiBase = `http://127.0.0.1:${apiPort}`;
  await waitForApi(apiBase);
  const headers = { 'X-Device-Token': secrets.ownerDeviceToken };
  const sessionResponse = await fetch(`${apiBase}/v1/session`, { headers });
  if (!sessionResponse.ok) throw new Error(`EMBEDDED_SESSION_FAILED:${sessionResponse.status}:${await sessionResponse.text()}`);
  const searchResponse = await fetch(`${apiBase}/v1/archive?q=${encodeURIComponent('어깨')}&stage=${encodeURIComponent('질병판정')}&limit=5`, { headers });
  if (!searchResponse.ok) throw new Error(`EMBEDDED_ARCHIVE_SEARCH_FAILED:${searchResponse.status}:${await searchResponse.text()}`);
  const archive = await searchResponse.json();
  if (!Array.isArray(archive.items)) throw new Error('EMBEDDED_ARCHIVE_RESPONSE_INVALID');
  if (!archive.items.length) throw new Error('EMBEDDED_ARCHIVE_SEARCH_EMPTY');
  const facetResponse = await fetch(`${apiBase}/v1/archive?dataset=public&mode=compact&limit=1`, { headers });
  if (!facetResponse.ok) throw new Error(`EMBEDDED_ARCHIVE_FACETS_FAILED:${facetResponse.status}:${await facetResponse.text()}`);
  const facetData = await facetResponse.json();
  if (!Array.isArray(facetData.facets?.sourceSites) || facetData.facets.sourceSites.length < 5) throw new Error(`EMBEDDED_ARCHIVE_SOURCE_SITES_INVALID:${JSON.stringify(facetData.facets?.sourceSites)}`);
  if (!Array.isArray(facetData.facets?.benefitTypes) || !facetData.facets.benefitTypes.length) throw new Error('EMBEDDED_ARCHIVE_BENEFIT_TYPES_MISSING');
  if (!Array.isArray(facetData.facets?.tenureBands)) throw new Error('EMBEDDED_ARCHIVE_TENURE_BANDS_INVALID');
  const metadataResponse=await fetch(`${apiBase}/v1/archive?dataset=public&mode=results&sourceSite=comwel_disease&contentStatus=metadata_only&limit=1`,{headers});
  if(!metadataResponse.ok)throw new Error(`EMBEDDED_ARCHIVE_METADATA_SEARCH_FAILED:${metadataResponse.status}:${await metadataResponse.text()}`);const metadataItem=(await metadataResponse.json()).items?.[0];
  if(!metadataItem?.archive_id)throw new Error('EMBEDDED_ARCHIVE_METADATA_ITEM_MISSING');
  const structureResponse=await fetch(`${apiBase}/v1/archive/${metadataItem.archive_id}/structure`,{method:'POST',headers});
  if(!structureResponse.ok)throw new Error(`EMBEDDED_ARCHIVE_STRUCTURE_FAILED:${structureResponse.status}:${await structureResponse.text()}`);const structured=(await structureResponse.json()).item;
  if(!structured?.decision_reason&&!structured?.decision_order)throw new Error('EMBEDDED_ARCHIVE_STRUCTURE_EMPTY');
  const repeatedStructure=await fetch(`${apiBase}/v1/archive/${metadataItem.archive_id}/structure`,{method:'POST',headers});if(!repeatedStructure.ok)throw new Error(`EMBEDDED_ARCHIVE_STRUCTURE_NOT_IDEMPOTENT:${repeatedStructure.status}:${await repeatedStructure.text()}`);
  const workProfileIdResult=await runProcess(path.join(paths.postgresRuntimeDir,'bin','psql.exe'),[
    '-h','127.0.0.1','-p',String(pgPort),'-U','chiyu_owner','-d','chiyu_demo','-tAc',"select archive_id from archive_item where source_url like '%id=740020210001784' limit 1"
  ],{env:{...process.env,PGPASSWORD:secrets.dbPassword}});
  if(workProfileIdResult.code!==0||!workProfileIdResult.stdout.trim())throw new Error(`EMBEDDED_ARCHIVE_WORK_PROFILE_ITEM_MISSING:${workProfileIdResult.stderr}`);
  const workProfileResponse=await fetch(`${apiBase}/v1/archive/${workProfileIdResult.stdout.trim()}/structure`,{method:'POST',headers});
  if(!workProfileResponse.ok)throw new Error(`EMBEDDED_ARCHIVE_WORK_PROFILE_FAILED:${workProfileResponse.status}:${await workProfileResponse.text()}`);
  const workProfile=(await workProfileResponse.json()).item;
  if(workProfile.occupation!=='자동차 부품 조립원'||workProfile.tenure_text!=='10년 11개월'||workProfile.tenure_months!==131||!Array.isArray(workProfile.tenure_month_values)||!workProfile.tenure_month_values.includes(131)||workProfile.tenure_band!=='10–19년'||workProfile.structure_version!=='source-parse-v12'||!Array.isArray(workProfile.document_sections)||!workProfile.document_sections.some((section)=>section.heading==='인정 사실')||!workProfile.work_profile?.tenureEvidence?.length)throw new Error(`EMBEDDED_ARCHIVE_WORK_PROFILE_INVALID:${JSON.stringify(workProfile)}`);
  const structuredWorkSearch=await fetch(`${apiBase}/v1/archive?dataset=public&q=${encodeURIComponent('자동차 부품 조립원')}&limit=20`,{headers});
  if(!structuredWorkSearch.ok)throw new Error(`EMBEDDED_ARCHIVE_STRUCTURED_WORK_SEARCH_FAILED:${structuredWorkSearch.status}:${await structuredWorkSearch.text()}`);
  const structuredWorkItem=(await structuredWorkSearch.json()).items?.find((item)=>item.archive_id===workProfile.archive_id);
  if(structuredWorkItem?.tenure_text!=='10년 11개월')throw new Error(`EMBEDDED_ARCHIVE_STRUCTURED_WORK_SEARCH_INVALID:${JSON.stringify(structuredWorkItem)}`);
  const tenureSearchResponse=await fetch(`${apiBase}/v1/archive?dataset=public&q=${encodeURIComponent('근속 10년 11개월')}&limit=20`,{headers});
  if(!tenureSearchResponse.ok)throw new Error(`EMBEDDED_ARCHIVE_TENURE_SEARCH_FAILED:${tenureSearchResponse.status}:${await tenureSearchResponse.text()}`);
  const tenureSearch=await tenureSearchResponse.json();
  if(tenureSearch.search?.tenure?.minMonths!==131||tenureSearch.search?.tenure?.maxMonths!==131||!tenureSearch.items?.some((item)=>item.archive_id===workProfile.archive_id))throw new Error(`EMBEDDED_ARCHIVE_TENURE_SEARCH_INVALID:${JSON.stringify(tenureSearch)}`);
  const structuredFacetResponse=await fetch(`${apiBase}/v1/archive?dataset=public&mode=compact&limit=1`,{headers});
  if(!structuredFacetResponse.ok)throw new Error(`EMBEDDED_ARCHIVE_STRUCTURED_FACETS_FAILED:${structuredFacetResponse.status}:${await structuredFacetResponse.text()}`);
  const structuredFacets=await structuredFacetResponse.json();
  if(!structuredFacets.facets?.tenureBands?.some((row)=>row.tenure_band==='10–19년'))throw new Error(`EMBEDDED_ARCHIVE_TENURE_BAND_NOT_INDEXED:${JSON.stringify(structuredFacets.facets?.tenureBands)}`);
  const countResult = await runProcess(path.join(paths.postgresRuntimeDir, 'bin', 'psql.exe'), [
    '-h', '127.0.0.1', '-p', String(pgPort), '-U', 'chiyu_owner', '-d', 'chiyu_demo',
    '-tAc', "SELECT count(*) FROM archive_item WHERE source_layer='public'"
  ], { env: { ...process.env, PGPASSWORD: secrets.dbPassword } });
  if (countResult.code !== 0) throw new Error(`EMBEDDED_ARCHIVE_COUNT_FAILED:${countResult.stderr}`);
  const publicArchiveCount = Number(countResult.stdout.trim());
  if (!Number.isInteger(publicArchiveCount) || publicArchiveCount < 50_000) {
    throw new Error(`EMBEDDED_PUBLIC_ARCHIVE_TOO_SMALL:${publicArchiveCount}`);
  }
  const initialStateResult = await runProcess(path.join(paths.postgresRuntimeDir, 'bin', 'psql.exe'), [
    '-h', '127.0.0.1', '-p', String(pgPort), '-U', 'chiyu_owner', '-d', 'chiyu_demo',
    '-tAc', `select json_build_object(
      'offices',(select count(*) from office),'actors',(select count(*) from actor),'devices',(select count(*) from device),
      'inquiries',(select count(*) from inquiry),'customers',(select count(*) from customer),'cases',(select count(*) from case_record),'payments',(select count(*) from payment_record),
      'marketingKeywords',(select count(*) from marketing_keyword),'marketingBanners',(select count(*) from marketing_banner),'news',(select count(*) from news_item),'watches',(select count(*) from marketing_news_watch),
      'watchKeywords',(select json_agg(keyword order by keyword) from marketing_news_watch where source=''),
      'officeArchives',(select count(*) from archive_item where source_layer='office'),'nonPublicArchives',(select count(*) from archive_item where source_layer<>'public'),
      'derivedDuplicates',(select count(*) from archive_item where source_type in ('jaesim','jilbyung')),'withReason',(select count(*) from archive_item where source_layer='public' and decision_reason is not null),
      'forms',(select count(*) from form_schema))::text`
  ], { env: { ...process.env, PGPASSWORD: secrets.dbPassword } });
  if (initialStateResult.code !== 0) throw new Error(`EMBEDDED_INITIAL_STATE_FAILED:${initialStateResult.stderr}`);
  const initialState = JSON.parse(initialStateResult.stdout.trim());
  for (const key of ['inquiries','customers','cases','payments','marketingKeywords','marketingBanners','news','officeArchives','nonPublicArchives','derivedDuplicates']) {
    if (Number(initialState[key]) !== 0) throw new Error(`EMBEDDED_INITIAL_DATA_NOT_EMPTY:${key}:${initialState[key]}`);
  }
  const expectedWatches=['과로사 산재 인정','근골격계 산재','근로복지공단 산재','산업재해','산재 승인','소음성 난청 산재','중대재해','직업병 산재'].sort();
  if(Number(initialState.watches)!==expectedWatches.length||JSON.stringify([...(initialState.watchKeywords??[])].sort())!==JSON.stringify(expectedWatches))throw new Error(`EMBEDDED_DEFAULT_NEWS_WATCHES_INVALID:${JSON.stringify(initialState)}`);
  if (Number(initialState.offices) !== 1 || Number(initialState.actors) !== 1 || Number(initialState.devices) !== 1) throw new Error(`EMBEDDED_CORE_IDENTITY_INVALID:${JSON.stringify(initialState)}`);
  if (Number(initialState.withReason) < 100 || Number(initialState.forms) < 7) throw new Error(`EMBEDDED_CORE_CONTENT_INCOMPLETE:${JSON.stringify(initialState)}`);
  const recordHeaders={...headers,'Content-Type':'application/json'};
  const inquiryPhone=`010${String(Date.now()).slice(-8)}`;
  const createdInquiryResponse=await fetch(`${apiBase}/v1/inquiries`,{method:'POST',headers:{...recordHeaders,'Idempotency-Key':randomUUID()},body:JSON.stringify({displayName:'수정삭제 검증',phone:inquiryPhone,source:'기타',occupationHint:'조립공',diseaseHint:'msk',consultationNote:'수정 전 문의'})});
  if(!createdInquiryResponse.ok)throw new Error(`EMBEDDED_INQUIRY_CREATE_FAILED:${createdInquiryResponse.status}:${await createdInquiryResponse.text()}`);
  const inquiryId=(await createdInquiryResponse.json()).inquiryId;
  const updatedInquiryResponse=await fetch(`${apiBase}/v1/inquiries/${inquiryId}`,{method:'PATCH',headers:recordHeaders,body:JSON.stringify({displayName:'수정삭제 검증자',phone:inquiryPhone,source:'소개',occupationHint:'용접공',diseaseHint:'hl',consultationNote:'수정된 문의 기록',nextContactAt:null})});
  if(!updatedInquiryResponse.ok)throw new Error(`EMBEDDED_INQUIRY_UPDATE_FAILED:${updatedInquiryResponse.status}:${await updatedInquiryResponse.text()}`);
  const updatedInquiry=(await(await fetch(`${apiBase}/v1/inquiries`,{headers})).json()).items.find((item)=>item.inquiry_id===inquiryId);
  if(updatedInquiry?.display_name!=='수정삭제 검증자'||updatedInquiry?.source!=='소개'||updatedInquiry?.consultation_note!=='수정된 문의 기록')throw new Error(`EMBEDDED_INQUIRY_UPDATE_INVALID:${JSON.stringify(updatedInquiry)}`);
  const deletedInquiryResponse=await fetch(`${apiBase}/v1/inquiries/${inquiryId}`,{method:'DELETE',headers:recordHeaders,body:JSON.stringify({reason:'테스트용 기록'})});
  if(!deletedInquiryResponse.ok)throw new Error(`EMBEDDED_INQUIRY_DELETE_FAILED:${deletedInquiryResponse.status}:${await deletedInquiryResponse.text()}`);
  if((await(await fetch(`${apiBase}/v1/inquiries`,{headers})).json()).items.some((item)=>item.inquiry_id===inquiryId))throw new Error('EMBEDDED_DELETED_INQUIRY_VISIBLE');

  const engagementPhone=`010${String(Date.now()+1).slice(-8)}`;
  const engagementInquiryResponse=await fetch(`${apiBase}/v1/inquiries`,{method:'POST',headers:{...recordHeaders,'Idempotency-Key':randomUUID()},body:JSON.stringify({displayName:'착수삭제 검증',phone:engagementPhone,source:'온라인',occupationHint:'생산직',diseaseHint:'msk',consultationNote:'착수 기록 검증'})});
  if(!engagementInquiryResponse.ok)throw new Error(`EMBEDDED_ENGAGEMENT_INQUIRY_CREATE_FAILED:${engagementInquiryResponse.status}:${await engagementInquiryResponse.text()}`);
  const engagementInquiryId=(await engagementInquiryResponse.json()).inquiryId;
  const reviewResponse=await fetch(`${apiBase}/v1/inquiries/${engagementInquiryId}/status`,{method:'PATCH',headers:recordHeaders,body:JSON.stringify({status:'engagement_review'})});
  if(!reviewResponse.ok)throw new Error(`EMBEDDED_ENGAGEMENT_REVIEW_FAILED:${reviewResponse.status}:${await reviewResponse.text()}`);
  const convertedResponse=await fetch(`${apiBase}/v1/inquiries/${engagementInquiryId}/convert`,{method:'POST',headers:{...recordHeaders,'Idempotency-Key':randomUUID()},body:JSON.stringify({contractConfirmed:true,privacyNoticeConfirmed:true,sensitiveDataBasisConfirmed:true,legalName:'착수삭제 검증',phone:engagementPhone,ageBand:'40대',residenceRegion:'부산진구',occupation:'생산직',workplace:'검증사업장',caseTitle:'수정 전 착수 사건',diseaseId:'msk',caseFacts:{bodyPart:'어깨',workPeriod:'10년',incidentOutline:'반복 작업'}})});
  if(!convertedResponse.ok)throw new Error(`EMBEDDED_CASE_CREATE_FAILED:${convertedResponse.status}:${await convertedResponse.text()}`);
  const converted=await convertedResponse.json();
  const dueAt=new Date(Date.now()+5*86400000).toISOString();
  const updatedCaseResponse=await fetch(`${apiBase}/v1/cases/${converted.caseId}`,{method:'PATCH',headers:recordHeaders,body:JSON.stringify({legalName:'착수수정 검증',phone:engagementPhone,ageBand:'50대',residenceRegion:'동래구',occupation:'용접공',workplace:'수정사업장',title:'수정된 착수 사건',diseaseId:'msk',stage:'서류 수집',nextAction:'작업영상 확인',dueAt,caseFacts:{bodyPart:'양측 어깨',workPeriod:'12년',incidentOutline:'중량물 반복 작업'}})});
  if(!updatedCaseResponse.ok)throw new Error(`EMBEDDED_CASE_UPDATE_FAILED:${updatedCaseResponse.status}:${await updatedCaseResponse.text()}`);
  const updatedCaseResponseRead=await fetch(`${apiBase}/v1/cases/${converted.caseId}`,{headers});const updatedCase=await updatedCaseResponseRead.json();
  if(!updatedCaseResponseRead.ok||updatedCase.title!=='수정된 착수 사건'||updatedCase.display_name!=='착수수정 검증'||updatedCase.facts?.body_part!=='양측 어깨'||updatedCase.next_action!=='작업영상 확인')throw new Error(`EMBEDDED_CASE_UPDATE_INVALID:${JSON.stringify(updatedCase)}`);
  const linkedEventResponse=await fetch(`${apiBase}/v1/calendar/events`,{method:'POST',headers:{...recordHeaders,'Idempotency-Key':randomUUID()},body:JSON.stringify({title:'삭제 연동 일정',startsAt:dueAt,priority:'high',caseId:converted.caseId})});
  if(!linkedEventResponse.ok)throw new Error(`EMBEDDED_CASE_CALENDAR_CREATE_FAILED:${linkedEventResponse.status}:${await linkedEventResponse.text()}`);const linkedEventId=(await linkedEventResponse.json()).event_id;
  const deletedCaseResponse=await fetch(`${apiBase}/v1/cases/${converted.caseId}`,{method:'DELETE',headers:recordHeaders,body:JSON.stringify({reason:'잘못 입력한 기록'})});
  if(!deletedCaseResponse.ok)throw new Error(`EMBEDDED_CASE_DELETE_FAILED:${deletedCaseResponse.status}:${await deletedCaseResponse.text()}`);
  const deletedCaseRead=await fetch(`${apiBase}/v1/cases/${converted.caseId}`,{headers});if(deletedCaseRead.status!==404)throw new Error(`EMBEDDED_DELETED_CASE_VISIBLE:${deletedCaseRead.status}:${await deletedCaseRead.text()}`);
  const recordLifecycleResult=await runProcess(path.join(paths.postgresRuntimeDir,'bin','psql.exe'),[
    '-h','127.0.0.1','-p',String(pgPort),'-U','chiyu_owner','-d','chiyu_demo','-tAc',`select json_build_object(
      'deletedInquiries',(select count(*) from inquiry where inquiry_id in ('${inquiryId}'::uuid,'${engagementInquiryId}'::uuid) and deleted_at is not null),
      'deletedCases',(select count(*) from case_record where case_id='${converted.caseId}'::uuid and deleted_at is not null),
      'deletedCustomers',(select count(*) from customer where customer_id='${converted.customerId}'::uuid and deleted_at is not null),
      'cancelledEvents',(select count(*) from calendar_event where event_id='${linkedEventId}'::uuid and status='cancelled'),
      'activeInquiries',(select count(*) from inquiry where deleted_at is null),
      'activeCases',(select count(*) from case_record where deleted_at is null),
      'activeCustomers',(select count(*) from customer where deleted_at is null))::text`
  ],{env:{...process.env,PGPASSWORD:secrets.dbPassword}});
  if(recordLifecycleResult.code!==0)throw new Error(`EMBEDDED_RECORD_LIFECYCLE_QUERY_FAILED:${recordLifecycleResult.stderr}`);const recordLifecycle=JSON.parse(recordLifecycleResult.stdout.trim());
  if(Number(recordLifecycle.deletedInquiries)!==2||Number(recordLifecycle.deletedCases)!==1||Number(recordLifecycle.deletedCustomers)!==1||Number(recordLifecycle.cancelledEvents)!==1||Number(recordLifecycle.activeInquiries)!==0||Number(recordLifecycle.activeCases)!==0||Number(recordLifecycle.activeCustomers)!==0)throw new Error(`EMBEDDED_RECORD_LIFECYCLE_INVALID:${JSON.stringify(recordLifecycle)}`);
  const newsHeaders={...headers,'Content-Type':'application/json'};
  const initialNewsSearchResponse=await fetch(`${apiBase}/v1/marketing/news/search`,{method:'POST',headers:newsHeaders,body:JSON.stringify({keyword:'산업재해'})});
  if(!initialNewsSearchResponse.ok)throw new Error(`EMBEDDED_NEWS_SEARCH_FAILED:${initialNewsSearchResponse.status}:${await initialNewsSearchResponse.text()}`);
  const initialNewsSearch=await initialNewsSearchResponse.json();
  const dedupProbe=initialNewsSearch.items?.[0];
  if(!dedupProbe?.news_id||!/^[0-9a-f-]{36}$/i.test(dedupProbe.news_id))throw new Error(`EMBEDDED_NEWS_SEARCH_EMPTY:${JSON.stringify(initialNewsSearch)}`);
  const rewriteNewsUrl=await runProcess(path.join(paths.postgresRuntimeDir,'bin','psql.exe'),[
    '-h','127.0.0.1','-p',String(pgPort),'-U','chiyu_owner','-d','chiyu_demo','-v','ON_ERROR_STOP=1','-c',
    `update news_item set source_url='https://dedup-probe.invalid/${dedupProbe.news_id}' where news_id='${dedupProbe.news_id}'::uuid`
  ],{env:{...process.env,PGPASSWORD:secrets.dbPassword}});
  if(rewriteNewsUrl.code!==0)throw new Error(`EMBEDDED_NEWS_DEDUP_SETUP_FAILED:${rewriteNewsUrl.stderr}`);
  const repeatedNewsSearchResponse=await fetch(`${apiBase}/v1/marketing/news/search`,{method:'POST',headers:newsHeaders,body:JSON.stringify({keyword:'산업재해'})});
  if(!repeatedNewsSearchResponse.ok)throw new Error(`EMBEDDED_NEWS_NATURAL_DEDUP_FAILED:${repeatedNewsSearchResponse.status}:${await repeatedNewsSearchResponse.text()}`);
  const repeatedNewsSearch=await repeatedNewsSearchResponse.json();
  if(!repeatedNewsSearch.items?.some((item)=>item.news_id===dedupProbe.news_id))throw new Error(`EMBEDDED_NEWS_NATURAL_DEDUP_ITEM_MISSING:${JSON.stringify(repeatedNewsSearch)}`);
  const firstNewsRefreshResponse=await fetch(`${apiBase}/v1/marketing/news/refresh`,{method:'POST',headers});
  if(!firstNewsRefreshResponse.ok)throw new Error(`EMBEDDED_DEFAULT_NEWS_REFRESH_FAILED:${firstNewsRefreshResponse.status}:${await firstNewsRefreshResponse.text()}`);
  const firstNewsRefresh=await firstNewsRefreshResponse.json();
  if(Number(firstNewsRefresh.watch_count)!==expectedWatches.length||Number(firstNewsRefresh.fetched_count)<1)throw new Error(`EMBEDDED_DEFAULT_NEWS_REFRESH_INVALID:${JSON.stringify(firstNewsRefresh)}`);
  const repeatedNewsRefreshResponse=await fetch(`${apiBase}/v1/marketing/news/refresh`,{method:'POST',headers});
  if(!repeatedNewsRefreshResponse.ok)throw new Error(`EMBEDDED_REPEATED_NEWS_REFRESH_FAILED:${repeatedNewsRefreshResponse.status}:${await repeatedNewsRefreshResponse.text()}`);
  const repeatedNewsRefresh=await repeatedNewsRefreshResponse.json();
  if(Number(repeatedNewsRefresh.watch_count)!==expectedWatches.length||Number(repeatedNewsRefresh.fetched_count)<1)throw new Error(`EMBEDDED_REPEATED_NEWS_REFRESH_INVALID:${JSON.stringify(repeatedNewsRefresh)}`);
  const exampleWorkbookPath=path.join(productRoot,'outputs','archive-import-validation','치유_예시데이터_입력검수.xlsx');
  const exampleWorkbook=await readFile(exampleWorkbookPath);
  const importHeaders={...headers,'Content-Type':'application/json'};
  const stageResponse=await fetch(`${apiBase}/v1/imports/stage`,{method:'POST',headers:importHeaders,body:JSON.stringify({filename:path.basename(exampleWorkbookPath),contentBase64:exampleWorkbook.toString('base64')})});
  if(!stageResponse.ok)throw new Error(`EMBEDDED_EXAMPLE_STAGE_FAILED:${stageResponse.status}:${await stageResponse.text()}`);
  const staged=await stageResponse.json();
  if(Number(staged.total_rows)!==7||Number(staged.ready_rows)!==7||Number(staged.invalid_rows)!==0)throw new Error(`EMBEDDED_EXAMPLE_STAGE_COUNTS_INVALID:${JSON.stringify(staged)}`);
  const expectedSheets=new Map([['난청',1],['근골격계',2],['진폐최초',1],['COPD',1],['직업성 암',1],['기타',1]]);
  for(const [sheet,rows] of expectedSheets){const summary=staged.sheet_summary?.find((item)=>item.sheet===sheet);if(!summary||Number(summary.rows)!==rows||Number(summary.ready)!==rows||Number(summary.invalid)!==0||Number(summary.mapping?.outcomeReadyRows)!==rows)throw new Error(`EMBEDDED_EXAMPLE_SHEET_INVALID:${sheet}:${JSON.stringify(summary)}`);}
  const commitResponse=await fetch(`${apiBase}/v1/imports/${staged.batch_id}/commit`,{method:'POST',headers:{...headers,'Idempotency-Key':randomUUID()}});
  if(!commitResponse.ok)throw new Error(`EMBEDDED_EXAMPLE_COMMIT_FAILED:${commitResponse.status}:${await commitResponse.text()}`);
  const committed=await commitResponse.json();
  if(Number(committed.createdCustomers)!==7||Number(committed.createdCases)!==7||Number(committed.archiveProjection?.created)!==7||Number(committed.archiveProjection?.notReady)!==0||Number(committed.archiveProjection?.blockedPii)!==0||Number(committed.archiveProjection?.noForm)!==0)throw new Error(`EMBEDDED_EXAMPLE_COMMIT_COUNTS_INVALID:${JSON.stringify(committed)}`);
  const exampleStateResult=await runProcess(path.join(paths.postgresRuntimeDir,'bin','psql.exe'),[
    '-h','127.0.0.1','-p',String(pgPort),'-U','chiyu_owner','-d','chiyu_demo','-tAc',`select json_build_object(
      'customers',(select count(*) from customer where deleted_at is null),'cases',(select count(*) from case_record where deleted_at is null),'officeArchives',(select count(*) from archive_item where source_layer='office' and deleted_at is null),
      'withReason',(select count(*) from archive_item where source_layer='office' and decision_reason is not null),
      'withBodyPart',(select count(*) from archive_item where source_layer='office' and body_part is not null),
      'withOccupation',(select count(*) from archive_item where source_layer='office' and occupation is not null),
      'withTenure',(select count(*) from archive_item where source_layer='office' and nullif(source_payload->>'tenure_band','') is not null),
      'withBenefit',(select count(*) from archive_item where source_layer='office' and benefit_type is not null),
      'withLegalCitation',(select count(*) from archive_item where source_layer='office' and cardinality(legal_citations)>0),
      'withReference',(select count(*) from archive_item where source_layer='office' and nullif(source_payload->>'source_reference','') is not null))::text`
  ],{env:{...process.env,PGPASSWORD:secrets.dbPassword}});
  if(exampleStateResult.code!==0)throw new Error(`EMBEDDED_EXAMPLE_STATE_FAILED:${exampleStateResult.stderr}`);
  const exampleState=JSON.parse(exampleStateResult.stdout.trim());
  for(const key of ['customers','cases','officeArchives','withReason','withBodyPart','withOccupation','withTenure','withBenefit','withLegalCitation','withReference'])if(Number(exampleState[key])!==7)throw new Error(`EMBEDDED_EXAMPLE_FIELD_MISSING:${key}:${JSON.stringify(exampleState)}`);
  const exampleSearchResponse=await fetch(`${apiBase}/v1/archive?dataset=office&q=${encodeURIComponent('어깨')}&bodyPart=${encodeURIComponent('우측 어깨')}&tenureBand=${encodeURIComponent('10–20년')}&outcome=${encodeURIComponent('인정')}&limit=10`,{headers});
  if(!exampleSearchResponse.ok)throw new Error(`EMBEDDED_EXAMPLE_SEARCH_FAILED:${exampleSearchResponse.status}:${await exampleSearchResponse.text()}`);
  const exampleSearch=await exampleSearchResponse.json();
  const shoulderItem=exampleSearch.items?.find((item)=>item.title?.includes('14년')&&item.decision_reason?.includes('상당인과관계'));
  const shoulderDate=shoulderItem?.decided_on?new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(shoulderItem.decided_on)):'';
  if(!shoulderItem||shoulderDate!=='2026-01-19')throw new Error(`EMBEDDED_EXAMPLE_SEARCH_RESULT_INVALID:${JSON.stringify(exampleSearch.items)}`);
  const viteCli=path.join(productRoot,'apps','desktop','node_modules','vite','bin','vite.js');await access(viteCli);
  webProcess=spawn(process.execPath,[viteCli,'--host','127.0.0.1','--port','43110','--strictPort'],{cwd:path.join(productRoot,'apps','desktop'),env:{...process.env},windowsHide:true,stdio:['ignore','pipe','pipe']});
  webProcess.stderr.setEncoding('utf8');webProcess.stderr.on('data',chunk=>{webError+=chunk});await waitForWeb('http://127.0.0.1:43110');
  browser=await chromium.launch();const context=await browser.newContext({viewport:{width:1440,height:1000},deviceScaleFactor:1});const page=await context.newPage();
  await page.route('http://127.0.0.1:43100/**',route=>route.continue({url:route.request().url().replace('http://127.0.0.1:43100',apiBase)}));
  await page.goto('http://127.0.0.1:43110');await page.getByRole('button',{name:'판례·판정 아카이브',exact:true}).click();await page.getByRole('heading',{name:'산재 판단자료 아카이브',exact:true}).waitFor();
  await page.locator('.archive-results-v2[aria-busy="false"]').waitFor({timeout:60_000});
  for(const label of ['전체 데이터','공공데이터','자체 데이터 아카이브'])if(!await page.getByRole('button',{name:new RegExp(label)}).count())throw new Error(`EMBEDDED_UI_SCOPE_MISSING:${label}`);
  await page.getByText('근로복지공단 질병판정서',{exact:true}).first().waitFor({timeout:60_000});
  for(const label of ['근로복지공단 질병판정서','근로복지공단 심사결정서','산재보험재심사위원회','국가법령정보센터 판례','근로복지공단 산재판례'])if(!await page.getByText(label,{exact:true}).count())throw new Error(`EMBEDDED_UI_SOURCE_MISSING:${label}`);
  for(const label of ['절차','질병·산재 종류','신체 부위','근속기간','판단 결과','급여 종류'])if(!await page.getByText(label,{exact:true}).count())throw new Error(`EMBEDDED_UI_FILTER_MISSING:${label}`);
  if(!await page.locator('.archive-result-list-v2 > button').count())throw new Error('EMBEDDED_UI_RESULTS_EMPTY');
  for(const label of ['사건 요약','핵심 확인','원문 판단'])if(!await page.getByRole('heading',{name:label,exact:true}).count())throw new Error(`EMBEDDED_UI_DETAIL_MISSING:${label}`);
  await page.getByLabel('판단자료 통합검색').fill('자동차 부품 조립원');await page.getByRole('button',{name:'검색',exact:true}).click();await page.locator('.archive-results-v2[aria-busy="false"]').waitFor({timeout:60_000});
  const workFacts=page.locator('.archive-essential-facts');await workFacts.getByText('10년 11개월',{exact:true}).waitFor();await workFacts.getByText('자동차 부품 조립원',{exact:true}).waitFor();
  await page.getByLabel('판단자료 통합검색').fill('근속 10년 11개월 자동차 부품 조립원');await page.getByRole('button',{name:'검색',exact:true}).click();await page.locator('.archive-results-v2[aria-busy="false"]').waitFor({timeout:60_000});
  const queryInterpretation=page.locator('.archive-query-interpretation');await queryInterpretation.waitFor({timeout:60_000});const queryInterpretationText=await queryInterpretation.textContent();if(!queryInterpretationText?.includes('근속기간 10년 11개월')||!queryInterpretationText.includes('자동차 부품 조립원'))throw new Error(`EMBEDDED_UI_QUERY_INTERPRETATION_MISMATCH:${JSON.stringify(queryInterpretationText)}`);await workFacts.getByText('10년 11개월',{exact:true}).waitFor();
  const overflow=await page.evaluate(()=>({viewport:window.innerWidth,page:document.documentElement.scrollWidth}));if(overflow.page>overflow.viewport)throw new Error(`EMBEDDED_UI_HORIZONTAL_OVERFLOW:${JSON.stringify(overflow)}`);
  const screenshotDir=path.join(productRoot,'artifacts','ui');await mkdir(screenshotDir,{recursive:true});await page.screenshot({path:path.join(screenshotDir,'19-isolated-archive-v3.png'),fullPage:true});
  await page.setViewportSize({width:1024,height:900});await page.waitForTimeout(120);const tabletOverflow=await page.evaluate(()=>({viewport:window.innerWidth,page:document.documentElement.scrollWidth}));if(tabletOverflow.page>tabletOverflow.viewport)throw new Error(`EMBEDDED_UI_1024_OVERFLOW:${JSON.stringify(tabletOverflow)}`);await page.screenshot({path:path.join(screenshotDir,'20-isolated-archive-1024.png'),fullPage:true});
  await page.setViewportSize({width:390,height:844});await page.waitForTimeout(120);const mobileOverflow=await page.evaluate(()=>({viewport:window.innerWidth,page:document.documentElement.scrollWidth}));if(mobileOverflow.page>mobileOverflow.viewport)throw new Error(`EMBEDDED_UI_390_OVERFLOW:${JSON.stringify(mobileOverflow)}`);await page.screenshot({path:path.join(screenshotDir,'21-isolated-archive-390.png'),fullPage:true});
  await page.setViewportSize({width:1460,height:960});await page.getByRole('button',{name:'사건 운영',exact:true}).click();await page.getByRole('heading',{name:'착수 사건·진행 현황',exact:true}).waitFor();
  const caseLayout=await page.locator('.case-operations-layout').evaluate((layout)=>{const owner=layout.querySelector('.case-cell-owner');const label=owner?.querySelector('strong');const ownerBox=owner?.getBoundingClientRect();const labelBox=label?.getBoundingClientRect();return{columns:getComputedStyle(layout).gridTemplateColumns,ownerRight:ownerBox?.right??0,labelRight:labelBox?.right??0,pageWidth:document.documentElement.scrollWidth,viewport:window.innerWidth}});
  if(caseLayout.columns.trim().split(/\s+/).length!==1||caseLayout.labelRight>caseLayout.ownerRight+1||caseLayout.pageWidth>caseLayout.viewport)throw new Error(`EMBEDDED_UI_CASE_LAYOUT_INVALID:${JSON.stringify(caseLayout)}`);
  await page.screenshot({path:path.join(screenshotDir,'22-isolated-cases-1460.png'),fullPage:true});
  await page.getByRole('button',{name:'마케팅 작업실',exact:true}).click();await page.getByRole('button',{name:'뉴스·오늘 글감',exact:true}).click();await page.getByRole('heading',{name:'뉴스사·기관과 키워드 검색',exact:true}).waitFor();
  const defaultWatchLabels=await page.locator('.saved-watches > span').allTextContents();if(defaultWatchLabels.length!==8||!defaultWatchLabels.some((label)=>label.includes('전체 뉴스')&&label.includes('산업재해')))throw new Error(`EMBEDDED_UI_DEFAULT_NEWS_WATCHES_INVALID:${JSON.stringify(defaultWatchLabels)}`);
  await page.screenshot({path:path.join(screenshotDir,'23-isolated-news-defaults.png'),fullPage:true});
  const refinedScreens=[
    {button:'오늘 업무',heading:'오늘 업무',file:'24-refined-today-1460.png'},
    {button:'마케팅 작업실',heading:'마케팅 작업실',file:'25-refined-marketing-1460.png'},
    {button:'자료 가져오기·내보내기',heading:'자료 가져오기·내보내기',file:'26-refined-import-1460.png'},
    {button:'사건 관리 양식',heading:'사건 관리 양식',file:'27-refined-forms-1460.png'},
    {button:'계정·기기 관리',heading:'계정·기기 안전센터',file:'28-refined-security-1460.png'}
  ];
  for(const screen of refinedScreens){
    await page.getByRole('button',{name:screen.button,exact:true}).click();
    await page.getByRole('heading',{name:screen.heading,exact:true}).waitFor();
    if(screen.button==='오늘 업무')await page.locator('.ai-headline, .ai-briefing-error').first().waitFor({timeout:60_000});
    if(screen.button==='사건 관리 양식')await page.locator('.form-library > article').first().waitFor({timeout:60_000});
    const screenOverflow=await page.evaluate(()=>({viewport:window.innerWidth,page:document.documentElement.scrollWidth}));
    if(screenOverflow.page>screenOverflow.viewport)throw new Error(`EMBEDDED_UI_REFINED_OVERFLOW:${screen.button}:${JSON.stringify(screenOverflow)}`);
    await page.screenshot({path:path.join(screenshotDir,screen.file),fullPage:true});
  }
  await context.close();await browser.close();browser=null;
  process.stdout.write(`${JSON.stringify({ ready: true, pgPort, apiPort, publicArchiveCount, searchResults: archive.items.length, sourceSites: facetData.facets.sourceSites.length, initialState, recordLifecycle, newsCollection:{searchResults:initialNewsSearch.items.length,naturalDuplicateRecovered:true,firstRefresh:firstNewsRefresh,repeatedRefresh:repeatedNewsRefresh}, exampleImport:{staged:{total:staged.total_rows,ready:staged.ready_rows,invalid:staged.invalid_rows},committed,exampleState,searchResults:exampleSearch.items?.length??0} })}\n`);
  if(webError)process.stdout.write(webError);
} catch(error) {
  if(apiError)process.stderr.write(apiError.slice(-12000));
  if(webError)process.stderr.write(webError.slice(-4000));
  throw error;
} finally {
  if(browser)await browser.close().catch(()=>undefined);
  if(webProcess&&webProcess.exitCode===null){const exited=new Promise(resolve=>webProcess.once('exit',resolve));webProcess.kill();await exited;}
  if (apiProcess) {
    if (apiProcess.exitCode === null) {
      const exited = new Promise((resolve) => apiProcess.once('exit', resolve));
      apiProcess.kill();
      await exited;
    }
  }
  await stopEmbeddedPostgres({ paths }).catch((error) => process.stderr.write(`${String(error)}\n`));
  const tempPrefix = `${path.resolve(os.tmpdir())}${path.sep}`.toLowerCase();
  const resolvedTestRoot = path.resolve(testRoot);
  if (!`${resolvedTestRoot}${path.sep}`.toLowerCase().startsWith(tempPrefix) || !path.basename(resolvedTestRoot).startsWith('chiyu-embedded-verify-')) {
    throw new Error(`INVALID_TEST_CLEANUP_PATH:${resolvedTestRoot}`);
  }
  await rm(resolvedTestRoot, { recursive: true, force: true });
}
