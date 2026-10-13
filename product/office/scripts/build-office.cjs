'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const product=path.resolve(__dirname,'../..'),office=path.join(product,'office'),desktop=path.join(product,'apps/desktop');
function run(exe,args,cwd=product){const result=spawnSync(exe,args,{cwd,stdio:'inherit',env:{...process.env,NODE_OPTIONS:'--max-old-space-size=1280',CSC_IDENTITY_AUTO_DISCOVERY:'false'}});if(result.error)throw result.error;if(result.status!==0)throw new Error(`BUILD_STEP_FAILED:${exe}:${result.status}`);}
const tsc=path.join(product,'node_modules/typescript/bin/tsc');
if(!fs.existsSync(tsc))throw new Error('먼저 개발 의존성을 준비하세요. 이 스크립트는 기존 node_modules를 삭제하거나 자동 재설치하지 않습니다.');
run(process.execPath,[tsc,'-p',path.join(product,'packages/archive-query/tsconfig.json')]);
run(process.execPath,[tsc,'-p',path.join(desktop,'tsconfig.electron.json')]);
run(process.execPath,[tsc,'-p',path.join(desktop,'tsconfig.renderer.json'),'--noEmit']);
run(process.execPath,[path.join(desktop,'node_modules/vite/bin/vite.js'),'build'],desktop);
for(const script of ['stage-core.cjs','stage-marketing.cjs','stage-client.cjs','stage-server.cjs'])run(process.execPath,[path.join(__dirname,script)]);
if(process.argv.includes('--package')){
  const builder=path.join(path.dirname(require.resolve('electron-builder',{paths:[desktop]})),'cli/cli.js');
  run(process.execPath,[builder,'--win','nsis','--x64','--prepackaged',path.join(office,'.build/client-win-unpacked'),'--config','electron-builder.json'],path.join(office,'.build/client-package'));
  const seven=process.env.CHIIYU_7ZA_PATH||path.join(require('node:os').homedir(),'AppData/Local/electron-builder/Cache/7zip@1.0.0/7zip-win-x64-a34pt/bin/7za.exe');
  if(!fs.existsSync(seven))throw new Error('ZIP64 도구 경로 CHIIYU_7ZA_PATH를 지정하세요.');
  const name='치유_서버_설치_0.8.0-office-preview.2';
  // 대표·직원용 설치 파일을 서버 묶음에도 넣는다. 서버가 직원 초대 링크(https://서버:43120/i/…)로 내준다.
  const clientExe=path.join(office,'dist','치유_대표직원용_설치_0.8.0-office-preview.2.exe'),clientDir=path.join(office,'.build',name,'app','client');
  fs.rmSync(clientDir,{recursive:true,force:true});fs.mkdirSync(clientDir,{recursive:true});fs.copyFileSync(clientExe,path.join(clientDir,path.basename(clientExe)));
  run(seven,['a','-tzip','-mx=1','-mmt=2','-y','-sse',path.join(office,'dist',name+'.zip'),name],path.join(office,'.build'));
  run(seven,['t',path.join(office,'dist',name+'.zip')]);
}
console.log('OFFICE_BUILD_COMPLETE');
