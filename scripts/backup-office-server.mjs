// 사무소 서버 백업. 작업 스케줄러가 매일 새벽에 부른다.
//
//   node scripts/backup-office-server.mjs            백업 한 번
//   node scripts/backup-office-server.mjs --restore-test  백업을 실제로 되살려 본다
//
// 백업이 있다는 것과 그 백업이 열린다는 것은 다르다. 매달 한 번은 --restore-test 로
// 진짜 되살아나는지 확인해야 한다. 그 기록이 없으면 백업은 있다고 말할 수 없다.
import { spawn } from 'node:child_process';
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const productRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const restoreTest = process.argv.includes('--restore-test');

async function loadEnvFile(dataRoot) {
  try {
    const text = await readFile(path.join(dataRoot, 'server.env'), 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const match = /^([A-Z_]+)=(.*)$/.exec(line.trim());
      if (match && !process.env[match[1]]) process.env[match[1]] = match[2];
    }
  } catch { /* 없으면 환경변수만 */ }
}

// 백업도 SYSTEM 계정으로 돌므로 자료 경로를 인자로 받는다.
const dataRootIndex = process.argv.indexOf('--data-root');
const dataRootArgument = dataRootIndex >= 0 ? process.argv[dataRootIndex + 1] : null;
const defaultDataRoot = path.join(process.env.LOCALAPPDATA ?? productRoot, '치유 업무 시스템', 'server');
const dataRoot = dataRootArgument || process.env.CHIIYU_SERVER_DATA_ROOT || defaultDataRoot;
await loadEnvFile(dataRoot);
const pgPort = Number(process.env.CHIIYU_PG_PORT || 43101);
const backupRoot = path.join(dataRoot, 'backup');
const pgBin = path.join(productRoot, '.runtime', 'embedded', 'postgresql', 'bin');
const keepDays = 30;

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const log = (message) => process.stdout.write(`${new Date().toISOString()} ${message}\n`);

function run(executable, args, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { env: { ...process.env, ...env }, windowsHide: true });
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { out += chunk; });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve(out) : reject(new Error(`${path.basename(executable)} 실패(${code})\n${out.slice(-1500)}`))));
  });
}

// 비밀번호는 두 곳 중 하나에 있다.
//   · 실행기가 남긴 server-secrets.json (평문, 폴더 권한으로 보호)
//   · 앱이 만든 server-secrets.vault  (DPAPI 봉투)
// 검사용으로 임시 폴더에 세운 서버는 앞엣것이 없을 수 있어 DATABASE_URL 에서도 꺼낸다.
async function readDbPassword() {
  try {
    const raw = JSON.parse(await readFile(path.join(dataRoot, 'server-secrets.json'), 'utf8'));
    if (raw.dbPassword) return raw.dbPassword;
  } catch { /* 다음 방법 */ }
  const url = process.env.DATABASE_URL;
  if (url) {
    const parsed = /postgres:\/\/[^:]+:([^@]+)@/.exec(url);
    if (parsed) return decodeURIComponent(parsed[1]);
  }
  throw new Error(`데이터베이스 비밀번호를 찾지 못했습니다. ${path.join(dataRoot, 'server-secrets.json')} 이 있어야 합니다.`);
}

async function main() {
  await mkdir(backupRoot, { recursive: true });
  const pgEnv = { PGPASSWORD: await readDbPassword() };
  const user = process.env.CHIIYU_DB_USER || 'chiyu_owner';
  const database = process.env.CHIIYU_DB_NAME || 'chiyu_demo';
  const dumpPath = path.join(backupRoot, `chiyu-${stamp()}.dump`);

  log(`백업 시작 → ${dumpPath}`);
  // 사용자 정의 형식(-Fc)으로 뽑는다. 압축되고, 부분 복구가 되고, pg_restore 가 무결성을 확인한다.
  await run(path.join(pgBin, 'pg_dump.exe'),
    ['-h', '127.0.0.1', '-p', String(pgPort), '-U', user, '-d', database, '-Fc', '-f', dumpPath], pgEnv);

  const { size } = await stat(dumpPath);
  if (size < 1024) throw new Error(`백업 파일이 너무 작습니다(${size}바이트). 덤프가 제대로 되지 않았습니다.`);
  log(`백업 완료 ${(size / 1024 / 1024).toFixed(1)}MB`);

  // 파일이 생긴 것만으로는 부족하다. 목록을 읽어 실제로 열리는지 확인한다.
  const listing = await run(path.join(pgBin, 'pg_restore.exe'), ['--list', dumpPath], pgEnv);
  const tableCount = (listing.match(/TABLE DATA/g) ?? []).length;
  if (tableCount < 5) throw new Error(`백업 안에 표가 ${tableCount}개뿐입니다. 내용이 비었을 수 있습니다.`);
  log(`열림 확인 — 표 ${tableCount}개`);

  if (restoreTest) {
    // 진짜 복구 시험. 임시 데이터베이스에 통째로 넣어 보고 지운다.
    const scratch = `chiyu_restore_test_${Date.now()}`;
    log(`복구 시험 시작 → ${scratch}`);
    await run(path.join(pgBin, 'createdb.exe'), ['-h', '127.0.0.1', '-p', String(pgPort), '-U', user, scratch], pgEnv);
    try {
      await run(path.join(pgBin, 'pg_restore.exe'),
        ['-h', '127.0.0.1', '-p', String(pgPort), '-U', user, '-d', scratch, '--no-owner', dumpPath], pgEnv);
      const counted = await run(path.join(pgBin, 'psql.exe'),
        ['-h', '127.0.0.1', '-p', String(pgPort), '-U', user, '-d', scratch, '-t', '-c',
          "select count(*) from information_schema.tables where table_schema='public'"], pgEnv);
      const restored = Number(String(counted).trim());
      if (!Number.isFinite(restored) || restored < 5) throw new Error(`되살린 데이터베이스에 표가 ${restored}개뿐입니다.`);
      log(`복구 시험 성공 — 표 ${restored}개가 되살아났습니다`);
      await writeFile(path.join(backupRoot, 'restore-test.json'), JSON.stringify({
        at: new Date().toISOString(), dump: path.basename(dumpPath), tables: restored, result: 'ok'
      }, null, 2));
    } finally {
      await run(path.join(pgBin, 'dropdb.exe'), ['-h', '127.0.0.1', '-p', String(pgPort), '-U', user, scratch], pgEnv)
        .catch((error) => log(`임시 데이터베이스 정리 실패: ${error.message}`));
    }
  }

  // 오래된 백업 정리. 지우기 전에 남는 것이 있는지 확인한다.
  const entries = (await readdir(backupRoot)).filter((name) => name.endsWith('.dump')).sort();
  const cutoff = Date.now() - keepDays * 86_400_000;
  const removable = [];
  for (const name of entries) {
    const info = await stat(path.join(backupRoot, name));
    if (info.mtimeMs < cutoff) removable.push(name);
  }
  if (entries.length - removable.length < 3) {
    log('정리하지 않습니다 — 남는 백업이 3개 미만이 됩니다');
  } else {
    for (const name of removable) await rm(path.join(backupRoot, name));
    if (removable.length) log(`오래된 백업 ${removable.length}개 정리`);
  }

  log(`보관 중인 백업 ${entries.length - (entries.length - removable.length < 3 ? 0 : removable.length)}개`);
}

try {
  await main();
} catch (error) {
  log(`실패: ${error.message}`);
  process.exitCode = 1;
}
