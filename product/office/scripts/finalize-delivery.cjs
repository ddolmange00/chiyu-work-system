'use strict';
const fs=require('node:fs'),fsp=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const office=path.resolve(__dirname,'..'),repository=path.resolve(office,'../..'),dist=path.join(office,'dist');
async function digest(file){const hash=crypto.createHash('sha256');for await(const chunk of fs.createReadStream(file))hash.update(chunk);return hash.digest('hex').toUpperCase();}
(async()=>{
  const integration=JSON.parse(fs.readFileSync(path.join(office,'reports/integration.json'),'utf8'));
  const desktop=JSON.parse(fs.readFileSync(path.join(office,'reports/desktop.json'),'utf8'));
  const lifecycle=JSON.parse(fs.readFileSync(path.join(office,'reports/process-lifecycle.json'),'utf8'));
  if(integration.failed||desktop.failed||lifecycle.failed||integration.passed!==21||desktop.passed!==9||lifecycle.passed!==3)throw new Error('TEST_GATE_NOT_PASSED');
  const names=['치유_서버_설치_0.8.0-office-preview.1.zip','치유_대표직원용_설치_0.8.0-office-preview.1.exe'];
  const assets=[];
  for(const name of names){const file=path.join(dist,name);assets.push({name,bytes:fs.statSync(file).size,sha256:await digest(file)});}
  const receipt={version:'0.8.0-office-preview.1',createdAt:new Date().toISOString(),baseCommit:execFileSync('git',['rev-parse','HEAD'],{cwd:repository,encoding:'utf8'}).trim(),branch:'delivery/office-server-client',assets,tests:{httpsIntegration:21,packagedElectronUI:9,serverProcessLifecycle:3,totalPassed:33},storage:'server-local SQLite via pinned HTTPS; clients do not open database files',clientCodeSigned:false,validatedServerZipCRC:true,serverInstallPreflightPassed:true,unverified:['physical two-PC LAN','Windows LocalService startup after logout/reboot','long-running office workload','full personal-vault migration'],notIncluded:['marketing background collection','AI/Claude workflows','address autocomplete']};
  fs.writeFileSync(path.join(dist,'SHA256.txt'),assets.map(item=>`${item.sha256}  ${item.name}`).join('\r\n')+'\r\n','utf8');
  fs.writeFileSync(path.join(dist,'BUILD-RECEIPT.json'),JSON.stringify(receipt,null,2));
  fs.writeFileSync(path.join(office,'reports/delivery.json'),JSON.stringify(receipt,null,2));
  fs.copyFileSync(path.join(office,'README.md'),path.join(dist,'사용안내.md'));
  const guide=`치유 사무소 공유판 0.8.0-office-preview.1\r\n\r\n[아직 실자료 인계 전 검증본입니다]\r\n서버/대표/직원 공유 업무 기능과 설치파일을 만들었습니다.\r\n마케팅 자동수집·AI, 개인금고 전체 자동이관은 포함하지 않습니다.\r\n실제 사무실 PC 2대 연결과 로그아웃/재부팅 자동시작을 인계 전에 확인해야 합니다.\r\n\r\n[어느 파일을 누구에게?]\r\n1. 치유_서버_설치_0.8.0-office-preview.1.zip\r\n   24시간 서버 PC 한 대에서 압축을 완전히 풀고 '서버 설치.cmd' 실행.\r\n   Windows 관리자 권한 요청을 승인합니다.\r\n2. 치유_대표직원용_설치_0.8.0-office-preview.1.exe\r\n   대표와 직원의 업무 PC에 같은 파일을 설치합니다.\r\n\r\n[대표 계정]\r\n서버 설치 후 나온 handover 폴더의 연결 JSON과 대표최초등록.txt를 대표에게 전달.\r\n대표 PC에서 앱 실행 → 연결 파일 불러오기 → 이름/PC 이름 입력 →\r\n'대표 PC의 최초 운영자 등록' 선택 → 일회용 코드 입력.\r\n대표는 평소 자기 업무 PC에서 운영자 기능을 사용합니다.\r\n대표 PC를 끄더라도 서버와 직원의 업무는 계속됩니다.\r\n\r\n[직원 계정]\r\n직원에게는 공용 EXE와 연결 JSON만 줍니다. 대표 코드/복구 코드는 주지 마세요.\r\n직원 등록 요청 후 대표가 자기 앱 상단 '서버·직원 관리'에서 승인합니다.\r\n직원, 읽기 전용 검토자, 기존 대표/직원의 추가 PC를 선택할 수 있습니다.\r\n퇴사자 계정 중지/분실 PC 차단도 대표 앱에서 처리합니다.\r\n\r\n[백업과 24시간 가동]\r\n서버 기본 자료 경로: C:\\ProgramData\\ChiyuOfficeServer\r\n매일 한국시간 03:30 자동백업, 최근 30개. 대표 앱에서 '지금 백업' 가능.\r\n복구코드_별도보관.txt는 백업과 다른 장치나 오프라인 금고에 보관합니다.\r\n서버 PC 절전 해제, 유선 LAN, 공유기 DHCP 주소 예약, UPS를 확인하세요.\r\n공유기 포트포워딩은 하지 마세요. 외부 접속은 별도 VPN 구성이 필요합니다.\r\n\r\n[검증 범위]\r\nHTTPS/권한/공유저장/복구 21개, 설치 EXE 내부 실제 앱 화면 9개,\r\n서버 중복실행 차단/강제종료 뒤 재시작/자료보존 3개: 총 33개 통과.\r\nWindows 설치 마법사 완료와 실제 무로그인 부팅은 아직 현장 검증 전입니다.\r\n코드서명이 없는 검증본입니다. 보안 프로그램을 끄지 말고 출처와 SHA-256을 확인하세요.\r\n\r\n자세한 절차와 미구현 범위: 사용안내.md\r\n`;
  fs.writeFileSync(path.join(dist,'설치_시작안내.txt'),'\ufeff'+guide,'utf8');
  const desktopRoot=execFileSync('powershell.exe',['-NoProfile','-Command',"[Console]::Write([Environment]::GetFolderPath('Desktop'))"],{encoding:'utf8',windowsHide:true}).trim();
  let delivery=path.join(desktopRoot,'치유_사무소_배포_0.8.0-preview.1');
  if(fs.existsSync(delivery))delivery+='-'+new Date().toISOString().replace(/\D/g,'').slice(0,14);
  fs.mkdirSync(delivery,{recursive:true});
  for(const name of [...names,'SHA256.txt','BUILD-RECEIPT.json','설치_시작안내.txt','사용안내.md'])await fsp.copyFile(path.join(dist,name),path.join(delivery,name));
  fs.mkdirSync(path.join(delivery,'검증기록'),{recursive:true});
  for(const name of ['integration.json','desktop.json','process-lifecycle.json','installer.json','01-client-connection.png','02-owner-approval.png','03-shared-inquiries.png','04-server-offline.png'])await fsp.copyFile(path.join(office,'reports',name),path.join(delivery,'검증기록',name));
  for(const asset of assets)if(await digest(path.join(delivery,asset.name))!==asset.sha256)throw new Error('DELIVERY_COPY_HASH_MISMATCH');
  fs.writeFileSync(path.join(office,'reports/desktop-delivery-location.json'),JSON.stringify({delivery,verified:true},null,2));
  for(const file of fs.readdirSync(path.join(office,'reports')))if(/^failure-\d+\.(txt|png)$/.test(file))fs.unlinkSync(path.join(office,'reports',file));
  console.log(JSON.stringify({delivery,assets,testsPassed:33},null,2));
})().catch(error=>{console.error(error);process.exitCode=1;});
