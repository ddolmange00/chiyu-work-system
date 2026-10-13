process.env.CHIIYU_OFFICE_TEST_OFFLINE='1';
process.env.CHIIYU_OFFICE_AUTORUN='0';
'use strict';
const fs=require('node:fs'),fsp=require('node:fs/promises'),path=require('node:path');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const root=path.resolve(__dirname,'..'),product=path.resolve(root,'..');
const {_electron:electron,expect}=require(require.resolve('@playwright/test',{paths:[product]}));
const stage=path.join(root,'.build/server-app');
const {initialize,start}=require(path.join(stage,'server/server.cjs'));
const testRoot=path.join(root,'.test','desktop-'+randomUUID());
const reportDir=path.join(root,'reports');
const exe=process.env.CHIIYU_OFFICE_UI_EXECUTABLE||path.join(root,'.build/client-win-unpacked','치유 사무소 공유판.exe');
let server;const apps=[];const errors=[];const tests=[];
function pass(name){tests.push({name,passed:true});console.log('PASS '+name);}
async function launch(name){
  const app=await electron.launch({executablePath:exe,args:[],env:{...process.env,CHIIYU_TEST_MODE:'1',CHIIYU_TEST_BACKGROUND:'0',CHIIYU_OFFICE_TEST_USER_DATA:path.join(testRoot,name),ELECTRON_DISABLE_SECURITY_WARNINGS:'1'},timeout:30000});
  apps.push(app);const page=await app.firstWindow();
  page.on('pageerror',error=>{errors.push(error.message);console.log('PAGE_ERROR '+error.message);});
  page.on('dialog',dialog=>void dialog.accept());
  await expect(page.getByRole('heading',{name:'사무소 서버에 연결',exact:true})).toBeVisible({timeout:20000});
  return{app,page,name};
}
async function fill(client,address,fingerprint,name,code,pairingKey){
  await client.page.getByLabel('서버 주소',{exact:true}).fill(address);
  await client.page.getByLabel('서버 인증서 지문',{exact:true}).fill(fingerprint);
  await client.page.getByLabel('사용자 이름',{exact:true}).fill(name);
  await client.page.getByLabel('컴퓨터 이름',{exact:true}).fill(name+'-PC');
  if(!code)await client.page.getByLabel('연결 비밀',{exact:true}).fill(pairingKey);
  if(code){await client.page.getByRole('checkbox',{name:'대표 PC의 최초 운영자 등록'}).check();await client.page.getByLabel('운영자 등록 코드',{exact:true}).fill(code);}
  await client.page.getByRole('button',{name:code?'운영자로 등록':'직원 기기 등록 요청',exact:true}).click();
}
(async()=>{
  try{
    await fsp.mkdir(reportDir,{recursive:true});
    const dataRoot=path.join(testRoot,'server');
    const info=await initialize(dataRoot,{runtimeRoot:path.join(stage,'runtime'),publicArchive:path.join(product,'.runtime/local/public-archive.sqlite3'),port:0,host:'127.0.0.1',officeName:'공유판 화면검증 사무소'});
    const code=fs.readFileSync(path.join(dataRoot,'handover/대표최초등록.txt'),'utf8').match(/등록 코드: ([A-Za-z0-9_-]+)/)[1];
    server=await start(dataRoot);const address=`https://127.0.0.1:${server.port}`;
    const owner=await launch('owner');
    await owner.page.screenshot({path:path.join(reportDir,'01-client-connection.png')});
    await fill(owner,address,info.fingerprint,'화면검증대표',code);
    await expect(owner.page.getByRole('heading',{name:'오늘 할 일',exact:true})).toBeVisible({timeout:20000});
    await expect(owner.page.getByText('사무소 서버에 저장',{exact:true})).toBeVisible();
    await expect(owner.page.getByText('이 컴퓨터에 저장',{exact:true})).toHaveCount(0);
    pass('Packaged owner client enrolls through the real first-run UI and opens latest desktop');
    const staff=await launch('staff');await fill(staff,address,info.fingerprint,'화면검증직원',undefined,JSON.parse(fs.readFileSync(path.join(dataRoot,'handover/사무소연결.chiyuoffice.json'),'utf8')).pairingKey);
    await expect(staff.page.getByRole('heading',{name:'대표의 승인을 기다리고 있습니다.',exact:true})).toBeVisible();
    await owner.page.getByRole('button',{name:'서버·직원 관리',exact:true}).click();
    const pending=owner.page.locator('.office-device-row').filter({hasText:'화면검증직원-PC'});
    await expect(pending).toBeVisible({timeout:10000});
    await owner.page.screenshot({path:path.join(reportDir,'02-owner-approval.png')});
    await pending.getByRole('button',{name:'승인',exact:true}).click();
    await expect(staff.page.getByRole('heading',{name:'오늘 할 일',exact:true})).toBeVisible({timeout:15000});
    await expect(staff.page.getByRole('button',{name:'서버·직원 관리',exact:true})).toHaveCount(0);
    pass('Second packaged desktop waits for approval and cannot see owner management');
    await owner.page.getByRole('button',{name:'닫기',exact:true}).click();
    await staff.page.getByRole('button',{name:'새 문의 받기',exact:true}).first().click();
    await staff.page.getByLabel('문의자 이름 *',{exact:true}).fill('공유UI검증고객');
    await staff.page.getByLabel('연락처 *').fill('010-2468-1357');
    const source=staff.page.getByLabel('유입 경로 *');if(await source.count())await source.selectOption('온라인');
    await staff.page.getByRole('button',{name:'문의·상담함에 저장',exact:true}).click();
    await expect(staff.page.getByRole('row').filter({hasText:'공유UI검증고객'})).toBeVisible();
    await owner.page.getByRole('navigation').getByRole('button',{name:'문의·상담',exact:true}).click();
    await expect(owner.page.getByRole('row').filter({hasText:'공유UI검증고객'})).toBeVisible();
    pass('Inquiry created using staff form is immediately queryable from representative desktop');
    await owner.page.screenshot({path:path.join(reportDir,'03-shared-inquiries.png')});
    await owner.page.getByRole('navigation').getByRole('button',{name:'설정',exact:true}).click();
    await expect(owner.page.getByRole('heading',{name:'설정',exact:true})).toBeVisible();
    await expect(owner.page.getByText('사무소 24시간 서버 · HTTPS',{exact:true})).toBeVisible();
    await owner.page.getByRole('tab',{name:'계정·기기',exact:true}).click();
    await expect(owner.page.getByText('상단의 서버·직원 관리에서 관리하세요',{exact:true})).toBeVisible();
    pass('Settings labels and account management reflect server storage, not obsolete local mode');
    await staff.page.getByRole('navigation').getByRole('button',{name:'오늘 할 일',exact:true}).click();
    await staff.page.getByLabel('개인 메모',{exact:true}).fill('서버에만 보관되는 화면 검증 메모');
    await staff.page.getByRole('button',{name:'서버에 저장',exact:true}).click();
    await expect(staff.page.getByText('서버에 저장됨 · 이 PC에는 별도 저장하지 않습니다.',{exact:true})).toBeVisible();
    const localKeys=await staff.page.evaluate(()=>Object.keys(localStorage));
    assert.equal(localKeys.some(key=>key.startsWith('chiyu.memo.')),false);pass('Personal memo is saved centrally without localStorage business text');
    await owner.page.getByRole('navigation').getByRole('button',{name:'마케팅',exact:true}).click();
    await expect(owner.page.getByRole('region',{name:'서버 마케팅 자동수집'})).toBeVisible();
    await owner.page.getByRole('button',{name:'서버 수집 설정',exact:true}).click();
    await owner.page.getByLabel('서버 수집 시각',{exact:true}).fill('06:20');
    await owner.page.getByRole('button',{name:'서버 설정 저장',exact:true}).click();
    await expect(owner.page.getByText('서버의 예약 수집 설정을 저장했습니다.',{exact:true})).toBeVisible();
    assert.equal(server.marketing.schedule().time,'06:20');
    pass('Representative configures central marketing schedule from the packaged desktop');
    const central=await owner.page.evaluate(()=>window.chiyu.marketingConsole('keywords'));
    assert.equal(central.ok,true);
    pass('Packaged desktop reads the real bundled Python keyword dataset through HTTPS');
    await owner.page.screenshot({path:path.join(reportDir,'05-server-marketing.png')});
    await staff.page.getByRole('navigation').getByRole('button',{name:'마케팅',exact:true}).click();
    await expect(staff.page.getByRole('region',{name:'서버 마케팅 자동수집'})).toBeVisible();
    await expect(staff.page.getByRole('button',{name:'서버 수집 설정',exact:true})).toHaveCount(0);
    const staffMarketing=await staff.page.evaluate(()=>window.chiyu.marketingConsole('freshness'));
    assert.equal(staffMarketing.ok,true);
    pass('Staff sees shared marketing results without permission to change schedule or credentials');
    await owner.app.close();apps.splice(apps.indexOf(owner.app),1);
    assert.equal(server.marketing.state,'ready');
    const afterOwnerClosed=await staff.page.evaluate(()=>window.chiyu.marketingConsole('keywords'));
    assert.equal(afterOwnerClosed.ok,true);
    pass('Python marketing engine and shared results survive representative application shutdown');
    await staff.page.getByRole('navigation').getByRole('button',{name:'문의·상담',exact:true}).click();
    await expect(staff.page.getByRole('row').filter({hasText:'공유UI검증고객'})).toBeVisible();
    pass('Staff keeps working after representative desktop is completely closed');
    const storage=await staff.page.evaluate(()=>window.chiyu.appInfo());assert.equal(storage.storageMode,'office-server');
    assert.equal(fs.existsSync(path.join(testRoot,'staff','개인금고','chiyu-local.sqlite3')),false);
    assert.equal(fs.existsSync(path.join(testRoot,'owner','개인금고','chiyu-local.sqlite3')),false);pass('Neither desktop creates a local customer database');
    await server.close();server=null;
    await expect(staff.page.getByRole('heading',{name:'서버 연결을 확인하고 있습니다.',exact:true})).toBeVisible({timeout:20000});
    await staff.page.screenshot({path:path.join(reportDir,'04-server-offline.png')});
    assert.equal(fs.existsSync(path.join(testRoot,'staff','개인금고','chiyu-local.sqlite3')),false);pass('Server outage blocks work without falling back to local database');
    assert.deepEqual(errors,[]);pass('No renderer runtime exceptions during exercised screens');
    fs.writeFileSync(path.join(reportDir,'desktop.json'),JSON.stringify({finishedAt:new Date().toISOString(),version:'0.8.0-office-preview.2',executable:exe,passed:tests.length,failed:0,tests,scope:'two isolated packaged Electron profiles on the same physical Windows PC; not LAN or boot verification'},null,2));
    console.log('DESKTOP_OK '+tests.length);
  }catch(error){
    console.error('DESKTOP_FAILED',error);
    for(let i=0;i<apps.length;i++){try{const page=await apps[i].firstWindow();await page.screenshot({path:path.join(reportDir,`failure-${i}.png`)});fs.writeFileSync(path.join(reportDir,`failure-${i}.txt`),(await page.locator('body').innerText()).slice(0,16000));}catch{}}
    process.exitCode=1;
  }finally{
    for(const app of apps)await app.close().catch(()=>{});
    if(server)await server.close();
    if(!testRoot.startsWith(path.join(root,'.test')+path.sep))throw new Error('UNSAFE_CLEANUP');
    await fsp.rm(testRoot,{recursive:true,force:true,maxRetries:5,retryDelay:300});
  }
})();
