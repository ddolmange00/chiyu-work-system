process.env.CHIIYU_OFFICE_TEST_OFFLINE='1';
process.env.CHIIYU_OFFICE_AUTORUN='0';
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { randomBytes, randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const root = path.resolve(__dirname, '..');
const product = path.resolve(root, '..');
const stage = path.join(root, '.build/server-app');
const { initialize, start } = require(path.join(stage, 'server/server.cjs'));
const { OfficeAuth } = require(path.join(stage, 'server/auth.cjs'));
const { restoreBackup, decodeBackup, businessPath } = require(path.join(stage, 'server/backup.cjs'));
const { establishTrust, officeHttp } = require(path.join(stage, 'runtime/officeConnection.js'));
const testRoot = path.join(root, '.test', 'integration-' + randomUUID());
const dataRoot = path.join(testRoot, 'data');
const records = [];
let service;
function pass(name) { records.push({ name, passed: true }); console.log('PASS ' + name); }
async function rejects(work, code) { await assert.rejects(work, error => error.code === code, code); }
function makeClient(trust) {
  return { trust, deviceToken: randomBytes(32).toString('base64url'), versions: {},
    async rpc(operation, payload = {}, options = {}) {
      const result = await officeHttp(this.trust, '/v1/rpc', { operation, payload, requestId: options.requestId || randomUUID(), expected: { ...this.versions } }, this.deviceToken);
      for(const [key,value] of Object.entries(result.versions || {})) if(result.committed || this.versions[key] === undefined) this.versions[key] = value;
      return result.data;
    },
    async enroll(name, code) { const result = await officeHttp(this.trust, code ? '/v1/bootstrap' : '/v1/pair', {deviceToken:this.deviceToken,deviceName:name+'-PC',displayName:name,...(code?{code}:{pairingKey})}); return result.data; },
    async refresh(operation, payload = {}) { this.versions = {}; return this.rpc(operation,payload); }
  };
}
let pairingKey = '';
(async () => {
  try {
    const prepared = await initialize(dataRoot, { runtimeRoot: path.join(stage,'runtime'), publicArchive: path.join(product,'.runtime/local/public-archive.sqlite3'), port:0,host:'127.0.0.1',officeName:'치유 공유판 자동검증 사무소' });
    const ownerCode = fs.readFileSync(path.join(dataRoot,'handover/대표최초등록.txt'),'utf8').match(/등록 코드: ([A-Za-z0-9_-]+)/)[1];
    const recoveryCode = fs.readFileSync(path.join(dataRoot,'handover/복구코드_별도보관.txt'),'utf8').match(/복구 코드: ([A-Za-z0-9_-]+)/)[1];
    pairingKey = JSON.parse(fs.readFileSync(path.join(dataRoot,'handover/사무소연결.chiyuoffice.json'),'utf8')).pairingKey;
    service = await start(dataRoot);
    let url = `https://127.0.0.1:${service.port}`;
    await rejects(()=>establishTrust(url,'0'.repeat(64)),'CERTIFICATE_MISMATCH'); pass('TLS fingerprint mismatch rejected before enrollment');
    const trust = await establishTrust(url,prepared.fingerprint);
    const rogue = () => ({deviceToken:randomBytes(32).toString('base64url'),deviceName:'낯선-PC',displayName:'낯선사람'});
    await rejects(()=>officeHttp(trust,'/v1/pair',rogue()),'PAIRING_KEY_INVALID'); await rejects(()=>officeHttp(trust,'/v1/pair',{...rogue(),pairingKey:'x'.repeat(43)}),'PAIRING_KEY_INVALID'); pass('Pairing request without the connection-file secret is refused');
    const owner = makeClient(trust), staff = makeClient(trust), staff2 = makeClient(trust);
    await rejects(()=>officeHttp(trust,'/v1/rpc',{operation:'dashboard',payload:{},requestId:randomUUID()}),'AUTH_REQUIRED'); pass('Anonymous business API denied');
    await owner.enroll('검증대표',ownerCode); const ownerSession = await owner.rpc('session'); assert.equal(ownerSession.actor.role,'owner');
    const duplicateOwner = makeClient(trust); await rejects(()=>duplicateOwner.enroll('잘못된대표',ownerCode),'BOOTSTRAP_INVALID'); pass('First owner bootstrap is single-use');
    const staffPair = await staff.enroll('검증직원'); assert.equal(staffPair.status,'pending');
    await rejects(()=>staff.rpc('inquiries'),'DEVICE_PENDING');
    await owner.rpc('office.approveDevice',{deviceId:staffPair.deviceId,role:'staff',displayName:'검증직원'});
    assert.equal((await staff.rpc('session')).actor.role,'staff'); pass('Pending device cannot read until owner approval');
    await rejects(()=>staff.rpc('accessOverview'),'OWNER_REQUIRED');
    await rejects(()=>staff.rpc('office.approveDevice',{deviceId:staffPair.deviceId,role:'owner'}),'OWNER_REQUIRED'); pass('Staff cannot approve devices or read administration');
    const staff2Pair = await staff2.enroll('검증직원2');
    await rejects(()=>owner.rpc('office.approveDevice',{deviceId:staff2Pair.deviceId,role:'reviewer'}),'INVALID_ROLE'); pass('Reviewer role no longer exists: only owner and staff');
    await owner.rpc('office.approveDevice',{deviceId:staff2Pair.deviceId,role:'staff'});
    assert.equal((await staff2.rpc('session')).actor.role,'staff');
    {
      // 직원 초대 링크: 운영자만 만들고, 브라우저 페이지·연결 파일을 내준다. 연결 파일에는 등록 코드가 없고 횟수를 넘기면 막힌다.
      const get = route => new Promise((resolve, reject) => { require('node:https').get({ host:'127.0.0.1', port:service.port, path:route, ca:trust.certPem, checkServerIdentity:()=>undefined }, response => { const parts=[]; response.on('data',part=>parts.push(part)); response.on('end',()=>resolve({ status:response.statusCode, headers:response.headers, body:Buffer.concat(parts).toString('utf8') })); }).on('error',reject); });
      await rejects(()=>staff.rpc('office.createInvite',{}),'OWNER_REQUIRED');
      const made = await owner.rpc('office.createInvite',{hours:1,maxUses:1});
      const route = new URL(made.url).pathname; assert.match(route,/^\/i\/[A-Za-z0-9_-]{43}$/);
      const page = await get(route); assert.equal(page.status,200); assert.match(page.headers['content-security-policy'],/default-src 'none'/); assert.ok(page.body.includes('치유 공유판 자동검증 사무소')); assert.ok(page.body.includes(`href="${route}/connection.json"`));
      const file = await get(route+'/connection.json'); assert.equal(file.status,200); const invited = JSON.parse(file.body);
      assert.equal(invited.pairingKey,pairingKey); assert.equal(invited.fingerprint,prepared.fingerprint); assert.equal(file.body.includes(ownerCode),false);
      assert.equal((await get(route+'/connection.json')).status,404); assert.equal((await get(route)).status,404);
      assert.equal((await get('/i/'+'A'.repeat(43))).status,404);
      pass('Invite link serves the page and connection file once, owner-only, no bootstrap code');
    }

    const [a,b] = await Promise.all([
      staff.rpc('createInquiry',{idempotencyKey:'staff-create',body:{displayName:'공유검증고객-A',phone:'010-2468-1357',source:'온라인',consultationNote:'직원이 입력한 상담'}}),
      owner.rpc('createInquiry',{idempotencyKey:'owner-create',body:{displayName:'공유검증고객-B',phone:'010-2468-1358',source:'온라인'}})
    ]);
    const listed = await owner.rpc('inquiries'); assert.equal(listed.items.length,2); await staff.rpc('inquiries');
    assert.equal((await staff2.rpc('inquiries')).items.length,2); pass('Two concurrent client writes are visible to every approved client');
    const replayId = randomUUID(), replayBody = {idempotencyKey:'replay-1',body:{displayName:'중복방지검증',phone:'010-2468-1359',source:'온라인'}};
    const replayA = await staff.rpc('createInquiry',replayBody,{requestId:replayId});
    const replayB = await staff.rpc('createInquiry',replayBody,{requestId:replayId}); assert.equal(replayA.inquiryId,replayB.inquiryId);
    assert.equal((await owner.rpc('inquiries')).items.length,3); pass('Repeated mutation request is committed once');
    await staff.rpc('updateInquiry',{id:a.inquiryId,body:{consultationNote:'직원의 최신 수정'}});
    await rejects(()=>owner.rpc('updateInquiry',{id:a.inquiryId,body:{consultationNote:'오래된 화면의 덮어쓰기'}}),'EDIT_CONFLICT');
    await owner.refresh('inquiries'); pass('Stale editing client cannot silently overwrite another client');
    const converted = await owner.rpc('convertInquiry',{id:a.inquiryId,idempotencyKey:'convert-1',body:{contractConfirmed:true,privacyNoticeConfirmed:true,sensitiveDataBasisConfirmed:true,legalName:'공유검증고객-A',phone:'010-2468-1357',ageBand:'50대',occupation:'용접공',caseTitle:'공유 서버 어깨 사건',diseaseId:'msk',caseFacts:{bodyPart:'양측 어깨',workPeriod:'12년',incidentOutline:'반복 작업 검증'}}});
    await owner.rpc('caseDetail',{id:converted.caseId});
    await owner.rpc('savePayment',{caseId:converted.caseId,body:{kind:'착수금',amount:100000,paidAt:new Date().toISOString()}});
    const payment = await staff.rpc('payments',{caseId:converted.caseId}); assert.equal(payment.items.length,1); pass('Latest case conversion and payment features use shared data');
    const event = await staff.rpc('createCalendarEvent',{idempotencyKey:'calendar-1',body:{title:'서버공유 일정',startsAt:new Date().toISOString(),priority:'high',caseId:converted.caseId}});
    const calendar = await owner.rpc('calendar',{from:new Date(Date.now()-86400000).toISOString(),to:new Date(Date.now()+86400000).toISOString()});
    assert.ok(calendar.items.some(row=>row.event_id===event.eventId)); pass('Shared calendar creates and reads across clients');
    const sealed = await owner.rpc('sealSensitive',{value:{testSensitive:'대표 전용 테스트'}});
    assert.equal((await owner.rpc('openSensitive',{envelope:sealed})).testSensitive,'대표 전용 테스트');
    assert.equal((await staff.rpc('openSensitive',{envelope:sealed})).testSensitive,'대표 전용 테스트'); pass('Staff works the same as owner except account administration (protected info opens, and is audited)');
    const audit = (await owner.rpc('accessOverview')).audit; assert.ok(audit.some(row=>row.action==='sensitive.opened')); pass('Opening protected information is written to the server audit log');
    const archive = await staff.rpc('archive',{dataset:'public',q:'어깨',limit:3}); assert.ok(archive.total>0 && archive.items.length>0); pass('Public archive searched on server, not copied to each client');
    const auditDb = new DatabaseSync(businessPath(dataRoot),{readOnly:true});
    try { assert.ok(auditDb.prepare('SELECT count(*) n FROM audit_log WHERE actor_id IS NOT NULL AND device_id IS NOT NULL').get().n>0); assert.equal(auditDb.prepare('SELECT count(*) n FROM app_user').get().n,0); } finally { auditDb.close(); }
    pass('Business audit records authenticated actor and device; server has no fake local owner');
    await rejects(()=>owner.rpc('office.revokeDevice',{deviceId:ownerSession.device.id}),'LAST_OWNER_DEVICE'); pass('Last owner device cannot accidentally lock the office out');
    await owner.rpc('office.revokeDevice',{deviceId:staff2Pair.deviceId});
    await rejects(()=>staff2.rpc('inquiries'),'DEVICE_REVOKED'); pass('Revocation blocks the next request immediately');

    await service.close(); service = null;
    const raw = fs.readFileSync(businessPath(dataRoot)); assert.equal(raw.includes(Buffer.from('공유검증고객-A')),false); assert.equal(raw.includes(Buffer.from('010-2468-1357')),false); pass('Customer name and full phone absent from raw business database');
    service = await start(dataRoot); url = `https://127.0.0.1:${service.port}`;
    owner.trust = {...trust,serverUrl:url}; staff.trust={...trust,serverUrl:url};
    assert.equal((await staff.rpc('cases')).items.length,1); pass('Data and approved account survive server restart');
    const result = await owner.rpc('office.backup'); assert.ok(fs.statSync(result.path).size>0);
    const backupText = fs.readFileSync(result.path,'utf8'); assert.equal(backupText.includes('공유검증고객-A'),false); assert.equal(backupText.includes(recoveryCode),false);
    const decoded = decodeBackup(result.path,recoveryCode); decoded.key.fill(0);
    assert.throws(()=>decodeBackup(result.path,'incorrect-recovery-code'),error=>error.code==='BACKUP_AUTHENTICATION_FAILED');
    pass('Portable backup encrypts data and rejects incorrect recovery code');
    await assert.rejects(()=>restoreBackup(result.path,recoveryCode,dataRoot),error=>error.code==='DESTINATION_NOT_EMPTY'); pass('Restore refuses to overwrite existing data');
    const restored = path.join(testRoot,'restored'); await restoreBackup(result.path,recoveryCode,restored);
    const restoredControl = new DatabaseSync(path.join(restored,'office-control.sqlite3'));
    try { assert.equal(restoredControl.prepare("SELECT count(*) n FROM devices WHERE status='active'").get().n,0); } finally { restoredControl.close(); }
    const cfg = JSON.parse(fs.readFileSync(path.join(dataRoot,'server-config.json'),'utf8')); fs.writeFileSync(path.join(restored,'server-config.json'),JSON.stringify(cfg));
    const recoveredOwnerCode = randomBytes(32).toString('base64url'); const recoveredAuth = new OfficeAuth(path.join(restored,'office-control.sqlite3'));
    try { recoveredAuth.provision(recoveredOwnerCode,'복구검증 사무소',true); } finally { recoveredAuth.close(); }
    await service.close(); service=null;
    service=await start(restored); const restoredTrust={...trust,serverUrl:`https://127.0.0.1:${service.port}`};
    await rejects(()=>officeHttp(restoredTrust,'/v1/pair-status',{},staff.deviceToken),'DEVICE_REVOKED');
    const recoveredOwner=makeClient(restoredTrust); await recoveredOwner.enroll('복구대표',recoveredOwnerCode);
    assert.equal((await recoveredOwner.rpc('cases')).items.length,1);
    assert.equal((await recoveredOwner.rpc('payments',{caseId:converted.caseId})).items.length,1);
    pass('Restored server decrypts saved cases and payments; old device tokens stay revoked');
    await fsp.mkdir(path.join(root,'reports'),{recursive:true});
    await fsp.writeFile(path.join(root,'reports/integration.json'),JSON.stringify({finishedAt:new Date().toISOString(),version:'0.8.0-office-preview.2',tests:records,passed:records.length,failed:0,scope:'isolated HTTPS server on loopback with separate client credentials; not a two-physical-PC or boot test'},null,2));
    console.log(`INTEGRATION_OK ${records.length}`);
  } finally {
    if(service) await service.close();
    if(!testRoot.startsWith(path.join(root,'.test')+path.sep))throw new Error('UNSAFE_TEST_CLEANUP');
    await fsp.rm(testRoot,{recursive:true,force:true,maxRetries:5,retryDelay:300});
  }
})().catch(error=>{console.error('INTEGRATION_FAILED',error);process.exitCode=1;});
