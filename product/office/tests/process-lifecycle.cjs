process.env.CHIIYU_OFFICE_TEST_OFFLINE='1';
process.env.CHIIYU_OFFICE_AUTORUN='0';
'use strict';
const fs=require('node:fs'),fsp=require('node:fs/promises'),path=require('node:path');
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {randomUUID,randomBytes}=require('node:crypto');
const office=path.resolve(__dirname,'..');
const app=path.join(office,'.build/치유_서버_설치_0.8.0-office-preview.2/app');
const {initialize}=require(path.join(app,'server/server.cjs'));
const {establishTrust,officeHttp}=require(path.join(app,'runtime/officeConnection.js'));
const root=path.join(office,'.test','process-'+randomUUID());
const children=[];
function launch(){const child=spawn(path.join(app,'node.exe'),[path.join(app,'server/launch.cjs'),'start','--data-root',root],{windowsHide:true,stdio:['ignore','pipe','pipe']});children.push(child);return child;}
function ready(child){return new Promise((resolve,reject)=>{let output='';const timer=setTimeout(()=>reject(new Error('SERVER_START_TIMEOUT')),30000);child.once('error',error=>{clearTimeout(timer);reject(error);});child.once('exit',code=>{clearTimeout(timer);reject(new Error('SERVER_EXIT_BEFORE_READY:'+code+':'+output));});const read=chunk=>{output+=chunk;const match=/STARTED version=\S+ port=(\d+)/.exec(output);if(match){clearTimeout(timer);resolve(Number(match[1]));}};child.stdout.on('data',read);child.stderr.on('data',read);});}
async function stop(child){if(child.exitCode!==null||child.signalCode!==null)return;const ended=once(child,'exit');child.kill('SIGKILL');await ended;}
(async()=>{
  try{
    const info=await initialize(root,{runtimeRoot:path.join(app,'runtime'),publicArchive:path.join(app,'archive/public-archive.sqlite3'),port:0,host:'127.0.0.1',allowedCidrs:['127.0.0.0/8'],officeName:'서버 강제종료 검증'});
    const code=fs.readFileSync(path.join(root,'handover/대표최초등록.txt'),'utf8').match(/등록 코드: ([A-Za-z0-9_-]+)/)[1];
    const first=launch();let port=await ready(first);
    let trust=await establishTrust(`https://127.0.0.1:${port}`,info.fingerprint);
    const token=randomBytes(32).toString('base64url');
    await officeHttp(trust,'/v1/bootstrap',{deviceToken:token,deviceName:'재기동검증-PC',displayName:'재기동검증대표',code});
    await officeHttp(trust,'/v1/rpc',{operation:'createInquiry',payload:{idempotencyKey:'crash-persist',body:{displayName:'강제종료보존검증',phone:'010-2468-1360',source:'온라인'}},requestId:randomUUID(),expected:{}},token);
    const duplicate=launch();let error='';duplicate.stderr.on('data',chunk=>error+=chunk);
    const [exitCode]=await once(duplicate,'exit');assert.notEqual(exitCode,0);assert.match(error,/SERVER_ALREADY_RUNNING|SERVER_MUTEX_FAILED/);
    console.log('PASS Duplicate server process is rejected without stopping the running server');
    await stop(first);assert.ok(fs.existsSync(path.join(root,'server.lock')));
    const restarted=launch();port=await ready(restarted);trust={...trust,serverUrl:`https://127.0.0.1:${port}`};
    const inquiries=await officeHttp(trust,'/v1/rpc',{operation:'inquiries',payload:{},requestId:randomUUID(),expected:{}},token);
    assert.equal(inquiries.data.items.length,1);
    console.log('PASS Forced process termination releases the OS guard; restart succeeds despite stale diagnostic lock file');
    console.log('PASS Committed inquiry and owner device survive forced termination and restart');
    fs.writeFileSync(path.join(office,'reports/process-lifecycle.json'),JSON.stringify({finishedAt:new Date().toISOString(),passed:3,failed:0,bundledNodeRuntime:true,duplicateServerRejected:true,forcedTerminationRestart:true,committedDataPreserved:true,scope:'forced termination of an isolated bundled server process; Windows service account and physical reboot not exercised'},null,2));
  }finally{for(const child of children)await stop(child).catch(()=>{});await fsp.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:300});}
})().catch(error=>{console.error('PROCESS_LIFECYCLE_FAILED',error);process.exitCode=1;});
