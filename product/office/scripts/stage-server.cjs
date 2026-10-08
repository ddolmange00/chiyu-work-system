'use strict';
const fs=require('node:fs'),fsp=require('node:fs/promises'),path=require('node:path');
const root=path.resolve(__dirname,'../..'),office=path.join(root,'office');
const stage=path.join(office,'.build','치유_서버_설치_0.8.0-office-preview.1');
const source=path.join(office,'.build/server-app');
const destination=path.join(stage,'app');
const bom=(file,text)=>fs.writeFileSync(file,'\ufeff'+text.replace(/^\ufeff/,''),'utf8');
(async()=>{
  fs.mkdirSync(stage,{recursive:true});
  fs.cpSync(source,destination,{recursive:true});
  fs.copyFileSync(process.execPath,path.join(destination,'node.exe'));
  const licenseFile=path.join(destination,'NODE-LICENSE.txt');
  if(!fs.existsSync(licenseFile)){
    let found=false;
    for(const ref of [process.version,'v24.x','main']){
      const url=`https://raw.githubusercontent.com/nodejs/node/${ref}/LICENSE`;
      try{const response=await fetch(url,{signal:AbortSignal.timeout(10000)});if(!response.ok)continue;const text=await response.text();if(!text.includes('MIT')||text.length<10000)continue;fs.writeFileSync(licenseFile,text);fs.writeFileSync(path.join(destination,'NODE-LICENSE-SOURCE.txt'),`Bundled runtime: ${process.version}\nLicense source: ${url}\n`);found=true;break;}catch{}
    }
    if(!found)throw new Error('NODE_LICENSE_UNAVAILABLE');
  }
  fs.mkdirSync(path.join(destination,'archive'),{recursive:true});
  const archive=path.join(root,'.runtime/local/public-archive.sqlite3');
  const copied=path.join(destination,'archive/public-archive.sqlite3');
  if(!fs.existsSync(copied)||fs.statSync(copied).size!==fs.statSync(archive).size)await fsp.copyFile(archive,copied);
  for(const name of ['Install-Server.ps1','Restore-Server.ps1']){
    let script=fs.readFileSync(path.join(office,'scripts',name),'utf8');
    if(name==='Install-Server.ps1'){
      const line='Write-Host "`n서버 설치 완료: https://${address}:$Port" -ForegroundColor Green';
      if(!script.includes('server\\probe.cjs'))script=script.replace(line,"Checked $node @((Join-Path $InstallRoot 'server\\probe.cjs'),$DataRoot)\n"+line);
      fs.writeFileSync(path.join(office,'scripts',name),script);
    }
    bom(path.join(stage,name),script);
  }
  const elevate=(script)=>`@echo off\r\nsetlocal\r\nset "CHIYU_SETUP_SCRIPT=%~dp0${script}"\r\npowershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$p=$env:CHIYU_SETUP_SCRIPT; $arg='-NoProfile -ExecutionPolicy Bypass -NoExit -File '+[char]34+$p+[char]34; Start-Process powershell.exe -Verb RunAs -ArgumentList $arg -Wait"\r\nif errorlevel 1 pause\r\n`;
  fs.writeFileSync(path.join(stage,'서버 설치.cmd'),elevate('Install-Server.ps1'),'ascii');
  fs.writeFileSync(path.join(stage,'복구.cmd'),elevate('Restore-Server.ps1'),'ascii');
  fs.writeFileSync(path.join(stage,'설치 전 검사.cmd'),'@echo off\r\npowershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Install-Server.ps1" -CheckOnly\r\npause\r\n','ascii');
  fs.copyFileSync(path.join(office,'README.md'),path.join(stage,'사용안내.md'));
  fs.writeFileSync(path.join(stage,'먼저읽기.txt'),'치유 사무소 공유판 검증본\r\n\r\n1. ZIP을 완전히 푼 뒤 서버 설치.cmd를 실행합니다.\r\n2. 관리자 권한 요청을 승인합니다.\r\n3. 대표에게 연결 JSON과 대표최초등록.txt를 전달합니다.\r\n4. 직원에게는 연결 JSON만 전달합니다.\r\n5. 복구 코드는 백업과 따로 보관합니다.\r\n\r\n자동수집·AI, 개인금고 자동이관은 포함하지 않습니다.\r\n사무실 PC 두 대 연결과 로그아웃/재부팅 자동시작을 인계 전 확인하세요.\r\n자세한 내용: 사용안내.md\r\n','utf8');
  console.log(JSON.stringify({stage,archiveBytes:fs.statSync(copied).size,node:process.version,nodeLicense:fs.existsSync(licenseFile)}));
})().catch(error=>{console.error(error.message);process.exitCode=1;});
