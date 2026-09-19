// 설치된 사무소 서버의 PostgreSQL 위에서 검사를 돌린다.
//
//   pnpm test:server                     # 전체
//   pnpm test:server tests/security       # 일부만
//
// 검사는 실제 업무 데이터베이스(chiyu_demo)를 건드리면 안 되므로 옆에 둔 chiyu_test 를 쓴다.
// 그 데이터베이스가 없으면 무엇을 해야 하는지 알려 주고 멈춘다 — 조용히 다른 곳에 붙지 않는다.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const productRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dataRoot = process.env.CHIIYU_SERVER_DATA_ROOT
  ?? path.join(process.env.LOCALAPPDATA ?? productRoot, '치유 업무 시스템', 'server');

function readServerEnv() {
  const map = {};
  for (const line of readFileSync(path.join(dataRoot, 'server.env'), 'utf8').split(/\r?\n/)) {
    const match = /^([A-Z_]+)=(.*)$/.exec(line.trim());
    if (match) map[match[1]] = match[2];
  }
  return map;
}

let env;
let secrets;
try {
  env = readServerEnv();
  secrets = JSON.parse(readFileSync(path.join(dataRoot, 'server-secrets.json'), 'utf8'));
} catch (error) {
  console.error(`서버가 설치돼 있지 않습니다 — ${dataRoot} 를 읽을 수 없습니다.`);
  console.error('  scripts/install-office-server-elevated.ps1 로 먼저 설치하십시오.');
  console.error(`  (원인: ${error instanceof Error ? error.message : String(error)})`);
  process.exit(1);
}

const pgPort = env.CHIIYU_PG_PORT || '43101';
const database = process.env.CHIIYU_TEST_DB || 'chiyu_test';
const password = encodeURIComponent(secrets.dbPassword);

// --seed 는 검사용 데이터베이스를 정해진 상태로 되돌린다. 검사가 어긋난 값을 남겼을 때 쓴다.
const seedOnly = process.argv[2] === '--seed';
const rest = seedOnly ? [] : process.argv.slice(2);
const target = seedOnly
  ? [path.join(productRoot, 'scripts', 'seed.mjs')]
  : [path.join(productRoot, 'node_modules', 'vitest', 'vitest.mjs'), 'run', ...rest];

// 시드가 넣는 값과 같은 열쇠를 쓴다. 다르면 저장할 때와 읽을 때가 어긋나 인증 실패로 보인다.
const child = spawn(process.execPath, target, {
  cwd: productRoot,
  stdio: 'inherit',
  env: {
    ...process.env,
    DATABASE_URL: `postgres://chiyu_owner:${password}@127.0.0.1:${pgPort}/${database}`,
    APP_ENV: 'demo',
    A_LAYER_KEY_B64: 'ERERERERERERERERERERERERERERERERERERERERERE=',
    BLIND_INDEX_KEY_B64: 'IiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiI=',
    DEMO_DEVICE_TOKEN: 'chiyu-demo-owner-device-2026',
    OFFICE_CIDRS: '127.0.0.0/8,192.168.0.0/16',
    VPN_CIDRS: '10.8.0.0/24'
  }
});

console.log(`검사 데이터베이스: ${database} (127.0.0.1:${pgPort})`);
child.on('exit', (code) => process.exit(code ?? 1));
