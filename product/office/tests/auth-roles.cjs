'use strict';
// 역할 규칙만 검증하는 가벼운 시험 — 공공 아카이브나 설치 묶음 없이 돈다.
// 운영자와 직원의 차이는 계정 관리(등록·승인·차단)뿐이고, 「검토자」 역할은 없다.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { OfficeAuth } = require('../server/auth.cjs');
const { READ, WRITE, OWNER_ONLY } = require('../server/server.cjs');

const rejects = (work, code) => assert.throws(work, error => error.code === code, `${code} 가 나와야 합니다`);
const token = () => randomBytes(32).toString('base64url');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chiyu-auth-roles-'));
const auth = new OfficeAuth(path.join(dir, 'control.sqlite3'));
try {
  auth.provision('bootstrap-code', '시험 사무소');
  const ownerToken = token(), staffToken = token(), staff2Token = token();
  const ownerDevice = auth.enroll({ deviceToken: ownerToken, deviceName: '대표 PC', displayName: '대표', code: 'bootstrap-code' }, '127.0.0.1', true);
  assert.equal(ownerDevice.status, 'active');
  const owner = auth.identity(ownerToken);
  assert.equal(owner.role, 'owner');

  // 직원 신청 → 승인 전에는 못 쓴다.
  const pending = auth.enroll({ deviceToken: staffToken, deviceName: '직원 PC', displayName: '직원1' }, '127.0.0.1', false);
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

  // 서버가 운영자 전용으로 막는 업무 연산은 없다(계정 관리는 auth 가 따로 막는다).
  assert.equal(OWNER_ONLY.size, 0);
  for (const gone of ['ga4Config', 'ga4Report', 'saveGa4Config', 'clearGa4Config']) {
    assert.equal(READ.has(gone) || WRITE.has(gone), false, `${gone} 은 없어졌습니다`);
  }
  console.log('PASS auth-roles: 운영자·직원 2역할, 계정 관리만 운영자 전용, 검토자 정리, GA 연산 제거');
} finally {
  try { auth.close(); } catch { /* 이미 닫음 */ }
  fs.rmSync(dir, { recursive: true, force: true });
}
