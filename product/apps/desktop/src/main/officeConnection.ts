import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { readFile, writeFile, mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import https from 'node:https';
import tls from 'node:tls';
import net from 'node:net';

export type OfficeTrust = { serverUrl: string; fingerprint: string; certPem: string };
export type OfficeProfile = OfficeTrust & { deviceToken: string; displayName: string; deviceName: string };
export type SecureStorage = { isEncryptionAvailable(): boolean; encryptString(value: string): Buffer; decryptString(value: Buffer): string };
export class OfficeConnectionError extends Error {
  constructor(public readonly code: string, message: string, public readonly requestId = 'office-client') { super(message); }
}
const digest = (value: Buffer | string) => createHash('sha256').update(value).digest('hex').toUpperCase();
export function serverAddress(value: unknown): URL {
  if (typeof value !== 'string') throw new OfficeConnectionError('INVALID_ADDRESS', '서버 주소가 필요합니다.');
  let url: URL; try { url = new URL(value.trim()); } catch { throw new OfficeConnectionError('INVALID_ADDRESS', 'https://서버주소:43120 형식으로 입력해 주세요.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !['', '/'].includes(url.pathname)) throw new OfficeConnectionError('HTTPS_REQUIRED', '사용자 정보나 경로가 없는 HTTPS 서버 주소만 허용합니다.');
  return url;
}
export function fingerprint(value: unknown): string {
  const result = String(value || '').replace(/[:\s]/g, '').toUpperCase();
  if (!/^[A-F0-9]{64}$/.test(result)) throw new OfficeConnectionError('INVALID_FINGERPRINT', '서버 설치 때 발급된 64자리 인증서 지문을 확인해 주세요.');
  return result;
}
/** Fetch only the peer certificate; no HTTP request, token, or application data is sent here. */
export async function establishTrust(serverUrl: string, expectedFingerprint: string): Promise<OfficeTrust> {
  const url = serverAddress(serverUrl), expected = fingerprint(expectedFingerprint);
  const certPem = await new Promise<string>((resolve, reject) => {
    const socket = tls.connect({ host: url.hostname, port: Number(url.port || 443), servername: net.isIP(url.hostname) ? undefined : url.hostname, rejectUnauthorized: false, minVersion: 'TLSv1.2' });
    const timer = setTimeout(() => { socket.destroy(); reject(new OfficeConnectionError('SERVER_UNREACHABLE', '서버에 연결하지 못했습니다. 전원·주소·사무실 네트워크를 확인하세요.')); }, 10000);
    socket.once('error', error => { clearTimeout(timer); reject(error); });
    socket.once('secureConnect', () => {
      clearTimeout(timer);
      const cert = socket.getPeerCertificate(); socket.destroy();
      if (!cert.raw || digest(cert.raw) !== expected) { reject(new OfficeConnectionError('CERTIFICATE_MISMATCH', '서버 인증서가 설치 안내와 다릅니다. 인증정보를 보내지 않았습니다.')); return; }
      const lines = cert.raw.toString('base64').match(/.{1,64}/g)!;
      resolve(`-----BEGIN CERTIFICATE-----\n${lines.join('\n')}\n-----END CERTIFICATE-----\n`);
    });
  });
  return { serverUrl: url.origin, fingerprint: expected, certPem };
}
export async function officeHttp(trust: OfficeTrust, route: string, input: unknown, deviceToken?: string): Promise<any> {
  if (!['/v1/bootstrap', '/v1/pair', '/v1/pair-status', '/v1/rpc'].includes(route)) throw new OfficeConnectionError('INVALID_ROUTE', '허용하지 않는 서버 경로입니다.');
  const url = new URL(route, serverAddress(trust.serverUrl));
  const body = Buffer.from(JSON.stringify(input));
  if (body.length > 25 * 1024 * 1024) throw new OfficeConnectionError('REQUEST_TOO_LARGE', '전송 데이터는 25MB 이하여야 합니다.');
  return new Promise((resolve, reject) => {
    const request = https.request(url, {
      method: 'POST', agent: false, ca: trust.certPem, rejectUnauthorized: true,
      minVersion: 'TLSv1.2',
      // Exact locally approved certificate is the identity; DNS/IP can change within a LAN.
      checkServerIdentity: (_host, cert) => cert.raw && digest(cert.raw) === trust.fingerprint ? undefined : new OfficeConnectionError('CERTIFICATE_MISMATCH', '승인된 서버 인증서와 다릅니다.'),
      headers: { 'Content-Type': 'application/json', 'Content-Length': body.length, ...(deviceToken ? { Authorization: `Bearer ${deviceToken}` } : {}) }
    }, response => {
      const chunks: Buffer[] = []; let size = 0;
      response.on('data', (chunk: Buffer) => { size += chunk.length; if (size > 64 * 1024 * 1024) { request.destroy(new OfficeConnectionError('RESPONSE_TOO_LARGE', '서버 응답 크기를 초과했습니다.')); return; } chunks.push(chunk); });
      response.on('end', () => {
        clearTimeout(timer);
        try {
          const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (!result.ok) throw new OfficeConnectionError(result.error?.code || 'SERVER_ERROR', result.error?.message || '서버 요청에 실패했습니다.', result.error?.requestId);
          resolve(result);
        } catch (error) { reject(error); }
      });
      response.on('error', error => { clearTimeout(timer); reject(error); });
    });
    const timer = setTimeout(() => request.destroy(new OfficeConnectionError('SERVER_TIMEOUT', '서버 응답을 확인하지 못했습니다. 저장 작업이었다면 목록을 확인한 뒤 다시 시도하세요. 로컬에는 대신 저장하지 않았습니다.')), typeof (input as {operation?:unknown})?.operation === 'string' && String((input as {operation:string}).operation).startsWith('marketing.') ? 330000 : 60000);
    request.on('error', error => { clearTimeout(timer); reject(error); });
    request.end(body);
  });
}

export class OfficeConnection {
  private profile: OfficeProfile | null = null;
  private versions: Record<string, number> = {};
  constructor(private readonly directory: string, private readonly secure: SecureStorage) {}
  private get filename(): string { return path.join(this.directory, 'office-device.vault'); }
  async load(): Promise<void> {
    try {
      if (!this.secure.isEncryptionAvailable()) throw new OfficeConnectionError('SECURE_STORAGE_REQUIRED', 'Windows 보안 저장소를 사용할 수 없습니다.');
      const profile = JSON.parse(this.secure.decryptString(await readFile(this.filename))) as OfficeProfile;
      serverAddress(profile.serverUrl); fingerprint(profile.fingerprint);
      if (!/^[A-Za-z0-9_-]{43}$/.test(profile.deviceToken) || !profile.certPem?.includes('BEGIN CERTIFICATE')) throw new Error('INVALID_PROFILE');
      this.profile = profile;
    } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  }
  publicProfile() { return this.profile ? { serverUrl: this.profile.serverUrl, fingerprint: this.profile.fingerprint, displayName: this.profile.displayName, deviceName: this.profile.deviceName } : null; }
  private async persist(): Promise<void> {
    if (!this.profile || !this.secure.isEncryptionAvailable()) throw new OfficeConnectionError('SECURE_STORAGE_REQUIRED', '기기 인증정보를 안전하게 저장할 수 없습니다.');
    await mkdir(this.directory, { recursive: true });
    await writeFile(this.filename + '.tmp', this.secure.encryptString(JSON.stringify(this.profile)), { mode: 0o600 });
    await rename(this.filename + '.tmp', this.filename);
  }
  async enroll(input: { serverUrl: string; fingerprint: string; displayName: string; deviceName: string; code?: string; pairingKey?: string }) {
    // 직원 PC의 등록 요청은 연결 파일에 든 연결 비밀이 있어야 한다(연결 파일을 받은 사람만 요청할 수 있다).
    if (!input.code?.trim() && !/^[A-Za-z0-9_-]{20,200}$/.test(String(input.pairingKey || ''))) throw new OfficeConnectionError('PAIRING_KEY_REQUIRED', '연결 파일의 연결 비밀이 필요합니다. 운영자에게 받은 사무소 연결 파일을 불러오세요.');
    const trust = await establishTrust(input.serverUrl, input.fingerprint);
    const previous = this.profile;
    const same = previous?.serverUrl === trust.serverUrl && previous?.fingerprint === trust.fingerprint;
    this.profile = { ...trust, deviceToken: same ? previous!.deviceToken : randomBytes(32).toString('base64url'), displayName: input.displayName.trim(), deviceName: input.deviceName.trim() };
    if (!this.profile.displayName || !this.profile.deviceName) throw new OfficeConnectionError('NAME_REQUIRED', '사용자 이름과 컴퓨터 이름이 필요합니다.');
    // Persist before the one-time bootstrap so a lost reply does not lose the only owner credential.
    await this.persist();
    const result = await officeHttp(this.profile, input.code?.trim() ? '/v1/bootstrap' : '/v1/pair', { deviceToken: this.profile.deviceToken, deviceName: this.profile.deviceName, displayName: this.profile.displayName, ...(input.code?.trim() ? { code: input.code.trim() } : { pairingKey: String(input.pairingKey) }) });
    return result.data;
  }
  async status(): Promise<any> {
    if (!this.profile) return { status: 'not_configured' };
    try { const result = await officeHttp(this.profile, '/v1/pair-status', {}, this.profile.deviceToken); return { ...result.data, ...this.publicProfile() }; }
    catch (error) { return { status: 'unavailable', ...this.publicProfile(), code: (error as OfficeConnectionError).code || 'CONNECTION_FAILED', error: (error as Error).message }; }
  }
  async request(operation: string, payload: Record<string, unknown> = {}): Promise<unknown> {
    if (!this.profile) throw new OfficeConnectionError('OFFICE_NOT_CONFIGURED', '먼저 사무소 서버에 연결해 주세요.');
    const result = await officeHttp(this.profile, '/v1/rpc', { operation, payload, requestId: randomUUID(), expected: { ...this.versions } }, this.profile.deviceToken);
    for (const [entity, version] of Object.entries(result.versions || {})) {
      if (result.committed || this.versions[entity] === undefined) this.versions[entity] = Number(version);
    }
    return result.data;
  }
  resetReadVersions(): void { this.versions = {}; }
  async forget(): Promise<void> { this.profile = null; this.versions = {}; await rm(this.filename, { force: true }); }
}
