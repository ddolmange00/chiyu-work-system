// 사무소 서버 1단계 완료 조건을 실제로 확인한다. 선언이 아니라 실행으로 증명한다.
//
//   ① 재부팅해도 자동으로 올라오고 데이터가 남는다
//   ② 직원 PC 에서 접속된다
//   ③ 백업이 떨어지고 그 백업으로 복구가 된다
//   ④ 인터넷에 직접 노출된 포트가 없다
//
//   node scripts/verify-office-server.mjs            설치된 서버를 검사한다
//   node scripts/verify-office-server.mjs --sandbox  임시 폴더에 새로 세워 검사한다(설치 전 점검)
import { spawn } from 'node:child_process';
import { access, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const productRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sandbox = process.argv.includes('--sandbox');
const results = [];
let failed = 0;

function check(label, ok, detail) {
  results.push({ label, ok, detail });
  process.stdout.write(`  ${ok ? '✓' : '✗'} ${label.padEnd(38)}${detail ?? ''}\n`);
  if (!ok) failed += 1;
}

function run(executable, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { windowsHide: true, ...options });
    let out = '';
    child.stdout?.on('data', (chunk) => { out += chunk; });
    child.stderr?.on('data', (chunk) => { out += chunk; });
    child.on('error', reject);
    child.on('exit', (code) => resolve({ code, out }));
  });
}

const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close((error) => (error ? reject(error) : resolve(port)));
  });
});

async function loadEnv(dataRoot) {
  try {
    const text = await readFile(path.join(dataRoot, 'server.env'), 'utf8');
    const map = {};
    for (const line of text.split(/\r?\n/)) {
      const match = /^([A-Z_]+)=(.*)$/.exec(line.trim());
      if (match) map[match[1]] = match[2];
    }
    return map;
  } catch { return null; }
}

// ── 설치된 서버 검사 ────────────────────────────────────────────────────
async function verifyInstalled() {
  const dataRoot = process.env.CHIIYU_SERVER_DATA_ROOT
    || path.join(process.env.LOCALAPPDATA ?? productRoot, '치유 업무 시스템', 'server');
  const env = await loadEnv(dataRoot);
  if (!env) {
    check('설치 여부', false, `${dataRoot} 에 server.env 가 없습니다 — 아직 설치되지 않았습니다`);
    return;
  }
  const apiPort = Number(env.CHIIYU_API_PORT || 43100);
  const pgPort = Number(env.CHIIYU_PG_PORT || 43101);

  // SYSTEM 계정으로 등록된 작업은 일반 권한에서 조회되지 않는다. 그것을 「없음」이라고 하면
  // 등록돼 있는데도 실패로 읽힌다(2026-09-03 실제 발생). 권한부터 확인한다.
  const elevated = await run('powershell.exe', ['-NoProfile', '-Command',
    "(New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)"]);
  const isAdmin = /True/i.test(elevated.out);
  if (!isAdmin) {
    process.stdout.write('\n  ! 관리자 권한이 아닙니다. 작업 스케줄러 항목은 확인할 수 없습니다.\n');
    process.stdout.write('    scripts/verify-office-server-elevated.ps1 로 다시 실행하십시오.\n');
  }

  process.stdout.write('\n① 자동 시작\n');
  const task = await run('schtasks.exe', ['/query', '/tn', '\\치유 업무 시스템\\치유 서버', '/fo', 'list']);
  if (!isAdmin && task.code !== 0) {
    check('부팅 작업 등록', false, '확인 불가 — 관리자 권한으로 다시 실행하십시오');
  } else {
    check('부팅 작업 등록', task.code === 0, task.code === 0 ? '작업 스케줄러에 있음' : '없음 — 설치 스크립트를 실행하십시오');
    check('작업 상태', /Ready|Running|준비|실행/.test(task.out), (/(Status|상태):\s*(\S+)/.exec(task.out)?.[2]) ?? '확인 불가');
  }

  process.stdout.write('\n② 접속\n');
  // 첫 요청은 데이터베이스 연결을 새로 여느라 2~3초가 걸린다. 서버가 바쁠 때는 그보다 길다.
  // 한 번만 물어보고 「응답 없음」이라 적으면 살아 있는 서버를 죽었다고 보고하게 된다.
  let health = null;
  let lastError = '';
  const deadline = Date.now() + 30_000;
  const startedAt = Date.now();
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${apiPort}/health/ready`, { signal: AbortSignal.timeout(10_000) });
      if (response.ok) { health = await response.json(); break; }
      lastError = `HTTP ${response.status}`;
    } catch (error) { lastError = error instanceof Error ? error.name : String(error); }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  const waited = Math.round((Date.now() - startedAt) / 100) / 10;
  check('서버 응답', Boolean(health), health ? `${JSON.stringify(health)} · ${waited}초` : `30초 동안 응답 없음 (${lastError || '연결 실패'})`);
  check('데이터베이스 연결', health?.database === 'connected', health?.database ?? '확인 불가');

  // 직원 PC 가 붙으려면 루프백이 아닌 주소로도 들어야 한다.
  const listening = await run('powershell.exe', ['-NoProfile', '-Command',
    `Get-NetTCPConnection -LocalPort ${apiPort} -State Listen | Select-Object -ExpandProperty LocalAddress`]);
  const lanOpen = /0\.0\.0\.0|::/.test(listening.out);
  check('사무실 안에서 접속 가능', lanOpen, lanOpen ? '모든 주소에서 듣는 중' : '이 컴퓨터에서만 — API_HOST 를 0.0.0.0 으로');

  process.stdout.write('\n③ 백업\n');
  const backupRoot = path.join(dataRoot, 'backup');
  let dumps = [];
  try {
    const { readdir } = await import('node:fs/promises');
    dumps = (await readdir(backupRoot)).filter((name) => name.endsWith('.dump'));
  } catch { /* 폴더 없음 */ }
  check('백업 파일 존재', dumps.length > 0, dumps.length ? `${dumps.length}개` : '없음 — 백업을 한 번 돌리십시오');
  const backupTask = await run('schtasks.exe', ['/query', '/tn', '\\치유 업무 시스템\\치유 서버 백업', '/fo', 'list']);
  if (!isAdmin && backupTask.code !== 0) check('매일 백업 등록', false, '확인 불가 — 관리자 권한으로 다시 실행하십시오');
  else check('매일 백업 등록', backupTask.code === 0, backupTask.code === 0 ? '등록됨' : '없음');

  // 백업이 있다는 것과 그 백업이 열린다는 것은 다르다. 복구 시험 기록을 본다.
  let restore = null;
  try { restore = JSON.parse(await readFile(path.join(backupRoot, 'restore-test.json'), 'utf8')); } catch { /* 없음 */ }
  const fresh = restore && (Date.now() - Date.parse(restore.at)) < 40 * 86_400_000;
  check('복구 시험 성공 기록', Boolean(fresh),
    restore ? `${restore.at.slice(0, 10)} · 표 ${restore.tables}개${fresh ? '' : ' — 40일이 지났습니다. 다시 하십시오'}`
      : '없음 — backup-office-server.mjs --restore-test 를 실행하십시오');

  process.stdout.write('\n④ 인터넷 노출\n');
  const dbRule = await run('powershell.exe', ['-NoProfile', '-Command',
    `(Get-NetFirewallRule -DisplayName '치유 서버 데이터베이스 차단' -ErrorAction SilentlyContinue).Enabled`]);
  check('데이터베이스 포트 차단', /True/i.test(dbRule.out), /True/i.test(dbRule.out) ? `포트 ${pgPort} 차단됨` : '규칙 없음');

  const apiRule = await run('powershell.exe', ['-NoProfile', '-Command',
    `$r = Get-NetFirewallRule -DisplayName '치유 서버 (사무실 안)' -ErrorAction SilentlyContinue; if ($r) { ($r | Get-NetFirewallAddressFilter).RemoteAddress -join ',' }`]);
  const scoped = apiRule.out.trim().length > 0 && !/Any/i.test(apiRule.out);
  check('사무실 대역만 허용', scoped, scoped ? apiRule.out.trim().slice(0, 60) : '모든 주소 허용 — 위험합니다');

  const publicProfile = await run('powershell.exe', ['-NoProfile', '-Command',
    `(Get-NetFirewallRule -DisplayName '치유 서버 (사무실 안)' -ErrorAction SilentlyContinue | Get-NetFirewallProfile).Name -join ','`]);
  check('공용 네트워크에서 차단', !/Public/i.test(publicProfile.out), publicProfile.out.trim() || '확인 불가');
}

// ── 설치 전 점검: 임시 폴더에 세워 본다 ──────────────────────────────────
async function verifySandbox() {
  const runtime = await import(pathToFileURL(path.join(productRoot, 'apps', 'desktop', 'dist-main', 'main', 'embeddedServer.js')).href);
  const { createEmbeddedServerSecrets, prepareEmbeddedDatabase, resolveEmbeddedServerPaths, stopEmbeddedPostgres } = runtime;
  const testRoot = await mkdtemp(path.join(os.tmpdir(), 'chiyu-verify-'));
  const paths = resolveEmbeddedServerPaths({
    localAppData: testRoot,
    resourcesRoot: path.join(productRoot, '.runtime', 'embedded'),
    dataRootOverride: path.join(testRoot, 'server')
  });
  let secrets = { ...createEmbeddedServerSecrets(), ownerDeviceToken: 'verify-owner-device' };
  let api = null;

  function runNodeScript(scriptPath, environment, cwd) {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [scriptPath], { cwd, env: { ...process.env, ...environment, NODE_ENV: 'production' }, windowsHide: true });
      let out = '';
      child.stdout.on('data', (chunk) => { out += chunk; });
      child.stderr.on('data', (chunk) => { out += chunk; });
      child.on('error', reject);
      child.on('exit', (code) => (code === 0 ? resolve(out) : reject(new Error(out.slice(-1200)))));
    });
  }

  try {
    const pgPort = await freePort();
    const apiPort = await freePort();

    process.stdout.write('\n① 기동과 데이터 보존\n');
    const first = await prepareEmbeddedDatabase({
      paths, pgPort, apiPort, apiHost: '127.0.0.1',
      loadSecrets: async () => secrets, saveSecrets: async (v) => { secrets = v; },
      saveOwnerDeviceToken: async () => {}, runNodeScript, onStatus: () => {}
    });
    secrets = first.secrets;
    check('첫 기동 · 스키마 적용', true, '완료');

    const again = await prepareEmbeddedDatabase({
      paths, pgPort, apiPort, apiHost: '127.0.0.1',
      loadSecrets: async () => secrets, saveSecrets: async (v) => { secrets = v; },
      saveOwnerDeviceToken: async () => {}, runNodeScript, onStatus: () => {}
    });
    check('재기동 시 데이터 보존', !again.initialized, again.initialized ? '데이터를 새로 만들었습니다 — 위험' : '기존 데이터 유지');

    process.stdout.write('\n② API\n');
    await access(path.join(paths.serverRuntimeDir, 'dist', 'src', 'server.js'));
    api = spawn(process.execPath, [path.join(paths.serverRuntimeDir, 'dist', 'src', 'server.js')], {
      cwd: paths.serverRuntimeDir,
      env: { ...process.env, ...first.environment, API_HOST: '127.0.0.1', NODE_ENV: 'production' },
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
    });
    let apiLog = '';
    api.stdout.on('data', (c) => { apiLog += c; });
    api.stderr.on('data', (c) => { apiLog += c; });

    const deadline = Date.now() + 60_000;
    let health = null;
    while (Date.now() < deadline) {
      try {
        const response = await fetch(`http://127.0.0.1:${apiPort}/health/ready`);
        if (response.ok) { health = await response.json(); break; }
      } catch { /* 아직 */ }
      await new Promise((r) => setTimeout(r, 500));
    }
    check('서버 응답', Boolean(health), health ? JSON.stringify(health) : `응답 없음\n${apiLog.slice(-600)}`);
    check('데이터베이스 연결', health?.database === 'connected', health?.database ?? '확인 불가');

    process.stdout.write('\n③ 백업과 복구\n');
    const backup = await run(process.execPath, [path.join(productRoot, 'scripts', 'backup-office-server.mjs'), '--restore-test'], {
      env: {
        ...process.env,
        CHIIYU_SERVER_DATA_ROOT: paths.dataRoot,
        CHIIYU_PG_PORT: String(pgPort),
        // 임시 폴더로 세운 서버에는 비밀키 파일이 없다. 접속 정보를 직접 넘긴다.
        DATABASE_URL: first.environment.DATABASE_URL
      }
    });
    check('백업 + 복구 시험', backup.code === 0, backup.code === 0
      ? (/복구 시험 성공[^\n]*/.exec(backup.out)?.[0] ?? '성공')
      : backup.out.slice(-400));
    if (backup.code === 0) {
      const info = JSON.parse(await readFile(path.join(paths.dataRoot, 'backup', 'restore-test.json'), 'utf8'));
      check('복구 시험 기록 남음', info.result === 'ok', `표 ${info.tables}개`);
      const dumps = (await import('node:fs/promises')).readdir;
      const files = (await dumps(path.join(paths.dataRoot, 'backup'))).filter((n) => n.endsWith('.dump'));
      const size = await stat(path.join(paths.dataRoot, 'backup', files[0]));
      check('백업 파일 크기', size.size > 1024, `${(size.size / 1024 / 1024).toFixed(1)}MB`);
    }
  } finally {
    if (api) api.kill();
    try { await stopEmbeddedPostgres(paths); } catch { /* 이미 내려감 */ }
    await rm(testRoot, { recursive: true, force: true }).catch(() => {});
  }
}

process.stdout.write(`=== 사무소 서버 검사 ${sandbox ? '(임시 폴더)' : '(설치본)'} ===\n`);
try {
  if (sandbox) await verifySandbox(); else await verifyInstalled();
} catch (error) {
  check('검사 실행', false, error.message.slice(0, 300));
}

process.stdout.write(`\n${failed === 0 ? '전부 통과' : `${failed}개 실패`} · ${results.length}개 검사\n`);
process.exitCode = failed === 0 ? 0 : 1;
