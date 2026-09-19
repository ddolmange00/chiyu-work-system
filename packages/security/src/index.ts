import { createCipheriv, createDecipheriv, createHmac, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import sodium from 'libsodium-wrappers-sumo';

export type FieldEnvelope = { v: 1; kid: string; nonce: string; ct: string; tag: string };

function requireKey(key: Buffer): void {
  if (key.length !== 32) throw new Error('KEY_MUST_BE_32_BYTES');
}

export function encryptField(key: Buffer, value: string, aad: string, kid = 'demo-a1'): FieldEnvelope {
  requireKey(key);
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return { v: 1, kid, nonce: nonce.toString('base64'), ct: ct.toString('base64'), tag: cipher.getAuthTag().toString('base64') };
}

export function decryptField(key: Buffer, envelope: FieldEnvelope, aad: string): string {
  requireKey(key);
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.nonce, 'base64'));
    decipher.setAAD(Buffer.from(aad));
    decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(envelope.ct, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    throw new Error('AUTHENTICATION_FAILED');
  }
}

export function normalizePhone(phone: string): string {
  const normalized = phone.replace(/\D/g, '');
  if (!/^010\d{8}$/.test(normalized)) throw new Error('INVALID_PHONE');
  return normalized;
}

export function phoneBlindIndex(key: Buffer, phone: string): string {
  requireKey(key);
  return createHmac('sha256', key).update(normalizePhone(phone)).digest('hex');
}

export function hashDeviceToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function tokenMatches(token: string, expectedHex: string): boolean {
  const actual = Buffer.from(hashDeviceToken(token), 'hex');
  const expected = Buffer.from(expectedHex, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

const directPatterns = [
  { ruleId: 'phone', pattern: /01[016789]-?\d{3,4}-?\d{4}/ },
  { ruleId: 'rrn', pattern: /\d{6}-?[1-4]\d{6}/ },
  { ruleId: 'email', pattern: /[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/ }
];

export function scanPii(input: unknown): { safe: boolean; matches: string[] } {
  const text = JSON.stringify(input);
  const matches = directPatterns.filter(({ pattern }) => pattern.test(text)).map(({ ruleId }) => ruleId);
  return { safe: matches.length === 0, matches };
}

export type SealedEnvelope = { v:1; alg:'xchacha20poly1305+sealedbox'; kid:string; nonce:string; ct:string; wrappedKey:string; sha256:string; size:number };

export async function sealForOperator(operatorPublicKey: Uint8Array, bytes: Uint8Array, kid='demo-operator-1'): Promise<SealedEnvelope> {
  await sodium.ready;
  const dataKey=sodium.randombytes_buf(sodium.crypto_aead_xchacha20poly1305_ietf_KEYBYTES);
  const nonce=sodium.randombytes_buf(sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES);
  const ct=sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(bytes,null,null,nonce,dataKey);
  const wrappedKey=sodium.crypto_box_seal(dataKey,operatorPublicKey);
  sodium.memzero(dataKey);
  return {v:1,alg:'xchacha20poly1305+sealedbox',kid,nonce:sodium.to_base64(nonce),ct:sodium.to_base64(ct),wrappedKey:sodium.to_base64(wrappedKey),sha256:createHash('sha256').update(bytes).digest('hex'),size:bytes.length};
}

export async function openForOperator(operatorPublicKey: Uint8Array, operatorPrivateKey: Uint8Array | undefined, envelope: SealedEnvelope): Promise<Uint8Array> {
  await sodium.ready;
  if (!operatorPrivateKey) throw new Error('PRIVATE_KEY_REQUIRED');
  const dataKey=sodium.crypto_box_seal_open(sodium.from_base64(envelope.wrappedKey),operatorPublicKey,operatorPrivateKey);
  if (!dataKey) throw new Error('PRIVATE_KEY_REQUIRED');
  try {
    const plain=sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(null,sodium.from_base64(envelope.ct),null,sodium.from_base64(envelope.nonce),dataKey);
    if (createHash('sha256').update(plain).digest('hex')!==envelope.sha256) throw new Error('CONTENT_HASH_MISMATCH');
    return plain;
  } catch(error) { if(error instanceof Error&&error.message==='CONTENT_HASH_MISMATCH')throw error;throw new Error('AUTHENTICATION_FAILED'); }
  finally { sodium.memzero(dataKey); }
}

export async function createOperatorKeyPair(): Promise<{publicKey:Uint8Array;privateKey:Uint8Array}> {
  await sodium.ready; const pair=sodium.crypto_box_keypair(); return {publicKey:pair.publicKey,privateKey:pair.privateKey};
}
