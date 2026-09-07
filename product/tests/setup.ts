import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// 불러온 파일이 이미 정해진 값을 덮지 않는다. 검사용 데이터베이스를 쓸 때 키가 어긋나
// 저장할 때와 읽을 때의 열쇠가 달라지는 사고를 막는다(아래 기본값들과 같은 규칙).
const runtimeSecrets=resolve(process.cwd(),'.runtime','secrets.env');
if(existsSync(runtimeSecrets))for(const line of readFileSync(runtimeSecrets,'utf8').split(/\r?\n/)){
  const separator=line.indexOf('=');if(separator<1)continue;
  const key=line.slice(0,separator);
  if(process.env[key]===undefined)process.env[key]=line.slice(separator+1);
}

process.env.APP_ENV ??= 'test';
process.env.API_HOST ??= '127.0.0.1';
process.env.API_PORT ??= '43100';
process.env.DATABASE_URL ??= 'postgres://chiyu_owner:demo-owner-password@127.0.0.1:55432/chiyu_demo';
process.env.A_LAYER_KEY_B64 ??= 'ERERERERERERERERERERERERERERERERERERERERERE=';
process.env.BLIND_INDEX_KEY_B64 ??= 'IiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiI=';
process.env.OFFICE_CIDRS ??= '127.0.0.0/8';
process.env.VPN_CIDRS ??= '10.8.0.0/24';
