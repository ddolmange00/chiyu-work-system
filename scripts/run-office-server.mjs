// 사무소 서버를 켜 두는 실행기. 작업 스케줄러가 부팅할 때 이것을 부른다.
//
//   node scripts/run-office-server.mjs                 서버를 켜고 계속 돌린다
//   node scripts/run-office-server.mjs --prepare-only  데이터 초기화·스키마 적용만 하고 끝낸다
//
// 설정은 환경변수로 받는다. 설치 스크립트가 server.env 에 적어 둔다.
//   CHIIYU_SERVER_DATA_ROOT  자료를 둘 곳
//   CHIIYU_API_PORT          직원 PC 가 붙을 포트
//   CHIIYU_PG_PORT           데이터베이스 포트(이 컴퓨터 안에서만 씀)
//   CHIIYU_API_HOST          0.0.0.0 이면 사무실 안에서 붙을 수 있다
import { spawn } from 'node:child_process';
import { appendFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const productRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const prepareOnly = process.argv.includes('--prepare-only');

// 작업 스케줄러는 이 실행기를 SYSTEM 계정으로 돌린다. SYSTEM 의 LOCALAPPDATA 는
// 로그인 사용자와 다른 폴더라, 기본값에 기대면 설정 파일을 못 찾고 엉뚱한 곳에 새로 만든다
// (2026-09-03 실제 발생). 그래서 설치할 때 자료 경로를 인자로 박아 둔다.
function argValue(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : null;
}
const dataRootArgument = argValue('--data-root');

// 스케줄러가 부를 때는 환경변수가 안 실릴 수 있다. 설치 때 적어 둔 파일에서 채운다.
async function loadEnvFile(dataRoot) {
  try {
    const text = await readFile(path.join(dataRoot, 'server.env'), 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const match = /^([A-Z_]+)=(.*)$/.exec(line.trim());
      if (match && !process.env[match[1]]) process.env[match[1]] = match[2];
    }
  } catch { /* 파일이 없으면 환경변수만 쓴다 */ }
}

const defaultDataRoot = path.join(process.env.LOCALAPPDATA ?? productRoot, '치유 업무 시스템', 'server');
const dataRoot = dataRootArgument || process.env.CHIIYU_SERVER_DATA_ROOT || defaultDataRoot;
await loadEnvFile(dataRoot);
const apiPort = Number(process.env.CHIIYU_API_PORT || 43100);
const pgPort = Number(process.env.CHIIYU_PG_PORT || 43101);
const apiHost = process.env.CHIIYU_API_HOST || '0.0.0.0';
const logDir = path.join(dataRoot, 'logs');
await mkdir(logDir, { recursive: true });

const logPath = path.join(logDir, 'server.log');
async function log(message) {
  const line = `${new Date().toISOString()} ${message}\n`;
  process.stdout.write(line);
  await appendFile(logPath, line).catch(() => {});
}

const runtime = await import(pathToFileURL(path.join(productRoot, 'apps', 'desktop', 'dist-main', 'main', 'embeddedServer.js')).href);
const { createEmbeddedServerSecrets, prepareEmbeddedDatabase, resolveEmbeddedServerPaths, stopEmbeddedPostgres } = runtime;

const paths = resolveEmbeddedServerPaths({
  localAppData: process.env.LOCALAPPDATA || productRoot,
  resourcesRoot: path.join(productRoot, '.runtime', 'embedded'),
  dataRootOverride: dataRoot
});

// 비밀키는 서버 자료 폴더에만 둔다. 백업에 그대로 들어가면 백업 하나로 전부 열리므로
// 백업 스크립트가 이 파일을 따로 다룬다.
const secretsPath = path.join(dataRoot, 'server-secrets.json');
async function loadSecrets() {
  try { return JSON.parse(await readFile(secretsPath, 'utf8')); } catch { return null; }
}
async function saveSecrets(value) {
  await writeFile(secretsPath, JSON.stringify(value, null, 2), { mode: 0o600 });
}

function runNodeScript(scriptPath, environment, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath], {
      cwd, env: { ...process.env, ...environment, NODE_ENV: 'production' }, windowsHide: true
    });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0
      ? resolve(output)
      : reject(new Error(`${path.basename(scriptPath)} 실패(${code})\n${output.slice(-2000)}`))));
  });
}

let apiProcess = null;
let shuttingDown = false;

// 종료 코드를 반드시 받아 넘긴다. 실패했는데 0으로 끝내면 이것을 부른 설치 스크립트가
// 「성공」으로 읽고 다음 단계(작업 등록·방화벽)를 계속 진행한다. 실제로 그렇게 됐다(2026-09-03).
async function shutdown(reason, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  await log(`종료: ${reason}${exitCode === 0 ? '' : ` (코드 ${exitCode})`}`);
  if (apiProcess) apiProcess.kill();
  // PostgreSQL 을 정상 종료해야 다음 부팅에서 복구 과정을 거치지 않는다.
  try { await stopEmbeddedPostgres(paths); await log('데이터베이스 정상 종료'); } catch (error) { await log(`데이터베이스 종료 실패: ${error.message}`); }
  process.exit(exitCode);
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => void shutdown(signal, 0));

// 이미 데이터가 있는데 그 비밀번호를 모르면 절대 새로 만들지 않는다.
// 새 비밀번호로 덮으면 기존 데이터베이스에 영영 못 들어간다(2026-09-03 실제 발생).
// 앱이 만든 금고(server-secrets.vault)는 Windows 암호화라 Electron 만 풀 수 있다.
async function assertSecretsUsable() {
  const dataDir = path.join(dataRoot, 'postgres-data');
  const hasData = await stat(path.join(dataDir, 'PG_VERSION')).then(() => true).catch(() => false);
  if (!hasData) return; // 처음 세우는 것이므로 새로 만들어도 된다

  if (await loadSecrets()) return; // 우리가 쓰는 비밀키 파일이 있다

  const vaultPath = path.join(dataRoot, 'server-secrets.vault');
  const hasVault = await stat(vaultPath).then(() => true).catch(() => false);
  throw new Error([
    '이 폴더에 이미 데이터베이스가 있는데 그 비밀번호를 읽을 수 없습니다.',
    `  자료: ${dataDir}`,
    hasVault
      ? `  비밀번호가 ${path.basename(vaultPath)} 에 들어 있습니다. 이 파일은 치유 앱만 풀 수 있습니다.`
      : '  비밀번호 파일이 없습니다.',
    '',
    '  하실 일 — 둘 중 하나입니다.',
    '   · 이 자료가 실제 업무 자료라면: 치유 앱으로 여십시오. 이 스크립트로는 열 수 없습니다.',
    '   · 지워도 되는 시험 자료라면: 설치할 때 -Reset 을 붙이십시오. 데이터를 새로 만듭니다.',
    '',
    '  ※ 새 비밀번호를 만들어 덮어쓰지 않습니다. 그러면 기존 자료를 영영 못 엽니다.'
  ].join('\n'));
}

try {
  await log(`준비 시작 · 자료 ${dataRoot} · API ${apiHost}:${apiPort}`);
  if (process.env.CHIIYU_RESET_DATA === '1') {
    const dataDir = path.join(dataRoot, 'postgres-data');
    if (await stat(dataDir).then(() => true).catch(() => false)) {
      await rm(dataDir, { recursive: true, force: true });
      await rm(path.join(dataRoot, 'server-secrets.vault'), { force: true }).catch(() => {});
      await rm(path.join(dataRoot, 'bootstrap-v1.json'), { force: true }).catch(() => {});
      await log('기존 데이터를 지웠습니다 (-Reset)');
    }
  }
  await assertSecretsUsable();
  let secrets = (await loadSecrets()) ?? { ...createEmbeddedServerSecrets(), ownerDeviceToken: createEmbeddedServerSecrets().ownerDeviceToken };
  const prepared = await prepareEmbeddedDatabase({
    paths, pgPort, apiPort, apiHost,
    loadSecrets: async () => secrets,
    saveSecrets: async (value) => { secrets = value; await saveSecrets(value); },
    saveOwnerDeviceToken: async () => {},
    runNodeScript,
    onStatus: (detail) => void log(`준비: ${detail}`)
  });
  secrets = prepared.secrets;
  await saveSecrets(secrets);
  await log(prepared.initialized ? '데이터 새로 만듦' : '기존 데이터 사용');

  if (prepareOnly) { await log('준비만 하고 끝냅니다'); await stopEmbeddedPostgres(paths); process.exit(0); }

  apiProcess = spawn(process.execPath, [path.join(paths.serverRuntimeDir, 'dist', 'src', 'server.js')], {
    cwd: paths.serverRuntimeDir,
    env: { ...process.env, ...prepared.environment, API_HOST: apiHost, NODE_ENV: 'production' },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  apiProcess.stdout.on('data', (chunk) => void appendFile(path.join(logDir, 'api.log'), chunk).catch(() => {}));
  apiProcess.stderr.on('data', (chunk) => void appendFile(path.join(logDir, 'api.log'), chunk).catch(() => {}));
  // API 가 죽으면 이 프로세스도 끝낸다. 작업 스케줄러가 1분 뒤 다시 켠다.
  apiProcess.on('exit', (code) => { void log(`API 종료(${code})`); void shutdown('API 종료'); });

  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${apiPort}/health/ready`);
      if (response.ok) { await log(`서버 준비됨 — http://${apiHost}:${apiPort}`); break; }
    } catch { /* 아직 뜨는 중 */ }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
} catch (error) {
  await log(`실패: ${error.message}`);
  await shutdown('준비 실패', 1);
}
