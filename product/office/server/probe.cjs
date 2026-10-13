'use strict';
const fs=require('node:fs'),path=require('node:path'),https=require('node:https');
const root=process.argv[2];
if(!root||!path.isAbsolute(root)){console.error('서버 자료 절대경로가 필요합니다.');process.exit(2);}
const cfg=JSON.parse(fs.readFileSync(path.join(root,'server-config.json'),'utf8'));
const request=https.get(`https://127.0.0.1:${cfg.port}/health/ready`,{ca:fs.readFileSync(path.join(root,'server-cert.pem')),rejectUnauthorized:true,agent:false},response=>{
  let text='';response.on('data',chunk=>{text+=chunk;if(text.length>8192)request.destroy(new Error('INVALID_RESPONSE'));});
  response.on('end',()=>{try{const value=JSON.parse(text);if(response.statusCode!==200||value.service!=='chiyu-office'||!value.ok)throw new Error('WRONG_SERVER');console.log(JSON.stringify({httpsReady:true,version:value.version,port:cfg.port}));}catch(error){console.error(error.message);process.exitCode=1;}});
});
request.setTimeout(5000,()=>request.destroy(new Error('SERVER_TIMEOUT')));
request.on('error',error=>{console.error(error.code||error.message);process.exitCode=1;});
