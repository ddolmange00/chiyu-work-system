import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decryptLocalValue, encryptLocalValue } from '../src/main/localCrypto.js';

describe('localCrypto', () => {
  it('binds encrypted values to their record AAD', () => {
    const key = randomBytes(32);
    const encoded = encryptLocalValue(key, { name: '홍길동', phone: '010-1234-5678' }, 'inquiry|one|private');
    expect(encoded).not.toContain('홍길동');
    expect(decryptLocalValue(key, encoded, 'inquiry|one|private')).toEqual({ name: '홍길동', phone: '010-1234-5678' });
    expect(() => decryptLocalValue(key, encoded, 'inquiry|two|private')).toThrow('LOCAL_VALUE_AUTHENTICATION_FAILED');
    expect(() => decryptLocalValue(randomBytes(32), encoded, 'inquiry|one|private')).toThrow('LOCAL_VALUE_AUTHENTICATION_FAILED');
  });
});
