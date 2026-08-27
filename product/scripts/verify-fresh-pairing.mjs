import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, expect } from '@playwright/test';
import pg from 'pg';

const executablePath=join(process.env.LOCALAPPDATA,'Programs','@chiyudesktop','치유 업무 시스템.exe');
const tempRoot=await mkdtemp(join(tmpdir(),'chiyu-fresh-pc-'));
const deviceName=`연결검증-PC-${Date.now()}`;
const databaseUrl='postgres://chiyu_owner:demo-owner-password@127.0.0.1:55432/chiyu_demo';
const application=await electron.launch({executablePath,env:{...process.env,CHIIYU_TEST_MODE:'1',CHIIYU_TEST_USER_DATA_DIR:tempRoot}});
let deviceId='';
try{
  const page=await application.firstWindow();
  await expect(page.getByRole('heading',{name:'자체 서버·Vault 연결'})).toBeVisible();
  await page.getByLabel('서버 노트북 주소').fill('http://192.168.0.108:43100');
  await page.getByLabel('이 컴퓨터 이름').fill(deviceName);
  await page.getByRole('button',{name:'승인 요청 보내기'}).click();
  await expect(page.getByText('연결 요청 완료')).toBeVisible();
  await expect(page.getByRole('heading',{name:'기기 승인 대기 중'})).toBeVisible({timeout:10000});

  const client=new pg.Client({connectionString:databaseUrl});await client.connect();
  try{
    const result=await client.query(`select device_id,status,host(last_ip) last_ip,network_zone from device where name=$1 order by created_at desc limit 1`,[deviceName]);
    const row=result.rows[0];
    if(!row||row.status!=='pending'||row.last_ip!=='192.168.0.108'||row.network_zone!=='office')throw new Error(`PAIRING_LEDGER_MISMATCH ${JSON.stringify(row)}`);
    deviceId=row.device_id;
    await client.query(`update device set status='revoked' where device_id=$1`,[deviceId]);
  }finally{await client.end()}
}finally{
  await application.close();
  const resolved=resolve(tempRoot);const base=resolve(tmpdir());
  if(!resolved.startsWith(base)||!resolved.includes('chiyu-fresh-pc-'))throw new Error(`UNSAFE_TEMP_PATH ${resolved}`);
  await rm(resolved,{recursive:true,force:true});
}

console.log(`fresh PC pairing gate verified and test device revoked: ${deviceId}`);
