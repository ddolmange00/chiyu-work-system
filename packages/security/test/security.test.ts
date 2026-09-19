import { expect, it } from 'vitest';
import { createOperatorKeyPair, decryptField, encryptField, openForOperator, phoneBlindIndex, scanPii, sealForOperator } from '../src/index.js';

const key = Buffer.alloc(32, 7);
it('round trips and binds ciphertext to AAD', () => {
  const sealed = encryptField(key, '가명 고객', 'office|customer|name|1');
  expect(decryptField(key, sealed, 'office|customer|name|1')).toBe('가명 고객');
  expect(() => decryptField(key, sealed, 'office|customer|name|2')).toThrow('AUTHENTICATION_FAILED');
});
it('normalizes phone before blind indexing', () => expect(phoneBlindIndex(key, '010-3333-3003')).toBe(phoneBlindIndex(key, '01033333003')));
it('blocks direct identifiers from the LLM layer', () => expect(scanPii({ memo: '010-1111-2222' })).toEqual({ safe: false, matches: ['phone'] }));
it('keeps B-layer plaintext outside the server key set', async () => {
  const pair=await createOperatorKeyPair(); const plain=new TextEncoder().encode('가명 진단서 테스트');
  const sealed=await sealForOperator(pair.publicKey,plain);
  await expect(openForOperator(pair.publicKey,undefined,sealed)).rejects.toThrow('PRIVATE_KEY_REQUIRED');
  expect(new TextDecoder().decode(await openForOperator(pair.publicKey,pair.privateKey,sealed))).toBe('가명 진단서 테스트');
});
