process.env.CHIIYU_OFFICE_TEST_OFFLINE='1';
process.env.CHIIYU_OFFICE_AUTORUN='0';
'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const office=path.resolve(__dirname,'..');
const installer=path.join(office,'dist/치유_대표직원용_설치_0.8.0-office-preview.2.exe');
const seven=process.env.CHIIYU_7ZA_PATH||path.join(os.homedir(),'AppData/Local/electron-builder/Cache/7zip@1.0.0/7zip-win-x64-a34pt/bin/7za.exe');
const output=path.join(office,'.build/installer-extracted');
function files(root){return fs.readdirSync(root,{recursive:true,withFileTypes:true}).filter(entry=>entry.isFile()).map(entry=>path.join(entry.parentPath,entry.name));}
function extract(input,target){fs.mkdirSync(target,{recursive:true});const result=spawnSync(seven,['x',input,'-o'+target,'-y'],{stdio:'inherit',windowsHide:true});if(result.status!==0)throw new Error('EXTRACTION_FAILED');}
extract(installer,output);
let all=files(output);
let appPackage=all.find(file=>file.endsWith(path.join('resources','app','package.json')));
if(!appPackage){const inner=all.find(file=>/app-.*\.7z$/i.test(file));if(!inner)throw new Error('APPLICATION_PAYLOAD_MISSING');extract(inner,path.join(output,'payload'));all=files(output);appPackage=all.find(file=>file.endsWith(path.join('resources','app','package.json')));}
assert.ok(appPackage);
const app=path.dirname(appPackage),installRoot=path.dirname(path.dirname(app));
const metadata=JSON.parse(fs.readFileSync(appPackage,'utf8'));
assert.equal(metadata.version,'0.8.0-office-preview.2');
assert.equal(metadata.main,'dist-main/main/officeMain.js');
const executable=path.join(installRoot,'치유 사무소 공유판.exe');assert.ok(fs.existsSync(executable));
for(const name of ['officeMain.js','officeConnection.js'])assert.deepEqual(fs.readFileSync(path.join(app,'dist-main/main',name)),fs.readFileSync(path.join(office,'.build/client-win-unpacked/resources/app/dist-main/main',name)));
assert.equal(files(app).some(file=>/\.sqlite3?$|master-key\.dpapi|server-secrets|credentials\.v1\.enc/i.test(file)),false);
assert.equal(fs.existsSync(path.join(app,'dist-main/main/localVault.js')),false);
assert.equal(fs.existsSync(path.join(installRoot,'resources/archive')),false);
const report={verifiedAt:new Date().toISOString(),version:metadata.version,installer,executable,matchingCompiledClient:true,containsCustomerDatabase:false,containsPublicArchive:false,containsDeveloperCredentials:false,installerWizardExecuted:false};
fs.mkdirSync(path.join(office,'reports'),{recursive:true});fs.writeFileSync(path.join(office,'reports/installer.json'),JSON.stringify(report,null,2));
console.log('INSTALLER_PAYLOAD_OK '+executable);
const result=spawnSync(process.execPath,[path.join(__dirname,'desktop.cjs')],{stdio:'inherit',env:{...process.env,CHIIYU_OFFICE_UI_EXECUTABLE:executable,NODE_OPTIONS:'--max-old-space-size=1280'}});
if(result.status!==0)process.exitCode=result.status||1;
