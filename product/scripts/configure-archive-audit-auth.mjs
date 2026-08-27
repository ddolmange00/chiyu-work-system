import {spawn} from 'node:child_process';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';

function argValue(name){const exact=`--${name}`;const inline=process.argv.find(value=>value.startsWith(`${exact}=`));if(inline)return inline.slice(exact.length+1);const index=process.argv.indexOf(exact);return index>=0?process.argv[index+1]:undefined}
const productRoot=path.resolve(import.meta.dirname,'..');
const workDir=path.resolve(productRoot,argValue('work-dir')||path.join('.runtime','archive-preaudit-v19'));
if(workDir!==productRoot&&!workDir.toLowerCase().startsWith(`${productRoot.toLowerCase()}${path.sep}`))throw new Error(`ARCHIVE_AUDIT_AUTH_PATH_OUTSIDE_PRODUCT:${workDir}`);
const runtimeRoot=path.join(workDir,'opencode-runtime');
const configHome=path.join(runtimeRoot,'config');
const environment={...process.env,XDG_CONFIG_HOME:configHome,XDG_DATA_HOME:path.join(runtimeRoot,'data'),XDG_CACHE_HOME:path.join(runtimeRoot,'cache'),XDG_STATE_HOME:path.join(runtimeRoot,'state'),OPENCODE_CONFIG_DIR:path.join(configHome,'opencode')};
const command=process.platform==='win32'&&process.env.APPDATA?path.join(process.env.APPDATA,'npm','node_modules','opencode-ai','bin','opencode.exe'):'opencode';
await Promise.all([environment.OPENCODE_CONFIG_DIR,environment.XDG_DATA_HOME,environment.XDG_CACHE_HOME,environment.XDG_STATE_HOME].map(directory=>mkdir(directory,{recursive:true})));
function run(args,stdio){return new Promise((resolveRun,reject)=>{const child=spawn(command,args,{cwd:workDir,env:environment,windowsHide:true,stdio});let stdout='';if(child.stdout){child.stdout.setEncoding('utf8');child.stdout.on('data',chunk=>{stdout+=chunk})}child.once('error',reject);child.once('exit',code=>resolveRun({code:code??-1,stdout}))})}
const login=await run(['auth','login','--provider','openrouter'],'inherit');if(login.code!==0)throw new Error(`ARCHIVE_AUDIT_AUTH_LOGIN_FAILED:${login.code}`);
const verified=await run(['auth','list'],['ignore','pipe','inherit']);if(verified.code!==0||!/openrouter/i.test(verified.stdout)||/0 credentials/i.test(verified.stdout))throw new Error('ARCHIVE_AUDIT_AUTH_NOT_VERIFIED');
process.stdout.write(`Archive audit OpenRouter credential verified in isolated runtime: ${workDir}\n`);
