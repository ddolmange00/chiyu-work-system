import { app, safeStorage } from 'electron';
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sodium from 'libsodium-wrappers-sumo';

type SealedEnvelope={v:1;alg:'xchacha20poly1305+sealedbox';kid:string;nonce:string;ct:string;wrappedKey:string;sha256:string;size:number};

type StoredKeyPair={v:1;publicKey:string;privateKey:string;kid:string;createdAt:string};
type RecoveryPackage={v:1;kdf:'scrypt';salt:string;nonce:string;ct:string;tag:string};

const keyPath=async()=>{const dir=app.getPath('userData');await mkdir(dir,{recursive:true});return path.join(dir,'operator-key.vault')};

async function savePair(pair:StoredKeyPair):Promise<void>{
  if(!safeStorage.isEncryptionAvailable())throw new Error('OS_SECURE_STORAGE_UNAVAILABLE');
  await writeFile(await keyPath(),safeStorage.encryptString(JSON.stringify(pair)),{mode:0o600});
}

async function loadOrCreatePair():Promise<StoredKeyPair>{
  try{
    if(!safeStorage.isEncryptionAvailable())throw new Error('OS_SECURE_STORAGE_UNAVAILABLE');
    const decoded=safeStorage.decryptString(await readFile(await keyPath()));const parsed=JSON.parse(decoded) as StoredKeyPair;
    if(parsed.v!==1||Buffer.from(parsed.publicKey,'base64').length!==32||Buffer.from(parsed.privateKey,'base64').length!==32)throw new Error('INVALID_OPERATOR_KEY');
    return parsed;
  }catch(error){
    if(error instanceof Error&&error.message==='OS_SECURE_STORAGE_UNAVAILABLE')throw error;
    await sodium.ready;const created=sodium.crypto_box_keypair();const publicKey=Buffer.from(created.publicKey).toString('base64');
    const pair:StoredKeyPair={v:1,publicKey,privateKey:Buffer.from(created.privateKey).toString('base64'),kid:`office-${createHash('sha256').update(publicKey).digest('hex').slice(0,16)}`,createdAt:new Date().toISOString()};
    await savePair(pair);return pair;
  }
}

export async function operatorKeyStatus(){const pair=await loadOrCreatePair();return {kid:pair.kid,createdAt:pair.createdAt,ready:true};}

export async function sealSensitiveData(value:unknown):Promise<SealedEnvelope>{
  const pair=await loadOrCreatePair();const bytes=Buffer.from(JSON.stringify(value),'utf8');if(!bytes.length)throw new Error('EMPTY_SENSITIVE_VALUE');
  await sodium.ready;const dataKey=sodium.randombytes_buf(sodium.crypto_aead_xchacha20poly1305_ietf_KEYBYTES);
  const nonce=sodium.randombytes_buf(sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES);
  const ct=sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(bytes,null,null,nonce,dataKey);
  const wrappedKey=sodium.crypto_box_seal(dataKey,Buffer.from(pair.publicKey,'base64'));sodium.memzero(dataKey);
  return {v:1,alg:'xchacha20poly1305+sealedbox',kid:pair.kid,nonce:sodium.to_base64(nonce),ct:sodium.to_base64(ct),wrappedKey:sodium.to_base64(wrappedKey),sha256:createHash('sha256').update(bytes).digest('hex'),size:bytes.length};
}

export async function openSensitiveData(envelope:SealedEnvelope):Promise<unknown>{
  const pair=await loadOrCreatePair();if(envelope.kid!==pair.kid)throw new Error('OPERATOR_KEY_MISMATCH');
  await sodium.ready;const dataKey=sodium.crypto_box_seal_open(sodium.from_base64(envelope.wrappedKey),Buffer.from(pair.publicKey,'base64'),Buffer.from(pair.privateKey,'base64'));
  if(!dataKey)throw new Error('OPERATOR_KEY_MISMATCH');
  try{const bytes=sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(null,sodium.from_base64(envelope.ct),null,sodium.from_base64(envelope.nonce),dataKey);
    if(createHash('sha256').update(bytes).digest('hex')!==envelope.sha256)throw new Error('CONTENT_HASH_MISMATCH');return JSON.parse(Buffer.from(bytes).toString('utf8'));
  }finally{sodium.memzero(dataKey);}
}

export async function createRecoveryPackage(passphrase:string):Promise<Buffer>{
  if(passphrase.length<12)throw new Error('RECOVERY_PASSPHRASE_TOO_SHORT');
  const pair=await loadOrCreatePair();const salt=randomBytes(16);const nonce=randomBytes(12);const key=scryptSync(passphrase,salt,32);
  const cipher=createCipheriv('aes-256-gcm',key,nonce);const ct=Buffer.concat([cipher.update(JSON.stringify(pair),'utf8'),cipher.final()]);
  const pack:RecoveryPackage={v:1,kdf:'scrypt',salt:salt.toString('base64'),nonce:nonce.toString('base64'),ct:ct.toString('base64'),tag:cipher.getAuthTag().toString('base64')};
  key.fill(0);return Buffer.from(JSON.stringify(pack),'utf8');
}

export async function importRecoveryPackage(bytes:Buffer,passphrase:string):Promise<{kid:string}>{
  if(passphrase.length<12)throw new Error('RECOVERY_PASSPHRASE_TOO_SHORT');
  const pack=JSON.parse(bytes.toString('utf8')) as RecoveryPackage;if(pack.v!==1||pack.kdf!=='scrypt')throw new Error('INVALID_RECOVERY_PACKAGE');
  const key=scryptSync(passphrase,Buffer.from(pack.salt,'base64'),32);const decipher=createDecipheriv('aes-256-gcm',key,Buffer.from(pack.nonce,'base64'));
  decipher.setAuthTag(Buffer.from(pack.tag,'base64'));let decoded:string;
  try{decoded=Buffer.concat([decipher.update(Buffer.from(pack.ct,'base64')),decipher.final()]).toString('utf8');}catch{throw new Error('RECOVERY_PASSPHRASE_INVALID');}finally{key.fill(0);}
  const pair=JSON.parse(decoded) as StoredKeyPair;if(Buffer.from(pair.publicKey,'base64').length!==32||Buffer.from(pair.privateKey,'base64').length!==32)throw new Error('INVALID_OPERATOR_KEY');
  await savePair(pair);return {kid:pair.kid};
}
