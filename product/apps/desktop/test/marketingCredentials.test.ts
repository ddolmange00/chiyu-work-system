import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createMarketingCredentialStore, marketingCredentialStatus, mergeMarketingCredentialPatch,
  normalizeMarketingCredentialPatch
} from '../src/main/marketingCredentials.js';

const temporaryRoots: string[] = [];
afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

const safeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from(`encrypted:${Buffer.from(value).toString('base64')}`),
  decryptString: (value: Buffer) => Buffer.from(value.toString().slice('encrypted:'.length), 'base64').toString()
};

describe('marketing credentials', () => {
  it('허용 필드만 정규화하고 계정 ID를 검증한다', () => {
    expect(normalizeMarketingCredentialPatch({ NAVER_CUSTOMER_ID: ' 12345 ' })).toEqual({ NAVER_CUSTOMER_ID: '12345' });
    expect(() => normalizeMarketingCredentialPatch({ NAVER_CUSTOMER_ID: '12A' })).toThrow('숫자만');
    expect(() => normalizeMarketingCredentialPatch({ UNKNOWN_KEY: 'value' })).toThrow('허용되지 않은 설정');
    expect(() => normalizeMarketingCredentialPatch({ NAVER_API_KEY: 'line\nbreak' })).toThrow('줄바꿈');
  });

  it('빈 입력은 기존 암호를 지우지 않고 상태에 원문을 노출하지 않는다', () => {
    const values = mergeMarketingCredentialPatch({ NAVER_API_KEY: 'secret-value' }, { NAVER_API_KEY: '', NAVER_CUSTOMER_ID: '12345678' });
    expect(values.NAVER_API_KEY).toBe('secret-value');
    const status = marketingCredentialStatus(values);
    expect(status.fields.NAVER_API_KEY).toEqual({ configured: true, hint: '' });
    expect(status.fields.NAVER_CUSTOMER_ID.hint).toBe('••••5678');
    expect(JSON.stringify(status)).not.toContain('secret-value');
  });

  it('Windows 보안 저장소 형식으로 암호화 저장하고 다시 읽는다', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'chiyu-marketing-credentials-'));
    temporaryRoots.push(root);
    const filePath = path.join(root, 'credentials.v1.enc');
    const store = createMarketingCredentialStore(safeStorage, filePath);
    await store.save({ NAVER_API_KEY: 'not-plaintext', NAVER_CUSTOMER_ID: '1234' });
    expect((await readFile(filePath)).includes(Buffer.from('not-plaintext'))).toBe(false);
    expect(await store.load()).toEqual({ NAVER_API_KEY: 'not-plaintext', NAVER_CUSTOMER_ID: '1234' });
    await store.clear();
    expect(await store.load()).toEqual({});
  });
});
