'use strict';
const https = require('node:https');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { randomBytes, randomUUID, X509Certificate } = require('node:crypto');
const { OfficeAuth, OfficeError, fail } = require('./auth.cjs');
const { hash, token, encrypt, decrypt, saveKey, loadKey, wrapKey, certificate } = require('./crypto.cjs');
const { createBackup, businessPath } = require('./backup.cjs');
const { MarketingService } = require('./marketing.cjs');
const { FailureLimiter } = require('./lockout.cjs');
const invite = require('./invite.cjs');
const VERSION = '0.8.0-office-preview.2';

const READ = new Set('dashboard aiStatus inquiries cases caseDetail calendar documentSettings deadlines archive archiveAnalytics aiBriefing marketingOverview formTemplates consultationInsight caseWorkbookOptions salesAnalytics marketingAnalytics managementAnalytics archiveStats analysisSnapshot payments channelCosts marketingLimits marketingLimitHistory budgetPlan budgetPacing channelModel simulateAllocation marketingTracking placeWeekly channelResults limitAdvice analysisAssumptions'.split(' '));
const WRITE = new Set('createInquiry updateInquiry deleteInquiry setInquiryStatus convertInquiry updateCase deleteCase saveFormSubmission createCalendarEvent cancelCalendarEvent updateCalendarEvent saveDocumentSettings createArchiveCard reviewArchiveItem saveFormTemplate resetFormTemplate importCaseWorkbook savePayment deletePayment saveChannelCost saveMarketingLimits saveMarketingTracking savePlaceWeekly deletePlaceWeekly saveChannelResult deleteChannelResult saveLimitAdvice decideLimitAdvice saveAnalysisAssumptions saveVaultRecord'.split(' '));
// 운영자와 직원의 차이는 계정 관리(등록·승인·차단)뿐이다(2026-10-13). 업무 연산에는 운영자 전용이 없다.
const OWNER_ONLY = new Set();
// 운영자만 하는 일은 계정 관리(등록·승인·차단)뿐이다. 주민번호 같은 보호정보 열람·저장, 서류 작성, 설정, 마케팅은 직원도 한다.
// 직원 초대 링크 만들기·무효화도 계정 등록의 일부라 운영자만 한다.
const ACCOUNT_ADMIN = new Set(['accessOverview', 'saveUser', 'removeUser', 'setDeviceStatus', 'removeDevice', 'office.approveDevice', 'office.revokeDevice', 'office.createInvite', 'office.revokeInvites']);
const requiresOwner = operation => ACCOUNT_ADMIN.has(operation) || OWNER_ONLY.has(operation);
const EXPORT = new Set(['exportData', 'exportCaseWorkbook', 'previewCaseWorkbook']);
const TARGETS = {
  updateInquiry: ['inquiry', 'id'], deleteInquiry: ['inquiry', 'id'], setInquiryStatus: ['inquiry', 'id'], convertInquiry: ['inquiry', 'id'],
  updateCase: ['case', 'id'], deleteCase: ['case', 'id'], saveFormSubmission: ['case', 'id'], savePayment: ['case', 'caseId'],
  updateCalendarEvent: ['calendar', 'id'], cancelCalendarEvent: ['calendar', 'id']
};
const PAIRING_AAD = 'office-pairing/v1';
function readPairingKey(auth, key) { const raw = auth.get('pairing_enc'); return raw ? decrypt(key, JSON.parse(raw), PAIRING_AAD) : null; }
/** 연결 비밀이 없으면(예전 미리보기 서버) 만들어 둔다. 새로 만들었으면 평문을 돌려 연결 파일에 넣게 한다. */
function ensurePairingKey(auth, key) {
  if (auth.hasPairingKey() && readPairingKey(auth, key)) return { created: false };
  const plain = token(); auth.setPairingKey(plain, encrypt(key, plain, PAIRING_AAD)); return { created: true, plain };
}
function rotatePairingKey(auth, key) { const plain = token(); auth.setPairingKey(plain, encrypt(key, plain, PAIRING_AAD)); return plain; }
function writePairingToConnectionFile(root, plain) {
  const file = path.join(root, 'handover', '사무소연결.chiyuoffice.json');
  try { const value = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); value.pairingKey = plain; fs.writeFileSync(file, JSON.stringify(value, null, 2)); return true; } catch { return false; }
}
/** 서버가 직원에게 알려 줄 자기 주소·지문. 설치 스크립트가 고쳐 쓴 handover 연결 파일이 기준이다. */
function handoverConnection(root) {
  try { return JSON.parse(fs.readFileSync(path.join(root, 'handover', '사무소연결.chiyuoffice.json'), 'utf8').replace(/^\uFEFF/, '')); } catch { return {}; }
}
function validateJson(value, depth = 0) {
  if (depth > 30) fail('INVALID_INPUT', '요청의 중첩이 너무 깊습니다.');
  if (value && typeof value === 'object') for (const [key, child] of Object.entries(value)) {
    if (['__proto__', 'constructor', 'prototype'].includes(key)) fail('INVALID_INPUT', '허용하지 않는 필드입니다.');
    validateJson(child, depth + 1);
  }
}
function parseConfig(root) {
  const config = JSON.parse(fs.readFileSync(path.join(root, 'server-config.json'), 'utf8'));
  if (!Number.isInteger(config.port) || config.port < 0 || config.port > 65535 || !path.isAbsolute(config.runtimeRoot) || !path.isAbsolute(config.publicArchive)) throw new Error('INVALID_SERVER_CONFIG');
  return config;
}
async function initialize(root, options) {
  root = path.resolve(root); await fsp.mkdir(root, { recursive: true });
  if (fs.existsSync(path.join(root, 'master-key.dpapi')) || fs.existsSync(path.join(root, 'office-control.sqlite3'))) throw new Error('SERVER_ALREADY_EXISTS_NO_DATA_WAS_CHANGED');
  if (!fs.existsSync(options.publicArchive)) throw new Error('PUBLIC_ARCHIVE_MISSING');
  const key = randomBytes(32), cert = certificate(), bootstrap = token(), recovery = token(), pairing = token();
  try {
    saveKey(path.join(root, 'master-key.dpapi'), key);
    await fsp.writeFile(path.join(root, 'server-cert.pem'), cert.cert, { flag: 'wx' });
    await fsp.writeFile(path.join(root, 'server-tls.enc'), JSON.stringify(encrypt(key, cert.privateKey, 'chiyu-office-tls/v1')), { flag: 'wx' });
    await fsp.writeFile(path.join(root, 'recovery-envelope.json'), JSON.stringify(wrapKey(key, recovery)), { flag: 'wx' });
    const config = { version: 1, port: options.port ?? 43120, host: options.host ?? '0.0.0.0', runtimeRoot: path.resolve(options.runtimeRoot), publicArchive: path.resolve(options.publicArchive), secondaryBackup: '', marketingEnabled: true };
    await fsp.writeFile(path.join(root, 'server-config.json'), JSON.stringify(config, null, 2), { flag: 'wx' });
    const auth = new OfficeAuth(path.join(root, 'office-control.sqlite3'));
    try { auth.provision(bootstrap, options.officeName || '치유 노무사사무소'); auth.set('key_canary', JSON.stringify(encrypt(key, 'chiyu-office', 'key-canary'))); auth.setPairingKey(pairing, encrypt(key, pairing, PAIRING_AAD)); } finally { auth.close(); }
    const connection = { format: 'chiyu-office-connection', version: 1, serverUrl: `https://${options.address || 'localhost'}:${config.port}`, fingerprint: cert.fingerprint, pairingKey: pairing };
    await fsp.mkdir(path.join(root, 'handover'), { recursive: true });
    await fsp.writeFile(path.join(root, 'handover', '사무소연결.chiyuoffice.json'), JSON.stringify(connection, null, 2));
    await fsp.writeFile(path.join(root, 'handover', '대표최초등록.txt'), `대표 PC에서만 사용하세요. 직원에게 전달하지 마세요.\r\n최초 운영자 등록 코드: ${bootstrap}\r\n유효기간: 발급 후 7일, 등록 성공 시 즉시 폐기됩니다.\r\n서버 PC의 Windows 계정은 치유 운영자 계정이 아닙니다.\r\n`, 'utf8');
    await fsp.writeFile(path.join(root, 'handover', '복구코드_별도보관.txt'), `백업 복구 코드: ${recovery}\r\n이 파일은 백업과 다른 암호화 저장장치 또는 오프라인 금고에 보관하세요.\r\n복구 코드가 없으면 다른 PC에서 백업을 열 수 없습니다. 직원에게 주지 마세요.\r\n`, 'utf8');
    return { initialized: true, root, fingerprint: cert.fingerprint, expiresAt: cert.expiresAt, handover: path.join(root, 'handover') };
  } finally { key.fill(0); }
}
async function start(root, options = {}) {
  root = path.resolve(root); const config = parseConfig(root), key = loadKey(path.join(root, 'master-key.dpapi'));
  const auth = new OfficeAuth(path.join(root, 'office-control.sqlite3'));
  if (decrypt(key, JSON.parse(auth.get('key_canary')), 'key-canary') !== 'chiyu-office') throw new Error('MASTER_KEY_MISMATCH');
  { const ensured = ensurePairingKey(auth, key); if (ensured.created) writePairingToConnectionFile(root, ensured.plain); }
  process.env.CHIIYU_OFFICE_SERVER = '1'; process.env.CHIIYU_APP_VERSION = VERSION;
  // 예전 미리보기판이 저장한 GA 서비스 계정 키(개인키)는 더 쓰지 않으므로 서버 시작 때 지운다.
  await fsp.rm(path.join(root, 'ga4.enc'), { force: true });
  const { openLocalVault } = require(path.join(config.runtimeRoot, 'localVault.js'));
  const { officeRequestIdentity } = require(path.join(config.runtimeRoot, 'officeRequestContext.js'));
  const vault = await openLocalVault({ userData: path.join(root, 'business'), documents: path.join(root, 'documents'), publicArchive: config.publicArchive, keyProvider: { loadOrCreateKey: async () => Buffer.from(key) } });
  const business = new DatabaseSync(businessPath(root), { readOnly: true });
  auth.db.exec('CREATE TABLE IF NOT EXISTS record_versions(entity TEXT PRIMARY KEY,version INTEGER NOT NULL);');
  const revision = entity => auth.db.prepare('SELECT version FROM record_versions WHERE entity=?').get(entity)?.version || 0;
  const bump = entity => { auth.db.prepare('INSERT INTO record_versions(entity,version) VALUES(?,1) ON CONFLICT(entity) DO UPDATE SET version=version+1').run(entity); return revision(entity); };
  // 서버 설치 폴더(runtime 의 상위). 초대 링크로 내줄 대표·직원용 설치 파일은 그 안의 client\ 에 둔다.
  const installRoot = path.dirname(config.runtimeRoot);
  const certPem = await fsp.readFile(path.join(root, 'server-cert.pem'), 'utf8');
  const cert = new X509Certificate(certPem);
  const tlsKey = decrypt(key, JSON.parse(await fsp.readFile(path.join(root, 'server-tls.enc'), 'utf8')), 'chiyu-office-tls/v1');
  let queue = Promise.resolve(), queued = 0, closing = false;
  function serial(work) {
    if (closing) return Promise.reject(new OfficeError('SERVER_STOPPING', '서버를 종료 중입니다.', 503));
    if (queued >= 100) return Promise.reject(new OfficeError('SERVER_BUSY', '서버가 처리 중입니다. 잠시 후 다시 시도해 주세요.', 503));
    queued++;
    const result = queue.then(work); queue = result.catch(() => {}).finally(() => { queued--; }); return result;
  }
  const marketing = new MarketingService({root,config,key,auth,runVault:(operation,payload={})=>serial(()=>vault.request(operation,payload)),offline:options.marketingOffline===true || process.env.CHIIYU_OFFICE_TEST_OFFLINE==='1'});
  await marketing.prepare();
  function versionsFor(operation, payload) {
    let entities = [];
    if (operation === 'inquiries') entities = business.prepare('SELECT inquiry_id id FROM inquiry').all().map(row => `inquiry:${row.id}`);
    if (operation === 'cases') entities = business.prepare('SELECT case_id id FROM case_record').all().map(row => `case:${row.id}`);
    if (operation === 'caseDetail' && payload.id) entities = [`case:${payload.id}`];
    if (operation === 'calendar') entities = business.prepare('SELECT event_id id FROM calendar_event').all().map(row => `calendar:${row.id}`);
    return Object.fromEntries(entities.map(entity => [entity, revision(entity)]));
  }
  async function rpc(identity, input) {
    const { operation, payload = {}, requestId, expected = {} } = input;
    if (typeof operation !== 'string' || !payload || typeof payload !== 'object' || Array.isArray(payload) || !/^[a-f0-9-]{36}$/i.test(requestId || '')) fail('INVALID_REQUEST', '요청 형식을 확인해 주세요.');
    const who = { actorId: identity.actorId, deviceId: identity.deviceId };
    if(operation.startsWith('marketing.')) return {data:await marketing.dispatch(identity,input)};
    if (requiresOwner(operation)) auth.owner(identity);
    if (operation === 'office.noteGet' || operation === 'office.noteSave') {
      auth.db.exec('CREATE TABLE IF NOT EXISTS private_notes(actor_id TEXT PRIMARY KEY,version INTEGER NOT NULL,text_enc TEXT NOT NULL);');
      const previous = auth.db.prepare('SELECT version,text_enc FROM private_notes WHERE actor_id=?').get(identity.actorId);
      const version = previous?.version || 0;
      if(operation === 'office.noteGet') return {data:{version,text:previous ? decrypt(key,JSON.parse(previous.text_enc),'private-note|'+identity.actorId) : ''}};
      if(typeof payload.text!=='string'||payload.text.length>20000) fail('INVALID_NOTE','메모는 20,000자 이하여야 합니다.');
      if(payload.version!==version) fail('EDIT_CONFLICT','다른 PC에서 메모를 바꿨습니다. 입력 내용을 복사한 뒤 새로고침하세요.',409);
      auth.db.prepare('INSERT INTO private_notes(actor_id,version,text_enc) VALUES(?,?,?) ON CONFLICT(actor_id) DO UPDATE SET version=excluded.version,text_enc=excluded.text_enc').run(identity.actorId,version+1,JSON.stringify(encrypt(key,payload.text,'private-note|'+identity.actorId)));
      auth.event(who,'private_note.saved',identity.actorId);
      return {data:{version:version+1}};
    }
    if (operation === 'session') return { data: { actor: { id: identity.actorId, displayName: identity.displayName, role: identity.role }, device: { id: identity.deviceId, name: identity.deviceName, status: 'active', networkZone: 'office' }, vault: { status: 'connected', aLayer: 'server-aes-256-gcm', bLayer: 'server-owner-only' } } };
    if (operation === 'accessOverview') return { data: auth.overview(identity) };
    if (operation === 'office.approveDevice') return { data: auth.approve(identity, payload) };
    if (['office.revokeDevice','removeDevice'].includes(operation)) return { data: auth.revoke(identity, payload) };
    if (operation === 'setDeviceStatus') {
      if (!['blocked','revoked'].includes(payload.status)) fail('EXPLICIT_APPROVAL_REQUIRED', '사무소 연결 관리에서 승인 대기 기기를 선택해 주세요.');
      return { data: auth.revoke(identity, payload) };
    }
    if (operation === 'office.createInvite') {
      const created = auth.createInvite(identity, { hours: payload.hours ?? 72, maxUses: payload.maxUses ?? 3 });
      const base = String(handoverConnection(root).serverUrl || '').replace(/\/+$/, '');
      return { data: { url: `${base}/i/${created.token}`, expiresAt: created.expiresAt, maxUses: created.maxUses, hasInstaller: Boolean(invite.clientInstaller(installRoot)) } };
    }
    if (operation === 'office.revokeInvites') return { data: auth.revokeInvites(identity) };
    if (operation === 'saveUser') return { data: auth.saveUser(identity, payload) };
    if (operation === 'removeUser') return { data: auth.removeUser(identity, payload) };
    if (operation === 'localVaultStatus') { const status = vault.status(); return { data: { ...status, databasePath: '24시간 사무소 서버', publicArchivePath: '24시간 사무소 서버', lastBackupAt: auth.get('last_backup') } }; }
    if (operation === 'office.serverStatus') return { data: { version: VERSION, storage: 'server-only-sqlite', clients: auth.db.prepare("SELECT count(*) n FROM devices WHERE status='active'").get().n, lastBackupAt: auth.get('last_backup'), backupError: auth.get('last_backup_error'), certificateExpiresAt: cert.validTo, archiveCount: vault.status().publicArchiveCount, marketing: marketing.publicState(), ...vault.status() } };
    if (['office.backup','backupLocalVault'].includes(operation)) return { data: await createBackup({ root, auth, key, secondary: config.secondaryBackup }) };
    if (operation === 'sealSensitive') return { data: { kind: 'chiyu-server-sensitive', envelope: encrypt(key, payload.value, 'chiyu-server-sensitive/v1') } };
    if (operation === 'openSensitive') {
      auth.event(who, 'sensitive.opened', null);
      if (payload.envelope?.kind !== 'chiyu-server-sensitive') fail('OLD_VAULT_NOT_MIGRATED', '기존 개인 PC에 봉인된 보호정보는 자동으로 이관하지 않습니다.');
      return { data: decrypt(key, payload.envelope.envelope, 'chiyu-server-sensitive/v1') };
    }
    if (operation === 'vaultRecord') auth.event(who, 'sensitive.record_read', payload.subjectId ? String(payload.subjectId) : null);
    if (!(READ.has(operation) || WRITE.has(operation) || EXPORT.has(operation) || operation === 'vaultRecord')) fail('OPERATION_NOT_AVAILABLE', '이 사무소 공유판에서 아직 지원하지 않는 기능입니다.', 400);
    const mutates = WRITE.has(operation), requestHash = hash(JSON.stringify({ operation, payload }));
    if (mutates) {
      const replay = auth.db.prepare('SELECT request_hash,response_enc FROM rpc_replay WHERE device_id=? AND request_id=?').get(identity.deviceId, requestId);
      if (replay) {
        if (replay.request_hash !== requestHash) fail('IDEMPOTENCY_CONFLICT', '같은 요청 번호에 다른 내용이 들어왔습니다.', 409);
        return decrypt(key, JSON.parse(replay.response_enc), `rpc|${identity.deviceId}|${requestId}`);
      }
    }
    const target = TARGETS[operation];
    const entity = target && payload[target[1]] ? `${target[0]}:${String(payload[target[1]]).split('@')[0]}` : null;
    if (target && !entity) fail('RECORD_ID_REQUIRED', '수정할 자료 ID가 필요합니다.');
    if (entity && expected[entity] !== revision(entity)) fail('EDIT_CONFLICT', '다른 사용자가 이 자료를 변경했거나 처음 조회한 상태가 아닙니다. 입력 내용을 보관한 뒤 상단의 새로고침으로 다시 열어 주세요.', 409);
    const safePayload = { ...payload };
    if (mutates) safePayload.idempotencyKey = `${identity.deviceId}:${hash(String(payload.idempotencyKey || requestId))}`;
    const data = await officeRequestIdentity.run(who, () => vault.request(operation, safePayload));
    if(operation==='saveMarketingLimits') void marketing.restart().catch(error=>{marketing.error=error.message;});
    const versions = versionsFor(operation, payload);
    if (entity) versions[entity] = bump(entity);
    const result = { data, versions, committed: mutates };
    if (mutates) {
      auth.db.prepare('INSERT INTO rpc_replay(device_id,request_id,request_hash,response_enc,created_at) VALUES(?,?,?,?,?)').run(identity.deviceId, requestId, requestHash, JSON.stringify(encrypt(key, result, `rpc|${identity.deviceId}|${requestId}`)), new Date().toISOString());
      auth.event(who, `rpc.${operation}`, entity);
    }
    return result;
  }
  // 인증 실패가 쌓이면 그 IP를 잠깐 막는다(연결 비밀·등록 코드·기기 인증 추측 방지). 설명은 lockout.cjs.
  const failures = new FailureLimiter(), COUNTED = new Set(['AUTH_REQUIRED', 'BOOTSTRAP_INVALID', 'PAIRING_KEY_INVALID', 'INVITE_INVALID']);
  function noteFailure(ip, code) {
    const result = failures.note(ip);
    if (result.audit) { try { auth.event(null, 'auth.failed', null, `${ip} ${code} x${result.count}`); } catch { /* 기록 실패가 응답을 막지 않는다 */ } }
  }
  const buckets = new Map();
  function throttle(ip, pathName) {
    if (buckets.size > 2000) buckets.clear();
    const now = Date.now(), limit = pathName.includes('bootstrap') ? 8 : pathName.includes('pair') ? 20 : 600;
    const id = `${ip}:${pathName}`, old = buckets.get(id);
    const bucket = !old || now - old.start > 60000 ? { start: now, n: 0 } : old;
    bucket.n++; buckets.set(id, bucket);
    if (bucket.n > limit) fail('RATE_LIMITED', '요청이 너무 많습니다. 1분 뒤 다시 시도해 주세요.', 429);
  }
  async function body(request) {
    if (!String(request.headers['content-type'] || '').startsWith('application/json')) fail('JSON_REQUIRED', 'JSON 요청만 허용합니다.', 415);
    if (Number(request.headers['content-length'] || 0) > 25 * 1024 * 1024) fail('REQUEST_TOO_LARGE', '한 번에 25MB 이하만 전송할 수 있습니다.', 413);
    const parts = []; let size = 0;
    for await (const part of request) { size += part.length; if (size > 25 * 1024 * 1024) fail('REQUEST_TOO_LARGE', '전송 크기를 초과했습니다.', 413); parts.push(part); }
    let parsed; try { parsed = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { fail('INVALID_JSON', '잘못된 요청입니다.'); }
    validateJson(parsed); return parsed;
  }
  // 브라우저로 여는 초대 링크. 잘못된 링크도 같은 실패 잠금에 걸린다.
  const serveInvite = invite.createInviteHandler({ auth, installRoot, pairingKey: () => readPairingKey(auth, key), connection: () => { const handover = handoverConnection(root); return { serverUrl: handover.serverUrl, fingerprint: handover.fingerprint || hash(cert.raw).toUpperCase() }; }, onFailure: (ip, code) => { if (COUNTED.has(code)) noteFailure(ip, code); } });
  const server = https.createServer({ key: tlsKey, cert: certPem, minVersion: 'TLSv1.2', maxHeaderSize: 8192 }, async (request, response) => {
    const requestId = randomUUID();
    const send = (status, value) => { if (response.writableEnded) return; response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Request-ID': requestId }); response.end(JSON.stringify(value)); };
    const ip = request.socket.remoteAddress || '';
    try {
      if (failures.isLocked(ip)) fail('TOO_MANY_FAILURES', '잘못된 인증 시도가 많아 잠시 차단했습니다. 15분 뒤에 다시 시도하세요.', 429);
      // 접속 대역은 서버 PC의 Windows 방화벽 규칙이 막는다(설치 스크립트가 등록). 앱은 대역을 따로 검사하지 않는다.
      const route = request.url;
      const invited = request.method === 'GET' && typeof route === 'string' ? invite.INVITE_ROUTE.exec(route) : null;
      if (invited) { throttle(ip, '/i'); await serveInvite(response, invited[1], invited[2] || '', ip); return; }
      if (request.headers.origin) fail('NATIVE_CLIENT_REQUIRED', '치유 설치 프로그램에서 접속해 주세요.', 403);
      throttle(ip, route);
      if (route === '/health/ready' && request.method === 'GET') { send(200, { ok: true, service: 'chiyu-office', version: VERSION }); return; }
      if (request.method !== 'POST') fail('NOT_FOUND', '지원하지 않는 요청입니다.', 404);
      const input = await body(request);
      const execute = async () => {
        if (route === '/v1/bootstrap') return { data: auth.enroll(input, ip, true) };
        if (route === '/v1/pair') return { data: auth.enroll(input, ip, false) };
        const header = request.headers.authorization;
        if (typeof header !== 'string' || !header.startsWith('Bearer ')) fail('AUTH_REQUIRED', '기기 인증이 필요합니다.', 401);
        const identity = auth.identity(header.slice(7), route === '/v1/pair-status', ip);
        if (route === '/v1/pair-status') return { data: { status: identity.status, displayName: identity.displayName || null, role: identity.role || null, officeName: auth.get('office_name') } };
        if (route !== '/v1/rpc') fail('NOT_FOUND', '지원하지 않는 요청입니다.', 404);
        return rpc(identity, input);
      };
      // External marketing calls cannot monopolize the business transaction queue.
      const result = route==='/v1/rpc' && typeof input.operation==='string' && input.operation.startsWith('marketing.') ? await execute() : await serial(execute);
      send(200, { ok: true, ...result });
    } catch (error) {
      const known = error instanceof OfficeError || typeof error.code === 'string';
      if (COUNTED.has(error.code)) noteFailure(ip, error.code);
      send(error.status || (known ? 400 : 500), { ok: false, error: { code: known ? error.code : 'INTERNAL_ERROR', message: known ? error.message : '서버 처리 중 오류가 발생했습니다. 운영자에게 요청 번호를 전달해 주세요.', requestId } });
      if (!known) process.stderr.write(`SERVER_ERROR ${requestId} ${error.name || 'Error'}\n`);
    }
  });
  server.requestTimeout = 60000; server.headersTimeout = 15000; server.keepAliveTimeout = 5000; server.maxConnections = 128;
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(config.port, config.host, resolve); });
  if(options.autoMarketing!==false && process.env.CHIIYU_OFFICE_AUTORUN!=='0') marketing.start();
  const timer = setInterval(() => {
    try { auth.purgeStalePending(); } catch { /* 다음 주기에 다시 */ }
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map(part => [part.type, part.value]));
    const today = `${parts.year}-${parts.month}-${parts.day}`;
    if (`${parts.hour}:${parts.minute}` >= '03:30' && auth.get('backup_attempt_day') !== today) {
      auth.set('backup_attempt_day', today);
      void serial(() => createBackup({ root, auth, key, secondary: config.secondaryBackup })).catch(error => { auth.set('last_backup_error', String(error.code || error.message)); });
    }
  }, 60000); timer.unref();
  async function close() {
    clearInterval(timer); await marketing.close(); closing = true;
    await new Promise(resolve => { server.close(resolve); server.closeIdleConnections(); });
    await queue; business.close(); vault.close(); auth.close(); key.fill(0);
  }
  return { server, close, root, port: server.address().port, fingerprint: hash(cert.raw).toUpperCase(), serial, auth, vault, marketing };
}
module.exports = { VERSION, initialize, start, ensurePairingKey, rotatePairingKey, writePairingToConnectionFile, readPairingKey, READ, WRITE, OWNER_ONLY, ACCOUNT_ADMIN, requiresOwner, TARGETS };
