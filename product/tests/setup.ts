import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const runtimeSecrets=resolve(process.cwd(),'.runtime','secrets.env');
if(existsSync(runtimeSecrets))for(const line of readFileSync(runtimeSecrets,'utf8').split(/\r?\n/)){
  const separator=line.indexOf('=');if(separator<1)continue;
  process.env[line.slice(0,separator)]=line.slice(separator+1);
}

process.env.APP_ENV ??= 'test';
process.env.API_HOST ??= '127.0.0.1';
process.env.API_PORT ??= '43100';
process.env.DATABASE_URL ??= 'postgres://chiyu_owner:demo-owner-password@127.0.0.1:55432/chiyu_demo';
process.env.A_LAYER_KEY_B64 ??= 'ERERERERERERERERERERERERERERERERERERERERERE=';
process.env.BLIND_INDEX_KEY_B64 ??= 'IiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiI=';
process.env.OFFICE_CIDRS ??= '127.0.0.0/8';
process.env.VPN_CIDRS ??= '10.8.0.0/24';
