import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export type LocalKeyProvider = {
  loadOrCreateKey(): Promise<Buffer>;
};

type LocalEnvelope = {
  v: 1;
  alg: 'aes-256-gcm';
  nonce: string;
  ciphertext: string;
  tag: string;
};

function requireKey(key: Buffer): void {
  if (key.length !== 32) throw new Error('LOCAL_KEY_MUST_BE_32_BYTES');
}

export function encryptLocalValue(key: Buffer, value: unknown, aad: string): string {
  requireKey(key);
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  const envelope: LocalEnvelope = {
    v: 1,
    alg: 'aes-256-gcm',
    nonce: nonce.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
    tag: cipher.getAuthTag().toString('base64')
  };
  return JSON.stringify(envelope);
}

export function decryptLocalValue<T>(key: Buffer, encoded: string, aad: string): T {
  requireKey(key);
  try {
    const envelope = JSON.parse(encoded) as LocalEnvelope;
    if (envelope.v !== 1 || envelope.alg !== 'aes-256-gcm') throw new Error('UNSUPPORTED_LOCAL_ENVELOPE');
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.nonce, 'base64'));
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(envelope.ciphertext, 'base64')),
      decipher.final()
    ]).toString('utf8');
    return JSON.parse(plaintext) as T;
  } catch (error) {
    if (error instanceof Error && error.message === 'UNSUPPORTED_LOCAL_ENVELOPE') throw error;
    throw new Error('LOCAL_VALUE_AUTHENTICATION_FAILED');
  }
}
