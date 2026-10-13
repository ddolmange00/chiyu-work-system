'use strict';
const fs=require('node:fs'),fsp=require('node:fs/promises'),path=require('node:path');
const {hash}=require('./crypto.cjs');
const MAX_TOTAL=128*1024*1024,MAX_FILE=32*1024*1024;
const OMIT=new Set(['cache','__pycache__','.claude','.backup-staging']);
function valid(relative){return typeof relative==='string'&&!relative.includes('\\')&&!relative.startsWith('/')&&!relative.split('/').some(x=>!x||x==='.'||x==='..'||OMIT.has(x))&&!/^([A-Za-z]:)/.test(relative)&&/\.(json|jsonl|md|txt|xlsx|csv|html)$/i.test(relative)&&!/(잠금|\.tmp|\.log)/.test(relative);}
async function snapshotMarketing(root){
  const base=path.join(root,'marketing'),files={};if(!fs.existsSync(base))return files;let total=0;
  async function walk(dir){for(const entry of await fsp.readdir(dir,{withFileTypes:true})){const target=path.join(dir,entry.name);if(entry.isSymbolicLink())throw Error('MARKETING_BACKUP_SYMLINK_DENIED');if(entry.isDirectory()){if(!OMIT.has(entry.name))await walk(target);continue;}const relative=path.relative(base,target).split(path.sep).join('/');if(!valid(relative))continue;const before=await fsp.stat(target);if(before.size>MAX_FILE||(total+=before.size)>MAX_TOTAL)throw Error('마케팅 백업 크기 상한을 넘었습니다. 외부 백업 경로와 보존 대상을 확인하세요.');const bytes=await fsp.readFile(target);const after=await fsp.stat(target);if(before.size!==after.size||before.mtimeMs!==after.mtimeMs)throw Error('수집 파일이 백업 중 변경됐습니다. 수집 완료 후 다시 백업하세요.');files[relative]={sha256:hash(bytes),data:bytes.toString('base64')};}}
  await walk(base);return files;
}
async function restoreMarketing(root,files){
  if(!files)return;let total=0;
  for(const [relative,item] of Object.entries(files)){if(!valid(relative)||typeof item.data!=='string')throw Error('INVALID_MARKETING_BACKUP_PATH');const bytes=Buffer.from(item.data,'base64');if(bytes.length>MAX_FILE||(total+=bytes.length)>MAX_TOTAL||hash(bytes)!==item.sha256)throw Error('INVALID_MARKETING_BACKUP_DATA');const filename=path.join(root,'marketing',...relative.split('/'));await fsp.mkdir(path.dirname(filename),{recursive:true});await fsp.writeFile(filename,bytes,{flag:'wx'});}
}
module.exports={snapshotMarketing,restoreMarketing};
