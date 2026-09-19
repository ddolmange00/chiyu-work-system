import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const productRoot=join(dirname(fileURLToPath(import.meta.url)),'..');
const runtimeDir=join(productRoot,'.runtime');const finalPath=join(runtimeDir,'secrets.env');const tempPath=join(runtimeDir,'secrets.env.pending');
try{await stat(finalPath);throw new Error('RUNTIME_KEYS_ALREADY_EXIST')}catch(error){if(error?.code!=='ENOENT')throw error}
const oldKey=Buffer.from(process.env.A_LAYER_KEY_B64??'','base64');if(oldKey.length!==32)throw new Error('OLD_A_KEY_INVALID');
const newKey=randomBytes(32),blindKey=randomBytes(32);const kid=`pilot-a1-${new Date().toISOString().slice(0,10).replaceAll('-','')}`;
const decrypt=(envelope,aad)=>{const decipher=createDecipheriv('aes-256-gcm',oldKey,Buffer.from(envelope.nonce,'base64'));decipher.setAAD(Buffer.from(aad));decipher.setAuthTag(Buffer.from(envelope.tag,'base64'));return Buffer.concat([decipher.update(Buffer.from(envelope.ct,'base64')),decipher.final()]).toString('utf8')};
const encrypt=(value,aad)=>{const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',newKey,nonce);cipher.setAAD(Buffer.from(aad));const ct=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);return{v:1,kid,nonce:nonce.toString('base64'),ct:ct.toString('base64'),tag:cipher.getAuthTag().toString('base64')}};
const phoneIndex=(phone)=>createHmac('sha256',blindKey).update(phone.replace(/\D/g,'')).digest('hex');
const counts={inquiries:0,customers:0,cases:0,events:0,forms:0,imports:0};
const client=new pg.Client({connectionString:process.env.DATABASE_URL});await mkdir(runtimeDir,{recursive:true});
await writeFile(tempPath,`A_LAYER_KEY_B64=${newKey.toString('base64')}\nBLIND_INDEX_KEY_B64=${blindKey.toString('base64')}\n`,{encoding:'utf8',mode:0o600});await client.connect();
try{
  await client.query('begin');
  // Key rotation is the only maintenance window allowed to rewrite encrypted append-only payloads.
  // Both triggers are restored before commit; any failure rolls the trigger state and ciphertext back together.
  await client.query('alter table case_event disable trigger case_event_append_only');
  await client.query('alter table case_form_submission disable trigger case_form_submission_append_only');
  for(const row of (await client.query('select inquiry_id,office_id,display_name_enc,phone_enc,consultation_note_enc from inquiry for update')).rows){const base=`${row.office_id}|inquiry`;const name=decrypt(row.display_name_enc,`${base}|display_name|${row.inquiry_id}`),phone=decrypt(row.phone_enc,`${base}|phone|${row.inquiry_id}`),note=row.consultation_note_enc?decrypt(row.consultation_note_enc,`${base}|note|${row.inquiry_id}`):null;await client.query('update inquiry set display_name_enc=$1,phone_enc=$2,consultation_note_enc=$3,phone_bidx=$4 where inquiry_id=$5',[encrypt(name,`${base}|display_name|${row.inquiry_id}`),encrypt(phone,`${base}|phone|${row.inquiry_id}`),note===null?null:encrypt(note,`${base}|note|${row.inquiry_id}`),phoneIndex(phone),row.inquiry_id]);counts.inquiries++;}
  for(const row of (await client.query('select customer_id,office_id,legal_name_enc,phone_enc,residence_region_enc,occupation_enc,workplace_enc from customer for update')).rows){const base=`${row.office_id}|customer`,field=(name,envelope)=>envelope?encrypt(decrypt(envelope,`${base}|${name}|${row.customer_id}`),`${base}|${name}|${row.customer_id}`):null;const phone=decrypt(row.phone_enc,`${base}|phone|${row.customer_id}`);await client.query('update customer set legal_name_enc=$1,phone_enc=$2,residence_region_enc=$3,occupation_enc=$4,workplace_enc=$5,phone_bidx=$6 where customer_id=$7',[field('legal_name',row.legal_name_enc),encrypt(phone,`${base}|phone|${row.customer_id}`),field('residence_region',row.residence_region_enc),field('occupation',row.occupation_enc),field('workplace',row.workplace_enc),phoneIndex(phone),row.customer_id]);counts.customers++;}
  for(const row of (await client.query('select case_id,office_id,intake_facts_enc from case_record where intake_facts_enc is not null for update')).rows){const aad=`${row.office_id}|case|intake_facts|${row.case_id}`;await client.query('update case_record set intake_facts_enc=$1 where case_id=$2',[encrypt(decrypt(row.intake_facts_enc,aad),aad),row.case_id]);counts.cases++;}
  for(const row of (await client.query('select event_id,office_id,payload_enc from case_event for update')).rows){const aad=`${row.office_id}|case_event|payload|${row.event_id}`;await client.query('update case_event set payload_enc=$1 where event_id=$2',[encrypt(decrypt(row.payload_enc,aad),aad),row.event_id]);counts.events++;}
  for(const row of (await client.query('select submission_id,office_id,payload_enc from case_form_submission for update')).rows){const aad=`${row.office_id}|case_form_submission|payload|${row.submission_id}`;await client.query('update case_form_submission set payload_enc=$1 where submission_id=$2',[encrypt(decrypt(row.payload_enc,aad),aad),row.submission_id]);counts.forms++;}
  for(const row of (await client.query('select row_id,office_id,raw_payload_enc,normalized_payload_enc from import_row for update')).rows){const rawAad=`${row.office_id}|import_row|raw|${row.row_id}`,normalizedAad=`${row.office_id}|import_row|normalized|${row.row_id}`;await client.query('update import_row set raw_payload_enc=$1,normalized_payload_enc=$2 where row_id=$3',[row.raw_payload_enc?encrypt(decrypt(row.raw_payload_enc,rawAad),rawAad):null,row.normalized_payload_enc?encrypt(decrypt(row.normalized_payload_enc,normalizedAad),normalizedAad):null,row.row_id]);counts.imports++;}
  await client.query('alter table case_event enable trigger case_event_append_only');
  await client.query('alter table case_form_submission enable trigger case_form_submission_append_only');
  await client.query('commit');await rename(tempPath,finalPath);process.stdout.write(`pilot keys rotated: ${JSON.stringify(counts)}\n`);
}catch(error){await client.query('rollback').catch(()=>{});await rm(tempPath,{force:true});throw error}finally{await client.end()}
