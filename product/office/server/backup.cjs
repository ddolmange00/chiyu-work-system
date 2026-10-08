'use strict';
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DatabaseSync, backup } = require('node:sqlite');
const { gzipSync, gunzipSync } = require('node:zlib');
const { encrypt, decrypt, unwrapKey, saveKey, hash } = require('./crypto.cjs');
const { OfficeError } = require('./auth.cjs');
const { snapshotMarketing, restoreMarketing } = require('./marketingBackup.cjs');
const MAX_BACKUP = 512 * 1024 * 1024;
const businessPath = root => path.join(root, 'business', '개인금고', 'chiyu-local.sqlite3');

async function createBackup({ root, auth, key, secondary = '' }) {
  const staging = path.join(root, '.backup-staging', randomUUID());
  await fsp.mkdir(staging, { recursive: true });
  try {
    const source = new DatabaseSync(businessPath(root), { readOnly: true });
    try { await backup(source, path.join(staging, 'business.sqlite3')); } finally { source.close(); }
    await backup(auth.db, path.join(staging, 'control.sqlite3'));
    const files = {};
    for (const name of ['business.sqlite3', 'control.sqlite3']) {
      const filename = path.join(staging, name);
      const db = new DatabaseSync(filename, { readOnly: true });
      try { if (Object.values(db.prepare('PRAGMA quick_check').get())[0] !== 'ok') throw new Error('BACKUP_DATABASE_INVALID'); } finally { db.close(); }
      const content = await fsp.readFile(filename);
      files[name] = { sha256: hash(content), data: content.toString('base64') };
    }
    const payload = {
      files,
      marketingFiles: await snapshotMarketing(root),
      certificate: await fsp.readFile(path.join(root, 'server-cert.pem'), 'utf8'),
      tlsKey: JSON.parse(await fsp.readFile(path.join(root, 'server-tls.enc'), 'utf8')),
      // Server-side credentials are encrypted; no personal Claude sessions are copied.
      marketingCredentials: fs.existsSync(path.join(root, 'marketing-credentials.enc')) ? JSON.parse(await fsp.readFile(path.join(root, 'marketing-credentials.enc'), 'utf8')) : null,
      ga4Credentials: fs.existsSync(path.join(root, 'ga4.enc')) ? JSON.parse(await fsp.readFile(path.join(root, 'ga4.enc'), 'utf8')) : null
    };
    const createdAt = new Date().toISOString();
    const wrappedKey = JSON.parse(await fsp.readFile(path.join(root, 'recovery-envelope.json'), 'utf8'));
    const packed = gzipSync(Buffer.from(JSON.stringify(payload))).toString('base64');
    const result = { format: 'chiyu-office-backup', version: 1, createdAt, wrappedKey, encrypted: encrypt(key, packed, `chiyu-office-backup/v1|${createdAt}`) };
    const backupDir = path.join(root, 'backups'); await fsp.mkdir(backupDir, { recursive: true });
    const filename = `chiyu-office-${createdAt.replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}.chiyubackup`;
    const destination = path.join(backupDir, filename);
    await fsp.writeFile(destination + '.tmp', JSON.stringify(result), { flag: 'wx', mode: 0o600 });
    await fsp.rename(destination + '.tmp', destination);
    auth.set('last_backup', createdAt);
    let secondaryError = null;
    if (secondary) {
      try {
        if (!path.isAbsolute(secondary) || path.resolve(secondary) === path.resolve(backupDir)) throw new Error('백업 폴더와 다른 절대경로를 지정해야 합니다.');
        await fsp.mkdir(secondary, { recursive: true });
        const copy = path.join(secondary, filename);
        await fsp.copyFile(destination, copy + '.tmp'); await fsp.rename(copy + '.tmp', copy);
        if (hash(await fsp.readFile(copy)) !== hash(await fsp.readFile(destination))) throw new Error('2차 백업 검증 실패');
      } catch (error) { secondaryError = error.message; }
    }
    auth.set('last_backup_error', secondaryError || '');
    auth.event(null, 'backup.completed', filename, secondaryError ? 'secondary_failed' : 'ok');
    // Strict filename filter: never delete user-created files or unrelated backups.
    const backups = (await fsp.readdir(backupDir)).filter(name => /^chiyu-office-\d{4}-.*\.chiyubackup$/.test(name)).sort().reverse();
    for (const old of backups.slice(30)) await fsp.unlink(path.join(backupDir, old));
    return { path: destination, filename, size: (await fsp.stat(destination)).size, createdAt, secondaryError };
  } finally { await fsp.rm(staging, { recursive: true, force: true }); }
}
function decodeBackup(filename, recoveryCode) {
  if (fs.statSync(filename).size > MAX_BACKUP) throw new Error('BACKUP_TOO_LARGE');
  const item = JSON.parse(fs.readFileSync(filename, 'utf8'));
  if (item.format !== 'chiyu-office-backup' || item.version !== 1 || typeof item.createdAt !== 'string') throw new Error('UNSUPPORTED_BACKUP');
  let key;
  try {
    key = unwrapKey(item.wrappedKey, recoveryCode.trim());
    const packed = decrypt(key, item.encrypted, `chiyu-office-backup/v1|${item.createdAt}`);
    const body = JSON.parse(gunzipSync(Buffer.from(packed, 'base64'), { maxOutputLength: MAX_BACKUP }).toString('utf8'));
    for (const name of ['business.sqlite3', 'control.sqlite3']) {
      const file = body.files?.[name];
      if (!file || hash(Buffer.from(file.data, 'base64')) !== file.sha256) throw new Error('BACKUP_INTEGRITY_ERROR');
    }
    return { body, key, item };
  } catch (error) { key?.fill(0); throw new OfficeError('BACKUP_AUTHENTICATION_FAILED', '복구 코드가 틀렸거나 백업이 손상되었습니다. 기존 자료는 변경하지 않았습니다.'); }
}
async function restoreBackup(filename, recoveryCode, destination) {
  const root = path.resolve(destination);
  if (fs.existsSync(root) && (await fsp.readdir(root)).length) throw new OfficeError('DESTINATION_NOT_EMPTY', '복구는 비어 있는 새 폴더에만 가능합니다. 기존 서버 자료를 덮어쓰지 않습니다.');
  const { body, key, item } = decodeBackup(filename, recoveryCode);
  try {
    await fsp.mkdir(path.dirname(businessPath(root)), { recursive: true });
    await fsp.writeFile(businessPath(root), Buffer.from(body.files['business.sqlite3'].data, 'base64'), { flag: 'wx' });
    await fsp.writeFile(path.join(root, 'office-control.sqlite3'), Buffer.from(body.files['control.sqlite3'].data, 'base64'), { flag: 'wx' });
    for (const filename of [businessPath(root), path.join(root, 'office-control.sqlite3')]) {
      const db = new DatabaseSync(filename);
      try { if (Object.values(db.prepare('PRAGMA quick_check').get())[0] !== 'ok') throw new Error('RESTORE_DATABASE_INVALID'); } finally { db.close(); }
    }
    await fsp.writeFile(path.join(root, 'server-cert.pem'), body.certificate);
    await fsp.writeFile(path.join(root, 'server-tls.enc'), JSON.stringify(body.tlsKey));
    await fsp.writeFile(path.join(root, 'recovery-envelope.json'), JSON.stringify(item.wrappedKey));
    if (body.marketingCredentials) await fsp.writeFile(path.join(root, 'marketing-credentials.enc'), JSON.stringify(body.marketingCredentials));
    await restoreMarketing(root, body.marketingFiles);
    if (body.ga4Credentials) await fsp.writeFile(path.join(root, 'ga4.enc'), JSON.stringify(body.ga4Credentials));
    saveKey(path.join(root, 'master-key.dpapi'), key);
    // A restored old backup must not resurrect a previously revoked device token.
    const db = new DatabaseSync(path.join(root, 'office-control.sqlite3'));
    try { db.exec("UPDATE devices SET status='revoked'; DELETE FROM rpc_replay; DELETE FROM meta WHERE key IN('bootstrap_hash','bootstrap_expires','bootstrap_actor');"); } finally { db.close(); }
    return { root, createdAt: item.createdAt, integrity: 'ok', allDevicesRequireApproval: true };
  } finally { key.fill(0); }
}
module.exports = { createBackup, decodeBackup, restoreBackup, businessPath };
