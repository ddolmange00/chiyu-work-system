'use strict';
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const os = require('node:os');
const fs = require('node:fs');

const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const token = () => crypto.randomBytes(32).toString('base64url');
function equalHash(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !/^[a-f0-9]{64}$/i.test(a) || !/^[a-f0-9]{64}$/i.test(b)) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}
function encrypt(key, value, aad) {
  if (key.length !== 32) throw new Error('INVALID_KEY');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad));
  const data = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return { v: 1, nonce: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
}
function decrypt(key, item, aad) {
  if (key.length !== 32 || !item || item.v !== 1) throw new Error('INVALID_ENVELOPE');
  const iv = Buffer.from(item.nonce || '', 'base64'), tag = Buffer.from(item.tag || '', 'base64');
  if (iv.length !== 12 || tag.length !== 16 || typeof item.data !== 'string') throw new Error('INVALID_ENVELOPE');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(Buffer.from(aad)); decipher.setAuthTag(tag);
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(item.data, 'base64')), decipher.final()]).toString('utf8'));
}
function dpapi(value, protect) {
  if (process.platform !== 'win32') throw new Error('WINDOWS_DPAPI_REQUIRED');
  // Secret bytes travel through stdin/stdout, not process command lines or log files.
  const script = `Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); $e=[Text.Encoding]::UTF8.GetBytes('CHIYU-OFFICE-v1'); $r=[Security.Cryptography.ProtectedData]::${protect ? 'Protect' : 'Unprotect'}($b,$e,[Security.Cryptography.DataProtectionScope]::LocalMachine); [Console]::Write([Convert]::ToBase64String($r))`;
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { input: value.toString('base64'), encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024 });
  if (result.error || result.status !== 0) throw new Error('DPAPI_FAILED');
  return Buffer.from(result.stdout.trim(), 'base64');
}
function saveKey(filename, key) { fs.writeFileSync(filename, dpapi(key, true), { flag: 'wx', mode: 0o600 }); }
function loadKey(filename) { const key = dpapi(fs.readFileSync(filename), false); if (key.length !== 32) throw new Error('INVALID_KEY'); return key; }
function wrapKey(key, recoveryCode) {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(recoveryCode, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  try { return { kdf: 'scrypt-32768-8-1', salt: salt.toString('base64'), envelope: encrypt(derived, key.toString('base64'), 'chiyu-office-recovery/v1') }; }
  finally { derived.fill(0); }
}
function unwrapKey(item, recoveryCode) {
  if (!item || item.kdf !== 'scrypt-32768-8-1' || Buffer.from(item.salt || '', 'base64').length !== 16) throw new Error('INVALID_RECOVERY_PACKAGE');
  const derived = crypto.scryptSync(recoveryCode, Buffer.from(item.salt, 'base64'), 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  try { const key = Buffer.from(decrypt(derived, item.envelope, 'chiyu-office-recovery/v1'), 'base64'); if (key.length !== 32) throw new Error('INVALID_KEY'); return key; }
  finally { derived.fill(0); }
}
// A self-signed installation-specific certificate. Trust is established by the
// SHA-256 fingerprint delivered locally, not by accepting arbitrary certificates.
function certificate() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 3072 });
  const tlv = (tag, value) => { const b = Buffer.isBuffer(value) ? value : Buffer.from(value); let len = b.length < 128 ? Buffer.from([b.length]) : (() => { let h = b.length.toString(16); if (h.length % 2) h = '0' + h; const n = Buffer.from(h, 'hex'); return Buffer.concat([Buffer.from([0x80 | n.length]), n]); })(); return Buffer.concat([Buffer.from([tag]), len, b]); };
  const seq = (...values) => tlv(0x30, Buffer.concat(values));
  const oid = hex => tlv(0x06, Buffer.from(hex, 'hex'));
  const alg = seq(oid('2a864886f70d01010b'), tlv(0x05, Buffer.alloc(0)));
  const name = seq(tlv(0x31, seq(oid('550403'), tlv(0x0c, 'Chiyu Office Server'))));
  const dt = d => tlv(0x18, d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z').replace('T', ''));
  const before = new Date(Date.now() - 5 * 60 * 1000), after = new Date(); after.setUTCFullYear(after.getUTCFullYear() + 5);
  const serial = crypto.randomBytes(16); serial[0] &= 0x7f; serial[0] |= 1;
  const hosts = ['localhost', os.hostname()];
  const ips = new Set(['127.0.0.1']);
  for (const entries of Object.values(os.networkInterfaces())) for (const entry of entries || []) if (entry.family === 'IPv4') ips.add(entry.address);
  const san = seq(...hosts.map(host => tlv(0x82, host)), ...[...ips].map(ip => tlv(0x87, Buffer.from(ip.split('.').map(Number)))));
  const extensions = tlv(0xa3, seq(
    seq(oid('551d13'), tlv(0x01, Buffer.from([0xff])), tlv(0x04, seq(tlv(0x01, Buffer.from([0xff]))))),
    seq(oid('551d11'), tlv(0x04, san)),
    seq(oid('551d25'), tlv(0x04, seq(oid('2b06010505070301'))))
  ));
  const tbs = seq(tlv(0xa0, tlv(0x02, Buffer.from([2]))), tlv(0x02, serial), alg, name, seq(dt(before), dt(after)), name, publicKey.export({ type: 'spki', format: 'der' }), extensions);
  const signature = crypto.sign('sha256', tbs, privateKey);
  const der = seq(tbs, alg, tlv(0x03, Buffer.concat([Buffer.from([0]), signature])));
  const pem = `-----BEGIN CERTIFICATE-----\n${der.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;
  const cert = new crypto.X509Certificate(pem);
  if (!cert.verify(publicKey)) throw new Error('CERTIFICATE_SELF_TEST_FAILED');
  return { cert: pem, privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }), fingerprint: hash(der).toUpperCase(), expiresAt: after.toISOString() };
}
module.exports = { hash, token, equalHash, encrypt, decrypt, saveKey, loadKey, wrapKey, unwrapKey, certificate };
