'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..'),office=path.join(root,'office');
const target=path.join(office,'.build/server-app/marketing'),source=path.join(root,'apps/desktop/marketing');
fs.mkdirSync(target,{recursive:true});
function filter(p){const n=path.basename(p);return !['__pycache__','output','.env','.venv','.git'].includes(n)&&!n.endsWith('.pyc')&&!/^\.env[.]/.test(n);}
for(const name of ['engine','frontend','agent-kit'])fs.cpSync(path.join(source,name),path.join(target,name),{recursive:true,dereference:true,filter});
// Runtime comes from the already prepared redistributable; never copy developer API keys.
fs.cpSync(path.join(root,'.runtime/marketing-embedded'),path.join(target,'runtime'),{recursive:true,dereference:true,filter});
const dataset=process.env.CHIIYU_MARKETING_DATASET||path.join(root,'apps/desktop/marketing/engine/dataset');
if(!fs.existsSync(dataset))throw Error('MARKETING_DATASET_MISSING: set CHIIYU_MARKETING_DATASET to the reviewed bundled keyword workbook folder.');
fs.mkdirSync(path.join(target,'engine/dataset'),{recursive:true});
const candidates=fs.readdirSync(dataset).filter(n=>/^키워드발굴_\d{4}-\d{2}-\d{2}\.xlsx$/.test(n)).sort();
if(!candidates.length)throw Error('REVIEWED_KEYWORD_DATASET_MISSING');
const latest=candidates.at(-1);fs.copyFileSync(path.join(dataset,latest),path.join(target,'engine/dataset',latest));
const python=path.join(target,'runtime/python.exe');
const probe=spawnSync(python,['-c','import sys,numpy,pandas,requests,openpyxl; print(sys.base_prefix)'],{encoding:'utf8',env:{...process.env,PYTHONUTF8:'1',OPENBLAS_NUM_THREADS:'1'},windowsHide:true});
if(probe.status!==0||!probe.stdout.trim().startsWith(path.join(target,'runtime')))throw Error('PYTHON_NOT_SELF_CONTAINED '+probe.stderr);
const files=[];function walk(dir){for(const e of fs.readdirSync(dir,{withFileTypes:true})){const p=path.join(dir,e.name);if(e.isDirectory())walk(p);else files.push(p);}}walk(target);
if(files.some(p=>/credentials|\.env($|\.)|\.claude\.json/i.test(path.basename(p))))throw Error('CREDENTIAL_FILE_IN_PACKAGE');
console.log(JSON.stringify({marketingFiles:files.length,pythonSelfContained:true,dataset:latest,bytes:files.reduce((n,f)=>n+fs.statSync(f).size,0)}));
