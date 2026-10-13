'use strict';
const { DatabaseSync } = require('node:sqlite');
const { randomUUID, randomBytes } = require('node:crypto');
const { hash, equalHash } = require('./crypto.cjs');

class OfficeError extends Error {
  constructor(code, message, status = 400) { super(message); this.code = code; this.status = status; }
}
const fail = (code, message, status) => { throw new OfficeError(code, message, status); };
function text(value, name, max = 80) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max || /[\x00-\x1f]/.test(value)) fail('INVALID_INPUT', `${name}을 확인해 주세요.`);
  return value.trim();
}
function deviceToken(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value)) fail('AUTH_REQUIRED', '유효한 기기 인증정보가 필요합니다.', 401);
  return value;
}
class OfficeAuth {
  constructor(filename) {
    this.db = new DatabaseSync(filename);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS actors(id TEXT PRIMARY KEY,name TEXT NOT NULL,role TEXT NOT NULL CHECK(role IN('owner','staff')),active INTEGER NOT NULL DEFAULT 1,created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY,actor_id TEXT REFERENCES actors(id),name TEXT NOT NULL,requested_name TEXT NOT NULL,status TEXT NOT NULL CHECK(status IN('pending','active','revoked')),token_hash TEXT NOT NULL UNIQUE,created_at TEXT NOT NULL,last_seen TEXT,ip TEXT);
      CREATE TABLE IF NOT EXISTS audit(seq INTEGER PRIMARY KEY AUTOINCREMENT,at TEXT NOT NULL,actor_id TEXT,device_id TEXT,action TEXT NOT NULL,object_id TEXT,detail TEXT,previous_hash TEXT,entry_hash TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS rpc_replay(device_id TEXT NOT NULL,request_id TEXT NOT NULL,request_hash TEXT NOT NULL,response_enc TEXT NOT NULL,created_at TEXT NOT NULL,PRIMARY KEY(device_id,request_id));
      CREATE TABLE IF NOT EXISTS invites(id TEXT PRIMARY KEY,token_hash TEXT NOT NULL UNIQUE,created_by TEXT,created_at TEXT NOT NULL,expires_at INTEGER NOT NULL,uses INTEGER NOT NULL DEFAULT 0,max_uses INTEGER NOT NULL,revoked INTEGER NOT NULL DEFAULT 0);`);
    // 역할은 운영자와 직원 둘뿐이다(2026-10-13). 예전 미리보기판의 「검토자」는 직원으로 읽는다.
    this.db.exec("UPDATE actors SET role='staff' WHERE role='reviewer'");
  }
  transaction(work) { this.db.exec('BEGIN IMMEDIATE'); try { const result = work(); this.db.exec('COMMIT'); return result; } catch (e) { this.db.exec('ROLLBACK'); throw e; } }
  get(key) { return this.db.prepare('SELECT value FROM meta WHERE key=?').get(key)?.value ?? null; }
  set(key, value) { this.db.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, String(value)); }
  event(identity, action, objectId = null, detail = null) {
    const previous = this.db.prepare('SELECT entry_hash FROM audit ORDER BY seq DESC LIMIT 1').get()?.entry_hash || '';
    const at = new Date().toISOString();
    const actorId = identity?.actorId ?? null, deviceId = identity?.deviceId ?? null;
    const entry = hash(JSON.stringify([previous, at, actorId, deviceId, action, objectId, detail]));
    this.db.prepare('INSERT INTO audit(at,actor_id,device_id,action,object_id,detail,previous_hash,entry_hash) VALUES(?,?,?,?,?,?,?,?)').run(at, actorId, deviceId, action, objectId, detail, previous || null, entry);
  }
  provision(code, officeName, recovery = false) {
    const owner = this.db.prepare("SELECT id FROM actors WHERE role='owner' AND active=1 LIMIT 1").get();
    if (owner && !recovery) fail('ALREADY_INITIALIZED', '이미 운영자가 등록된 서버입니다.');
    if (this.get('bootstrap_hash') && !recovery) fail('ALREADY_INITIALIZED', '최초 등록 정보가 이미 있습니다.');
    this.transaction(() => {
      this.set('office_name', text(officeName, '사무소 이름'));
      this.set('bootstrap_hash', hash(code)); this.set('bootstrap_expires', Date.now() + 7 * 86400000);
      this.set('bootstrap_actor', owner?.id || '');
      this.event(null, recovery ? 'owner.recovery_code_issued' : 'server.initialized');
    });
  }
  /** 연결 파일에 든 «연결 비밀». 이것을 아는 사람만 기기 등록을 요청할 수 있다(설치한 사람 = 연결 파일을 받은 사람). */
  setPairingKey(plain, envelope) {
    this.transaction(() => { this.set('pairing_hash', hash(plain)); this.set('pairing_enc', JSON.stringify(envelope)); this.event(null, 'pairing_key.set'); });
  }
  hasPairingKey() { return Boolean(this.get('pairing_hash')); }
  checkPairingKey(candidate) {
    const stored = this.get('pairing_hash');
    if (!stored) fail('PAIRING_KEY_NOT_SET', '서버에 연결 비밀이 아직 없습니다. 서버를 다시 시작하거나 운영자에게 새 연결 파일을 요청하세요.', 409);
    if (typeof candidate !== 'string' || candidate.length < 20 || candidate.length > 200 || !equalHash(hash(candidate), stored)) fail('PAIRING_KEY_INVALID', '연결 파일의 연결 비밀이 맞지 않습니다. 운영자에게 받은 최신 연결 파일을 불러오세요.', 403);
  }
  /**
   * 직원 초대 링크. 운영자만 만든다. 링크를 연 사람은 설치 파일과 연결 파일을 받고,
   * 그 연결 파일로 등록을 «요청»할 수 있을 뿐이다 — 쓰려면 여전히 운영자 승인이 필요하다.
   * 링크는 기한(기본 72시간)과 횟수(기본 3번) 제한이 있고 언제든 모두 무효로 할 수 있다.
   */
  createInvite(identity, { hours = 72, maxUses = 3 } = {}) {
    this.owner(identity);
    const h = Number(hours), n = Number(maxUses);
    if (!Number.isInteger(h) || h < 1 || h > 24 * 14) fail('INVALID_INPUT', '초대 링크 기한은 1시간~14일 사이로 정해 주세요.');
    if (!Number.isInteger(n) || n < 1 || n > 50) fail('INVALID_INPUT', '초대 링크 사용 횟수는 1~50번 사이로 정해 주세요.');
    const raw = randomBytes(32).toString('base64url'), id = randomUUID(), expiresAt = Date.now() + h * 3600000;
    this.transaction(() => {
      this.db.prepare('INSERT INTO invites(id,token_hash,created_by,created_at,expires_at,max_uses) VALUES(?,?,?,?,?,?)').run(id, hash(raw), identity.actorId ?? null, new Date().toISOString(), expiresAt, n);
      this.event(identity, 'invite.created', id, `${h}h/${n}`);
    });
    return { inviteId: id, token: raw, expiresAt: new Date(expiresAt).toISOString(), maxUses: n };
  }
  checkInvite(raw) {
    if (typeof raw !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(raw)) fail('INVITE_INVALID', '초대 링크가 맞지 않습니다.', 404);
    const row = this.db.prepare('SELECT id,expires_at,uses,max_uses,revoked FROM invites WHERE token_hash=?').get(hash(raw));
    if (!row || row.revoked || row.expires_at < Date.now() || row.uses >= row.max_uses) fail('INVITE_INVALID', '초대 링크가 없거나 기한·횟수가 다 되었습니다. 운영자에게 새 링크를 받으세요.', 404);
    return { inviteId: row.id, expiresAt: new Date(row.expires_at).toISOString(), remaining: row.max_uses - row.uses };
  }
  /** 연결 파일을 내줄 때만 한 번 쓴 것으로 센다(페이지를 열어 보거나 설치 파일만 받는 것은 세지 않는다). */
  consumeInvite(raw, ip = '') {
    return this.transaction(() => {
      const invite = this.checkInvite(raw);
      this.db.prepare('UPDATE invites SET uses=uses+1 WHERE id=?').run(invite.inviteId);
      this.event(null, 'invite.used', invite.inviteId, ip || null);
      return { ...invite, remaining: invite.remaining - 1 };
    });
  }
  revokeInvites(identity) {
    this.owner(identity);
    return this.transaction(() => {
      const changed = this.db.prepare('UPDATE invites SET revoked=1 WHERE revoked=0').run().changes;
      this.event(identity, 'invite.revoked_all', null, String(changed));
      return { ok: true, revoked: Number(changed) };
    });
  }
  /** 승인되지 않은 채 오래 쌓인 등록 요청은 지운다. 요청 목록이 스팸으로 채워지는 것을 막는다. */
  purgeStalePending(maxAgeMs = 3 * 86400000) {
    const cutoff = new Date(Date.now() - maxAgeMs).toISOString();
    const stale = this.db.prepare("SELECT id FROM devices WHERE status='pending' AND actor_id IS NULL AND created_at<?").all(cutoff);
    if (!stale.length) return 0;
    this.transaction(() => { for (const row of stale) { this.db.prepare('DELETE FROM devices WHERE id=?').run(row.id); } this.event(null, 'device.pair_expired', null, String(stale.length)); });
    return stale.length;
  }
  enroll(input, ip, bootstrap = false) {
    const credential = deviceToken(input.deviceToken);
    const name = text(input.deviceName, '컴퓨터 이름'), person = text(input.displayName, '사용자 이름');
    const stored = this.db.prepare('SELECT id,status FROM devices WHERE token_hash=?').get(hash(credential));
    if (stored) return { deviceId: stored.id, status: stored.status };
    return this.transaction(() => {
      let actorId = null;
      if (bootstrap) {
        if (!this.get('bootstrap_hash') || !equalHash(hash(String(input.code || '')), this.get('bootstrap_hash')) || Number(this.get('bootstrap_expires')) < Date.now()) fail('BOOTSTRAP_INVALID', '최초 운영자 등록 코드가 틀렸거나 만료·사용되었습니다.', 403);
        actorId = this.get('bootstrap_actor') || randomUUID();
        if (!this.get('bootstrap_actor')) this.db.prepare("INSERT INTO actors(id,name,role,created_at) VALUES(?,?,'owner',?)").run(actorId, person, new Date().toISOString());
        this.db.prepare("DELETE FROM meta WHERE key IN('bootstrap_hash','bootstrap_expires','bootstrap_actor')").run();
      } else {
        this.checkPairingKey(input.pairingKey);
        if (!this.db.prepare("SELECT id FROM actors WHERE role='owner' AND active=1 LIMIT 1").get()) fail('OWNER_NOT_REGISTERED', '먼저 대표 PC에서 최초 운영자를 등록해 주세요.', 409);
        if (this.db.prepare("SELECT count(*) AS n FROM devices WHERE status='pending'").get().n >= 100) fail('PAIRING_QUEUE_FULL', '승인 대기 기기가 너무 많습니다. 운영자가 목록을 정리해 주세요.', 429);
        if (ip && this.db.prepare("SELECT count(*) AS n FROM devices WHERE status='pending' AND ip=?").get(ip).n >= 5) fail('PAIRING_QUEUE_FULL', '이 컴퓨터에서 승인 대기 중인 요청이 너무 많습니다. 운영자가 처리한 뒤 다시 요청하세요.', 429);
      }
      const id = randomUUID(), status = bootstrap ? 'active' : 'pending';
      this.db.prepare('INSERT INTO devices(id,actor_id,name,requested_name,status,token_hash,created_at,last_seen,ip) VALUES(?,?,?,?,?,?,?,?,?)').run(id, actorId, name, person, status, hash(credential), new Date().toISOString(), new Date().toISOString(), ip);
      this.event(actorId ? { actorId, deviceId: id } : null, bootstrap ? 'owner.device_registered' : 'device.pair_requested', id);
      return { deviceId: id, status };
    });
  }
  identity(credential, allowPending = false, ip = '') {
    const row = this.db.prepare(`SELECT d.id deviceId,d.actor_id actorId,d.name deviceName,d.status,a.name displayName,a.role,a.active FROM devices d LEFT JOIN actors a ON a.id=d.actor_id WHERE d.token_hash=?`).get(hash(deviceToken(credential)));
    if (!row) fail('AUTH_REQUIRED', '등록되지 않은 기기입니다.', 401);
    if (row.status === 'revoked') fail('DEVICE_REVOKED', '이 컴퓨터의 접속 권한이 해제되었습니다.', 403);
    if (row.status === 'pending') { if (allowPending) return row; fail('DEVICE_PENDING', '대표의 기기 승인을 기다리고 있습니다.', 403); }
    if (!row.active || !row.actorId) fail('ACCOUNT_DISABLED', '사용이 중지된 계정입니다.', 403);
    this.db.prepare('UPDATE devices SET last_seen=?,ip=? WHERE id=?').run(new Date().toISOString(), ip, row.deviceId);
    return row;
  }
  owner(identity) { if (identity?.role !== 'owner') fail('OWNER_REQUIRED', '운영자만 사용할 수 있습니다.', 403); }
  overview(identity) {
    this.owner(identity);
    return {
      officeName: this.get('office_name'),
      users: this.db.prepare('SELECT id userId,name displayName,role,active,created_at createdAt FROM actors ORDER BY created_at').all(),
      devices: this.db.prepare(`SELECT d.id deviceId,d.actor_id userId,d.name,d.requested_name requestedName,d.status,d.created_at createdAt,d.last_seen lastSeenAt,d.ip lastIp,a.name userName,a.role FROM devices d LEFT JOIN actors a ON a.id=d.actor_id ORDER BY d.created_at`).all(),
      audit: this.db.prepare('SELECT seq,at,actor_id actorId,device_id deviceId,action,object_id objectId,detail FROM audit ORDER BY seq DESC LIMIT 100').all(),
      mode: 'office-server', note: '계정과 기기 권한은 24시간 서버에서 검사합니다.'
    };
  }
  approve(identity, input) {
    this.owner(identity);
    const id = text(input.deviceId, '기기 ID');
    const pending = this.db.prepare("SELECT * FROM devices WHERE id=? AND status='pending'").get(id);
    if (!pending) fail('NOT_PENDING', '승인 대기 중인 기기가 아닙니다.', 409);
    return this.transaction(() => {
      let actorId = input.userId ? text(input.userId, '사용자 ID') : null;
      if (actorId) {
        if (!this.db.prepare('SELECT id FROM actors WHERE id=? AND active=1').get(actorId)) fail('USER_NOT_FOUND', '활성 사용자 계정을 찾지 못했습니다.');
      } else {
        const role = input.role ?? 'staff';
        if (role !== 'staff') fail('INVALID_ROLE', '직원 권한으로만 승인할 수 있습니다.');
        actorId = randomUUID();
        this.db.prepare('INSERT INTO actors(id,name,role,created_at) VALUES(?,?,?,?)').run(actorId, text(input.displayName || pending.requested_name, '사용자 이름'), role, new Date().toISOString());
      }
      this.db.prepare("UPDATE devices SET actor_id=?,status='active' WHERE id=?").run(actorId, id);
      this.event(identity, 'device.approved', id, actorId);
      return { ok: true, deviceId: id, userId: actorId };
    });
  }
  revoke(identity, input) {
    this.owner(identity); const id = text(input.deviceId, '기기 ID');
    const device = this.db.prepare('SELECT actor_id,status FROM devices WHERE id=?').get(id);
    if (!device) fail('NOT_FOUND', '기기를 찾지 못했습니다.', 404);
    const ownerDevices = this.db.prepare("SELECT count(*) n FROM devices d JOIN actors a ON a.id=d.actor_id WHERE d.status='active' AND a.role='owner' AND a.active=1").get().n;
    const targetOwner = this.db.prepare("SELECT id FROM actors WHERE id=? AND role='owner' AND active=1").get(device.actor_id);
    if (targetOwner && device.status === 'active' && ownerDevices <= 1) fail('LAST_OWNER_DEVICE', '마지막 운영자 기기는 해제할 수 없습니다. 대표의 다른 PC를 먼저 승인하세요.', 409);
    this.transaction(() => { this.db.prepare("UPDATE devices SET status='revoked' WHERE id=?").run(id); this.event(identity, 'device.revoked', id); });
    return { ok: true };
  }
  saveUser(identity, input) {
    this.owner(identity); const name = text(input.displayName, '사용자 이름');
    if ((input.role ?? 'staff') !== 'staff') fail('INVALID_ROLE', '직원 권한만 지정할 수 있습니다.');
    const id = input.userId || randomUUID();
    const existing = this.db.prepare('SELECT role FROM actors WHERE id=?').get(id);
    if (existing?.role === 'owner') fail('OWNER_PROTECTED', '운영자 권한은 직원 편집에서 변경할 수 없습니다.');
    this.transaction(() => {
      this.db.prepare('INSERT INTO actors(id,name,role,created_at) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,role=excluded.role').run(id,name,'staff',new Date().toISOString());
      this.event(identity,'user.saved',id);
    });
    return { userId: id, ok: true };
  }
  removeUser(identity, input) {
    this.owner(identity); const id = text(input.userId, '사용자 ID');
    if (this.db.prepare('SELECT role FROM actors WHERE id=?').get(id)?.role === 'owner') fail('OWNER_PROTECTED', '운영자 계정은 중지할 수 없습니다.');
    this.transaction(() => { this.db.prepare('UPDATE actors SET active=0 WHERE id=?').run(id); this.db.prepare("UPDATE devices SET status='revoked' WHERE actor_id=?").run(id); this.event(identity,'user.disabled',id); });
    return { ok: true };
  }
  close() { this.db.close(); }
}
module.exports = { OfficeAuth, OfficeError, fail, text };
