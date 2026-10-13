'use strict';
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname,'../..');
const desktop = path.join(root,'apps/desktop');
const stage = path.join(root,'office/.build/client-win-unpacked');
fs.mkdirSync(stage,{recursive:true});
const electron = fs.realpathSync(path.join(desktop,'node_modules/electron/dist'));
for(const entry of fs.readdirSync(electron,{withFileTypes:true})) {
  const name = entry.name==='electron.exe'?'치유 사무소 공유판.exe':entry.name;
  fs.cpSync(path.join(electron,entry.name),path.join(stage,name),{recursive:true,dereference:true});
}
const app = path.join(stage,'resources/app');
fs.mkdirSync(path.join(app,'dist-main/main'),{recursive:true});
fs.mkdirSync(path.join(app,'dist-main/preload'),{recursive:true});
for(const name of ['officeMain','officeConnection','claudeCliRuntime','nightlyDrafts'])fs.copyFileSync(path.join(desktop,'dist-main/main',name+'.js'),path.join(app,'dist-main/main',name+'.js'));
fs.copyFileSync(path.join(desktop,'dist-main/preload/office.js'),path.join(app,'dist-main/preload/office.js'));
fs.cpSync(path.join(desktop,'dist-renderer'),path.join(app,'dist-renderer'),{recursive:true});
fs.cpSync(path.join(desktop,'marketing/agent-kit'),path.join(app,'agent-kit'),{recursive:true});
fs.writeFileSync(path.join(app,'package.json'),JSON.stringify({name:'chiyu-office-client',version:'0.8.0-office-preview.2',description:'치유 노무사사무소 대표·직원용 중앙서버 접속 클라이언트 검증본',author:'치유 노무사사무소',private:true,type:'commonjs',main:'dist-main/main/officeMain.js'},null,2));
for(const bad of ['archive','marketing','개인금고'])if(fs.existsSync(path.join(stage,'resources',bad)))throw new Error('CLIENT_MUST_NOT_CONTAIN_'+bad);
if(fs.existsSync(path.join(app,'dist-main/main/localVault.js')))throw new Error('LOCAL_VAULT_IN_CLIENT');
const pack = path.join(root,'office/.build/client-package');fs.mkdirSync(pack,{recursive:true});
fs.copyFileSync(path.join(app,'package.json'),path.join(pack,'package.json'));
fs.writeFileSync(path.join(pack,'electron-builder.json'),JSON.stringify({electronVersion:JSON.parse(fs.readFileSync(path.join(desktop,'node_modules/electron/package.json'),'utf8')).version,appId:'kr.chiyu.officeclient',productName:'치유 사무소 공유판',artifactName:'치유_대표직원용_설치_${version}.${ext}',directories:{output:path.join(root,'office/dist')},win:{target:['nsis'],icon:path.join(desktop,'assets/icon-chiyu.ico'),signAndEditExecutable:false},nsis:{oneClick:false,perMachine:false,allowToChangeInstallationDirectory:false,createDesktopShortcut:true,shortcutName:'치유 사무소 공유판'},compression:'normal'},null,2));
console.log(JSON.stringify({stage,exe:path.join(stage,'치유 사무소 공유판.exe'),package:pack}));
