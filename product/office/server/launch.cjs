'use strict';
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { X509Certificate } = require('node:crypto');
const { initialize, start, VERSION, readPairingKey, rotatePairingKey, writePairingToConnectionFile } = require('./server.cjs');
const { OfficeAuth } = require('./auth.cjs');
const { token, hash, loadKey } = require('./crypto.cjs');
const { createBackup, restoreBackup } = require('./backup.cjs');
function arg(name, fallback = null) { const index = process.argv.indexOf(name); return index >= 0 ? process.argv[index + 1] : fallback; }
const command = process.argv[2];
const rootArg = arg('--data-root');
if (!rootArg || !path.isAbsolute(rootArg)) { console.error('절대경로 --data-root 가 필요합니다.'); process.exit(2); }
const root = path.resolve(rootArg);
function options() { return { runtimeRoot: arg('--runtime-root',path.resolve(__dirname,'../runtime')), publicArchive: arg('--archive',path.resolve(__dirname,'../archive/public-archive.sqlite3')), port:Number(arg('--port','43120')), address:arg('--address','localhost'), officeName:arg('--office-name','치유 노무사사무소') }; }
function recoveryNotice(auth, code, officeName) {
  auth.provision(code,officeName,true);
  fs.mkdirSync(path.join(root,'handover'),{recursive:true});
  fs.writeFileSync(path.join(root,'handover','대표최초등록.txt'),`대표 재등록 코드: ${code}\r\n발급 후 7일, 한 번만 사용할 수 있습니다. 대표의 다른 PC를 등록한 뒤 기존 직원 PC를 다시 승인하세요.\r\n`);
}
async function acquireLock() {
  // Windows owns the named-pipe lifetime. A crash or reboot cannot leave a
  // persistent PID lock that accidentally matches an unrelated new process.
  const net = require('node:net');
  const pipe = String.raw`\\.\pipe\chiyu-office-` + hash(fs.realpathSync(root).toLowerCase()).slice(0,24);
  const lock = path.join(root,'server.lock');
  return new Promise((resolve,reject) => {
    const guard = net.createServer(socket => socket.destroy());
    guard.maxConnections = 4;
    guard.once('error',error => reject(new Error(error.code === 'EADDRINUSE' ? 'SERVER_ALREADY_RUNNING' : 'SERVER_MUTEX_FAILED')));
    guard.listen(pipe,() => {
      try { fs.writeFileSync(lock,JSON.stringify({pid:process.pid,startedAt:new Date().toISOString(),guard:'windows-named-pipe'}),{mode:0o600}); }
      catch(error) { guard.close();reject(error);return; }
      resolve(() => {
        try { if(JSON.parse(fs.readFileSync(lock,'utf8')).pid===process.pid)fs.unlinkSync(lock); } catch {}
        guard.close();
      });
    });
  });
}
(async()=>{
  if(command==='init') { console.log(JSON.stringify(await initialize(root,options()),null,2)); return; }
  if(command==='recover-owner') {
    const auth=new OfficeAuth(path.join(root,'office-control.sqlite3'));
    try { recoveryNotice(auth,token(),auth.get('office_name')||'치유 노무사사무소'); } finally { auth.close(); }
    console.log('새 대표 등록 코드를 handover\\대표최초등록.txt 에 저장했습니다.'); return;
  }
  if(command==='restore') {
    const filename=arg('--backup'); if(!filename)throw new Error('--backup 이 필요합니다.');
    let input=''; for await(const chunk of process.stdin) { input+=chunk; if(input.length>16384)throw new Error('INPUT_TOO_LARGE'); }
    const recoveryCode=JSON.parse(input).recoveryCode;
    if(typeof recoveryCode!=='string')throw new Error('복구 코드가 필요합니다.');
    const result=await restoreBackup(filename,recoveryCode,root);
    const opt=options();
    fs.writeFileSync(path.join(root,'server-config.json'),JSON.stringify({version:1,port:opt.port,host:'0.0.0.0',runtimeRoot:path.resolve(opt.runtimeRoot),publicArchive:path.resolve(opt.publicArchive),secondaryBackup:'',marketingEnabled:true},null,2));
    const auth=new OfficeAuth(path.join(root,'office-control.sqlite3'));
    try { recoveryNotice(auth,token(),auth.get('office_name')||opt.officeName); } finally { auth.close(); }
    const cert=new X509Certificate(fs.readFileSync(path.join(root,'server-cert.pem')));
    fs.writeFileSync(path.join(root,'handover','사무소연결.chiyuoffice.json'),JSON.stringify({format:'chiyu-office-connection',version:1,serverUrl:`https://${opt.address}:${opt.port}`,fingerprint:hash(cert.raw).toUpperCase()},null,2));
    { // 복구한 서버의 연결 파일에도 연결 비밀을 넣는다(예전 백업에 없으면 새로 만든다)
      const restoredKey=loadKey(path.join(root,'master-key.dpapi')),pairAuth=new OfficeAuth(path.join(root,'office-control.sqlite3'));
      try { writePairingToConnectionFile(root,readPairingKey(pairAuth,restoredKey)||rotatePairingKey(pairAuth,restoredKey)); } finally { pairAuth.close(); restoredKey.fill(0); }
    }
    console.log(JSON.stringify(result,null,2)); return;
  }
  if(command==='rotate-pairing') {
    // 연결 파일이 새어 나갔을 때: 새 연결 비밀을 만든다. 이미 승인된 PC는 그대로 쓰고, 옛 연결 파일로는 새 등록 요청을 못 한다.
    if(fs.existsSync(path.join(root,'server.lock'))) throw new Error('실행 중인 서버에서는 쓸 수 없습니다. 서버를 멈춘 뒤 다시 실행하세요.');
    const key=loadKey(path.join(root,'master-key.dpapi')),auth=new OfficeAuth(path.join(root,'office-control.sqlite3'));
    try { const plain=rotatePairingKey(auth,key); console.log(writePairingToConnectionFile(root,plain)?'새 연결 비밀을 handover\\사무소연결.chiyuoffice.json 에 저장했습니다. 이 파일을 새로 받은 PC만 등록 요청을 할 수 있습니다.':'handover 의 연결 파일을 찾지 못했습니다. 비밀은 바뀌었으니 연결 파일을 다시 만드세요.'); } finally { auth.close(); key.fill(0); }
    return;
  }
  if(command==='backup') {
    if(fs.existsSync(path.join(root,'server.lock'))) throw new Error('실행 중인 서버는 대표 앱의 지금 백업을 사용하세요.');
    const key=loadKey(path.join(root,'master-key.dpapi')),auth=new OfficeAuth(path.join(root,'office-control.sqlite3'));
    try { const config=JSON.parse(fs.readFileSync(path.join(root,'server-config.json'),'utf8')); console.log(JSON.stringify(await createBackup({root,auth,key,secondary:config.secondaryBackup||''}),null,2)); } finally { auth.close();key.fill(0); } return;
  }
  if(command==='doctor') {
    const config=JSON.parse(fs.readFileSync(path.join(root,'server-config.json'),'utf8'));
    const cert=new X509Certificate(fs.readFileSync(path.join(root,'server-cert.pem')));
    const key=loadKey(path.join(root,'master-key.dpapi'));key.fill(0);
    console.log(JSON.stringify({version:VERSION,dataRoot:root,port:config.port,publicArchiveExists:fs.existsSync(config.publicArchive),runtimeExists:fs.existsSync(path.join(config.runtimeRoot,'localVault.js')),marketingWorkerExists:fs.existsSync(path.join(config.runtimeRoot,'../marketing/engine/office_host.py')),marketingPythonExists:fs.existsSync(path.join(config.runtimeRoot,'../marketing/runtime/python.exe')),certificateExpiresAt:cert.validTo,fingerprint:hash(cert.raw).toUpperCase(),keyAccessible:true},null,2));return;
  }
  if(command!=='start')throw new Error('지원 명령: init, start, doctor, backup, restore, recover-owner, rotate-pairing');
  fs.mkdirSync(path.join(root,'logs'),{recursive:true});
  const logfile=path.join(root,'logs','server.log');
  if(fs.existsSync(logfile)&&fs.statSync(logfile).size>10*1024*1024) { try {fs.renameSync(logfile,logfile+'.previous');}catch{} }
  const log=message=>{const line=`${new Date().toISOString()} ${message}\n`;fs.appendFileSync(logfile,line);process.stdout.write(line);};
  const unlock=await acquireLock();let service,ending=false;
  try {
    service=await start(root);log(`STARTED version=${VERSION} port=${service.port}`);
    const close=async signal=>{if(ending)return;ending=true;log(`STOPPING ${signal}`);try{await service.close();unlock();log('STOPPED');process.exit(0);}catch(error){unlock();process.exit(1);}};
    for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>void close(signal));
    process.on('uncaughtException',error=>{log(`FATAL ${error.code||error.name}`);unlock();process.exit(1);});
    process.on('unhandledRejection',()=>{log('FATAL UNHANDLED_REJECTION');unlock();process.exit(1);});
  } catch(error) { unlock();log(`START_FAILED ${error.code||error.message}`);throw error; }
})().catch(error=>{console.error(error.message||String(error));process.exitCode=1;});
