'use strict';
// 역할 규칙만 검증하는 가벼운 시험 — 공공 아카이브나 설치 묶음 없이 돈다.
// 운영자와 직원의 차이는 계정 관리(등록·승인·차단)뿐이고, 「검토자」 역할은 없다.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { OfficeAuth } = require('../server/auth.cjs');
const { READ, WRITE, OWNER_ONLY, ACCOUNT_ADMIN, requiresOwner, ensurePairingKey, rotatePairingKey, readPairingKey, writePairingToConnectionFile } = require('../server/server.cjs');
const { FailureLimiter } = require('../server/lockout.cjs');
const invite = require('../server/invite.cjs');

const rejects = (work, code) => assert.throws(work, error => error.code === code, `${code} 가 나와야 합니다`);
const token = () => randomBytes(32).toString('base64url');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chiyu-auth-roles-'));
const auth = new OfficeAuth(path.join(dir, 'control.sqlite3'));
(async () => {
try {
  auth.provision('bootstrap-code', '시험 사무소');
  const pairing = token();
  auth.setPairingKey(pairing, { v: 1 });   // 서버는 암호화한 사본을 같이 두지만 검사는 해시로 한다
  const ownerToken = token(), staffToken = token(), staff2Token = token();
  const ownerDevice = auth.enroll({ deviceToken: ownerToken, deviceName: '대표 PC', displayName: '대표', code: 'bootstrap-code' }, '127.0.0.1', true);
  assert.equal(ownerDevice.status, 'active');
  const owner = auth.identity(ownerToken);
  assert.equal(owner.role, 'owner');

  // 직원 신청 → 승인 전에는 못 쓴다.
  // 연결 파일의 비밀을 모르면 등록 요청 자체를 할 수 없다.
  rejects(() => auth.enroll({ deviceToken: token(), deviceName: '낯선 PC', displayName: '낯선 사람' }, '10.0.0.9', false), 'PAIRING_KEY_INVALID');
  rejects(() => auth.enroll({ deviceToken: token(), deviceName: '낯선 PC', displayName: '낯선 사람', pairingKey: token() }, '10.0.0.9', false), 'PAIRING_KEY_INVALID');
  assert.equal(auth.db.prepare("SELECT count(*) n FROM devices WHERE status='pending'").get().n, 0);
  const pending = auth.enroll({ deviceToken: staffToken, deviceName: '직원 PC', displayName: '직원1', pairingKey: pairing }, '127.0.0.1', false);
  assert.equal(pending.status, 'pending');
  rejects(() => auth.identity(staffToken), 'DEVICE_PENDING');

  // 검토자 역할은 없다. 승인은 직원으로만 된다.
  rejects(() => auth.approve(owner, { deviceId: pending.deviceId, role: 'reviewer' }), 'INVALID_ROLE');
  rejects(() => auth.approve(owner, { deviceId: pending.deviceId, role: 'owner' }), 'INVALID_ROLE');
  auth.approve(owner, { deviceId: pending.deviceId, role: 'staff', displayName: '직원1' });
  const staff = auth.identity(staffToken);
  assert.equal(staff.role, 'staff');

  // 직원은 계정 관리를 못 한다. 이것이 운영자와의 유일한 차이다.
  rejects(() => auth.overview(staff), 'OWNER_REQUIRED');
  rejects(() => auth.approve(staff, { deviceId: pending.deviceId }), 'OWNER_REQUIRED');
  rejects(() => auth.revoke(staff, { deviceId: ownerDevice.deviceId }), 'OWNER_REQUIRED');
  rejects(() => auth.saveUser(staff, { displayName: '누구', role: 'staff' }), 'OWNER_REQUIRED');
  rejects(() => auth.removeUser(staff, { userId: staff.actorId }), 'OWNER_REQUIRED');

  // 운영자는 직원 계정을 만들고 지울 수 있고, 역할은 직원만 지정된다.
  rejects(() => auth.saveUser(owner, { displayName: '검토', role: 'reviewer' }), 'INVALID_ROLE');
  const saved = auth.saveUser(owner, { displayName: '직원2', role: 'staff' });
  assert.equal(saved.ok, true);
  assert.deepEqual(auth.overview(owner).users.map(user => user.role).sort(), ['owner', 'staff', 'staff']);

  // 한 컴퓨터(IP)가 승인 대기를 5개까지만 쌓을 수 있다. 연결 비밀이 새어도 목록이 스팸으로 차지 않는다.
  for (let i = 0; i < 5; i++) auth.enroll({ deviceToken: token(), deviceName: `대기${i}`, displayName: '대기', pairingKey: pairing }, '10.0.0.7', false);
  rejects(() => auth.enroll({ deviceToken: token(), deviceName: '여섯째', displayName: '대기', pairingKey: pairing }, '10.0.0.7', false), 'PAIRING_QUEUE_FULL');
  // 승인되지 않은 채 오래된 요청은 정리된다(승인된 기기는 그대로).
  auth.db.prepare("UPDATE devices SET created_at='2020-01-01T00:00:00.000Z' WHERE status='pending'").run();
  assert.equal(auth.purgeStalePending(), 5);
  assert.equal(auth.db.prepare("SELECT count(*) n FROM devices WHERE status='active'").get().n, 2);

  // 직원 초대 링크: 운영자만 만들고, 기한·횟수가 지나거나 무효화하면 못 쓴다. 페이지 열기는 횟수를 쓰지 않는다.
  {
    rejects(() => auth.createInvite(staff), 'OWNER_REQUIRED');
    rejects(() => auth.revokeInvites(staff), 'OWNER_REQUIRED');
    rejects(() => auth.createInvite(owner, { hours: 0 }), 'INVALID_INPUT');
    rejects(() => auth.createInvite(owner, { maxUses: 51 }), 'INVALID_INPUT');
    const made = auth.createInvite(owner, { hours: 1, maxUses: 2 });
    assert.match(made.token, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(auth.db.prepare('SELECT count(*) n FROM invites WHERE token_hash=?').get(made.token).n, 0, '토큰 원문은 저장하지 않는다');
    assert.ok(invite.INVITE_ROUTE.test(`/i/${made.token}`) && invite.INVITE_ROUTE.test(`/i/${made.token}/connection.json`) && invite.INVITE_ROUTE.test(`/i/${made.token}/setup.exe`));
    assert.equal(invite.INVITE_ROUTE.test(`/i/${made.token}/../x`), false);
    assert.equal(auth.checkInvite(made.token).remaining, 2);
    assert.equal(auth.checkInvite(made.token).remaining, 2);
    assert.equal(auth.consumeInvite(made.token, '10.0.0.3').remaining, 1);
    assert.equal(auth.consumeInvite(made.token).remaining, 0);
    rejects(() => auth.checkInvite(made.token), 'INVITE_INVALID');
    rejects(() => auth.consumeInvite(made.token), 'INVITE_INVALID');
    rejects(() => auth.checkInvite(token()), 'INVITE_INVALID');
    rejects(() => auth.checkInvite('../../etc'), 'INVITE_INVALID');
    const late = auth.createInvite(owner);
    auth.db.prepare('UPDATE invites SET expires_at=1 WHERE id=?').run(late.inviteId);
    rejects(() => auth.checkInvite(late.token), 'INVITE_INVALID');
    const fresh = auth.createInvite(owner);
    assert.equal(auth.revokeInvites(owner).revoked >= 1, true);
    rejects(() => auth.checkInvite(fresh.token), 'INVITE_INVALID');
    // 페이지는 사무소 이름 등을 그대로 HTML 에 넣지 않는다. 연결 파일에는 등록 코드·복구 코드가 없다.
    const html = invite.invitePage({ token: made.token, officeName: '<script>alert(1)</script>', fingerprint: 'ab'.repeat(32), expiresAt: new Date().toISOString(), remaining: 3, hasInstaller: true, installerName: '"x".exe' });
    assert.equal(html.includes('<script>'), false); assert.ok(html.includes('&lt;script&gt;')); assert.ok(html.includes('ABAB ABAB'));
    assert.ok(html.includes(`href="/i/${made.token}/connection.json"`) && html.includes(`href="/i/${made.token}/setup.exe"`));
    assert.deepEqual(Object.keys(invite.inviteConnection({ serverUrl: 'https://a:1', fingerprint: 'F', pairingKey: 'k', bootstrap: 'x' })).sort(), ['fingerprint', 'format', 'pairingKey', 'serverUrl', 'version']);
    assert.ok(invite.PAGE_HEADERS['Content-Security-Policy'].includes("default-src 'none'"));
    const installRoot = path.join(dir, 'install'); fs.mkdirSync(path.join(installRoot, 'client'), { recursive: true });
    assert.equal(invite.clientInstaller(installRoot), null);
    fs.writeFileSync(path.join(installRoot, 'client', '치유_대표직원용_설치_0.8.0.exe'), 'MZ');
    assert.equal(invite.clientInstaller(installRoot).size, 2);
  }

  // 초대 처리기를 실제 HTTP 로: 페이지 → 설치 파일 → 연결 파일(한 번) → 끝나면 404, 실패는 잠금에 알린다.
  await (async () => {
    const installRoot = path.join(dir, 'install');
    const failuresSeen = [];
    const handler = invite.createInviteHandler({ auth, installRoot, pairingKey: () => pairing, connection: () => ({ serverUrl: 'https://192.168.0.5:43120', fingerprint: 'C'.repeat(64) }), onFailure: (ip, code) => failuresSeen.push(code) });
    const http = require('node:http');
    const server = http.createServer((request, response) => { const hit = invite.INVITE_ROUTE.exec(request.url); if (!hit) { response.writeHead(404); response.end(); return; } void handler(response, hit[1], hit[2] || '', '10.0.0.4'); });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const get = route => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port: server.address().port, path: route }, response => { const parts = []; response.on('data', part => parts.push(part)); response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(parts) })); }).on('error', reject));
    try {
      const made = auth.createInvite(owner, { hours: 1, maxUses: 1 }), route = `/i/${made.token}`;
      const page = await get(route); assert.equal(page.status, 200); assert.match(page.headers['content-security-policy'], /default-src 'none'/); assert.ok(page.body.toString().includes('시험 사무소'));
      const exe = await get(route + '/setup.exe'); assert.equal(exe.status, 200); assert.equal(exe.body.toString(), 'MZ'); assert.match(exe.headers['content-disposition'], /^attachment;/);
      const file = await get(route + '/connection.json'); assert.equal(file.status, 200);
      const connection = JSON.parse(file.body.toString()); assert.equal(connection.pairingKey, pairing); assert.equal(connection.serverUrl, 'https://192.168.0.5:43120'); assert.equal(connection.format, 'chiyu-office-connection');
      auth.checkPairingKey(connection.pairingKey);   // 받은 연결 파일로 등록 요청을 할 수 있다(승인은 따로)
      assert.equal((await get(route + '/connection.json')).status, 404);
      assert.equal((await get(route)).status, 404);
      assert.equal((await get(route + '/setup.exe')).status, 404);
      assert.ok(failuresSeen.length >= 3 && failuresSeen.every(code => code === 'INVITE_INVALID'));
    } finally { await new Promise(resolve => server.close(resolve)); }
  })();

  // 마지막 운영자 기기는 막을 수 없다.
  rejects(() => auth.revoke(owner, { deviceId: ownerDevice.deviceId }), 'LAST_OWNER_DEVICE');

  // 예전 미리보기판의 reviewer 행은 열 때 직원으로 바뀐다.
  auth.db.exec('PRAGMA ignore_check_constraints=ON');
  auth.db.prepare("INSERT INTO actors(id,name,role,created_at) VALUES('legacy','예전 검토자','reviewer','2026-10-01')").run();
  auth.db.exec('PRAGMA ignore_check_constraints=OFF');
  auth.close();
  const reopened = new OfficeAuth(path.join(dir, 'control.sqlite3'));
  assert.equal(reopened.db.prepare("SELECT role FROM actors WHERE id='legacy'").get().role, 'staff');
  reopened.close();

  // 인증 실패가 쌓인 IP는 잠깐 막힌다. 다른 IP는 영향이 없고, 시간이 지나면 풀린다. 기록은 1분에 한 번만.
  {
    let now = 1_000_000; const limiter = new FailureLimiter({ limit: 3, windowMs: 60000, lockMs: 120000, now: () => now });
    assert.equal(limiter.note('1.1.1.1').audit, true);
    assert.equal(limiter.note('1.1.1.1').audit, false);
    assert.equal(limiter.isLocked('1.1.1.1'), false);
    assert.equal(limiter.note('1.1.1.1').locked, true);
    assert.equal(limiter.isLocked('1.1.1.1'), true);
    assert.equal(limiter.isLocked('2.2.2.2'), false);
    now += 121000; assert.equal(limiter.isLocked('1.1.1.1'), false);
    now += 61000; assert.equal(limiter.note('1.1.1.1').count, 1);   // 창이 지나면 처음부터 센다
  }

  // 연결 비밀: 예전 서버에도 시작할 때 만들어지고, 바꾸면 옛 연결 파일로는 새 등록 요청을 못 한다. 연결 파일의 다른 칸은 그대로다.
  {
    const key = randomBytes(32), file = path.join(dir, 'handover'); fs.mkdirSync(file);
    const connection = path.join(file, '사무소연결.chiyuoffice.json');
    fs.writeFileSync(connection, JSON.stringify({ format: 'chiyu-office-connection', version: 1, serverUrl: 'https://a:43120', fingerprint: 'F'.repeat(64) }));
    const legacy = new OfficeAuth(path.join(dir, 'legacy.sqlite3'));
    try {
      const first = ensurePairingKey(legacy, key); assert.equal(first.created, true);
      assert.equal(ensurePairingKey(legacy, key).created, false);
      assert.equal(readPairingKey(legacy, key), first.plain);
      legacy.checkPairingKey(first.plain);
      assert.equal(writePairingToConnectionFile(dir, first.plain), true);
      const written = JSON.parse(fs.readFileSync(connection, 'utf8'));
      assert.equal(written.pairingKey, first.plain); assert.equal(written.serverUrl, 'https://a:43120');
      const next = rotatePairingKey(legacy, key); assert.notEqual(next, first.plain);
      rejects(() => legacy.checkPairingKey(first.plain), 'PAIRING_KEY_INVALID'); legacy.checkPairingKey(next);
      assert.equal(JSON.stringify(readPairingKey(legacy, key)), JSON.stringify(next));
    } finally { legacy.close(); }
  }

  // 서버가 운영자 전용으로 막는 업무 연산은 없다(계정 관리는 auth 가 따로 막는다).
  assert.equal(OWNER_ONLY.size, 0);
  // 직원도 주민번호 등 보호정보를 보고 저장하고, 서류를 만들고, 설정·마케팅을 쓴다. 운영자 전용은 계정 관리뿐이다.
  for (const open of ['sealSensitive', 'openSensitive', 'vaultRecord', 'saveVaultRecord', 'caseDetail', 'convertInquiry', 'deleteCase',
    'saveDocumentSettings', 'saveFormTemplate', 'saveMarketingLimits', 'office.backup', 'office.serverStatus', 'marketing.settings-save']) {
    assert.equal(requiresOwner(open), false, `${open} 은 직원도 할 수 있어야 합니다`);
  }
  assert.deepEqual([...ACCOUNT_ADMIN].sort(), ['accessOverview', 'office.approveDevice', 'office.createInvite', 'office.revokeDevice', 'office.revokeInvites', 'removeDevice', 'removeUser', 'saveUser', 'setDeviceStatus']);
  for (const gone of ['ga4Config', 'ga4Report', 'saveGa4Config', 'clearGa4Config']) {
    assert.equal(READ.has(gone) || WRITE.has(gone), false, `${gone} 은 없어졌습니다`);
  }
  console.log('PASS auth-roles: 운영자·직원 2역할, 계정 관리만 운영자 전용, 연결 비밀·초대 링크·실패 잠금·대기 한도·오래된 요청 정리, 검토자 정리, GA 연산 제거');
} finally {
  try { auth.close(); } catch { /* 이미 닫음 */ }
  fs.rmSync(dir, { recursive: true, force: true });
}
})().catch(error => { console.error(error); process.exitCode = 1; });
