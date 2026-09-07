import { createHash, randomBytes, randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import type { PoolClient } from 'pg';
import { ZodError, z } from 'zod';
import { ConvertInquirySchema, CreateInquirySchema, DeleteRecordSchema, FormDefinitionSchema, SaveFormSubmissionSchema, StoreVaultRecordSchema, UpdateCaseSchema, UpdateInquirySchema } from '@chiyu/contracts';
import { decryptField, encryptField, hashDeviceToken, normalizePhone, phoneBlindIndex, scanPii } from '@chiyu/security';
import { archiveReasonRules, archiveSearchableTenureMonths, formatKoreanMobile, inferArchiveReasonCodes, maskDisplayName, nextQuestion, parseArchiveDecisionHtml, publicArchiveSourceUrl, segmentArchiveReasoning } from '@chiyu/domain';
import { authenticate, requireOwner } from './auth.js';
import { config } from './config.js';
import { pool, withContext, type Identity } from './db.js';
import { AppError } from './errors.js';
import { collectNewsForWatches, type CollectedNews } from './newsCollector.js';
import { canonicalHash, classifyNetwork, writeAudit } from './utils.js';
import { parseLegacyWorkbook, maskImportPreview, type LegacyWorkbookRow } from './workbook.js';
import { canonicalLegacyHeader, legacySourceHeaders, mapLegacyFormValues, summarizeLegacyFormMapping, type LegacyFormDefinition } from './importMapping.js';
import { projectCaseSubmissionToArchive } from './archiveProjection.js';
import { aiSchemas, localAiPolicy, runLocalJson } from './ai.js';
import { exportPayload, toCsv, toWorkbook } from './exports.js';
import { archiveSourceTypesForStage, buildCaseCriteria, calculateOutcomeAssessment, CASE_ASSESSMENT_MODEL_VERSION, type AiFactor, type FactorDirection } from './caseAssessment.js';
import { archiveDiseaseLabel, archiveSourceSiteInfo, archiveSourceSiteSql, findArchiveSearchEvidence, formatArchiveEvidenceForExport, formatArchiveTenureEvidenceForExport, parseArchiveMultiValue, parseArchiveTenureQuery } from './archiveSearch.js';

const IdParam = z.object({ id: z.uuid() });
const decodeArchiveText=(value:unknown)=>typeof value==='string'?value
  .replace(/&(nbsp|amp|quot|lt|gt|ldquo|rdquo|lsquo|rsquo|middot|#39);/g,entity=>({
    '&nbsp;':' ','&amp;':'&','&quot;':'"','&lt;':'<','&gt;':'>','&ldquo;':'“','&rdquo;':'”','&lsquo;':'‘','&rsquo;':'’','&middot;':'·','&#39;':"'"
  })[entity]??entity)
  .replace(/&#(x[\da-f]+|\d+);/gi,(entity,code)=>{const point=Number.parseInt(String(code).replace(/^x/i,''),String(code).toLowerCase().startsWith('x')?16:10);return Number.isFinite(point)&&point>0&&point<=0x10ffff?String.fromCodePoint(point):entity}):value;
const presentArchiveSource=<T extends Record<string,any>>(row:T):T=>({...row,title:decodeArchiveText(row.title),source_title:decodeArchiveText(row.source_title),disease_name:decodeArchiveText(row.disease_name),disease_name_ko:decodeArchiveText(row.disease_name_ko),summary:decodeArchiveText(row.summary),decision_order:decodeArchiveText(row.decision_order),decision_reason:decodeArchiveText(row.decision_reason),source_url:publicArchiveSourceUrl({sourceType:row.source_type,sourceId:row.source_id,sourceUrl:row.source_url,caseNo:row.case_no})}) as T;
const archiveStructureHosts=['sanjaecase.comwel.or.kr','jilbyungcase.comwel.or.kr','simsacase.comwel.or.kr'];
const archiveStructureHostSql=`source_url ~ '(sanjaecase|jilbyungcase|simsacase)\\.comwel\\.or\\.kr'`;
const canFetchArchiveDecision=(sourceUrl?:string|null)=>{try{return Boolean(sourceUrl&&archiveStructureHosts.includes(new URL(sourceUrl).hostname))}catch{return false}};
async function fetchParsedDecision(source:{source_url?:string|null;outcome?:string|null}):Promise<{parsed:ReturnType<typeof parseArchiveDecisionHtml>;origin:string}>{
  if(!source.source_url)throw new AppError(422,'VALIDATION_FAILED','이 자료에는 원문 주소가 없습니다.');
  const url=new URL(source.source_url);
  if(!archiveStructureHosts.includes(url.hostname))throw new AppError(422,'VALIDATION_FAILED','이 출처는 아직 원문 구조화 대상이 아닙니다.');
  const response=await fetch(url,{headers:{'User-Agent':'Mozilla/5.0 ChiyuArchive/0.3','Referer':`${url.protocol}//${url.hostname}/`},signal:AbortSignal.timeout(20000)});
  if(!response.ok)throw new AppError(502,'DEPENDENCY_UNAVAILABLE',`원문 출처가 HTTP ${response.status}로 응답했습니다.`,true);
  const html=await response.text();
  if(html.length>3_000_000)throw new AppError(413,'VALIDATION_FAILED','원문 문서가 처리 한도를 넘었습니다.');
  return{parsed:parseArchiveDecisionHtml(html,source.outcome),origin:url.hostname};
}
const archiveStructurePayload=(parsed:ReturnType<typeof parseArchiveDecisionHtml>,origin:string)=>({
  structure_version:'source-parse-v15',structured_at:new Date().toISOString(),structure_origin:origin,document_type:parsed.documentType,
  occupation:parsed.occupation??'',tenure_text:parsed.tenureText,tenure_band:parsed.tenureBand,tenure_months:parsed.workProfile.tenureMonths,
  tenure_month_values:archiveSearchableTenureMonths(parsed.workProfile),tenure_kind:parsed.workProfile.tenureKind,major_content_text:parsed.majorContentText,
  disease_name:parsed.diseaseProfile.diseaseName,disease_name_ko:parsed.diseaseProfile.koreanDiseaseName,disease_profile:parsed.diseaseProfile,
  document_sections:parsed.sections,work_profile:parsed.workProfile,extraction_warnings:parsed.extractionWarnings
});
const IdempotencyHeader = z.string().min(16).max(128);
const MarketingWatchSchema = z.object({ source: z.string().trim().max(80).default(''), keyword: z.string().trim().min(2).max(80) });
const MarketingCandidateSchema = z.object({ kind: z.enum(['content_idea','keyword']), newsId: z.uuid(), label: z.string().trim().min(2).max(140) });
const IsoDateTime=z.string().refine((value)=>!Number.isNaN(Date.parse(value)),'올바른 날짜·시간이 아닙니다.');
const CalendarRangeSchema=z.object({from:IsoDateTime,to:IsoDateTime});
const CreateCalendarEventSchema=z.object({title:z.string().trim().min(2).max(160),memo:z.string().trim().max(2000).optional(),startsAt:IsoDateTime,endsAt:IsoDateTime.optional(),allDay:z.boolean().default(false),priority:z.enum(['normal','high','critical']).default('normal'),caseId:z.uuid().optional()});
const ArchiveOfficeCardSchema=z.object({
  title:z.string().trim().min(5).max(240),summary:z.string().trim().min(20).max(2400),
  diseaseId:z.string().trim().max(20).optional(),bodyPart:z.string().trim().max(80).optional(),outcome:z.string().trim().max(80).optional(),
  procedureStage:z.enum(['최초 신청','심사','재심사','행정소송','사건 운영']),
  cardType:z.enum(['인정 요인','불인정 요인','입증 전략','의학 쟁점','절차 체크리스트']),
  favorableReason:z.string().trim().max(4000).optional(),unfavorableReason:z.string().trim().max(4000).optional(),
  watch:z.string().trim().min(10).max(1200),reasonCodes:z.array(z.string().trim().min(2).max(80)).max(16).default([]),
  legalCitations:z.array(z.string().trim().min(2).max(180)).max(24).default([]),sourceCaseId:z.uuid().optional()
});
const allowedOrigins = new Set(['http://127.0.0.1:43110', 'http://localhost:43110', 'null']);
const koreanDate=(value:Date|string|number=new Date())=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(value));
function parseCsv(content: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let field = ''; let quoted = false;
  for (let index = 0; index < content.length; index += 1) {
    const char = content[index]; const next = content[index + 1];
    if (char === '"' && quoted && next === '"') { field += '"'; index += 1; }
    else if (char === '"') quoted = !quoted;
    else if (char === ',' && !quoted) { row.push(field.trim()); field = ''; }
    else if ((char === '\n' || char === '\r') && !quoted) {
      if (char === '\r' && next === '\n') index += 1;
      row.push(field.trim()); field = ''; if (row.some(Boolean)) rows.push(row); row = [];
    } else field += char;
  }
  row.push(field.trim()); if (row.some(Boolean)) rows.push(row);
  return rows;
}

function normalizeImportRow(headers: string[], values: string[]) {
  const raw = Object.fromEntries(headers.map((header, index) => [header, values[index] ?? '']));
  const take = (...names: string[]) => names.map((name) => raw[name]).find(Boolean) ?? '';
  const phone = take('연락처','전화','phone').replace(/\D/g, '');
  const normalized = { displayName: take('표시이름','이름','displayName'), phone, source: take('유입경로','source') || '기타', occupationHint: take('직종','occupation'), diseaseHint: take('문의유형','disease') || undefined };
  const errors: string[] = [];
  if (!normalized.displayName) errors.push('표시이름 누락');
  if (!/^010\d{8}$/.test(normalized.phone)) errors.push('연락처 형식 오류');
  if (!['소개','온라인','네이버 검색','광고','현수막','기타'].includes(normalized.source)) errors.push('유입경로 코드 오류');
  if (normalized.diseaseHint && !['msk','hl','cva','pneu','ca','acc','mh'].includes(normalized.diseaseHint)) errors.push('문의유형 코드 오류');
  return { raw, normalized, errors };
}

function requestIdentity(request: { identity?: Identity }): Identity {
  if (!request.identity) throw new AppError(401, 'AUTH_REQUIRED', '기기 인증이 필요합니다.');
  return request.identity;
}

async function saveCollectedNews(client:PoolClient,item:CollectedNews){
  const values=[item.source,item.title,item.summary,item.keywords,item.publishedAt,item.sourceUrl,item.sourceQuery];
  const inserted=await client.query(`insert into news_item(source,title,summary,keywords,published_at,source_url,source_query,collected_at)
    values($1,$2,$3,$4,$5,$6,$7,now()) on conflict do nothing
    returning news_id,source,title,summary,keywords,published_at,source_url,source_query,collected_at`,values);
  if(inserted.rowCount)return{row:inserted.rows[0],inserted:true};
  const existing=await client.query(`select news_id,source,title,summary,keywords,published_at,source_url,source_query,collected_at
    from news_item where source_url=$4 or (source=$1 and title=$2 and published_at=$3::timestamptz)
    order by case when source_url=$4 then 0 else 1 end limit 1`,[item.source,item.title,item.publishedAt,item.sourceUrl]);
  if(!existing.rowCount)throw new AppError(409,'CONFLICT','같은 기사가 동시에 저장되었습니다. 잠시 후 다시 수집해 주세요.',true);
  return{row:existing.rows[0],inserted:false};
}

function canRevealOperationalPii(identity: Identity): boolean {
  return identity.networkZone === 'office' || identity.networkZone === 'vpn';
}

function presentCalendarEvent(identity:Identity,row:Record<string,any>){
  const safe={event_id:row.event_id,case_id:row.case_id,starts_at:row.starts_at,ends_at:row.ends_at,all_day:row.all_day,priority:row.priority,status:row.status,created_at:row.created_at,source_type:'manual'};
  if(!canRevealOperationalPii(identity))return{...safe,title:'보호된 일정',memo:null,pii_masked:true};
  return{...safe,title:decryptField(config.aLayerKey,row.title_enc,`${identity.officeId}|calendar_event|title|${row.event_id}`),memo:row.memo_enc?decryptField(config.aLayerKey,row.memo_enc,`${identity.officeId}|calendar_event|memo|${row.event_id}`):null,pii_masked:false};
}

function presentInquiry(identity: Identity, row: Record<string, any>): Record<string, any> {
  const { display_name_enc, phone_enc, consultation_note_enc, ...safe } = row;
  if (!canRevealOperationalPii(identity)) {
    return { ...safe, display_name: row.display_alias, phone_display: `010-****-${row.phone_last4}`, consultation_note: null, pii_masked: true };
  }
  return {
    ...safe,
    display_name: decryptField(config.aLayerKey, display_name_enc, `${identity.officeId}|inquiry|display_name|${row.inquiry_id}`),
    phone_display: formatKoreanMobile(decryptField(config.aLayerKey, phone_enc, `${identity.officeId}|inquiry|phone|${row.inquiry_id}`)),
    consultation_note: consultation_note_enc ? decryptField(config.aLayerKey, consultation_note_enc, `${identity.officeId}|inquiry|note|${row.inquiry_id}`) : null,
    pii_masked: false
  };
}

function presentCustomer(identity: Identity, row: Record<string, any>): Record<string, any> {
  const { customer_name_enc, customer_phone_enc, residence_region_enc, occupation_enc, workplace_enc, ...safe } = row;
  if (!canRevealOperationalPii(identity)) {
    return { ...safe, display_name: row.display_alias, phone_display: `010-****-${row.phone_last4}`, residence_region: null, occupation: null, workplace: null, pii_masked: true };
  }
  const decryptOptional = (value: unknown, field: string) => value
    ? decryptField(config.aLayerKey, value as any, `${identity.officeId}|customer|${field}|${row.customer_id}`)
    : null;
  return {
    ...safe,
    display_name: decryptField(config.aLayerKey, customer_name_enc, `${identity.officeId}|customer|legal_name|${row.customer_id}`),
    phone_display: formatKoreanMobile(decryptField(config.aLayerKey, customer_phone_enc, `${identity.officeId}|customer|phone|${row.customer_id}`)),
    residence_region: decryptOptional(residence_region_enc, 'residence_region'),
    occupation: decryptOptional(occupation_enc, 'occupation'),
    workplace: decryptOptional(workplace_enc, 'workplace'),
    pii_masked: false
  };
}

export function buildApp() {
  const app = Fastify({ logger: config.env !== 'test', genReqId: () => randomUUID(), bodyLimit: 30*1024*1024 });

  app.addHook('onRequest', async (request, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    const origin = request.headers.origin;
    if (origin && allowedOrigins.has(origin)) {
      reply.header('Access-Control-Allow-Origin', origin);
      reply.header('Vary', 'Origin');
      reply.header('Access-Control-Allow-Headers', 'Content-Type, X-Device-Token, Idempotency-Key');
      reply.header('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
    }
    if (request.method === 'OPTIONS') return reply.code(204).send();
  });

  app.addHook('preHandler', async (request) => {
    const url = request.routeOptions.url ?? '';
    if (!url.startsWith('/v1/') || url === '/v1/devices/pair' || url === '/v1/pairing/info') return;
    request.identity = await authenticate(request);
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError) {
      return reply.code(error.status).send({ error: { code: error.code, message: error.message, requestId: request.id, retryable: error.retryable } });
    }
    if (error instanceof ZodError) {
      return reply.code(400).send({ error: { code: 'VALIDATION_FAILED', message: '입력값을 확인해 주세요.', requestId: request.id, retryable: false } });
    }
    request.log.error({ err: error }, 'request failed');
    return reply.code(500).send({ error: { code: 'INTERNAL_ERROR', message: '처리하지 못했습니다. 요청 ID로 확인할 수 있습니다.', requestId: request.id, retryable: false } });
  });

  app.get('/health/live', async () => ({ status: 'ok', service: 'chiyu-api' }));
  app.get('/health/ready', async (_request, reply) => {
    try { await pool.query('select 1'); return { status: 'ready', database: 'connected' }; }
    catch { return reply.code(503).send({ status: 'not-ready', database: 'unavailable' }); }
  });

  app.get('/v1/pairing/info', async (request) => {
    const zone=classifyNetwork(request.ip,config.officeCidrs,config.vpnCidrs);if(!['office','vpn'].includes(zone))throw new AppError(403,'FORBIDDEN','사무실 또는 VPN 네트워크에서만 기기 연결을 시작할 수 있습니다.');
    const office=await pool.query('select office_id,name from office order by created_at limit 1');if(!office.rowCount)throw new AppError(503,'DEPENDENCY_UNAVAILABLE','연결할 사무소가 없습니다.');
    return{officeId:office.rows[0].office_id,officeName:office.rows[0].name,networkZone:zone};
  });

  app.get('/v1/session', async (request) => {
    const identity = requestIdentity(request);
    return { actor: { id: identity.actorId, displayName: identity.displayName, role: identity.role }, device: { id: identity.deviceId, name: identity.deviceName, status: 'active', networkZone: identity.networkZone }, vault: { status: 'connected', aLayer: 'server-encrypted', bLayer: identity.role==='owner'?'client-sealed':'locked' } };
  });

  app.get('/v1/dashboard', async (request) => {
    const identity = requestIdentity(request);
    return withContext(identity, async (client) => {
      const inquiryCounts = await client.query(`select count(*)::int total, count(*) filter(where status='new')::int new_count,
        count(*) filter(where status='engagement_review')::int review_count from inquiry`);
      const caseCounts = await client.query(`select count(*)::int total, count(*) filter(where due_at < now()+interval '2 days')::int urgent from case_record where closed_at is null`);
      const tasks = await client.query(`select c.case_id,c.title,c.stage,c.next_action,c.due_at,c.disease_id,cu.customer_id,cu.display_alias,cu.phone_last4,
          cu.legal_name_enc customer_name_enc,cu.phone_enc customer_phone_enc,
          a.display_name owner from case_record c join customer cu on cu.customer_id=c.customer_id join actor a on a.actor_id=c.assigned_actor_id
          where c.closed_at is null order by c.due_at nulls last limit 6`);
      const recent = await client.query(`select i.inquiry_id,i.display_alias,i.display_name_enc,i.phone_enc,i.phone_last4,i.source,i.status,i.next_contact_at,a.display_name owner
        from inquiry i left join actor a on a.actor_id=i.assigned_actor_id where i.status not in ('closed','converted') order by i.created_at desc limit 5`);
      return { inquiries: inquiryCounts.rows[0], cases: caseCounts.rows[0], tasks: tasks.rows.map((row) => presentCustomer(identity, row)), recentInquiries: recent.rows.map((row) => presentInquiry(identity, row)) };
    });
  });

  app.get('/v1/deadlines', async (request) => {
    const identity = requestIdentity(request);
    return withContext(identity, async (client) => {
      const cases = await client.query(`select c.case_id,c.title,c.stage,c.next_action,c.due_at,cu.customer_id,cu.display_alias,cu.phone_last4,
        cu.legal_name_enc customer_name_enc,cu.phone_enc customer_phone_enc,a.display_name owner,
        case when c.due_at < now() then 'overdue' when c.due_at < now()+interval '2 days' then 'urgent' else 'planned' end urgency
        from case_record c join customer cu on cu.customer_id=c.customer_id join actor a on a.actor_id=c.assigned_actor_id
        where c.closed_at is null and c.due_at is not null order by c.due_at`);
      const consultations = await client.query(`select i.inquiry_id,i.display_alias,i.display_name_enc,i.phone_enc,i.phone_last4,i.status,i.next_contact_at,a.display_name owner
        from inquiry i left join actor a on a.actor_id=i.assigned_actor_id
        where i.next_contact_at is not null and i.status not in ('converted','not_engaged','closed') order by i.next_contact_at`);
      const summary = await client.query(`select count(*) filter(where due_at < now())::int overdue,
        count(*) filter(where due_at >= now() and due_at < now()+interval '2 days')::int urgent,
        count(*) filter(where due_at >= now()+interval '2 days' and due_at < now()+interval '8 days')::int this_week
        from case_record where closed_at is null`);
      return { summary: summary.rows[0], cases: cases.rows.map((row) => presentCustomer(identity, row)), consultations: consultations.rows.map((row) => presentInquiry(identity, row)) };
    });
  });

  app.get('/v1/calendar',async(request)=>{
    const identity=requestIdentity(request);const query=CalendarRangeSchema.parse(request.query);const from=new Date(query.from);const to=new Date(query.to);
    if(from>=to||to.getTime()-from.getTime()>370*86400000)throw new AppError(400,'VALIDATION_FAILED','달력 조회 범위는 1일 이상 370일 이하여야 합니다.');
    return withContext(identity,async(client)=>{
      const manual=await client.query(`select event_id,case_id,title_enc,memo_enc,starts_at,ends_at,all_day,priority,status,created_at from calendar_event
        where status='active' and starts_at >= $1 and starts_at < $2 order by starts_at`,[from.toISOString(),to.toISOString()]);
      const cases=await client.query(`select case_id,title,stage,next_action,due_at from case_record where closed_at is null order by due_at nulls last,title`);
      const contacts=await client.query(`select inquiry_id,display_name_enc,display_alias,phone_enc,phone_last4,status,next_contact_at from inquiry
        where next_contact_at >= $1 and next_contact_at < $2 and status not in ('converted','not_engaged','closed') order by next_contact_at`,[from.toISOString(),to.toISOString()]);
      const now=Date.now();const canReveal=canRevealOperationalPii(identity);
      const deadlines=cases.rows.filter((row)=>row.due_at&&new Date(row.due_at)>=from&&new Date(row.due_at)<to).map((row)=>({event_id:`case-${row.case_id}`,case_id:row.case_id,title:canReveal?`${row.next_action??'다음 행동'} · ${row.title}`:'보호된 사건 기한',memo:canReveal?row.stage:null,starts_at:row.due_at,ends_at:null,all_day:false,priority:new Date(row.due_at).getTime()<now+2*86400000?'critical':'high',status:'active',source_type:'case_deadline',pii_masked:!canReveal}));
      const consultations=contacts.rows.map((row)=>{const item=presentInquiry(identity,row);return{event_id:`inquiry-${row.inquiry_id}`,inquiry_id:row.inquiry_id,title:canReveal?`상담 · ${item.display_name}`:'보호된 상담 일정',memo:canReveal?item.phone_display:null,starts_at:row.next_contact_at,ends_at:null,all_day:false,priority:new Date(row.next_contact_at).getTime()<now+86400000?'critical':'normal',status:'active',source_type:'consultation',pii_masked:!canReveal};});
      const items=[...manual.rows.map((row)=>presentCalendarEvent(identity,row)),...deadlines,...consultations].sort((left,right)=>new Date(left.starts_at).getTime()-new Date(right.starts_at).getTime());
      return{items,cases:cases.rows.map((row)=>({case_id:row.case_id,title:canReveal?row.title:'보호된 사건'})),range:{from:from.toISOString(),to:to.toISOString()},networkZone:identity.networkZone};
    });
  });

  app.post('/v1/calendar/events',async(request,reply)=>{
    const identity=requestIdentity(request);const input=CreateCalendarEventSchema.parse(request.body);const idempotencyKey=IdempotencyHeader.parse(request.headers['idempotency-key']);
    if(input.endsAt&&new Date(input.endsAt)<new Date(input.startsAt))throw new AppError(400,'VALIDATION_FAILED','종료 시각은 시작 시각보다 빠를 수 없습니다.');
    return withContext(identity,async(client)=>{
      const seen=await client.query('select request_hash,response from idempotency_record where actor_id=$1 and idempotency_key=$2',[identity.actorId,idempotencyKey]);
      if(seen.rowCount){if(seen.rows[0].request_hash!==canonicalHash(input))throw new AppError(409,'CONFLICT','같은 요청 키에 다른 일정 내용이 사용됐습니다.');return reply.code(200).send(seen.rows[0].response);}
      if(input.caseId){const linked=await client.query('select case_id from case_record where case_id=$1',[input.caseId]);if(!linked.rowCount)throw new AppError(404,'NOT_FOUND','연결할 사건을 찾을 수 없습니다.');}
      const eventId=randomUUID();const titleEnc=encryptField(config.aLayerKey,input.title,`${identity.officeId}|calendar_event|title|${eventId}`);const memoEnc=input.memo?encryptField(config.aLayerKey,input.memo,`${identity.officeId}|calendar_event|memo|${eventId}`):null;
      const saved=await client.query(`insert into calendar_event(event_id,office_id,case_id,title_enc,memo_enc,starts_at,ends_at,all_day,priority,created_by,device_id)
        values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning event_id,starts_at,priority,status,created_at`,[eventId,identity.officeId,input.caseId??null,titleEnc,memoEnc,new Date(input.startsAt).toISOString(),input.endsAt?new Date(input.endsAt).toISOString():null,input.allDay,input.priority,identity.actorId,identity.deviceId]);
      const result=saved.rows[0];await client.query('insert into idempotency_record(actor_id,idempotency_key,request_hash,response) values($1,$2,$3,$4)',[identity.actorId,idempotencyKey,canonicalHash(input),result]);
      await writeAudit(client,identity,request.id,'calendar.event.create','calendar_event',eventId,input.caseId?'linked-case':'standalone');return reply.code(201).send(result);
    });
  });

  app.patch('/v1/calendar/events/:id',async(request)=>{
    const identity=requestIdentity(request);const{id}=IdParam.parse(request.params);z.object({status:z.literal('cancelled')}).parse(request.body);
    return withContext(identity,async(client)=>{const updated=await client.query(`update calendar_event set status='cancelled',cancelled_at=now(),updated_at=now() where event_id=$1 and status='active' returning event_id,status,cancelled_at`,[id]);
      if(!updated.rowCount)throw new AppError(404,'NOT_FOUND','취소할 일정을 찾을 수 없거나 권한이 없습니다.');await writeAudit(client,identity,request.id,'calendar.event.cancel','calendar_event',id);return updated.rows[0];});
  });

  app.get('/v1/inquiries', async (request) => {
    const identity = requestIdentity(request);
    return withContext(identity, async (client) => {
      const rows = await client.query(`select i.inquiry_id,i.display_name_enc,i.display_alias,i.phone_enc,i.phone_last4,i.consultation_note_enc,i.source,i.occupation_hint,i.disease_hint,
        i.status,i.next_contact_at,i.created_at,a.display_name owner from inquiry i left join actor a on a.actor_id=i.assigned_actor_id
        where i.status not in ('closed','converted') order by case i.status when 'engagement_review' then 0 when 'new' then 1 when 'scheduled' then 2 else 3 end,i.created_at desc`);
      return { items: rows.rows.map((row) => presentInquiry(identity, row)) };
    });
  });

  app.post('/v1/inquiries', async (request, reply) => {
    const identity = requestIdentity(request);
    const input = CreateInquirySchema.parse(request.body);
    const idempotencyKey = IdempotencyHeader.parse(request.headers['idempotency-key']);
    const inquiryId = randomUUID();
    const normalizedPhone = normalizePhone(input.phone);
    const response = await withContext(identity, async (client) => {
      const existing = await client.query('select response from idempotency_record where actor_id=$1 and idempotency_key=$2', [identity.actorId, idempotencyKey]);
      if (existing.rowCount) return existing.rows[0].response;
      const nameEnvelope = encryptField(config.aLayerKey, input.displayName, `${identity.officeId}|inquiry|display_name|${inquiryId}`);
      const phoneEnvelope = encryptField(config.aLayerKey, normalizedPhone, `${identity.officeId}|inquiry|phone|${inquiryId}`);
      const noteEnvelope = input.consultationNote ? encryptField(config.aLayerKey, input.consultationNote, `${identity.officeId}|inquiry|note|${inquiryId}`) : null;
      await client.query(`insert into inquiry(inquiry_id,office_id,display_name_enc,display_alias,phone_enc,phone_last4,phone_bidx,source,occupation_hint,disease_hint,consultation_note_enc,status,next_contact_at,assigned_actor_id,created_by)
        values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'new',$12,$13,$13)`, [inquiryId, identity.officeId, nameEnvelope, maskDisplayName(input.displayName), phoneEnvelope, normalizedPhone.slice(-4), phoneBlindIndex(config.blindIndexKey, normalizedPhone), input.source, input.occupationHint ?? null, input.diseaseHint ?? null, noteEnvelope, input.nextContactAt ?? null, identity.actorId]);
      const result = { inquiryId, status: 'new', customerCreated: false, caseCreated: false };
      await client.query('insert into idempotency_record(actor_id,idempotency_key,request_hash,response) values($1,$2,$3,$4)', [identity.actorId, idempotencyKey, canonicalHash(input), result]);
      await writeAudit(client, identity, request.id, 'inquiry.create', 'inquiry', inquiryId);
      return result;
    });
    return reply.code(201).send(response);
  });

  app.patch('/v1/inquiries/:id', async (request) => {
    const identity = requestIdentity(request);
    const { id } = IdParam.parse(request.params);
    const input = UpdateInquirySchema.parse(request.body);
    return withContext(identity, async (client) => {
      const found = await client.query('select * from inquiry where inquiry_id=$1 for update', [id]);
      if (!found.rowCount) throw new AppError(404, 'NOT_FOUND', '수정할 문의 기록을 찾을 수 없습니다.');
      const current = found.rows[0];
      if (current.status === 'converted') throw new AppError(409, 'CONFLICT', '착수 전환된 문의는 연결된 사건에서 수정해 주세요.');
      const displayName = input.displayName ?? decryptField(config.aLayerKey, current.display_name_enc, `${identity.officeId}|inquiry|display_name|${id}`);
      const phone = normalizePhone(input.phone ?? decryptField(config.aLayerKey, current.phone_enc, `${identity.officeId}|inquiry|phone|${id}`));
      const note = input.consultationNote === undefined
        ? (current.consultation_note_enc ? decryptField(config.aLayerKey, current.consultation_note_enc, `${identity.officeId}|inquiry|note|${id}`) : '')
        : input.consultationNote;
      await client.query(`update inquiry set display_name_enc=$1,display_alias=$2,phone_enc=$3,phone_last4=$4,phone_bidx=$5,
        source=$6,occupation_hint=$7,disease_hint=$8,consultation_note_enc=$9,next_contact_at=$10,updated_at=now() where inquiry_id=$11`, [
        encryptField(config.aLayerKey, displayName, `${identity.officeId}|inquiry|display_name|${id}`), maskDisplayName(displayName),
        encryptField(config.aLayerKey, phone, `${identity.officeId}|inquiry|phone|${id}`), phone.slice(-4), phoneBlindIndex(config.blindIndexKey, phone),
        input.source ?? current.source, input.occupationHint === undefined ? current.occupation_hint : (input.occupationHint || null),
        input.diseaseHint === undefined ? current.disease_hint : (input.diseaseHint || null),
        note ? encryptField(config.aLayerKey, note, `${identity.officeId}|inquiry|note|${id}`) : null,
        input.nextContactAt === undefined ? current.next_contact_at : input.nextContactAt, id
      ]);
      await writeAudit(client, identity, request.id, 'inquiry.update', 'inquiry', id, Object.keys(input).sort().join(','));
      return { inquiryId: id, updatedAt: new Date().toISOString() };
    });
  });

  app.delete('/v1/inquiries/:id', async (request) => {
    const identity = requestIdentity(request); requireOwner(identity);
    const { id } = IdParam.parse(request.params);
    const { reason } = DeleteRecordSchema.parse(request.body);
    return withContext(identity, async (client) => {
      const found = await client.query('select status from inquiry where inquiry_id=$1 for update', [id]);
      if (!found.rowCount) throw new AppError(404, 'NOT_FOUND', '삭제할 문의 기록을 찾을 수 없습니다.');
      if (found.rows[0].status === 'converted') throw new AppError(409, 'CONFLICT', '착수 전환된 문의는 연결된 사건에서 삭제해 주세요.');
      const deleted = await client.query('select soft_delete_inquiry($1,$2) deleted', [id, reason]);
      if (!deleted.rows[0]?.deleted) throw new AppError(409, 'CONFLICT', '이미 삭제되었거나 착수 전환된 문의입니다.');
      await writeAudit(client, identity, request.id, 'inquiry.delete', 'inquiry', id, reason);
      return { inquiryId: id, deleted: true };
    });
  });

  app.patch('/v1/inquiries/:id/status', async (request) => {
    const identity = requestIdentity(request);
    const { id } = IdParam.parse(request.params);
    const body = z.object({ status: z.enum(['scheduled','consulted','engagement_review','not_engaged','closed']) }).parse(request.body);
    return withContext(identity, async (client) => {
      const row = await client.query("update inquiry set status=$1,updated_at=now() where inquiry_id=$2 and status not in ('converted','closed') returning inquiry_id,status", [body.status, id]);
      if (!row.rowCount) {
        const exists = await client.query('select status from inquiry where inquiry_id=$1', [id]);
        if (!exists.rowCount) throw new AppError(404, 'NOT_FOUND', '문의 기록을 찾을 수 없습니다.');
        throw new AppError(409, 'CONFLICT', '이미 전환되거나 종료된 문의 상태는 되돌릴 수 없습니다.');
      }
      await writeAudit(client, identity, request.id, 'inquiry.status.change', 'inquiry', id, body.status);
      return row.rows[0];
    });
  });

  app.post('/v1/inquiries/:id/convert', async (request) => {
    const identity = requestIdentity(request);
    const { id } = IdParam.parse(request.params);
    const input = ConvertInquirySchema.parse(request.body);
    const idempotencyKey = IdempotencyHeader.parse(request.headers['idempotency-key']);
    return withContext(identity, async (client) => {
      const seen = await client.query('select response from idempotency_record where actor_id=$1 and idempotency_key=$2', [identity.actorId, idempotencyKey]);
      if (seen.rowCount) return seen.rows[0].response;
      const inquiryResult = await client.query('select * from inquiry where inquiry_id=$1 for update', [id]);
      if (!inquiryResult.rowCount) throw new AppError(404, 'NOT_FOUND', '문의 기록을 찾을 수 없습니다.');
      const inquiry = inquiryResult.rows[0];
      if (inquiry.status === 'converted') return { inquiryId: id, customerId: inquiry.converted_customer_id, caseId: inquiry.converted_case_id, deduplicated: true };
      if (inquiry.status !== 'engagement_review') throw new AppError(409, 'CONFLICT', '착수 검토 상태에서만 전환할 수 있습니다.');
      const inquiryPhone = decryptField(config.aLayerKey, inquiry.phone_enc, `${identity.officeId}|inquiry|phone|${id}`);
      const phone = normalizePhone(input.phone ?? inquiryPhone);
      const phoneBidx = phoneBlindIndex(config.blindIndexKey, phone);
      let customerId = input.existingCustomerId;
      if (customerId) {
        const selected = await client.query('select customer_id from customer where customer_id=$1', [customerId]);
        if (!selected.rowCount) throw new AppError(404, 'NOT_FOUND', '선택한 고객을 찾을 수 없습니다.');
      } else {
        const candidate = await client.query('select customer_id,display_alias,phone_last4 from customer where phone_bidx=$1', [phoneBidx]);
        if (candidate.rowCount) throw new AppError(409, 'CONFLICT', '기존 고객 후보가 있습니다. 마스킹 정보를 확인해 명시적으로 연결해 주세요.');
        customerId = randomUUID();
        const optionalEnvelope = (value: string | undefined, field: string) => value
          ? encryptField(config.aLayerKey, value, `${identity.officeId}|customer|${field}|${customerId}`)
          : null;
        await client.query(`insert into customer(customer_id,office_id,legal_name_enc,display_alias,phone_enc,phone_last4,phone_bidx,age_band,residence_region_enc,occupation_enc,workplace_enc)
          values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, [customerId, identity.officeId,
          encryptField(config.aLayerKey, input.legalName, `${identity.officeId}|customer|legal_name|${customerId}`), maskDisplayName(input.legalName),
          encryptField(config.aLayerKey, phone, `${identity.officeId}|customer|phone|${customerId}`), phone.slice(-4), phoneBidx,
          input.ageBand ?? null, optionalEnvelope(input.residenceRegion, 'residence_region'), optionalEnvelope(input.occupation, 'occupation'), optionalEnvelope(input.workplace, 'workplace')]);
      }
      const caseId = randomUUID();
      const eventId = randomUUID();
      const intakeFacts = input.caseFacts ? {
        body_part: input.caseFacts.bodyPart,
        work_period: input.caseFacts.workPeriod,
        incident_outline: input.caseFacts.incidentOutline
      } : null;
      const agreementDate=koreanDate(inquiry.created_at);
      await client.query(`insert into case_record(case_id,office_id,customer_id,title,disease_id,assigned_actor_id,next_action,due_at,contract_date,agreement_at,intake_at,intake_facts_enc)
        values($1,$2,$3,$4,$5,$6,'초기 서류 목록 확인',now()+interval '2 days',$7,$8,now(),$9)`, [caseId, identity.officeId, customerId, input.caseTitle, input.diseaseId, identity.actorId, agreementDate,inquiry.created_at,
        intakeFacts ? encryptField(config.aLayerKey, JSON.stringify(intakeFacts), `${identity.officeId}|case|intake_facts|${caseId}`) : null]);
      const payload = { inquiryId: id, diseaseId: input.diseaseId, stage: '초기 검토' };
      const selfHash = canonicalHash({ caseId, eventId, payload, actorId: identity.actorId, deviceId: identity.deviceId });
      await client.query(`insert into case_event(event_id,office_id,case_id,kind,payload_enc,actor_id,device_id,idempotency_key,self_hash)
        values($1,$2,$3,'case.created',$4,$5,$6,$7,$8)`, [eventId, identity.officeId, caseId, encryptField(config.aLayerKey, JSON.stringify(payload), `${identity.officeId}|case_event|payload|${eventId}`), identity.actorId, identity.deviceId, idempotencyKey, selfHash]);
      await client.query(`update inquiry set status='converted',converted_customer_id=$1,converted_case_id=$2,converted_at=now(),
        phone_enc=$4,phone_last4=$5,phone_bidx=$6 where inquiry_id=$3`, [customerId, caseId, id,
        encryptField(config.aLayerKey, phone, `${identity.officeId}|inquiry|phone|${id}`), phone.slice(-4), phoneBidx]);
      const result = { inquiryId: id, customerId, caseId, eventId, deduplicated: false };
      await client.query('insert into idempotency_record(actor_id,idempotency_key,request_hash,response) values($1,$2,$3,$4)', [identity.actorId, idempotencyKey, canonicalHash(input), result]);
      await writeAudit(client, identity, request.id, 'engagement.convert', 'inquiry', id, 'direct-engagement-form');
      return result;
    });
  });

  app.get('/v1/cases', async (request) => {
    const identity = requestIdentity(request);
    return withContext(identity, async (client) => {
      const rows = await client.query(`select c.case_id,c.title,c.disease_id,c.stage,c.next_action,c.due_at,c.created_at,c.agreement_at,c.intake_at,
        cu.customer_id,cu.display_alias,cu.phone_last4,cu.legal_name_enc customer_name_enc,cu.phone_enc customer_phone_enc,a.display_name owner from case_record c join customer cu on cu.customer_id=c.customer_id
        join actor a on a.actor_id=c.assigned_actor_id where c.closed_at is null order by c.created_at desc`);
      return { items: rows.rows.map((row) => presentCustomer(identity, row)) };
    });
  });

  app.get('/v1/cases/:id', async (request) => {
    const identity = requestIdentity(request);
    const { id } = IdParam.parse(request.params);
    return withContext(identity, async (client) => {
      const row = await client.query(`select c.*,to_char(c.contract_date,'YYYY-MM-DD') contract_date_text,cu.display_alias,cu.phone_last4,cu.legal_name_enc customer_name_enc,cu.phone_enc customer_phone_enc,
        cu.age_band,cu.residence_region_enc,cu.occupation_enc,cu.workplace_enc,a.display_name owner,
        (select count(*)::int from case_record sibling where sibling.customer_id=cu.customer_id) customer_case_count from case_record c
        join customer cu on cu.customer_id=c.customer_id join actor a on a.actor_id=c.assigned_actor_id where c.case_id=$1`, [id]);
      if (!row.rowCount) throw new AppError(404, 'NOT_FOUND', '사건을 찾을 수 없거나 열람 권한이 없습니다.');
      const item = presentCustomer(identity, row.rows[0]);
      item.contract_date = item.contract_date_text;
      delete item.contract_date_text;
      const intakeFacts = canRevealOperationalPii(identity) && item.intake_facts_enc
        ? JSON.parse(decryptField(config.aLayerKey, item.intake_facts_enc, `${identity.officeId}|case|intake_facts|${id}`))
        : {};
      delete item.intake_facts_enc;
      const facts = { ...(item.facts ?? {}), ...intakeFacts };
      const events = await client.query('select event_id,kind,occurred_at,recorded_at from case_event where case_id=$1 order by recorded_at desc', [id]);
      const latestAssessment=await client.query(`select assessment_id,assessment_enc,created_at from case_outcome_assessment where case_id=$1 order by created_at desc limit 1`,[id]);
      const form=await client.query(`select schema_id,version,title,definition from form_schema where status='published' and definition->>'diseaseId'=$1 order by version desc limit 1`,[item.disease_id]);
      let formSubmission:any=null;
      if(form.rowCount){const saved=await client.query(`select submission_id,payload_enc,created_at from case_form_submission where case_id=$1 and schema_id=$2 order by created_at desc limit 1`,[id,form.rows[0].schema_id]);
        if(saved.rowCount&&canRevealOperationalPii(identity))formSubmission={submission_id:saved.rows[0].submission_id,created_at:saved.rows[0].created_at,values:JSON.parse(decryptField(config.aLayerKey,saved.rows[0].payload_enc,`${identity.officeId}|case_form_submission|payload|${saved.rows[0].submission_id}`))};}
      const targetStage=String(formSubmission?.values?.['assessment.target_stage']??'최초 신청');const stageSourceTypes=archiveSourceTypesForStage(targetStage);
      const related = await client.query(`select archive_id,source_layer,source_type,source_id,title,summary,outcome,reason_codes,source_url,case_no,decided_on,court,decision_order,decision_reason,legal_citations,content_status,
        source_payload->>'why_win' why_win,source_payload->>'why_lose' why_lose,source_payload->>'watch' watch,source_payload->'conditions' conditions
        from archive_item where (source_layer='public' or office_id=$1) and disease_id=$2 and reviewed=true and source_type=any($4::text[])
        order by (body_part=$3) desc,decided_on desc nulls last limit 8`, [identity.officeId,item.disease_id, facts.body_part ?? null,stageSourceTypes]);
      return { ...item, facts, nextQuestion: nextQuestion(item.disease_id, facts), related: related.rows.map(presentArchiveSource), events: events.rows,
        form:form.rows[0]??null,formSubmission,relatedStage:targetStage,latestOutcomeAssessment:latestAssessment.rowCount&&canRevealOperationalPii(identity)?JSON.parse(decryptField(config.aLayerKey,latestAssessment.rows[0].assessment_enc,`${identity.officeId}|case_outcome_assessment|assessment|${latestAssessment.rows[0].assessment_id}`)):null,
        warning: '표시되는 범위는 검수 사례의 관측 결과율과 현재 기록의 충실도를 결합한 미보정 검토값이며 실제 결과를 보장하지 않습니다.' };
    });
  });

  app.patch('/v1/cases/:id', async (request) => {
    const identity = requestIdentity(request);
    const { id } = IdParam.parse(request.params);
    const input = UpdateCaseSchema.parse(request.body);
    return withContext(identity, async (client) => {
      const found = await client.query('select case_id,customer_id from case_record where case_id=$1 for update', [id]);
      if (!found.rowCount) throw new AppError(404, 'NOT_FOUND', '수정할 사건을 찾을 수 없거나 권한이 없습니다.');
      const customerId = found.rows[0].customer_id as string;
      const phone = normalizePhone(input.phone);
      const phoneBidx = phoneBlindIndex(config.blindIndexKey, phone);
      const duplicate = await client.query('select customer_id from customer where phone_bidx=$1 and customer_id<>$2', [phoneBidx, customerId]);
      if (duplicate.rowCount) throw new AppError(409, 'CONFLICT', '같은 연락처의 다른 고객이 있습니다. 고객 중복 여부를 먼저 확인해 주세요.');
      const optionalEnvelope = (value: string, field: string) => value
        ? encryptField(config.aLayerKey, value, `${identity.officeId}|customer|${field}|${customerId}`)
        : null;
      await client.query(`update customer set legal_name_enc=$1,display_alias=$2,phone_enc=$3,phone_last4=$4,phone_bidx=$5,
        age_band=$6,residence_region_enc=$7,occupation_enc=$8,workplace_enc=$9,updated_at=now() where customer_id=$10`, [
        encryptField(config.aLayerKey, input.legalName, `${identity.officeId}|customer|legal_name|${customerId}`), maskDisplayName(input.legalName),
        encryptField(config.aLayerKey, phone, `${identity.officeId}|customer|phone|${customerId}`), phone.slice(-4), phoneBidx, input.ageBand,
        optionalEnvelope(input.residenceRegion, 'residence_region'), optionalEnvelope(input.occupation, 'occupation'), optionalEnvelope(input.workplace, 'workplace'), customerId
      ]);
      const intakeFacts = { body_part: input.caseFacts.bodyPart || undefined, work_period: input.caseFacts.workPeriod || undefined, incident_outline: input.caseFacts.incidentOutline || undefined };
      await client.query(`update case_record set title=$1,disease_id=$2,stage=$3,next_action=$4,due_at=$5,
        intake_facts_enc=$6,updated_at=now() where case_id=$7`, [input.title, input.diseaseId, input.stage, input.nextAction || null, input.dueAt,
        Object.values(intakeFacts).some(Boolean) ? encryptField(config.aLayerKey, JSON.stringify(intakeFacts), `${identity.officeId}|case|intake_facts|${id}`) : null, id]);
      const linkedInquiries = await client.query('select inquiry_id from inquiry where converted_case_id=$1', [id]);
      for (const linked of linkedInquiries.rows) {
        const inquiryId = String(linked.inquiry_id);
        await client.query(`update inquiry set display_name_enc=$1,display_alias=$2,phone_enc=$3,phone_last4=$4,phone_bidx=$5,
          occupation_hint=$6,disease_hint=$7,updated_at=now() where inquiry_id=$8`, [
          encryptField(config.aLayerKey, input.legalName, `${identity.officeId}|inquiry|display_name|${inquiryId}`), maskDisplayName(input.legalName),
          encryptField(config.aLayerKey, phone, `${identity.officeId}|inquiry|phone|${inquiryId}`), phone.slice(-4), phoneBidx, input.occupation || null, input.diseaseId, inquiryId
        ]);
      }
      await client.query(`update archive_item set disease_id=$2,body_part=nullif($3,''),occupation=nullif($4,'')
        where source_layer='office' and reviewed=false and source_payload->>'case_id'=$1`, [id, input.diseaseId, input.caseFacts.bodyPart, input.occupation]);
      const eventId = randomUUID(); const payload = { fields: ['customer','case','intake_facts'] };
      const selfHash = canonicalHash({ caseId:id,eventId,payload,actorId:identity.actorId,deviceId:identity.deviceId });
      await client.query(`insert into case_event(event_id,office_id,case_id,kind,payload_enc,actor_id,device_id,idempotency_key,self_hash)
        values($1,$2,$3,'case.updated',$4,$5,$6,$7,$8)`, [eventId, identity.officeId, id,
        encryptField(config.aLayerKey, JSON.stringify(payload), `${identity.officeId}|case_event|payload|${eventId}`), identity.actorId, identity.deviceId, request.id, selfHash]);
      await writeAudit(client, identity, request.id, 'case.update', 'case_record', id, 'customer,case,intake_facts');
      return { caseId: id, customerId, updatedAt: new Date().toISOString() };
    });
  });

  app.delete('/v1/cases/:id', async (request) => {
    const identity = requestIdentity(request); requireOwner(identity);
    const { id } = IdParam.parse(request.params);
    const { reason } = DeleteRecordSchema.parse(request.body);
    return withContext(identity, async (client) => {
      const found = await client.query('select case_id,customer_id from case_record where case_id=$1 for update', [id]);
      if (!found.rowCount) throw new AppError(404, 'NOT_FOUND', '삭제할 사건을 찾을 수 없습니다.');
      const customerId = found.rows[0].customer_id as string;
      const eventId = randomUUID(); const payload = { reason };
      const selfHash = canonicalHash({ caseId:id,eventId,payload,actorId:identity.actorId,deviceId:identity.deviceId });
      await client.query(`insert into case_event(event_id,office_id,case_id,kind,payload_enc,actor_id,device_id,idempotency_key,self_hash)
        values($1,$2,$3,'case.deleted',$4,$5,$6,$7,$8)`, [eventId, identity.officeId, id,
        encryptField(config.aLayerKey, JSON.stringify(payload), `${identity.officeId}|case_event|payload|${eventId}`), identity.actorId, identity.deviceId, request.id, selfHash]);
      const deleted = await client.query('select customer_id,customer_deleted from soft_delete_case_bundle($1,$2)', [id, reason]);
      if (!deleted.rowCount) throw new AppError(409, 'CONFLICT', '이미 삭제된 사건입니다.');
      const customerDeleted = Boolean(deleted.rows[0].customer_deleted);
      await writeAudit(client, identity, request.id, 'case.delete', 'case_record', id, `${reason};customer=${customerDeleted?'deleted':'retained'}`);
      return { caseId: id, customerId, deleted: true, customerDeleted };
    });
  });

  app.post('/v1/cases/:id/form-submissions', async (request,reply) => {
    const identity=requestIdentity(request);const{id}=IdParam.parse(request.params);const input=SaveFormSubmissionSchema.parse(request.body);
    const idempotencyKey=IdempotencyHeader.parse(request.headers['idempotency-key']);
    const requestHash=canonicalHash({caseId:id,input});
    const result=await withContext(identity,async(client)=>{
      const recorded=await client.query('select request_hash,response from idempotency_record where actor_id=$1 and idempotency_key=$2',[identity.actorId,idempotencyKey]);
      if(recorded.rowCount){if(recorded.rows[0].request_hash!==requestHash)throw new AppError(409,'CONFLICT','같은 요청 키에 다른 저장 내용이 사용됐습니다.');return recorded.rows[0].response;}
      const seen=await client.query('select submission_id,created_at from case_form_submission where created_by=$1 and idempotency_key=$2',[identity.actorId,idempotencyKey]);
      if(seen.rowCount){
        const projected=await client.query(`select archive_id,title,content_status,reviewed from archive_item where source_layer='office' and office_id=$1 and source_id=$2`,[identity.officeId,`CASE-${id}`]);
        return projected.rowCount?{...seen.rows[0],archiveProjection:{status:'review_pending',message:'사건 진행정보와 자체 아카이브 검수 기록이 이미 저장되어 있습니다.',item:projected.rows[0]}}:seen.rows[0];
      }
      const caseRow=await client.query('select case_id,disease_id,facts from case_record where case_id=$1',[id]);if(!caseRow.rowCount)throw new AppError(404,'NOT_FOUND','사건을 찾을 수 없거나 기록 권한이 없습니다.');
      const form=await client.query(`select definition from form_schema where office_id=$1 and schema_id=$2 and version=$3 and status='published'`,[identity.officeId,input.schemaId,input.schemaVersion]);
      if(!form.rowCount)throw new AppError(404,'NOT_FOUND','발행된 업무 양식을 찾을 수 없습니다.');
      const fields=new Map((form.rows[0].definition.fields as Array<any>).map((field)=>[field.fieldKey,field]));
      for(const [key,value] of Object.entries(input.values)){const definition=fields.get(key);if(!definition)throw new AppError(400,'VALIDATION_FAILED',`양식에 없는 필드입니다: ${key}`);if((definition.sensitivityTier==='B1'||definition.sensitivityTier==='B2')&&value!==null&&value!=='')throw new AppError(400,'VALIDATION_FAILED','보호정보는 B층 보호정보 저장을 사용해 주세요.');}
      const submissionId=randomUUID();const payload=JSON.stringify(input.values);const payloadEnc=encryptField(config.aLayerKey,payload,`${identity.officeId}|case_form_submission|payload|${submissionId}`);
      const saved=await client.query(`insert into case_form_submission(submission_id,office_id,case_id,schema_id,schema_version,payload_enc,content_hash,created_by,device_id,idempotency_key)
        values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning submission_id,created_at`,[submissionId,identity.officeId,id,input.schemaId,input.schemaVersion,payloadEnc,canonicalHash(input.values),identity.actorId,identity.deviceId,idempotencyKey]);
      const archiveProjection=await projectCaseSubmissionToArchive(client,{identity,caseRow:caseRow.rows[0],values:input.values,schemaId:input.schemaId,schemaVersion:input.schemaVersion,submissionId});
      await writeAudit(client,identity,request.id,'case.form.save','case_record',id,`${input.schemaId}@${input.schemaVersion}`);
      if(archiveProjection.status==='review_pending')await writeAudit(client,identity,request.id,'archive.office.project','archive_item',archiveProjection.item.archive_id,`case:${id}`);
      const response={...saved.rows[0],archiveProjection};
      await client.query('insert into idempotency_record(actor_id,idempotency_key,request_hash,response) values($1,$2,$3,$4)',[identity.actorId,idempotencyKey,requestHash,response]);
      return response;
    });
    return reply.code(201).send(result);
  });

  app.post('/v1/vault-records',async(request,reply)=>{
    const identity=requestIdentity(request);requireOwner(identity);const input=StoreVaultRecordSchema.parse(request.body);
    const result=await withContext(identity,async(client)=>{const subject=await client.query(`select 1 from ${input.subjectType==='case'?'case_record':input.subjectType==='customer'?'customer':'import_row'} where ${input.subjectType==='case'?'case_id':input.subjectType==='customer'?'customer_id':'row_id'}=$1`,[input.subjectId]);
      if(!subject.rowCount)throw new AppError(404,'NOT_FOUND','보호정보를 연결할 대상을 찾을 수 없습니다.');
      const saved=await client.query(`with inserted as (insert into sealed_vault_record(office_id,subject_type,subject_id,schema_id,schema_version,envelope,content_hash,key_id,created_by,device_id)
        values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict(office_id,subject_type,subject_id,schema_id,content_hash) do nothing
        returning vault_record_id,subject_type,subject_id,schema_id,key_id,created_at)
        select * from inserted union all select vault_record_id,subject_type,subject_id,schema_id,key_id,created_at from sealed_vault_record
        where office_id=$1 and subject_type=$2 and subject_id=$3 and schema_id=$4 and content_hash=$7 limit 1`,[identity.officeId,input.subjectType,input.subjectId,input.schemaId,input.schemaVersion,input.envelope,input.envelope.sha256,input.envelope.kid,identity.actorId,identity.deviceId]);
      await writeAudit(client,identity,request.id,'vault.record.seal',input.subjectType,input.subjectId,`${input.schemaId}:${input.envelope.kid}`);return saved.rows[0];});
    return reply.code(201).send(result);
  });

  app.get('/v1/vault-records/:subjectType/:subjectId',async(request)=>{
    const identity=requestIdentity(request);requireOwner(identity);const params=z.object({subjectType:z.enum(['customer','case','import_row']),subjectId:z.uuid()}).parse(request.params);
    return withContext(identity,async(client)=>{const rows=await client.query(`select distinct on(schema_id) vault_record_id,schema_id,schema_version,envelope,key_id,created_at from sealed_vault_record where subject_type=$1 and subject_id=$2 order by schema_id,created_at desc`,[params.subjectType,params.subjectId]);return{items:rows.rows};});
  });

  app.get('/v1/archive',async(request)=>{
    const identity=requestIdentity(request);
    const multiFilter=z.string().max(1600).optional();
    const query=z.object({
      q:z.string().max(120).optional(),dataset:z.enum(['all','public','office']).default('all'),layer:z.enum(['public','office']).optional(),referenceGroup:z.enum(['disease','appeal']).optional(),mode:z.enum(['results','compact','full']).default('full'),
      diseaseId:multiFilter,stage:multiFilter,sourceType:multiFilter,sourceSite:multiFilter,outcome:multiFilter,bodyPart:multiFilter,tenureBand:multiFilter,benefitType:multiFilter,
      reviewed:z.enum(['true','false']).optional(),contentStatus:multiFilter,cardType:multiFilter,
      limit:z.coerce.number().int().min(1).max(50).default(30),offset:z.coerce.number().int().min(0).max(100000).default(0)
    }).parse(request.query);
    return withContext(identity,async(client)=>{
      const archiveStageSql=`case when source_layer='office' then coalesce(nullif(source_payload->>'procedure_stage',''),'사건 운영') when source_type in ('jilbyung','comwel_jilbyung_web','판정례') then '질병판정' when source_type in ('simsa','comwel_simsa_web') then '심사' when source_type in ('jaesim','law_iaciac') then '재심사' when source_type in ('law_prec','law_prec_comwel','comwel_court_web','판례') then '행정소송' else '기타 자료' end`;
      const favorableSql=`(outcome ~ '(승인|인정|인용|취소|변경|파기)' and outcome !~ '(불인정|불승인)')`;
      const unfavorableSql=`outcome ~ '(불인정|불승인|부지급|기각|각하)'`;
      const dataset=query.dataset==='all'?(query.layer??'all'):query.dataset;
      const rawNormalizedQuery=query.q?.trim().replaceAll('어꺠','어깨').replaceAll('어께','어깨');
      const tenureQuery=parseArchiveTenureQuery(rawNormalizedQuery);const normalizedQuery=tenureQuery?.residualQuery??rawNormalizedQuery;
      const searchInterpretation={textQuery:normalizedQuery??'',tenure:tenureQuery?{minMonths:tenureQuery.minMonths,maxMonths:tenureQuery.maxMonths,label:tenureQuery.label}:null};
      const selectedFilters={
        diseaseId:parseArchiveMultiValue(query.diseaseId),stage:parseArchiveMultiValue(query.stage),sourceType:parseArchiveMultiValue(query.sourceType),sourceSite:parseArchiveMultiValue(query.sourceSite),
        outcome:parseArchiveMultiValue(query.outcome),bodyPart:parseArchiveMultiValue(query.bodyPart),tenureBand:parseArchiveMultiValue(query.tenureBand),benefitType:parseArchiveMultiValue(query.benefitType),
        contentStatus:parseArchiveMultiValue(query.contentStatus),cardType:parseArchiveMultiValue(query.cardType)
      };
      type ArchiveFilterKey=keyof typeof selectedFilters|'reviewed';
      const buildArchiveWhere=(exclude?:ArchiveFilterKey)=>{
        const values:unknown[]=[identity.officeId];const clauses=[`(source_layer='public' or office_id=$1)`];
        const add=(value:unknown,sql:(position:number)=>string)=>{values.push(value);clauses.push(sql(values.length));};
        const addList=(key:keyof typeof selectedFilters,sql:(position:number)=>string)=>{const items=selectedFilters[key];if(items.length&&exclude!==key)add(items,sql);};
        if(dataset!=='all')add(dataset,index=>`source_layer=$${index}`);
        if(query.referenceGroup==='disease')clauses.push(`${archiveStageSql}='질병판정'`);
        if(query.referenceGroup==='appeal')clauses.push(`${archiveStageSql} in ('심사','재심사')`);
        if(normalizedQuery){add(normalizedQuery,index=>`archive_content_search @@ plainto_tsquery('simple',$${index})`);add(`%${normalizedQuery.replace(/[\\%_]/g,'\\$&')}%`,likeIndex=>`(title ilike $${likeIndex} escape '\\' or summary ilike $${likeIndex} escape '\\' or coalesce(case_no,'') ilike $${likeIndex} escape '\\' or coalesce(body_part,'') ilike $${likeIndex} escape '\\' or coalesce(occupation,'') ilike $${likeIndex} escape '\\' or coalesce(source_payload->>'tenure_band','') ilike $${likeIndex} escape '\\')`);clauses.splice(-2,2,`(${clauses.at(-2)} or ${clauses.at(-1)})`);}
        if(tenureQuery){const months=Array.from({length:tenureQuery.maxMonths-tenureQuery.minMonths+1},(_,index)=>tenureQuery.minMonths+index);add(months,index=>`tenure_month_values && $${index}::integer[]`);}
        addList('diseaseId',index=>`disease_id=any($${index}::text[])`);
        addList('stage',index=>`${archiveStageSql}=any($${index}::text[])`);
        addList('sourceType',index=>`source_type=any($${index}::text[])`);
        addList('sourceSite',index=>`${archiveSourceSiteSql}=any($${index}::text[])`);
        addList('outcome',index=>`outcome=any($${index}::text[])`);
        if(query.reviewed&&exclude!=='reviewed')add(query.reviewed==='true',index=>`reviewed=$${index}`);
        addList('bodyPart',index=>`body_part=any($${index}::text[])`);
        addList('tenureBand',index=>`source_payload->>'tenure_band'=any($${index}::text[])`);
        addList('benefitType',index=>`benefit_type=any($${index}::text[])`);
        addList('contentStatus',index=>`content_status=any($${index}::text[])`);
        addList('cardType',index=>`source_payload->>'card_type'=any($${index}::text[])`);
        return{sql:clauses.join(' and '),values};
      };
      const active=buildArchiveWhere();const rowValues=[...active.values,query.limit,query.offset];
      const rows=await client.query(`select archive_id,source_layer,source_type,${archiveSourceSiteSql} source_site,source_id,title,summary,disease_id,body_part,outcome,reason_codes,reviewed,source_url,case_no,decided_on,court,benefit_type,license,collected_at,
        decision_order,decision_reason,legal_citations,content_status,${archiveStageSql} procedure_stage,
        nullif(source_payload->>'source_title','') source_title,nullif(source_payload->>'disease_name','') disease_name,nullif(source_payload->>'disease_name_ko','') disease_name_ko,nullif(source_payload->>'disease_type','') disease_type,nullif(source_payload->>'disease_group','') disease_group,nullif(source_payload->>'claimant_name_status','') claimant_name_status,
        case when jsonb_typeof(source_payload->'disease_profile')='object' then source_payload->'disease_profile' else '{}'::jsonb end disease_profile,
        coalesce(occupation,nullif(source_payload->>'occupation','')) occupation,tenure_months,tenure_month_values,nullif(source_payload->>'tenure_band','') tenure_band,nullif(source_payload->>'tenure_text','') tenure_text,nullif(source_payload->>'structure_version','') structure_version,
        nullif(source_payload->>'fetch_status','') fetch_status,case when source_payload->>'source_http_status'~'^[0-9]{3}$' then (source_payload->>'source_http_status')::int else null end source_http_status,
        nullif(source_payload->>'watch','') watch,nullif(source_payload->>'why_win','') why_win,nullif(source_payload->>'why_lose','') why_lose,
        nullif(source_payload->>'card_type','') card_type,nullif(source_payload->>'case_id','') case_id,
        case when jsonb_typeof(source_payload->'conditions')='array' then source_payload->'conditions' else '[]'::jsonb end conditions,
        case when jsonb_typeof(source_payload->'factors')='array' then source_payload->'factors' else '[]'::jsonb end factors,
        keywords,issues,nullif(source_payload->>'ai_summary','') ai_summary,
        case when jsonb_typeof(source_payload->'key_passages')='array' then source_payload->'key_passages' else '[]'::jsonb end key_passages,
        case when jsonb_typeof(source_payload->'document_sections')='array' then source_payload->'document_sections' else '[]'::jsonb end document_sections,
        case when jsonb_typeof(source_payload->'work_profile')='object' then source_payload->'work_profile' else '{}'::jsonb end work_profile,
        case when jsonb_typeof(source_payload->'extraction_warnings')='array' then source_payload->'extraction_warnings' else '[]'::jsonb end extraction_warnings
        from archive_item where ${active.sql}
        order by (decision_reason is not null) desc,reviewed desc,decided_on desc nulls last,title
        limit $${active.values.length+1} offset $${active.values.length+2}`,rowValues);
      const resultItems=rows.rows.map(row=>presentArchiveSource({...row,search_evidence:findArchiveSearchEvidence(row,normalizedQuery??'',tenureQuery)}));
      const total=await client.query(`select count(*)::int count from archive_item where ${active.sql}`,active.values);
      const emptyFacets={summary:{total:0,reviewed:0,metadata_only:0,with_reason:0,with_legal:0,own_lessons:0,decision_ready:0},stages:[],diseases:[],outcomes:[],bodyParts:[],tenureBands:[],benefitTypes:[],sourceSites:[],sourceTypes:[],cardTypes:[]};
      if(query.mode==='results')return{items:resultItems,total:Number(total.rows[0]?.count??0),totalShown:rows.rowCount,limit:query.limit,offset:query.offset,dataset,datasets:{all:0,public:0,office:0},search:searchInterpretation,facets:emptyFacets,
        statistics:{total:0,classified:0,favorable:0,unfavorable:0,other:0,with_reason:0,with_legal:0,favorable_rate:null,favorableReasons:[],unfavorableReasons:[],laws:[],keywords:[]}};
      const datasets=await client.query(`select source_layer,count(*)::int count from archive_item where (source_layer='public' or office_id=$1) group by source_layer`,[identity.officeId]);
      const summary=await client.query(`select count(*)::int total,count(*) filter(where reviewed)::int reviewed,count(*) filter(where content_status='metadata_only')::int metadata_only,count(*) filter(where decision_reason is not null)::int with_reason,count(*) filter(where cardinality(legal_citations)>0)::int with_legal,count(*) filter(where source_layer='office')::int own_lessons,count(*) filter(where reviewed and outcome is not null and cardinality(reason_codes)>0)::int decision_ready from archive_item where ${active.sql}`,active.values);
      const stageScope=buildArchiveWhere('stage');const stages=await client.query(`select ${archiveStageSql} stage,count(*)::int count from archive_item where ${stageScope.sql} group by 1 order by count desc,stage`,stageScope.values);
      const diseaseScope=buildArchiveWhere('diseaseId');const diseases=await client.query(`select coalesce(disease_id,'미분류') disease_id,count(*)::int count from archive_item where ${diseaseScope.sql} group by disease_id order by count desc,disease_id limit 16`,diseaseScope.values);
      const outcomeScope=buildArchiveWhere('outcome');const outcomes=await client.query(`select coalesce(outcome,'결과 미분류') outcome,count(*)::int count from archive_item where ${outcomeScope.sql} group by outcome order by count desc,outcome limit 20`,outcomeScope.values);
      const bodyPartScope=buildArchiveWhere('bodyPart');const bodyParts=await client.query(`select body_part,count(*)::int count from archive_item where ${bodyPartScope.sql} and nullif(body_part,'') is not null group by body_part order by count desc,body_part limit 20`,bodyPartScope.values);
      const tenureBandScope=buildArchiveWhere('tenureBand');const tenureBands=await client.query(`select source_payload->>'tenure_band' tenure_band,count(*)::int count from archive_item where ${tenureBandScope.sql} and nullif(source_payload->>'tenure_band','') is not null group by 1 order by count desc,tenure_band limit 20`,tenureBandScope.values);
      const benefitTypeScope=buildArchiveWhere('benefitType');const benefitTypes=await client.query(`select benefit_type,count(*)::int count from archive_item where ${benefitTypeScope.sql} and nullif(benefit_type,'') is not null group by benefit_type order by count desc,benefit_type limit 16`,benefitTypeScope.values);
      const sourceSiteScope=buildArchiveWhere('sourceSite');const sourceSiteRows=await client.query(`select ${archiveSourceSiteSql} source_site,count(*)::int count from archive_item where ${sourceSiteScope.sql} group by 1 order by count desc,source_site`,sourceSiteScope.values);
      const sourceSites=sourceSiteRows.rows.map(row=>({...row,...archiveSourceSiteInfo(row.source_site)}));
      let sourceTypes:Array<Record<string,unknown>>=[];
      if(query.mode!=='compact'){const sourceTypeScope=buildArchiveWhere('sourceType');sourceTypes=(await client.query(`select source_type,count(*)::int count from archive_item where ${sourceTypeScope.sql} group by source_type order by count desc limit 20`,sourceTypeScope.values)).rows;}
      const cardTypeScope=buildArchiveWhere('cardType');const cardTypes=await client.query(`select source_payload->>'card_type' card_type,count(*)::int count from archive_item where ${cardTypeScope.sql} and source_layer='office' and nullif(source_payload->>'card_type','') is not null group by 1 order by count desc`,cardTypeScope.values);
      const datasetMap=Object.fromEntries(datasets.rows.map(row=>[row.source_layer,Number(row.count)]));
      const baseResponse={items:resultItems,total:Number(total.rows[0]?.count??0),totalShown:rows.rowCount,limit:query.limit,offset:query.offset,dataset,search:searchInterpretation,
        datasets:{all:Number(datasetMap.public??0)+Number(datasetMap.office??0),public:Number(datasetMap.public??0),office:Number(datasetMap.office??0)}};
      const facets={summary:summary.rows[0],stages:stages.rows,diseases:diseases.rows,outcomes:outcomes.rows,bodyParts:bodyParts.rows,tenureBands:tenureBands.rows,benefitTypes:benefitTypes.rows,sourceSites,sourceTypes,cardTypes:cardTypes.rows};
      if(query.mode==='compact')return{...baseResponse,facets,
        statistics:{total:Number(total.rows[0]?.count??0),classified:0,favorable:0,unfavorable:0,other:0,with_reason:Number(summary.rows[0]?.with_reason??0),with_legal:Number(summary.rows[0]?.with_legal??0),favorable_rate:null,favorableReasons:[],unfavorableReasons:[],laws:[],keywords:[]}};
      const statistics=await client.query(`select total,classified,favorable,unfavorable,other,with_reason,with_legal,case when classified>0 then round(favorable*100.0/classified,1) else null end favorable_rate from (
        select count(*)::int total,count(*) filter(where ${favorableSql} or ${unfavorableSql})::int classified,count(*) filter(where ${favorableSql})::int favorable,count(*) filter(where ${unfavorableSql})::int unfavorable,count(*) filter(where outcome is not null and not (${favorableSql}) and not (${unfavorableSql}))::int other,count(*) filter(where decision_reason is not null)::int with_reason,count(*) filter(where cardinality(legal_citations)>0)::int with_legal from archive_item where ${active.sql}) s`,active.values);
      const favorableReasons=await client.query(`select reason,count(*)::int count from archive_item cross join lateral unnest(reason_codes) reason where ${active.sql} and ${favorableSql} group by reason order by count desc,reason limit 8`,active.values);
      const unfavorableReasons=await client.query(`select reason,count(*)::int count from archive_item cross join lateral unnest(reason_codes) reason where ${active.sql} and ${unfavorableSql} group by reason order by count desc,reason limit 8`,active.values);
      const laws=await client.query(`select citation,count(*)::int count from archive_item cross join lateral unnest(legal_citations) citation where ${active.sql} group by citation order by count desc,citation limit 10`,active.values);
      const topKeywords=await client.query(`select keyword,count(*)::int count from archive_item cross join lateral unnest(keywords) keyword where ${active.sql} group by keyword order by count desc,keyword limit 12`,active.values);
      return{...baseResponse,facets,statistics:{...statistics.rows[0],favorableReasons:favorableReasons.rows,unfavorableReasons:unfavorableReasons.rows,laws:laws.rows,keywords:topKeywords.rows}};
    });
  });

  app.get('/v1/archive/analytics',async(request)=>{
    const identity=requestIdentity(request);const query=z.object({dataset:z.enum(['all','public','office']).default('all')}).parse(request.query);
    return withContext(identity,async(client)=>{
      const values:unknown[]=[identity.officeId];const clauses=[`(source_layer='public' or office_id=$1)`];
      if(query.dataset!=='all'){values.push(query.dataset);clauses.push(`source_layer=$2`);}const filter=clauses.join(' and ');
      const favorableSql=`(outcome ~ '(승인|인정|인용|취소|변경|파기)' and outcome !~ '(불인정|불승인)')`;const unfavorableSql=`outcome ~ '(불인정|불승인|부지급|기각|각하)'`;
      const summary=await client.query(`select count(*)::int total,count(*) filter(where reviewed)::int reviewed,count(*) filter(where not reviewed)::int review_pending,count(*) filter(where source_layer='office')::int own_lessons,count(*) filter(where outcome is not null)::int with_outcome,count(*) filter(where cardinality(reason_codes)>0)::int with_reasons,count(*) filter(where decision_reason is not null)::int with_reason_text,count(*) filter(where cardinality(legal_citations)>0)::int with_legal,count(*) filter(where content_status='metadata_only')::int metadata_only,count(*) filter(where reviewed and outcome is not null and cardinality(reason_codes)>0)::int decision_ready,count(*) filter(where ${favorableSql} or ${unfavorableSql})::int classified,count(*) filter(where ${favorableSql})::int favorable,count(*) filter(where ${unfavorableSql})::int unfavorable from archive_item where ${filter}`,values);
      const layers=await client.query(`select source_layer,count(*)::int count from archive_item where ${filter} group by source_layer order by count desc`,values);
      const sources=await client.query(`select source_type,count(*)::int count,count(*) filter(where decision_reason is not null)::int with_reason from archive_item where ${filter} group by source_type order by count desc limit 16`,values);
      const outcomes=await client.query(`select coalesce(outcome,'결과 미분류') outcome,count(*)::int count from archive_item where ${filter} group by outcome order by count desc,outcome limit 14`,values);
      const diseases=await client.query(`select coalesce(disease_id,'미분류') disease_id,count(*)::int count from archive_item where ${filter} group by disease_id order by count desc limit 12`,values);
      const reasons=await client.query(`select reason,count(*)::int count from archive_item cross join lateral unnest(reason_codes) reason where ${filter} group by reason order by count desc limit 14`,values);
      const favorableReasons=await client.query(`select reason,count(*)::int count from archive_item cross join lateral unnest(reason_codes) reason where ${filter} and ${favorableSql} group by reason order by count desc limit 10`,values);
      const unfavorableReasons=await client.query(`select reason,count(*)::int count from archive_item cross join lateral unnest(reason_codes) reason where ${filter} and ${unfavorableSql} group by reason order by count desc limit 10`,values);
      const laws=await client.query(`select citation,count(*)::int count from archive_item cross join lateral unnest(legal_citations) citation where ${filter} group by citation order by count desc limit 12`,values);
      const cardTypes=await client.query(`select coalesce(source_payload->>'card_type','미분류') card_type,count(*)::int count from archive_item where ${filter} and source_layer='office' group by 1 order by count desc`,values);
      const pipeline=await client.query(`select c.case_id,c.title,c.disease_id,c.stage,count(a.archive_id)::int card_count,bool_or(a.reviewed) reviewed from case_record c left join archive_item a on a.office_id=c.office_id and a.source_layer='office' and a.source_payload->>'case_id'=c.case_id::text group by c.case_id,c.title,c.disease_id,c.stage order by card_count,c.title limit 12`);
      const stats=summary.rows[0];const classified=Number(stats.classified??0);const favorable=Number(stats.favorable??0);
      return{dataset:query.dataset,generatedAt:new Date().toISOString(),summary:{...stats,favorable_rate:classified?Math.round(favorable/classified*1000)/10:null},layers:layers.rows,sources:sources.rows,outcomes:outcomes.rows,diseases:diseases.rows,reasons:reasons.rows,favorableReasons:favorableReasons.rows,unfavorableReasons:unfavorableReasons.rows,laws:laws.rows,cardTypes:cardTypes.rows,pipeline:pipeline.rows};
    });
  });

  app.post('/v1/archive/office-cards',async(request,reply)=>{
    const identity=requestIdentity(request);if(!['owner','reviewer'].includes(identity.role))throw new AppError(403,'FORBIDDEN','자체 판단 카드는 운영자 또는 검수자만 작성할 수 있습니다.');
    const body=ArchiveOfficeCardSchema.parse(request.body);const idempotencyKey=IdempotencyHeader.parse(request.headers['idempotency-key']);
    const piiCheck=scanPii([body.title,body.summary,body.diseaseId,body.bodyPart,body.outcome,body.procedureStage,body.cardType,body.favorableReason,body.unfavorableReason,body.watch,...body.reasonCodes,...body.legalCitations].filter(Boolean).join(' '));
    if(!piiCheck.safe)throw new AppError(422,'VALIDATION_FAILED','자체 판단 카드에는 실명·연락처·주민번호 등 직접식별정보를 넣을 수 없습니다.');
    const result=await withContext(identity,async(client)=>{
      const seen=await client.query('select response from idempotency_record where actor_id=$1 and idempotency_key=$2',[identity.actorId,idempotencyKey]);if(seen.rowCount)return seen.rows[0].response;
      const archiveId=randomUUID();const sourceId=`OFFICE-${archiveId}`;const payload={card_type:body.cardType,procedure_stage:body.procedureStage,watch:body.watch,why_win:body.favorableReason??null,why_lose:body.unfavorableReason??null,case_id:body.sourceCaseId??null,created_by:identity.actorId};
      const row=await client.query(`insert into archive_item(archive_id,office_id,source_layer,source_type,source_id,title,summary,disease_id,body_part,outcome,reason_codes,reviewed,sensitivity_tier,source_payload,decision_reason,legal_citations,content_status) values($1,$2,'office','office_knowledge_card',$3,$4,$5,$6,$7,$8,$9,false,'C',$10,$11,$12,'review_pending') returning archive_id,title,content_status,reviewed`,[archiveId,identity.officeId,sourceId,body.title,body.summary,body.diseaseId??null,body.bodyPart??null,body.outcome??null,body.reasonCodes,payload,[body.favorableReason,body.unfavorableReason].filter(Boolean).join('\n\n')||null,body.legalCitations]);
      const response={item:row.rows[0]};await client.query('insert into idempotency_record(actor_id,idempotency_key,request_hash,response) values($1,$2,$3,$4)',[identity.actorId,idempotencyKey,canonicalHash({operation:'archive.office.create',body}),response]);
      await writeAudit(client,identity,request.id,'archive.office.create','archive_item',archiveId,body.cardType);return response;
    });return reply.code(201).send(result);
  });

  app.post('/v1/archive/:id/review',async(request)=>{
    const identity=requestIdentity(request);if(!['owner','reviewer'].includes(identity.role))throw new AppError(403,'FORBIDDEN','아카이브 검수 권한이 필요합니다.');const{id}=IdParam.parse(request.params);
    return withContext(identity,async(client)=>{const row=await client.query(`update archive_item set reviewed=true,content_status='human_reviewed' where archive_id=$1 and source_layer='office' and office_id=$2 returning archive_id,title,reviewed,content_status`,[id,identity.officeId]);if(!row.rowCount)throw new AppError(404,'NOT_FOUND','검수할 자체 판단 카드를 찾지 못했습니다.');await writeAudit(client,identity,request.id,'archive.office.review','archive_item',id,'human_reviewed');return{item:row.rows[0]};});
  });

  // 선택한 공개 자료의 원문을 규칙 기반으로 가져온다. AI 요약·추론은 수행하지 않는다.
  app.post('/v1/archive/:id/structure',async(request)=>{
    const identity=requestIdentity(request);requireOwner(identity);const{id}=IdParam.parse(request.params);
    const source=await withContext(identity,async(client)=>{const row=await client.query(`select archive_id,title,summary,source_type,source_url,outcome,reason_codes,decided_on,decision_order,decision_reason,legal_citations,content_status,reviewed,occupation,source_payload,nullif(source_payload->>'tenure_text','') tenure_text,nullif(source_payload->>'tenure_band','') tenure_band from archive_item where archive_id=$1 and source_layer='public'`,[id]);if(!row.rowCount)throw new AppError(404,'NOT_FOUND','원문을 가져올 공공자료를 찾지 못했습니다.');return row.rows[0];});
    if(source.source_payload?.structure_version==='source-parse-v15')return{item:presentArchiveSource(source),structure:{origin:'stored-source-fields',status:'already_available'}};
    const{parsed,origin}=await fetchParsedDecision(source);
    if(!parsed.reasoningText&&!parsed.orderText)throw new AppError(422,'VALIDATION_FAILED','원문에서 주문과 이유 영역을 찾지 못했습니다.');
    const structurePayload=archiveStructurePayload(parsed,origin);
    return withContext(identity,async(client)=>{
      const reasonCodes=[...new Set([...(source.reason_codes??[]),...parsed.reasonCodes])];
      const row=await client.query(`update archive_item set decision_order=coalesce(nullif($2,''),decision_order),decision_reason=coalesce(nullif($3,''),decision_reason),legal_citations=$4,reason_codes=$5,outcome=coalesce(outcome,$6),decided_on=coalesce($7::date,decided_on),occupation=case when nullif($9,'') is not null then $9 when coalesce(source_payload->>'structure_version','') like 'source-parse-v%' then null else occupation end,tenure_months=$10,tenure_month_values=$11,content_status=case when reviewed then 'human_reviewed' else 'source_extracted' end,source_payload=(source_payload-'tenure_text'-'tenure_band'-'work_profile'-'document_sections'-'extraction_warnings'-'major_content_text')||jsonb_strip_nulls($8::jsonb) where archive_id=$1 returning archive_id,title,summary,source_type,source_url,outcome,decided_on,decision_order,decision_reason,legal_citations,reason_codes,occupation,tenure_months,tenure_month_values,nullif(source_payload->>'tenure_text','') tenure_text,nullif(source_payload->>'tenure_band','') tenure_band,nullif(source_payload->>'structure_version','') structure_version,case when jsonb_typeof(source_payload->'document_sections')='array' then source_payload->'document_sections' else '[]'::jsonb end document_sections,case when jsonb_typeof(source_payload->'work_profile')='object' then source_payload->'work_profile' else '{}'::jsonb end work_profile,case when jsonb_typeof(source_payload->'extraction_warnings')='array' then source_payload->'extraction_warnings' else '[]'::jsonb end extraction_warnings,content_status,reviewed`,[id,parsed.orderText,parsed.reasoningText,parsed.legalCitations,reasonCodes,parsed.outcome,parsed.decidedOn,JSON.stringify(structurePayload),parsed.occupation,parsed.workProfile.tenureMonths,archiveSearchableTenureMonths(parsed.workProfile)]);
      await writeAudit(client,identity,request.id,'archive.public.structure','archive_item',id,origin);
      return{item:presentArchiveSource(row.rows[0]),structure:{origin,status:'structured'}};
    });
  });

  app.post('/v1/archive/:id/enrich',async(request)=>{
    const identity=requestIdentity(request);requireOwner(identity);const{id}=IdParam.parse(request.params);
    const source=await withContext(identity,async(client)=>{const row=await client.query(`select archive_id,title,source_type,source_url,outcome,reason_codes,decided_on,decision_order,decision_reason,legal_citations,occupation,source_payload,nullif(source_payload->>'tenure_text','') tenure_text,nullif(source_payload->>'tenure_band','') tenure_band from archive_item where archive_id=$1 and source_layer='public'`,[id]);if(!row.rowCount)throw new AppError(404,'NOT_FOUND','원문을 가져올 공공 판례를 찾지 못했습니다.');return row.rows[0];});
    let parsed:ReturnType<typeof parseArchiveDecisionHtml>;let extractionOrigin='stored-source-fields';
    if((source.decision_reason||source.decision_order)&&!canFetchArchiveDecision(source.source_url)){
      const storedWork=source.source_payload?.work_profile??{occupation:source.occupation??null,tenureText:source.tenure_text??null,tenureBand:source.tenure_band??null,tenureMonths:null,tenureKind:'unknown',occupationConfidence:'none',tenureConfidence:'none',occupationEvidence:[],tenureEvidence:[],employmentHistory:[],warnings:[]};
      const storedDisease=source.source_payload?.disease_profile??{diseaseName:source.source_payload?.disease_name??null,koreanDiseaseName:source.source_payload?.disease_name_ko??null,confidence:'none',evidence:[],candidates:[]};
      parsed={orderText:String(source.decision_order??''),reasoningText:String(source.decision_reason??''),legalCitations:source.legal_citations??[],reasonCodes:inferArchiveReasonCodes(`${source.decision_order??''} ${source.decision_reason??''}`),outcome:source.outcome??null,decidedOn:source.decided_on?koreanDate(source.decided_on):null,occupation:source.occupation??null,tenureText:source.tenure_text??null,tenureBand:source.tenure_band??null,documentType:source.source_payload?.document_type??'unknown',sections:source.source_payload?.document_sections??[],majorContentText:source.source_payload?.major_content_text??String(source.decision_reason??''),diseaseProfile:storedDisease,workProfile:storedWork,extractionWarnings:source.source_payload?.extraction_warnings??[]};
    }
    else{const fetched=await fetchParsedDecision(source);parsed=fetched.parsed;extractionOrigin=fetched.origin;}
    if(!parsed.reasoningText&&!parsed.orderText)throw new AppError(422,'VALIDATION_FAILED','원문에서 주문과 이유 영역을 찾지 못했습니다.');
    const allSegments=segmentArchiveReasoning(parsed.majorContentText||parsed.reasoningText);let contextSegments=allSegments.slice(0,72);while(JSON.stringify(contextSegments).length>42_000)contextSegments=contextSegments.slice(0,-1);
    type ExtractedFactor={code:string;direction:'favorable'|'unfavorable'|'neutral';summary:string;sourceKeys:string[];confidence:'high'|'medium'|'low'};
    type ExtractedPassage={sourceKey:string;note:string};
    const extraction=await runLocalJson<{summary:string;keywords:string[];issues:string[];occupation:string;keyPassages:ExtractedPassage[];factors:ExtractedFactor[]}>({purpose:'archive.source-grounded-extraction',system:`${localAiPolicy}\n당신은 판결·판정 원문 구조화 담당자입니다. 주문은 결론, 이유는 근거로 구분합니다. factors의 각 항목은 반드시 제공된 reason-000 형식의 sourceKeys를 하나 이상 인용해야 합니다. 원문 문단이 직접 뒷받침하지 않는 승소·기각 요인은 만들지 말고 생략합니다. code는 제공된 스키마 값만 사용하고, summary에는 당사자 실명 대신 판단 논리만 씁니다. issues에는 이 사건의 법적·의학적 쟁점을 명사구로 적습니다. occupation에는 원문에 명시된 재해자 직종만 적고 원문에 없으면 빈 문자열로 둡니다. keyPassages에는 결론을 좌우한 핵심 문단의 sourceKey와 그 문단이 중요한 이유(note)를 최대 5개 고릅니다.`,context:{title:source.title,sourceType:source.source_type,order:parsed.orderText,outcome:parsed.outcome,legalCitations:parsed.legalCitations,segments:contextSegments},schema:aiSchemas.archiveExtraction,fallback:{summary:parsed.reasoningText.slice(0,900),keywords:parsed.reasonCodes,issues:[],occupation:'',keyPassages:[],factors:[]},timeoutMs:45_000,numPredict:1100,numCtx:8192});
    const segmentMap=new Map(contextSegments.map(segment=>[segment.key,segment.text]));const allowedCodes=new Set(archiveReasonRules.map(rule=>rule.code));
    const factors=(Array.isArray(extraction.value.factors)?extraction.value.factors:[]).flatMap(factor=>{const sourceKeys=[...new Set(Array.isArray(factor.sourceKeys)?factor.sourceKeys:[])].filter(key=>segmentMap.has(key)).slice(0,4);if(!sourceKeys.length||!allowedCodes.has(factor.code as any)||!['favorable','unfavorable','neutral'].includes(factor.direction)||!String(factor.summary??'').trim())return[];return[{code:factor.code,direction:factor.direction,summary:String(factor.summary).trim().slice(0,600),sourceKeys,confidence:factor.confidence,evidence:sourceKeys.map(key=>({key,text:segmentMap.get(key)}))}];});
    const keywords=[...new Set((Array.isArray(extraction.value.keywords)?extraction.value.keywords:[]).map(value=>String(value).trim()).filter(Boolean))].slice(0,16);
    const issues=[...new Set((Array.isArray(extraction.value.issues)?extraction.value.issues:[]).map(value=>String(value).trim().slice(0,120)).filter(Boolean))].slice(0,6);
    // 직종·근무기간은 LLM 생성값으로 보충하지 않고 원문 근거가 있는 결정론적 파서 결과만 저장합니다.
    const occupation=parsed.occupation||'';
    const keyPassages=(Array.isArray(extraction.value.keyPassages)?extraction.value.keyPassages:[]).flatMap(passage=>{const key=String(passage?.sourceKey??'').trim();if(!segmentMap.has(key))return[];return[{key,note:String(passage?.note??'').trim().slice(0,300),text:segmentMap.get(key)}];}).slice(0,5);
    const extractedSummary=String(extraction.value.summary??'').trim().slice(0,1800)||parsed.reasoningText.slice(0,1800);
    const extractionPayload={extraction_version:'source-grounded-v4',extracted_at:new Date().toISOString(),extraction_provider:extraction.provider,extraction_model:extraction.model,extraction_status:extraction.status,keywords,factors,ai_summary:extractedSummary,key_passages:keyPassages,reason_segment_count:allSegments.length,occupation,tenure_text:parsed.tenureText,tenure_band:parsed.tenureBand,...(extractionOrigin==='stored-source-fields'?{}:archiveStructurePayload(parsed,extractionOrigin))};
    const result=await withContext(identity,async(client)=>{const reasonCodes=[...new Set([...(source.reason_codes??[]),...parsed.reasonCodes,...factors.map(factor=>factor.code)])];const tenureMonthValues=archiveSearchableTenureMonths(parsed.workProfile);const row=await client.query(`update archive_item set decision_order=coalesce(nullif($2,''),decision_order),decision_reason=coalesce(nullif($3,''),decision_reason),legal_citations=$4,reason_codes=$5,outcome=coalesce(outcome,$6),decided_on=coalesce($7::date,decided_on),summary=case when length(summary)<120 and $3<>'' then $8 else summary end,keywords=$10,issues=$11,occupation=case when nullif($12,'') is not null then $12 when coalesce(source_payload->>'structure_version','') like 'source-parse-v%' then null else occupation end,tenure_months=$13,tenure_month_values=$14,content_status=case when reviewed then 'human_reviewed' else 'source_extracted' end,source_payload=(source_payload-'tenure_text'-'tenure_band'-'work_profile'-'document_sections'-'extraction_warnings'-'major_content_text')||jsonb_strip_nulls($9::jsonb) where archive_id=$1 returning archive_id,title,summary,outcome,decided_on,decision_order,decision_reason,legal_citations,reason_codes,keywords,issues,occupation,tenure_months,tenure_month_values,nullif(source_payload->>'tenure_text','') tenure_text,nullif(source_payload->>'tenure_band','') tenure_band,case when jsonb_typeof(source_payload->'document_sections')='array' then source_payload->'document_sections' else '[]'::jsonb end document_sections,case when jsonb_typeof(source_payload->'work_profile')='object' then source_payload->'work_profile' else '{}'::jsonb end work_profile,case when jsonb_typeof(source_payload->'extraction_warnings')='array' then source_payload->'extraction_warnings' else '[]'::jsonb end extraction_warnings,content_status,reviewed`,[id,parsed.orderText,parsed.reasoningText,parsed.legalCitations,reasonCodes,parsed.outcome,parsed.decidedOn,extractedSummary,JSON.stringify(extractionPayload),keywords,issues,occupation,parsed.workProfile.tenureMonths,tenureMonthValues]);await writeAudit(client,identity,request.id,'archive.public.enrich','archive_item',id,`${extractionOrigin}:${extraction.status}`);return{item:{...row.rows[0],factors,keywords,ai_summary:extractedSummary,key_passages:keyPassages},extraction:{provider:extraction.provider,model:extraction.model,status:extraction.status,factorCount:factors.length,segmentCount:allSegments.length}};});return result;
  });

  // 원문 일괄 구조화: LLM 없이 주문·주장·의학·인정사실·근무이력·법조문·판단을 근거와 함께 저장한다.
  // 요약·요인·쟁점 등 LLM 해석은 개별 자료의 enrich가 담당한다.
  app.post('/v1/archive/structure-batch',async(request)=>{
    const identity=requestIdentity(request);requireOwner(identity);
    const body=z.object({limit:z.coerce.number().int().min(1).max(25).default(10),diseaseId:z.string().max(20).optional(),sourceType:z.string().max(80).optional()}).parse(request.body??{});
    const scope=await withContext(identity,async(client)=>{
      const values:unknown[]=[];const clauses=[`source_layer='public'`,`coalesce(source_payload->>'structure_version','')<>'source-parse-v15'`,`source_url is not null`,archiveStructureHostSql];
      if(body.diseaseId){values.push(body.diseaseId);clauses.push(`disease_id=$${values.length}`);}
      if(body.sourceType){values.push(body.sourceType);clauses.push(`source_type=$${values.length}`);}
      const where=clauses.join(' and ');
      const remaining=await client.query(`select count(*)::int count from archive_item where ${where}`,values);
      const rows=await client.query(`select archive_id,title,source_url,outcome,reason_codes from archive_item where ${where} order by decided_on desc nulls last,collected_at desc nulls last limit $${values.length+1}`,[...values,body.limit]);
      return{candidates:rows.rows,remaining:Number(remaining.rows[0]?.count??0)};
    });
    const failed:Array<{archiveId:string;title:string;error:string}>=[];let structured=0;
    for(const candidate of scope.candidates){
      try{
        const{parsed,origin}=await fetchParsedDecision(candidate);
        if(!parsed.reasoningText&&!parsed.orderText)throw new AppError(422,'VALIDATION_FAILED','원문에서 주문과 이유 영역을 찾지 못했습니다.');
        const structurePayload=archiveStructurePayload(parsed,origin);
        await withContext(identity,async(client)=>{
          const reasonCodes=[...new Set([...(candidate.reason_codes??[]),...parsed.reasonCodes])];
          await client.query(`update archive_item set decision_order=coalesce(nullif($2,''),decision_order),decision_reason=coalesce(nullif($3,''),decision_reason),legal_citations=$4,reason_codes=$5,outcome=coalesce(outcome,$6),decided_on=coalesce($7::date,decided_on),occupation=case when nullif($9,'') is not null then $9 when coalesce(source_payload->>'structure_version','') like 'source-parse-v%' then null else occupation end,tenure_months=$10,tenure_month_values=$11,content_status=case when reviewed then 'human_reviewed' else 'source_extracted' end,source_payload=(source_payload-'tenure_text'-'tenure_band'-'work_profile'-'document_sections'-'extraction_warnings'-'major_content_text')||jsonb_strip_nulls($8::jsonb) where archive_id=$1`,[candidate.archive_id,parsed.orderText,parsed.reasoningText,parsed.legalCitations,reasonCodes,parsed.outcome,parsed.decidedOn,JSON.stringify(structurePayload),parsed.occupation,parsed.workProfile.tenureMonths,archiveSearchableTenureMonths(parsed.workProfile)]);
          await writeAudit(client,identity,request.id,'archive.public.structure','archive_item',candidate.archive_id,origin);
        });
        structured+=1;
      }catch(error){failed.push({archiveId:candidate.archive_id,title:candidate.title,error:error instanceof Error?error.message:String(error)});}
      await new Promise(resolve=>setTimeout(resolve,250));
    }
    return{requested:scope.candidates.length,structured,failed,remaining:Math.max(0,scope.remaining-structured)};
  });

  app.get('/v1/marketing', async (request) => {
    const identity = requestIdentity(request);
    return withContext(identity, async (client) => {
      const keywords = await client.query('select * from marketing_keyword order by cost desc');
      const news = await client.query('select news_id,source,title,summary,keywords,published_at,source_url,source_query,collected_at,content_idea from news_item order by published_at desc,(source_url is not null) desc limit 100');
      const banners = await client.query(`select banner_id,district,location_name,priority,status,starts_on,ends_on,monthly_cost,creative_version,inquiries,map_url
        from marketing_banner order by case status when 'posted' then 0 when 'reserved' then 1 else 2 end,priority,location_name`);
      const watches = await client.query('select watch_id,source,keyword,enabled,last_checked_at from marketing_news_watch order by source,keyword');
      const candidates = await client.query(`select c.candidate_id,c.kind,c.label,c.status,c.created_at,n.source,n.title
        from marketing_candidate c join news_item n on n.news_id=c.news_id order by c.created_at desc limit 12`);
      const summary = await client.query(`select coalesce(sum(cost),0)::int ad_cost,coalesce(sum(inquiries),0)::int inquiries,coalesce(sum(engagements),0)::int engagements,
        (select count(*)::int from marketing_banner where status in ('posted','reserved')) active_banners,
        (select count(*)::int from marketing_candidate where status='review') review_candidates from marketing_keyword`);
      const latestRun = await client.query('select status,watch_count,fetched_count,inserted_count,errors,started_at,finished_at from news_collection_run order by started_at desc limit 1');
      const sourceOptions=[...new Set([...watches.rows.map((row)=>row.source),...news.rows.map((row)=>row.source)].filter(Boolean))].sort();
      return { keywords: keywords.rows, news: news.rows, banners: banners.rows, watches: watches.rows, candidates: candidates.rows, sourceOptions,summary: summary.rows[0], latestRun: latestRun.rows[0] ?? null, canManage: identity.role === 'owner' };
    });
  });

  app.get('/v1/marketing/banner-spots',async(request)=>{
    const identity=requestIdentity(request);const query=z.object({district:z.string().trim().max(80).default('구로구'),limit:z.coerce.number().int().min(3).max(300).default(120)}).parse(request.query);
    return withContext(identity,async(client)=>{const district=query.district||'구로구';const rows=await client.query(`select spot_id,name,sido,sigungu,address,latitude,longitude,price_krw,faces,usage,institution,telephone,data_as_of,source_url,
        (coalesce(least(faces,6),0)*0.15 + case when price_krw between 1 and 80000 then 0.25 else 0 end + case when data_as_of is null or data_as_of<current_date-180 then 0 else 0.2 end) score
        from banner_spot where (sigungu ilike $1 or sido ilike $1 or name ilike $1 or address ilike $1) order by score desc,faces desc nulls last,price_krw nulls last limit $2`,[`%${district}%`,query.limit]);
      const items=rows.rows.map((row,index)=>({...row,rank:index<3?['1순위','예비 A','예비 B'][index]:null,roadview_url:`https://map.kakao.com/link/roadview/${row.latitude},${row.longitude}`,
        reason:`상업용 ${row.faces??'면수 미입력'}${row.price_krw?` · ${Number(row.price_krw).toLocaleString('ko-KR')}원`: ' · 가격 확인 필요'} · ${row.institution??'관리기관 확인 필요'}`}));
      return{district,total:items.length,items,dataSource:'공공데이터포털 전국현수막게시대시설표준데이터',caution:'목록에 없는 지역은 0곳이 아니라 표준데이터 미제공일 수 있습니다.'};});
  });

  app.post('/v1/marketing/news/search',async(request)=>{
    const identity=requestIdentity(request);const body=z.object({keyword:z.string().trim().min(2).max(80),source:z.string().trim().max(80).optional()}).parse(request.body);
    const watch={watchId:randomUUID(),source:body.source||'',keyword:body.keyword};const collected=await collectNewsForWatches([watch]);
    if(!collected.items.length&&collected.errors.length)throw new AppError(502,'DEPENDENCY_UNAVAILABLE','뉴스 수집 서버에 연결하지 못했습니다. 인터넷 연결을 확인하고 잠시 후 다시 시도해 주세요.',true);
    return withContext(identity,async(client)=>{const saved=[];for(const item of collected.items.slice(0,40)){
        const result=await saveCollectedNews(client,item);saved.push(result.row);}
      return{items:saved,errors:collected.errors,query:{keyword:body.keyword,source:body.source??'전체'},provider:'Google 뉴스 RSS',searchedAt:new Date().toISOString()};});
  });

  app.post('/v1/marketing/watches', async (request, reply) => {
    const identity = requestIdentity(request); requireOwner(identity);
    const body = MarketingWatchSchema.parse(request.body);
    const idempotencyKey = IdempotencyHeader.parse(request.headers['idempotency-key']);
    const response = await withContext(identity, async (client) => {
      const seen = await client.query('select response from idempotency_record where actor_id=$1 and idempotency_key=$2', [identity.actorId,idempotencyKey]);
      if (seen.rowCount) return seen.rows[0].response;
      const row = await client.query(`insert into marketing_news_watch(office_id,source,keyword,created_by)
        values($1,$2,$3,$4) on conflict(office_id,source,keyword) do update set enabled=true
        returning watch_id,source,keyword,enabled,last_checked_at`, [identity.officeId,body.source,body.keyword,identity.actorId]);
      const result = { watch: row.rows[0] };
      await client.query('insert into idempotency_record(actor_id,idempotency_key,request_hash,response) values($1,$2,$3,$4)', [identity.actorId,idempotencyKey,canonicalHash({operation:'marketing.watch.create',body}),result]);
      await writeAudit(client,identity,request.id,'marketing.watch.create','marketing_news_watch',row.rows[0].watch_id,`${body.source}:${body.keyword}`);
      return result;
    });
    return reply.code(201).send(response);
  });

  app.post('/v1/marketing/candidates', async (request, reply) => {
    const identity = requestIdentity(request);
    const body = MarketingCandidateSchema.parse(request.body);
    const idempotencyKey = IdempotencyHeader.parse(request.headers['idempotency-key']);
    const response = await withContext(identity, async (client) => {
      const seen = await client.query('select response from idempotency_record where actor_id=$1 and idempotency_key=$2', [identity.actorId,idempotencyKey]);
      if (seen.rowCount) return seen.rows[0].response;
      const row = await client.query(`with inserted as (
          insert into marketing_candidate(office_id,kind,news_id,label,created_by)
          values($1,$2,$3,$4,$5) on conflict(office_id,kind,news_id,label) do nothing
          returning candidate_id,kind,label,status
        ) select * from inserted union all
        select candidate_id,kind,label,status from marketing_candidate
        where office_id=$1 and kind=$2 and news_id=$3 and label=$4 limit 1`, [identity.officeId,body.kind,body.newsId,body.label,identity.actorId]);
      const result = { candidate: row.rows[0] };
      await client.query('insert into idempotency_record(actor_id,idempotency_key,request_hash,response) values($1,$2,$3,$4)', [identity.actorId,idempotencyKey,canonicalHash({operation:'marketing.candidate.create',body}),result]);
      await writeAudit(client,identity,request.id,'marketing.candidate.create','marketing_candidate',row.rows[0].candidate_id,body.kind);
      return result;
    });
    return reply.code(201).send(response);
  });

  app.post('/v1/marketing/news/refresh', async (request) => {
    const identity = requestIdentity(request); requireOwner(identity);
    const watches = await withContext(identity, async (client) => (await client.query(`select watch_id,source,keyword from marketing_news_watch where enabled order by created_at`)).rows);
    if (!watches.length) throw new AppError(409, 'CONFLICT', '먼저 뉴스사·기관과 검색 키워드를 등록해 주세요.');
    const startedAt = new Date();
    const collected = await collectNewsForWatches(watches.map((row) => ({ watchId: row.watch_id, source: row.source, keyword: row.keyword })));
    if (!collected.items.length && collected.errors.length === watches.length) throw new AppError(502, 'DEPENDENCY_UNAVAILABLE', '뉴스 수집에 모두 실패했습니다. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.', true);
    return withContext(identity, async (client) => {
      let inserted = 0;
      for (const item of collected.items) {
        const saved=await saveCollectedNews(client,item);
        inserted += saved.inserted ? 1 : 0;
      }
      await client.query('update marketing_news_watch set last_checked_at=now() where enabled');
      const status = collected.errors.length ? 'partial' : 'completed';
      const run = await client.query(`insert into news_collection_run(office_id,status,watch_count,fetched_count,inserted_count,errors,requested_by,started_at)
        values($1,$2,$3,$4,$5,$6,$7,$8) returning run_id,status,watch_count,fetched_count,inserted_count,errors,started_at,finished_at`,
        [identity.officeId,status,watches.length,collected.items.length,inserted,JSON.stringify(collected.errors),identity.actorId,startedAt]);
      await writeAudit(client,identity,request.id,'marketing.news.refresh','news_collection_run',run.rows[0].run_id,`fetched=${collected.items.length};inserted=${inserted}`);
      return run.rows[0];
    });
  });

  app.get('/v1/analytics', async (request) => {
    const identity = requestIdentity(request);
    return withContext(identity, async (client) => {
      const funnel = await client.query(`select count(*)::int inquiries,count(*) filter(where status in ('consulted','engagement_review','converted'))::int consulted,
        count(*) filter(where status='converted')::int converted from inquiry`);
      const stages = await client.query('select stage,count(*)::int count from case_record where closed_at is null group by stage order by count desc');
      const sources = await client.query(`select source,count(*)::int inquiries,count(*) filter(where status='converted')::int converted from inquiry group by source order by inquiries desc`);
      return { funnel: funnel.rows[0], stages: stages.rows, sources: sources.rows };
    });
  });

  app.get('/v1/analytics/revenue', async (request) => {
    const identity = requestIdentity(request); requireOwner(identity);
    return withContext(identity, async (client) => {
      const summary = await client.query(`select coalesce(sum(amount) filter(where kind='invoice'),0)::int billed,
        coalesce(sum(amount) filter(where kind='receipt' and status='paid'),0)::int received,
        coalesce(sum(amount) filter(where status in ('due','overdue')),0)::int outstanding,
        coalesce(sum(amount) filter(where status='overdue'),0)::int overdue from payment_record`);
      const monthly = await client.query(`select to_char(coalesce(paid_on,due_on),'YYYY-MM') period,
        coalesce(sum(amount) filter(where kind='invoice'),0)::int billed,coalesce(sum(amount) filter(where kind='receipt'),0)::int received
        from payment_record where coalesce(paid_on,due_on) is not null group by 1 order by 1`);
      const items = await client.query(`select p.payment_id,p.kind,p.amount,p.due_on,p.paid_on,p.status,p.method,p.memo,c.title,
        cu.customer_id,cu.display_alias,cu.phone_last4,cu.legal_name_enc customer_name_enc,cu.phone_enc customer_phone_enc
        from payment_record p join case_record c on c.case_id=p.case_id join customer cu on cu.customer_id=c.customer_id
        order by coalesce(p.paid_on,p.due_on) desc nulls last limit 30`);
      return { summary: summary.rows[0], monthly: monthly.rows, items: items.rows.map((row) => presentCustomer(identity, row)) };
    });
  });

  app.get('/v1/analytics/cases', async (request) => {
    const identity = requestIdentity(request);
    return withContext(identity, async (client) => {
      const stages = await client.query('select stage,count(*)::int count from case_record where closed_at is null group by stage order by count desc');
      const diseases = await client.query('select disease_id,count(*)::int count,count(*)::int active from case_record where closed_at is null group by disease_id order by count desc');
      const workload = await client.query(`select a.display_name owner,count(*)::int cases,count(*) filter(where c.due_at < now()+interval '2 days' and c.closed_at is null)::int urgent
        from case_record c join actor a on a.actor_id=c.assigned_actor_id where c.closed_at is null group by a.display_name order by cases desc`);
      return { stages: stages.rows, diseases: diseases.rows, workload: workload.rows };
    });
  });

  app.post('/v1/ai/daily-briefing',async(request)=>{
    const identity=requestIdentity(request);return withContext(identity,async(client)=>{const counts=await client.query(`select
      (select count(*)::int from inquiry where status='new') new_inquiries,
      (select count(*)::int from inquiry where next_contact_at<now() and status not in ('converted','closed','not_engaged')) overdue_contacts,
      (select count(*)::int from case_record where due_at<now()+interval '2 days' and closed_at is null) urgent_cases`);
      const tasks=await client.query(`select case_id,next_action,due_at,disease_id from case_record where closed_at is null order by due_at nulls last limit 5`);const context={date:koreanDate(),counts:counts.rows[0],tasks:tasks.rows.map((row,index)=>({priority:index+1,nextAction:row.next_action,dueAt:row.due_at,diseaseId:row.disease_id}))};
      const fallback={headline:`새 문의 ${counts.rows[0].new_inquiries}건 · 회신 지연 ${counts.rows[0].overdue_contacts}건 · 48시간 내 사건 ${counts.rows[0].urgent_cases}건을 확인하세요.`,priorities:tasks.rows.slice(0,3).map((row)=>row.next_action??'사건 다음 행동 확인'),caution:'기한과 회신 시각은 담당자가 원장을 다시 확인해야 합니다.'};
      const ai=await runLocalJson({purpose:'daily_briefing',system:`${localAiPolicy} 오늘 할 일을 구체적인 한 문장과 최대 3개 우선순위로 정리하세요. 내부 ID나 영문 코드는 출력하지 마세요.`,context,schema:aiSchemas.briefing,fallback});
      const saved=await client.query(`insert into ai_run(office_id,actor_id,device_id,purpose,provider,model,prompt_hash,source_refs,result,status) values($1,$2,$3,'daily_briefing',$4,$5,$6,$7,$8,$9) returning ai_run_id,created_at`,[identity.officeId,identity.actorId,identity.deviceId,ai.provider,ai.model,ai.promptHash,JSON.stringify(tasks.rows.map((row)=>({type:'case',id:row.case_id}))),JSON.stringify(ai.value),ai.status]);
      return{...ai.value,...saved.rows[0],provider:ai.provider,model:ai.model,status:ai.status};});
  });

  app.post('/v1/ai/cases/:id',async(request)=>{
    const identity=requestIdentity(request);const{id}=IdParam.parse(request.params);if(!canRevealOperationalPii(identity))throw new AppError(403,'FORBIDDEN','사건 분석은 사무실 또는 승인 VPN에서만 실행할 수 있습니다.');
    return withContext(identity,async(client)=>{const row=await client.query(`select case_id,disease_id,stage,next_action,due_at,facts,intake_facts_enc from case_record where case_id=$1`,[id]);if(!row.rowCount)throw new AppError(404,'NOT_FOUND','사건을 찾을 수 없습니다.');
      const item=row.rows[0];const intake=item.intake_facts_enc?JSON.parse(decryptField(config.aLayerKey,item.intake_facts_enc,`${identity.officeId}|case|intake_facts|${id}`)):{};const facts={...(item.facts??{}),...intake};
      const form=await client.query(`select schema_id,version,definition from form_schema where office_id=$1 and status='published' and definition->>'diseaseId'=$2 order by version desc limit 1`,[identity.officeId,item.disease_id]);let formValues:Record<string,unknown>={};
      if(form.rowCount){const saved=await client.query(`select submission_id,payload_enc from case_form_submission where case_id=$1 and schema_id=$2 order by created_at desc limit 1`,[id,form.rows[0].schema_id]);if(saved.rowCount)formValues=JSON.parse(decryptField(config.aLayerKey,saved.rows[0].payload_enc,`${identity.officeId}|case_form_submission|payload|${saved.rows[0].submission_id}`));}
      const criteria=buildCaseCriteria(facts,formValues);const allowedOutcomes=['승인','인정','일부인정','변경인정','취소','일부취소','불인정','기각','각하'];const favorableOutcomes=['승인','인정','일부인정','변경인정','취소','일부취소'];const targetStage=String(formValues['assessment.target_stage']??'최초 신청');const stageSourceTypes=archiveSourceTypesForStage(targetStage);
      const countComparable=async(sql:string,params:unknown[])=>{const result=await client.query(sql,params);return{total:Number(result.rows[0]?.total??0),positive:Number(result.rows[0]?.positive??0)};};
      let comparable={total:0,positive:0};let scope='';let scopePenalty=0;
      if(facts.body_part){comparable=await countComparable(`select count(*)::int total,count(*) filter(where outcome=any($6::text[]))::int positive from archive_item where (source_layer='public' or office_id=$1) and reviewed=true and disease_id=$2 and body_part=$3 and source_type=any($4::text[]) and outcome=any($5::text[])`,[identity.officeId,item.disease_id,facts.body_part,stageSourceTypes,allowedOutcomes,favorableOutcomes]);if(comparable.total>=12)scope=`${targetStage} · ${item.disease_id} · ${facts.body_part} 검수 사례`;}
      if(!scope){comparable=await countComparable(`select count(*)::int total,count(*) filter(where outcome=any($5::text[]))::int positive from archive_item where (source_layer='public' or office_id=$1) and reviewed=true and disease_id=$2 and source_type=any($3::text[]) and outcome=any($4::text[])`,[identity.officeId,item.disease_id,stageSourceTypes,allowedOutcomes,favorableOutcomes]);if(comparable.total>=20){scope=`${targetStage} · ${item.disease_id} 질환 검수 사례`;scopePenalty=0.03;}}
      if(!scope){comparable=await countComparable(`select count(*)::int total,count(*) filter(where outcome=any($4::text[]))::int positive from archive_item where (source_layer='public' or office_id=$1) and reviewed=true and source_type=any($2::text[]) and outcome=any($3::text[])`,[identity.officeId,stageSourceTypes,allowedOutcomes,favorableOutcomes]);scope=`${targetStage} 전체 질환 검수 사례(질환 표본 부족)`;scopePenalty=comparable.total>=20?0.08:0.14;}
      const archive=await client.query(`select archive_id,title,summary,outcome,reason_codes,source_url,source_type,case_no,decided_on,court,decision_reason,legal_citations,content_status,source_payload from archive_item where (source_layer='public' or office_id=$1) and disease_id=$2 and reviewed=true and source_type=any($4::text[]) order by (body_part=$3) desc,decided_on desc nulls last limit 12`,[identity.officeId,item.disease_id,facts.body_part??null,stageSourceTypes]);
      const presentEvidence=(value:string)=>scanPii(value).safe?value:`${value.split(':')[0]}: [직접식별정보 포함으로 AI 입력 제외]`;const projectedCriteria=criteria.map((criterion)=>({criterionId:criterion.criterionId,label:criterion.label,question:criterion.question,humanDirection:criterion.humanDirection,documented:criterion.documented,evidence:criterion.evidence.map(presentEvidence)}));
      const safeArchiveText=(value:unknown,max=900)=>{const text=String(value??'').trim();if(!text)return'';return scanPii(text).safe?text.slice(0,max):'[직접식별정보 포함으로 AI 입력 제외]'};
      const projectedArchive=archive.rows.slice(0,5).map((record)=>{const payload=record.source_payload&&typeof record.source_payload==='object'?record.source_payload:{};return{archiveId:record.archive_id,title:safeArchiveText(record.title,200),summary:safeArchiveText(record.summary,650),outcome:record.outcome,reasonCodes:record.reason_codes,reviewedSourceExtract:{reasoning:safeArchiveText(record.decision_reason,900),legalCitations:Array.isArray(record.legal_citations)?record.legal_citations.slice(0,12):[],favorableReason:safeArchiveText(payload.why_win),unfavorableReason:safeArchiveText(payload.why_lose),intakeWatch:safeArchiveText(payload.watch,400),conditions:Array.isArray(payload.conditions)?payload.conditions.map((value:unknown)=>safeArchiveText(value,300)).filter(Boolean).slice(0,8):[]}}});
      const context={case:{diseaseId:item.disease_id,stage:item.stage,nextAction:item.next_action,dueAt:item.due_at,targetStage},criteria:projectedCriteria,archive:projectedArchive};
      const analysisInputHash=canonicalHash({caseId:id,case:item.disease_id,stage:item.stage,nextAction:item.next_action,dueAt:item.due_at,targetStage,criteria:projectedCriteria,archive:projectedArchive,comparable,scope,scopePenalty,formSchema:form.rows[0]?`${form.rows[0].schema_id}@${form.rows[0].version}`:null,modelVersion:CASE_ASSESSMENT_MODEL_VERSION});
      const cached=await client.query(`select assessment_id,assessment_enc from case_outcome_assessment where case_id=$1 and input_hash=$2 and model_version=$3 order by created_at desc limit 1`,[id,analysisInputHash,CASE_ASSESSMENT_MODEL_VERSION]);
      if(cached.rowCount){const value=JSON.parse(decryptField(config.aLayerKey,cached.rows[0].assessment_enc,`${identity.officeId}|case_outcome_assessment|assessment|${cached.rows[0].assessment_id}`));return{...value,cached:true};}
      const archiveFallbackNote=(record:any)=>{const payload=record.source_payload&&typeof record.source_payload==='object'?record.source_payload:{};return[safeArchiveText(payload.watch,180),safeArchiveText(payload.why_win||payload.why_lose,260),safeArchiveText(record.decision_reason,320),safeArchiveText(record.summary,220)].filter(Boolean).join(' · ').slice(0,600)};
      const fallback={summary:`${item.disease_id} 사건의 ${item.stage} 단계에서 기록된 근거와 관련 사례를 함께 검토했습니다.`,missingFacts:criteria.filter((criterion)=>!criterion.documented).slice(0,5).map((criterion)=>`${criterion.label}: ${criterion.question}`),nextSteps:[item.next_action??'다음 행동을 지정하세요.','검수된 원문 추출의 유리·불리 사유와 현재 사건 증빙을 항목별로 대조하세요.'],factorFindings:criteria.filter((criterion)=>criterion.documented).map((criterion)=>({criterionId:criterion.criterionId,direction:criterion.humanDirection,finding:criterion.humanDirection==='unknown'?'자료는 있으나 담당자의 유·불리 판단이 필요합니다.':'담당자가 입력한 판단 방향을 적용했습니다.',sourceKeys:criterion.evidence.map((value)=>value.split(':')[0]!).slice(0,4),archiveIds:[]})),archiveNotes:archive.rows.slice(0,4).map((record)=>({archiveId:record.archive_id,note:archiveFallbackNote(record)})),warning:'현재 자료와 검수된 원문 추출로 만든 검토 초안이며 담당자가 원문과 증빙을 확인해야 합니다.'};
      const ai=await runLocalJson({purpose:'case_assist',system:`${localAiPolicy} 업무상 재해 판단은 업무·노출의 강도와 기간, 발병·악화의 시간 관계, 객관적 의학자료, 현장·동료 자료, 업무 외 원인, 질병별 인정기준을 나누어 검토하세요. archive.reviewedSourceExtract는 사람 검수를 거친 원문 판단 사유와 착수 확인점입니다. 현재 사건과 일치하는 점과 다른 점을 구분해 archiveNotes에 쓰세요. factorFindings는 제공된 criterionId만, sourceKeys는 해당 criterion의 evidence 키만, archiveIds와 archiveNotes.archiveId는 제공된 값만 쓰세요. 누락자료와 실행 전략을 구분하고 숫자 확률은 출력하지 마세요. 각 문장은 짧게 쓰세요.`,context,schema:aiSchemas.caseAssist,fallback,timeoutMs:150000,numPredict:2000,numCtx:8192});
      const archiveIds=new Set(archive.rows.map((record)=>String(record.archive_id)));const allowedDirections=new Set<FactorDirection>(['favorable','neutral','unfavorable','unknown']);const rawFindings=Array.isArray(ai.value.factorFindings)?ai.value.factorFindings:[];
      const aiFactors:AiFactor[]=rawFindings.flatMap((factor:any)=>{const criterion=criteria.find((candidate)=>candidate.criterionId===factor?.criterionId);if(!criterion)return[];const presentKeys=new Set(criterion.evidence.map((value)=>value.split(':')[0]!));return[{criterionId:criterion.criterionId,direction:allowedDirections.has(factor.direction)?factor.direction:'unknown',finding:String(factor.finding??'검토 근거가 없습니다.').slice(0,600),sourceKeys:Array.isArray(factor.sourceKeys)?factor.sourceKeys.filter((key:unknown)=>typeof key==='string'&&presentKeys.has(key)).slice(0,8):[],archiveIds:Array.isArray(factor.archiveIds)?factor.archiveIds.filter((archiveId:unknown)=>typeof archiveId==='string'&&archiveIds.has(archiveId)).slice(0,8):[]}];});
      const assessment=calculateOutcomeAssessment({positive:comparable.positive,total:comparable.total,scope,criteria,aiFactors,scopePenalty});const factors=assessment.factors;
      const cleanStrings=(value:unknown,max=6)=>Array.isArray(value)?value.filter((item):item is string=>typeof item==='string'&&item.trim().length>0).map((item)=>item.trim().slice(0,500)).slice(0,max):[];
      const grounded={summary:String(ai.value.summary??fallback.summary).slice(0,1200),strengths:factors.filter((factor)=>factor.direction==='favorable').map((factor)=>`${factor.label} · ${factor.finding}`).slice(0,6),weaknesses:factors.filter((factor)=>factor.direction==='unfavorable').map((factor)=>`${factor.label} · ${factor.finding}`).slice(0,6),missingFacts:[...new Set([...factors.filter((factor)=>factor.direction==='unknown').map((factor)=>`${factor.label}: ${factor.question}`),...cleanStrings(ai.value.missingFacts)])].slice(0,6),nextSteps:cleanStrings(ai.value.nextSteps),archiveNotes:(Array.isArray(ai.value.archiveNotes)?ai.value.archiveNotes:[]).filter((note:any)=>archiveIds.has(String(note?.archiveId))).map((note:any)=>({archiveId:String(note.archiveId),note:String(note.note??'').slice(0,600)})).slice(0,8),warning:String(ai.value.warning??fallback.warning).slice(0,600)};
      const refs=archive.rows.map(presentArchiveSource).map((record)=>({archiveId:record.archive_id,title:record.title,url:record.source_url,sourceType:record.source_type,caseNo:record.case_no,decidedOn:record.decided_on,court:record.court,outcome:record.outcome}));const stored={...grounded,assessment,refs,provider:ai.provider,model:ai.model,status:ai.status,diagnostic:ai.diagnostic,createdAt:new Date().toISOString()};
      const assessmentId=randomUUID();const assessmentEnc=encryptField(config.aLayerKey,JSON.stringify(stored),`${identity.officeId}|case_outcome_assessment|assessment|${assessmentId}`);
      await client.query(`insert into case_outcome_assessment(assessment_id,office_id,case_id,actor_id,device_id,model_version,target_stage,input_hash,estimate,lower_bound,upper_bound,observed_rate,sample_size,evidence_coverage,assessment_enc,source_refs)
        values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) on conflict(office_id,case_id,input_hash,model_version) do nothing`,[assessmentId,identity.officeId,id,identity.actorId,identity.deviceId,assessment.modelVersion,targetStage.slice(0,80),analysisInputHash,assessment.estimate,assessment.lower,assessment.upper,assessment.observedRate,assessment.sampleSize,assessment.evidenceCoverage,assessmentEnc,JSON.stringify(refs)]);
      const runMetadata={assessmentId,modelVersion:assessment.modelVersion,targetStage,encryptedResult:true};
      await client.query(`insert into ai_run(office_id,actor_id,device_id,purpose,provider,model,prompt_hash,source_refs,result,status) values($1,$2,$3,'case_assist',$4,$5,$6,$7,$8,$9)`,[identity.officeId,identity.actorId,identity.deviceId,ai.provider,ai.model,ai.promptHash,JSON.stringify(refs),JSON.stringify(runMetadata),ai.status]);
      await writeAudit(client,identity,request.id,'case.outcome_assessment.create','case_record',id,`${assessment.lower}-${assessment.upper};n=${assessment.sampleSize};coverage=${assessment.evidenceCoverage}`);return stored;});
  });

  app.post('/v1/ai/news-ideas',async(request)=>{
    const identity=requestIdentity(request);const body=z.object({newsIds:z.array(z.uuid()).min(1).max(12)}).parse(request.body);return withContext(identity,async(client)=>{const news=await client.query(`select news_id,source,title,summary,keywords,published_at,source_url from news_item where news_id=any($1::uuid[]) order by published_at desc`,[body.newsIds]);if(!news.rowCount)throw new AppError(404,'NOT_FOUND','분석할 뉴스를 찾을 수 없습니다.');
      const keywords=[...new Set(news.rows.flatMap((row)=>row.keywords))].slice(0,8);const fallback={keywords,ideas:news.rows.slice(0,4).map((row)=>`${row.title}에서 실무자가 확인할 기준과 준비자료 정리`),angle:'기사 요약보다 독자가 바로 확인할 수 있는 산재 절차와 준비자료를 중심으로 작성하세요.'};
      const context=news.rows.map((row)=>({newsId:row.news_id,source:row.source,title:row.title,summary:String(row.summary??'').slice(0,700),publishedAt:row.published_at}));const ai=await runLocalJson({purpose:'news_ideas',system:`${localAiPolicy} 최신 뉴스에서 마케팅 키워드와 블로그 글감을 제안하되 과장·자동 게시 문구는 만들지 마세요.`,context,schema:aiSchemas.newsIdeas,fallback,timeoutMs:150000});
      const refs=news.rows.map((row)=>({newsId:row.news_id,title:row.title,url:row.source_url}));await client.query(`insert into ai_run(office_id,actor_id,device_id,purpose,provider,model,prompt_hash,source_refs,result,status) values($1,$2,$3,'news_ideas',$4,$5,$6,$7,$8,$9)`,[identity.officeId,identity.actorId,identity.deviceId,ai.provider,ai.model,ai.promptHash,JSON.stringify(refs),JSON.stringify(ai.value),ai.status]);return{...ai.value,refs,provider:ai.provider,model:ai.model,status:ai.status};});
  });

  app.post('/v1/ai/banner-reason',async(request)=>{
    const identity=requestIdentity(request);const body=z.object({spotIds:z.array(z.uuid()).min(1).max(3)}).parse(request.body);return withContext(identity,async(client)=>{const spots=await client.query(`select spot_id,name,sido,sigungu,address,price_krw,faces,usage,institution,data_as_of from banner_spot where spot_id=any($1::uuid[])`,[body.spotIds]);if(!spots.rowCount)throw new AppError(404,'NOT_FOUND','추천할 게시대를 찾을 수 없습니다.');const first=spots.rows[0];
      const fallback={recommendedSpotId:first.spot_id,reason:`${first.name}은 상업용 게시대이며 ${first.faces??'면수 미입력'}면, ${first.price_krw?`${Number(first.price_krw).toLocaleString('ko-KR')}원`:'가격 확인 필요'}입니다.`,risks:['공공데이터의 등록일과 실제 철거 여부를 현장에서 확인하세요.','로드뷰에서 가림과 게시대 번호를 확인하세요.']};
      const ai=await runLocalJson({purpose:'banner_reason',system:`${localAiPolicy} 공개 게시대 정보만으로 1곳을 고르세요. faces는 면적이 아니라 게시 가능한 면 수입니다. 유동인구·교통량·가시성은 자료에 없으므로 추정하지 마세요.`,context:spots.rows,schema:aiSchemas.bannerReason,fallback});
      const selected=spots.rows.find((row)=>row.spot_id===ai.value.recommendedSpotId)??first;const grounded={recommendedSpotId:selected.spot_id,
        reason:`${selected.name}은 공개 원장 기준 게시 ${selected.faces??'미입력'}면, 표시 가격 ${selected.price_krw?`${Number(selected.price_krw).toLocaleString('ko-KR')}원`:'미입력'}, 관리기관 ${selected.institution??'미입력'}인 후보입니다.`,
        risks:[selected.data_as_of?`공개데이터 기준일 ${selected.data_as_of} 이후 변경 여부를 확인하세요.`:'공개데이터 기준일이 없어 현재 운영 여부를 확인하세요.','예약 가능 여부와 실제 가격은 관리기관에 확인하세요.','유동량·가림·운전자 시야는 로드뷰와 현장에서 확인하세요.']};
      await client.query(`insert into ai_run(office_id,actor_id,device_id,purpose,provider,model,prompt_hash,source_refs,result,status) values($1,$2,$3,'banner_reason',$4,$5,$6,$7,$8,$9)`,[identity.officeId,identity.actorId,identity.deviceId,ai.provider,ai.model,ai.promptHash,JSON.stringify(spots.rows.map((row)=>({spotId:row.spot_id}))),JSON.stringify(grounded),ai.status]);return{...grounded,provider:ai.provider,model:ai.model,status:ai.status};});
  });

  app.get('/v1/exports',async(request)=>{
    const identity=requestIdentity(request);const exportFilter=z.string().max(1600).optional();const query=z.object({scope:z.enum(['archive','cases']),format:z.enum(['csv','xlsx']),q:z.string().max(120).default(''),dataset:z.enum(['all','public','office']).default('all'),diseaseId:exportFilter,layer:z.enum(['public','office']).optional(),stage:exportFilter,sourceType:exportFilter,sourceSite:exportFilter,outcome:exportFilter,reviewed:z.enum(['true','false']).optional(),bodyPart:exportFilter,tenureBand:exportFilter,benefitType:exportFilter,contentStatus:exportFilter,cardType:exportFilter}).parse(request.query);const today=koreanDate();
    return withContext(identity,async(client)=>{
      if(query.scope==='archive'){
        const archiveStageSql=`case when source_layer='office' then coalesce(nullif(source_payload->>'procedure_stage',''),'사건 운영') when source_type in ('jilbyung','comwel_jilbyung_web','판정례') then '질병판정' when source_type in ('simsa','comwel_simsa_web') then '심사' when source_type in ('jaesim','law_iaciac') then '재심사' when source_type in ('law_prec','law_prec_comwel','comwel_court_web','판례') then '행정소송' else '기타 자료' end`;
        const values:any[]=[identity.officeId];const where=[`(source_layer='public' or office_id=$1)`];const addList=(value:unknown,sql:(position:number)=>string)=>{const items=parseArchiveMultiValue(value);if(items.length){values.push(items);where.push(sql(values.length));}};
        const rawNormalizedQuery=query.q.trim().replaceAll('어꺠','어깨').replaceAll('어께','어깨');const tenureQuery=parseArchiveTenureQuery(rawNormalizedQuery);const normalizedQuery=tenureQuery?.residualQuery??rawNormalizedQuery;if(normalizedQuery){values.push(normalizedQuery);const queryIndex=values.length;values.push(`%${normalizedQuery.replace(/[\\%_]/g,'\\$&')}%`);const likeIndex=values.length;where.push(`(archive_content_search @@ plainto_tsquery('simple',$${queryIndex}) or title ilike $${likeIndex} escape '\\' or summary ilike $${likeIndex} escape '\\' or coalesce(case_no,'') ilike $${likeIndex} escape '\\' or coalesce(body_part,'') ilike $${likeIndex} escape '\\' or coalesce(occupation,'') ilike $${likeIndex} escape '\\' or coalesce(source_payload->>'tenure_band','') ilike $${likeIndex} escape '\\')`);}if(tenureQuery){values.push(Array.from({length:tenureQuery.maxMonths-tenureQuery.minMonths+1},(_,index)=>tenureQuery.minMonths+index));where.push(`tenure_month_values && $${values.length}::integer[]`);}
        const dataset=query.dataset==='all'?(query.layer??'all'):query.dataset;if(dataset!=='all'){values.push(dataset);where.push(`source_layer=$${values.length}`);}
        addList(query.diseaseId,index=>`disease_id=any($${index}::text[])`);addList(query.stage,index=>`${archiveStageSql}=any($${index}::text[])`);addList(query.sourceType,index=>`source_type=any($${index}::text[])`);addList(query.sourceSite,index=>`${archiveSourceSiteSql}=any($${index}::text[])`);addList(query.outcome,index=>`outcome=any($${index}::text[])`);if(query.reviewed){values.push(query.reviewed==='true');where.push(`reviewed=$${values.length}`);}addList(query.bodyPart,index=>`body_part=any($${index}::text[])`);addList(query.tenureBand,index=>`source_payload->>'tenure_band'=any($${index}::text[])`);addList(query.benefitType,index=>`benefit_type=any($${index}::text[])`);addList(query.contentStatus,index=>`content_status=any($${index}::text[])`);addList(query.cardType,index=>`source_payload->>'card_type'=any($${index}::text[])`);
        const data=await client.query(`select source_layer,source_type,source_id,case_no,title,source_payload->>'source_title' source_title,source_payload->>'disease_name' disease_name,source_payload->>'disease_name_ko' disease_name_ko,source_payload->>'disease_type' disease_type,source_payload->>'disease_group' disease_group,source_payload->>'claimant_name_status' claimant_name_status,source_payload->'disease_profile'->'evidence' disease_evidence,summary,disease_id,body_part,outcome,array_to_string(reason_codes,'|') reason_codes,decided_on,court,benefit_type,occupation,source_payload->>'tenure_text' tenure_text,tenure_months,array_to_string(tenure_month_values,'|') tenure_month_values,source_payload->>'tenure_band' tenure_band,source_payload->'work_profile'->'occupationEvidence' occupation_evidence,source_payload->'work_profile'->'tenureEvidence' tenure_evidence,source_payload->'work_profile'->'tenureCandidates' tenure_candidates,decision_order,decision_reason,source_payload->>'major_content_text' major_content_text,array_to_string(legal_citations,'|') legal_citations,content_status,source_payload->>'structure_version' structure_version,source_payload->>'fetch_status' fetch_status,source_payload->>'source_http_status' source_http_status,array_to_string(array(select jsonb_array_elements_text(case when jsonb_typeof(source_payload->'extraction_warnings')='array' then source_payload->'extraction_warnings' else '[]'::jsonb end)),'|') extraction_warnings,source_payload->>'card_type' card_type,source_payload->>'procedure_stage' procedure_stage,source_url,license,reviewed from archive_item where ${where.join(' and ')} order by reviewed desc,(decision_reason is not null) desc,decided_on desc nulls last,title`,values);
        const headers=['출처층','자료종류','출처ID','사건번호','표시 제목','원출처 제목','신청 상병','한국어 상병명','상병 분류','상병 그룹','상병명 원문근거','성명 공개 상태','요약','재해유형','재해유형 코드','부위','결과','판단코드','결정일','기관·법원','급여종류','직종','직종 원문근거','대표 근무기간','대표 근무개월','모든 근무기간 후보(개월)','근속구간','대표 근무기간 원문근거','모든 검색 근무기간 원문근거','주문·결론','판결·판정 이유','원문 주요내용','관련 법률 조항','본문 상태','구조화 버전','원문 수집 상태','원문 HTTP 상태','추출 경고','자체 카드 유형','절차 단계','원문링크','라이선스','검수완료'];const rows=data.rows.map(presentArchiveSource).map(row=>({'출처층':row.source_layer,'자료종류':row.source_type,'출처ID':row.source_id,'사건번호':row.case_no,'표시 제목':row.title,'원출처 제목':row.source_title,'신청 상병':row.disease_name,'한국어 상병명':row.disease_name_ko,'상병 분류':row.disease_type,'상병 그룹':row.disease_group,'상병명 원문근거':formatArchiveEvidenceForExport(row.disease_evidence),'성명 공개 상태':row.claimant_name_status==='redacted_by_official_source'?'공식 공개 원문에서 비식별':row.claimant_name_status,'요약':row.summary,'재해유형':archiveDiseaseLabel(row.disease_id),'재해유형 코드':row.disease_id,'부위':row.body_part,'결과':row.outcome,'판단코드':row.reason_codes,'결정일':row.decided_on,'기관·법원':row.court,'급여종류':row.benefit_type,'직종':row.occupation,'직종 원문근거':formatArchiveEvidenceForExport(row.occupation_evidence),'대표 근무기간':row.tenure_text,'대표 근무개월':row.tenure_months,'모든 근무기간 후보(개월)':row.tenure_month_values,'근속구간':row.tenure_band,'대표 근무기간 원문근거':formatArchiveEvidenceForExport(row.tenure_evidence),'모든 검색 근무기간 원문근거':formatArchiveTenureEvidenceForExport(row.tenure_candidates),'주문·결론':row.decision_order,'판결·판정 이유':row.decision_reason,'원문 주요내용':row.major_content_text,'관련 법률 조항':row.legal_citations,'본문 상태':row.content_status,'구조화 버전':row.structure_version,'원문 수집 상태':row.fetch_status,'원문 HTTP 상태':row.source_http_status,'추출 경고':row.extraction_warnings,'자체 카드 유형':row.card_type,'절차 단계':row.procedure_stage,'원문링크':row.source_url,'라이선스':row.license,'검수완료':row.reviewed}));
        const bytes=query.format==='csv'?toCsv(rows,headers):toWorkbook([{name:'통합 아카이브',rows,headers}]);return exportPayload(`치유_아카이브_${today}.${query.format}`,query.format==='csv'?'text/csv;charset=utf-8':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',bytes);
      }
      requireOwner(identity);const data=await client.query(`select c.case_id,c.title,c.disease_id,c.stage,c.facts,to_char(c.agreement_at at time zone 'Asia/Seoul','YYYY-MM-DD') agreement_date,to_char(c.intake_at at time zone 'Asia/Seoul','YYYY-MM-DD') intake_date,cu.customer_id,cu.display_alias,cu.phone_last4,cu.legal_name_enc customer_name_enc,cu.phone_enc customer_phone_enc,
        fs.schema_id,fs.payload_enc,fs.submission_id,f.definition from case_record c join customer cu on cu.customer_id=c.customer_id left join lateral(select * from case_form_submission s where s.case_id=c.case_id order by s.created_at desc limit 1) fs on true left join form_schema f on f.office_id=c.office_id and f.schema_id=fs.schema_id and f.version=fs.schema_version where c.closed_at is null order by c.created_at`,[]);
      if(query.format==='csv'){const headers=['사건ID','재해유형','진행상황','약정일자','접수일자'];const rows=data.rows.map((row)=>({'사건ID':row.case_id,'재해유형':row.disease_id,'진행상황':row.stage,'약정일자':row.agreement_date,'접수일자':row.intake_date}));return exportPayload(`치유_사건분석_${today}.csv`,'text/csv;charset=utf-8',toCsv(rows,headers));}
      const grouped=new Map<string,{rows:Record<string,unknown>[];headers:string[]}>();for(const row of data.rows){const shown=presentCustomer(identity,row);const definition=row.definition as {sourceSheet?:string;fields?:Array<any>}|null;const sheet=definition?.sourceSheet??String(row.facts?.source_sheet??'기타');const values=row.payload_enc?JSON.parse(decryptField(config.aLayerKey,row.payload_enc,`${identity.officeId}|case_form_submission|payload|${row.submission_id}`)):{};const sourceHeaders:string[]=Array.isArray(row.facts?.source_headers)?row.facts.source_headers.filter((header:unknown):header is string=>typeof header==='string'&&header.trim().length>0).map((header:string)=>header.trim()):[];const findHeader=(header:string)=>sourceHeaders.find((candidate:string)=>canonicalLegacyHeader(candidate,sheet)===canonicalLegacyHeader(header,sheet))??header;const titleHeader=sheet==='직업성 암'?'사건명':'사건종류';const headers=sourceHeaders.length?sourceHeaders:['성명','연락처',titleHeader,'약정일자','접수일자','진행상황'];const output:Record<string,unknown>=Object.fromEntries(headers.map((header)=>[header,'']));const setFallback=(header:string,value:unknown)=>{const target=findHeader(header);if(Object.prototype.hasOwnProperty.call(output,target)||!sourceHeaders.length)output[target]=value??'';};
        setFallback('성명',shown.display_name);setFallback('재해자명',shown.display_name);setFallback('연락처',shown.phone_display);setFallback('약정일자',row.agreement_date);setFallback('접수일자',row.intake_date);setFallback('진행상황',row.stage);setFallback(titleHeader,row.title);
        for(const field of definition?.fields??[])if(field.sensitivityTier!=='B1'&&field.sensitivityTier!=='B2'){const value=values[field.fieldKey]??'';for(const sourceHeader of legacySourceHeaders(field)){const target=findHeader(sourceHeader);if(Object.prototype.hasOwnProperty.call(output,target)||(!sourceHeaders.length&&value)){output[target]=value;break;}}}
        const previous=grouped.get(sheet)??{rows:[],headers:[]};previous.rows.push(output);previous.headers=[...new Set([...previous.headers,...Object.keys(output)])];grouped.set(sheet,previous);}
      const sheets=[...grouped.entries()].map(([name,group])=>({name,rows:group.rows,headers:group.headers}));return exportPayload(`치유_사건원장_${today}.xlsx`,'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',toWorkbook(sheets));
    });
  });

  app.get('/v1/forms', async (request) => {
    const identity = requestIdentity(request);
    return withContext(identity, async (client) => ({ items: (await client.query('select schema_id,version,title,status,definition,created_at from form_schema order by schema_id,version desc')).rows }));
  });

  app.get('/v1/imports', async (request) => {
    const identity = requestIdentity(request); requireOwner(identity);
    return withContext(identity, async (client) => ({ items: (await client.query(`select b.batch_id,b.filename,b.status,b.total_rows,b.ready_rows,b.invalid_rows,b.file_format,b.mapping_profile,b.sheet_summary,b.created_at,b.committed_at,
      coalesce((select jsonb_build_object('created',count(*) filter(where archive_projection_status='review_pending'),'notReady',count(*) filter(where archive_projection_status='not_ready'),'blockedPii',count(*) filter(where archive_projection_status='blocked_pii'),'noForm',count(*) filter(where archive_projection_status='no_form')) from import_row where batch_id=b.batch_id),'{}'::jsonb) archive_projection,
      coalesce((select jsonb_agg(preview order by sheet_name,row_number) from (select preview,sheet_name,row_number from import_row where batch_id=b.batch_id order by sheet_name,row_number limit 8) p),'[]'::jsonb) preview
      from import_batch b order by b.created_at desc limit 30`)).rows }));
  });

  app.post('/v1/imports/stage', async (request, reply) => {
    const identity = requestIdentity(request); requireOwner(identity);
    const body = z.object({ filename: z.string().min(1).max(180).refine((name) => /\.(csv|xlsx)$/i.test(name), 'CSV 또는 XLSX 파일만 허용합니다.'), content: z.string().max(5_000_000).optional(), contentBase64: z.string().max(28_000_000).optional() }).parse(request.body);
    const isWorkbook=body.filename.toLowerCase().endsWith('.xlsx');
    const bytes=isWorkbook?Buffer.from(body.contentBase64??'','base64'):Buffer.from(body.content??'','utf8');if(!bytes.length)throw new AppError(400,'VALIDATION_FAILED','파일 내용이 비어 있습니다.');
    const workbook=isWorkbook?parseLegacyWorkbook(bytes):null;let stagedRows:Array<{sheetName:string;rowNumber:number;raw:unknown;normalized:unknown;errors:string[];preview:unknown}>;
    if(workbook){stagedRows=workbook.rows.map((row)=>({sheetName:row.sheetName,rowNumber:row.rowNumber,raw:{headers:row.headers,columns:row.columns,rrn:row.rrn},normalized:row,errors:row.errors,preview:maskImportPreview(row)}));}
    else{const parsed=parseCsv(bytes.toString('utf8').replace(/^\uFEFF/,''));if(parsed.length<2)throw new AppError(400,'VALIDATION_FAILED','머리글과 데이터 행이 있는 CSV가 필요합니다.');const headers=parsed[0]!;
      stagedRows=parsed.slice(1).map((values,index)=>{const row=normalizeImportRow(headers,values);return{sheetName:'CSV',rowNumber:index+2,raw:row.raw,normalized:row.normalized,errors:row.errors,preview:{sheet:'CSV',rowNumber:index+2,displayName:maskDisplayName(row.normalized.displayName),phone:`010-****-${row.normalized.phone.slice(-4)}`,caseTitle:row.normalized.diseaseHint??'문의',errors:row.errors}}});}
    const fileHash = createHash('sha256').update(bytes).digest('hex');
    const result = await withContext(identity, async (client) => {
      const duplicate = await client.query('select batch_id,status,total_rows,ready_rows,invalid_rows,file_format,mapping_profile,sheet_summary from import_batch where file_hash=$1', [fileHash]);
      if (duplicate.rowCount) return {...duplicate.rows[0],duplicate:true};
      const formDefinitions = new Map<string, LegacyFormDefinition>();
      if (workbook) {
        const sheets = [...new Set(workbook.rows.map((row) => row.sheetName))];
        const forms = await client.query(`select definition from form_schema where office_id=$1 and status='published' and definition->>'sourceSheet'=any($2::text[])`, [identity.officeId, sheets]);
        for (const form of forms.rows) {
          const definition = form.definition as LegacyFormDefinition;
          if (definition.sourceSheet) formDefinitions.set(definition.sourceSheet, definition);
        }
      }
      const sheetSummary=workbook
        ? workbook.sheetSummary.map((summary) => {
            const definition = formDefinitions.get(summary.sheet);
            const rows = workbook.rows.filter((row) => row.sheetName === summary.sheet);
            return {
              ...summary,
              formFound: Boolean(definition),
              mapping: definition ? summarizeLegacyFormMapping(rows, definition) : { fieldCount: 0, matchedFieldCount: 0, missingSourceHeaders: [], populatedFieldCount: 0, outcomeReadyRows: 0 }
            };
          })
        : [{sheet:'CSV',rows:stagedRows.length,ready:stagedRows.filter((row)=>!row.errors.length).length,invalid:stagedRows.filter((row)=>row.errors.length).length}];
      const batch = await client.query(`insert into import_batch(office_id,filename,file_hash,status,total_rows,ready_rows,invalid_rows,created_by,file_format,mapping_profile,parser_version,sheet_summary)
        values($1,$2,$3,'staged',$4,$5,$6,$7,$8,$9,'1.0.0',$10) returning batch_id,status,total_rows,ready_rows,invalid_rows,file_format,mapping_profile,sheet_summary`, [identity.officeId,body.filename,fileHash,stagedRows.length,stagedRows.filter((row)=>!row.errors.length).length,stagedRows.filter((row)=>row.errors.length).length,identity.actorId,isWorkbook?'xlsx':'csv',isWorkbook?'chiyu-legacy-7sheet-v1':'inquiry-csv-v1',JSON.stringify(sheetSummary)]);
      const batchId = batch.rows[0].batch_id;
      for (const row of stagedRows){const rowId=randomUUID();await client.query(`insert into import_row(row_id,batch_id,office_id,sheet_name,row_number,raw_payload,normalized_payload,raw_payload_enc,normalized_payload_enc,row_fingerprint,preview,state,errors)
        values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`, [rowId,batchId,identity.officeId,row.sheetName,row.rowNumber,{encrypted:true,sheet:row.sheetName,row:row.rowNumber},{encrypted:true},
        encryptField(config.aLayerKey,JSON.stringify(row.raw),`${identity.officeId}|import_row|raw|${rowId}`),encryptField(config.aLayerKey,JSON.stringify(row.normalized),`${identity.officeId}|import_row|normalized|${rowId}`),canonicalHash(row.normalized),row.preview,row.errors.length?'invalid':'ready',row.errors]);}
      await writeAudit(client,identity,request.id,'import.stage','import_batch',batchId,`${stagedRows.length} rows`);
      return {...batch.rows[0],preview:stagedRows.slice(0,8).map((row)=>row.preview),duplicate:false};
    });
    return reply.code(201).send(result);
  });

  app.post('/v1/imports/:id/commit', async (request) => {
    const identity = requestIdentity(request); requireOwner(identity);
    const { id } = IdParam.parse(request.params);
    const idempotencyKey = IdempotencyHeader.parse(request.headers['idempotency-key']);
    return withContext(identity, async (client) => {
      const seen = await client.query('select response from idempotency_record where actor_id=$1 and idempotency_key=$2',[identity.actorId,idempotencyKey]);
      if (seen.rowCount) return seen.rows[0].response;
      const batch = await client.query("select * from import_batch where batch_id=$1 and status='staged' for update",[id]);
      if (!batch.rowCount) throw new AppError(404,'NOT_FOUND','확정할 가져오기 묶음을 찾을 수 없습니다.');
      const rows = await client.query("select * from import_row where batch_id=$1 and state='ready' order by sheet_name,row_number",[id]);
      let createdInquiries=0;let createdCases=0;let createdCustomers=0;let archiveCreated=0;let archiveNotReady=0;let archiveBlockedPii=0;let archiveNoForm=0;
      for (const row of rows.rows) {
        const decoded=JSON.parse(decryptField(config.aLayerKey,row.normalized_payload_enc,`${identity.officeId}|import_row|normalized|${row.row_id}`));
        if(batch.rows[0].mapping_profile==='inquiry-csv-v1'){
          const input=CreateInquirySchema.parse(decoded);const inquiryId=randomUUID();const phone=normalizePhone(input.phone);
          await client.query(`insert into inquiry(inquiry_id,office_id,display_name_enc,display_alias,phone_enc,phone_last4,phone_bidx,source,occupation_hint,disease_hint,status,assigned_actor_id,created_by)
            values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'new',$11,$11)`,[inquiryId,identity.officeId,encryptField(config.aLayerKey,input.displayName,`${identity.officeId}|inquiry|display_name|${inquiryId}`),maskDisplayName(input.displayName),encryptField(config.aLayerKey,phone,`${identity.officeId}|inquiry|phone|${inquiryId}`),phone.slice(-4),phoneBlindIndex(config.blindIndexKey,phone),input.source,input.occupationHint??null,input.diseaseHint??null,identity.actorId]);
          await client.query("update import_row set state='committed',created_inquiry_id=$1,archive_projection_status='not_applicable' where row_id=$2",[inquiryId,row.row_id]);createdInquiries++;continue;
        }
        const input=decoded as LegacyWorkbookRow;const phone=normalizePhone(input.phone);const phoneBidx=phoneBlindIndex(config.blindIndexKey,phone);
        const existing=await client.query('select customer_id from customer where phone_bidx=$1',[phoneBidx]);let customerId=existing.rows[0]?.customer_id as string|undefined;
        if(!customerId){customerId=randomUUID();await client.query(`insert into customer(customer_id,office_id,legal_name_enc,display_alias,phone_enc,phone_last4,phone_bidx)
          values($1,$2,$3,$4,$5,$6,$7)`,[customerId,identity.officeId,encryptField(config.aLayerKey,input.displayName,`${identity.officeId}|customer|legal_name|${customerId}`),maskDisplayName(input.displayName),encryptField(config.aLayerKey,phone,`${identity.officeId}|customer|phone|${customerId}`),phone.slice(-4),phoneBidx]);createdCustomers++;}
        const caseId=randomUUID();const facts={source_sheet:input.sheetName,legacy_reference:input.caseReference,source_headers:input.headers??input.columns.map((column)=>column.header)};await client.query(`insert into case_record(case_id,office_id,customer_id,title,disease_id,stage,assigned_actor_id,next_action,contract_date,agreement_at,intake_at,facts)
          values($1,$2,$3,$4,$5,$6,$7,'가져온 진행정보 확인',$8,coalesce($8::date::timestamp at time zone 'Asia/Seoul',now()),now(),$9)`,[caseId,identity.officeId,customerId,input.caseTitle||`${input.sheetName} ${input.caseReference}`,input.diseaseId,input.agencyStage||'약정완료',identity.actorId,input.contractDate,facts]);
        let archiveProjectionStatus:'not_attempted'|'not_ready'|'blocked_pii'|'review_pending'|'no_form'='not_attempted';let archiveId:string|null=null;
        const form=await client.query(`select schema_id,version,definition from form_schema where office_id=$1 and status='published' and definition->>'sourceSheet'=$2 order by version desc limit 1`,[identity.officeId,input.sheetName]);
        if(form.rowCount){const submissionId=randomUUID();const values=mapLegacyFormValues(input,form.rows[0].definition);await client.query(`insert into case_form_submission(submission_id,office_id,case_id,schema_id,schema_version,payload_enc,content_hash,created_by,device_id,idempotency_key)
          values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,[submissionId,identity.officeId,caseId,form.rows[0].schema_id,form.rows[0].version,encryptField(config.aLayerKey,JSON.stringify(values),`${identity.officeId}|case_form_submission|payload|${submissionId}`),canonicalHash(values),identity.actorId,identity.deviceId,`import-form:${row.row_id}`]);
          const projection=await projectCaseSubmissionToArchive(client,{identity,caseRow:{case_id:caseId,disease_id:input.diseaseId,facts},values,schemaId:form.rows[0].schema_id,schemaVersion:form.rows[0].version,submissionId});archiveProjectionStatus=projection.status;
          if(projection.status==='review_pending'){archiveCreated++;const projectedArchiveId=String(projection.item.archive_id);archiveId=projectedArchiveId;await writeAudit(client,identity,request.id,'archive.office.project','archive_item',projectedArchiveId,`import:${row.row_id}`);}
          else if(projection.status==='not_ready')archiveNotReady++;else archiveBlockedPii++;
        }else{archiveProjectionStatus='no_form';archiveNoForm++;}
        const eventId=randomUUID();const eventPayload={importBatchId:id,importRowId:row.row_id,sourceSheet:input.sheetName,legacyReference:input.caseReference,archiveProjectionStatus};
        await client.query(`insert into case_event(event_id,office_id,case_id,kind,payload_enc,actor_id,device_id,idempotency_key,self_hash)
          values($1,$2,$3,'case.imported',$4,$5,$6,$7,$8)`,[eventId,identity.officeId,caseId,encryptField(config.aLayerKey,JSON.stringify(eventPayload),`${identity.officeId}|case_event|payload|${eventId}`),identity.actorId,identity.deviceId,`import-event:${row.row_id}`,canonicalHash({caseId,eventId,eventPayload})]);
        await client.query("update import_row set state='committed',created_customer_id=$1,created_case_id=$2,archive_projection_status=$4,archive_id=$5 where row_id=$3",[customerId,caseId,row.row_id,archiveProjectionStatus,archiveId]);createdCases++;
      }
      await client.query("update import_batch set status='committed',committed_at=now() where batch_id=$1",[id]);
      const response={batchId:id,createdInquiries,createdCustomers,createdCases,invalidRows:batch.rows[0].invalid_rows,archiveProjection:{created:archiveCreated,notReady:archiveNotReady,blockedPii:archiveBlockedPii,noForm:archiveNoForm}};
      await client.query('insert into idempotency_record(actor_id,idempotency_key,request_hash,response) values($1,$2,$3,$4)',[identity.actorId,idempotencyKey,canonicalHash({id}),response]);
      await writeAudit(client,identity,request.id,'import.commit','import_batch',id,`${createdInquiries} inquiries / ${createdCases} cases / archive ${archiveCreated} created, ${archiveNotReady} pending, ${archiveBlockedPii} blocked, ${archiveNoForm} no form`);
      return response;
    });
  });

  app.post('/v1/forms/drafts', async (request, reply) => {
    const identity = requestIdentity(request); requireOwner(identity);
    const input = FormDefinitionSchema.parse(request.body);
    if (input.status !== 'draft') throw new AppError(400, 'VALIDATION_FAILED', '새 양식은 초안으로만 저장할 수 있습니다.');
    return withContext(identity, async (client) => {
      const result = await client.query(`insert into form_schema(office_id,schema_id,version,title,status,definition,content_hash,created_by)
        values($1,$2,$3,$4,'draft',$5,$6,$7) returning schema_id,version,status`, [identity.officeId,input.schemaId,input.version,input.title,input,canonicalHash(input),identity.actorId]);
      await writeAudit(client, identity, request.id, 'form.draft.create', 'form_schema', `${input.schemaId}@${input.version}`);
      return reply.code(201).send(result.rows[0]);
    });
  });

  app.post('/v1/forms/:schemaId/:version/publish',async(request)=>{
    const identity=requestIdentity(request);requireOwner(identity);const params=z.object({schemaId:z.string().min(3),version:z.coerce.number().int().positive()}).parse(request.params);
    return withContext(identity,async(client)=>{const draft=await client.query(`select definition from form_schema where office_id=$1 and schema_id=$2 and version=$3 and status='draft' for update`,[identity.officeId,params.schemaId,params.version]);
      if(!draft.rowCount)throw new AppError(404,'NOT_FOUND','발행할 양식 초안을 찾을 수 없습니다.');FormDefinitionSchema.parse(draft.rows[0].definition);
      await client.query(`update form_schema set status='retired' where office_id=$1 and schema_id=$2 and status='published'`,[identity.officeId,params.schemaId]);
      const result=await client.query(`update form_schema set status='published',definition=jsonb_set(definition,'{status}','"published"') where office_id=$1 and schema_id=$2 and version=$3 returning schema_id,version,status`,[identity.officeId,params.schemaId,params.version]);
      await writeAudit(client,identity,request.id,'form.publish','form_schema',`${params.schemaId}@${params.version}`);return result.rows[0];});
  });

  app.get('/v1/security-center', async (request) => {
    const identity = requestIdentity(request); requireOwner(identity);
    const [actors, devices, alerts, audit] = await Promise.all([
      pool.query('select actor_id,display_name,role,active,created_at from actor where office_id=$1 order by role,display_name', [identity.officeId]),
      pool.query(`select d.device_id,d.name,d.status,d.network_zone,host(d.last_ip) last_ip,d.last_seen_at,d.created_at,a.display_name actor_name
        from device d left join actor a on a.actor_id=d.actor_id where d.office_id=$1 order by d.status,d.created_at`, [identity.officeId]),
      pool.query(`select count(*) filter(where status='pending')::int pending_devices,count(*) filter(where status='revoked')::int revoked_devices,
        count(*) filter(where network_zone='external')::int external_devices from device where office_id=$1`, [identity.officeId]),
      pool.query('select audit_id,action,object_type,reason,at from audit_log where office_id=$1 order by audit_id desc limit 12', [identity.officeId])
    ]);
    return { actors: actors.rows, devices: devices.rows, alerts: alerts.rows[0], audit: audit.rows, privacy: { exactLocationCollected: false, gpsCollected: false, ipDisplay: 'latest-only' } };
  });

  app.post('/v1/devices/pair', async (request, reply) => {
    const zone=classifyNetwork(request.ip,config.officeCidrs,config.vpnCidrs);
    if (!['office','vpn'].includes(zone)) throw new AppError(403, 'FORBIDDEN', '사무실 또는 VPN 네트워크에서만 기기 연결을 시작할 수 있습니다.');
    const body = z.object({ officeId: z.uuid(), name: z.string().min(2).max(80) }).parse(request.body);
    const deviceId = randomUUID();
    const deviceToken = randomBytes(32).toString('base64url');
    const pairingCode = String(Math.floor(100000 + Math.random() * 900000));
    await pool.query(`insert into device(device_id,office_id,name,token_hash,pairing_code_hash,pairing_expires_at,status,last_ip,network_zone,last_seen_at)
      values($1,$2,$3,$4,$5,now()+interval '10 minutes','pending',$6::inet,$7,now())`, [deviceId, body.officeId, body.name, hashDeviceToken(deviceToken), hashDeviceToken(pairingCode),request.ip,zone]);
    return reply.code(201).send({ deviceId, deviceToken, pairingCode, expiresInSeconds: 600, status: 'pending' });
  });

  app.post('/v1/devices/:id/approve', async (request) => {
    const identity = requestIdentity(request); requireOwner(identity);
    const { id } = IdParam.parse(request.params);
    const body = z.object({ actorId: z.uuid() }).parse(request.body);
    const result = await pool.query(`update device set status='active',actor_id=$1,pairing_code_hash=null,pairing_expires_at=null,network_zone='office'
      where device_id=$2 and office_id=$3 and status='pending' returning device_id,name,status`, [body.actorId,id,identity.officeId]);
    if (!result.rowCount) throw new AppError(404, 'NOT_FOUND', '승인 대기 기기를 찾을 수 없습니다.');
    return result.rows[0];
  });

  app.post('/v1/devices/:id/revoke', async (request) => {
    const identity = requestIdentity(request); requireOwner(identity);
    const { id } = IdParam.parse(request.params);
    if (id === identity.deviceId) throw new AppError(409, 'CONFLICT', '현재 사용 중인 기기는 이 화면에서 폐기할 수 없습니다.');
    const result = await pool.query(`update device set status='revoked' where device_id=$1 and office_id=$2 and status<>'revoked' returning device_id,status`, [id,identity.officeId]);
    if (!result.rowCount) throw new AppError(404, 'NOT_FOUND', '기기를 찾을 수 없습니다.');
    return result.rows[0];
  });

  // 퇴사 처리 — 사람을 막고 그 사람의 모든 기기를 한 번에 끊는다.
  // 기기를 하나씩 폐기하면 빠뜨린 하나로 계속 들어올 수 있어 한 동작으로 묶는다.
  app.post('/v1/actors/:id/deactivate', async (request) => {
    const identity = requestIdentity(request); requireOwner(identity);
    const { id } = IdParam.parse(request.params);
    const { reason } = z.object({ reason: z.string().trim().min(2).max(200) }).parse(request.body ?? {});
    if (id === identity.actorId) throw new AppError(409, 'CONFLICT', '본인 계정은 이 화면에서 막을 수 없습니다.');

    return withContext(identity, async (client) => {
      const target = await client.query('select actor_id,role,active,display_name from actor where actor_id=$1 and office_id=$2', [id, identity.officeId]);
      if (!target.rowCount) throw new AppError(404, 'NOT_FOUND', '직원을 찾을 수 없습니다.');
      if (!target.rows[0].active) throw new AppError(409, 'CONFLICT', '이미 막힌 계정입니다.');
      // 운영자를 다 막으면 아무도 새 기기를 승인할 수 없다. 마지막 한 명은 남긴다.
      if (target.rows[0].role === 'owner') {
        const owners = await client.query(`select count(*)::int c from actor where office_id=$1 and role='owner' and active`, [identity.officeId]);
        if (owners.rows[0].c <= 1) throw new AppError(409, 'CONFLICT', '마지막 운영자는 막을 수 없습니다. 다른 운영자를 먼저 지정하십시오.');
      }

      await client.query('update actor set active=false where actor_id=$1 and office_id=$2', [id, identity.officeId]);
      const devices = await client.query(
        `update device set status='revoked' where actor_id=$1 and office_id=$2 and status<>'revoked' returning device_id,name`,
        [id, identity.officeId]
      );
      await writeAudit(client, identity, request.id, 'actor.deactivate', 'actor', id, reason);
      return { actor_id: id, display_name: target.rows[0].display_name, revoked_devices: devices.rows };
    });
  });

  return app;
}
