'use strict';
// 인증 실패가 쌓인 IP를 잠깐 막는다 — 연결 비밀·등록 코드·기기 인증을 찍어 보는 시도를 늦춘다.
// 메모리에만 두므로 서버를 다시 켜면 풀린다. 기록(감사)은 IP마다 1분에 한 번만 남겨 기록장이 넘치지 않게 한다.
class FailureLimiter {
  constructor({ limit = 10, windowMs = 10 * 60000, lockMs = 15 * 60000, auditEveryMs = 60000, maxEntries = 2000, now = Date.now } = {}) {
    Object.assign(this, { limit, windowMs, lockMs, auditEveryMs, maxEntries, now }); this.entries = new Map();
  }
  isLocked(ip) { return (this.entries.get(ip)?.until || 0) > this.now(); }
  /** 실패 한 번을 센다. 돌려주는 값: { count, locked, audit } — audit 이 참일 때만 감사 기록을 남긴다. */
  note(ip) {
    const now = this.now(); let entry = this.entries.get(ip);
    if (!entry || now - entry.first > this.windowMs) entry = { first: now, count: 0, until: 0, audited: 0 };
    entry.count++; if (entry.count >= this.limit) entry.until = now + this.lockMs;
    const audit = now - entry.audited >= this.auditEveryMs; if (audit) entry.audited = now;
    if (this.entries.size >= this.maxEntries) this.entries.clear();
    this.entries.set(ip, entry);
    return { count: entry.count, locked: entry.until > now, audit };
  }
  reset(ip) { this.entries.delete(ip); }
}
module.exports = { FailureLimiter };
