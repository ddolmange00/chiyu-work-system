// 치유 서버 백업 — 매일 새벽 작업 스케줄러가 부른다.
//
// 백업에서 중요한 것은 「떴다」가 아니라 「되살아난다」이다. 그래서 이 스크립트는 백업을 뜬 뒤
// 그 자리에서 열어 보고, 열리지 않으면 실패로 끝낸다. 열리지 않는 백업을 성공으로 적으면
// 정작 필요한 날에야 없다는 것을 알게 된다.
//
// 무엇을 백업하나
//   · 업무 데이터(문의·사건·기한·감사)  — 매일. 이것만 잃으면 되돌릴 방법이 없다.
//   · 공공 아카이브(149,008건)          — 백업하지 않는다. 읽기 전용 정본이라 다시 설치하면 된다.
//                                          대신 매일 무결성만 확인해 손상되면 알린다.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const productRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataRoot = process.env.CHIIYU_SERVER_DATA_ROOT ?? 'C:\\치유서버';
const keepDays = Number(process.env.CHIIYU_BACKUP_KEEP_DAYS ?? 30);

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const backupDir = path.join(dataRoot, 'backup');
const logDir = path.join(dataRoot, 'logs');
const results = [];

function log(event, detail = {}) {
  const line = `${JSON.stringify({ at: new Date().toISOString(), event, ...detail })}\n`;
  process.stdout.write(line);
  try {
    if (!existsSync(logDir)) mkdirSync(logDir, { recursive: true });
    writeFileSync(path.join(logDir, `backup-${stamp.slice(0, 10)}.log`), line, { flag: 'a', encoding: 'utf8' });
  } catch { /* 로그 실패가 백업 실패는 아니다 */ }
}

/** 업무 데이터베이스를 뜨고, 뜬 파일을 되읽어 실제로 복구 가능한지 확인한다. */
async function backupWorkData() {
  const recordPath = path.join(dataRoot, 'install-record.json');
  if (!existsSync(recordPath)) { results.push({ target: '업무 데이터', ok: false, detail: '설치 기록이 없습니다.' }); return; }

  const secretsPath = path.join(dataRoot, 'database', 'secrets.json');
  if (!existsSync(secretsPath)) {
    // 업무 데이터베이스가 아직 만들어지지 않은 단계다. 없는 것을 실패로 적지 않되, 조용히 넘기지도 않는다.
    results.push({ target: '업무 데이터', ok: true, skipped: true, detail: '업무 데이터베이스가 아직 준비되지 않았습니다(3단계에서 생깁니다).' });
    return;
  }

  const secrets = JSON.parse(readFileSync(secretsPath, 'utf8'));
  const pgDump = path.join(productRoot, '.runtime', 'embedded', 'postgresql', 'bin', 'pg_dump.exe');
  if (!existsSync(pgDump)) { results.push({ target: '업무 데이터', ok: false, detail: `pg_dump 를 찾지 못했습니다: ${pgDump}` }); return; }

  const target = path.join(backupDir, `work-${stamp}.dump`);
  try {
    await run(pgDump, ['-h', '127.0.0.1', '-p', String(secrets.pgPort), '-U', secrets.pgUser, '-d', secrets.pgDatabase, '-Fc', '-f', target],
      { env: { ...process.env, PGPASSWORD: secrets.pgPassword }, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
    const bytes = statSync(target).size;
    if (bytes < 1024) throw new Error(`덤프가 너무 작습니다(${bytes} bytes). 비어 있을 수 있습니다.`);
    // 되살아나는지 확인한다. 목록을 읽을 수 있으면 그 덤프는 온전하다.
    const restore = path.join(productRoot, '.runtime', 'embedded', 'postgresql', 'bin', 'pg_restore.exe');
    const listed = await run(restore, ['--list', target], { windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
    const tableCount = (listed.stdout.match(/TABLE DATA/g) ?? []).length;
    if (!tableCount) throw new Error('덤프 안에 표 자료가 없습니다.');
    results.push({ target: '업무 데이터', ok: true, detail: `${(bytes / 1024 / 1024).toFixed(1)}MB · 표 ${tableCount}개 · 복구 목록 확인` });
  } catch (error) {
    if (existsSync(target)) rmSync(target, { force: true });
    results.push({ target: '업무 데이터', ok: false, detail: error.message });
  }
}

/** 공공 아카이브는 읽기 전용이라 백업하지 않는다. 대신 손상 여부를 매일 본다. */
function checkArchive() {
  const archive = path.join(dataRoot, 'archive', 'public-archive.sqlite3');
  if (!existsSync(archive)) { results.push({ target: '공공 아카이브', ok: false, detail: `파일이 없습니다: ${archive}` }); return; }
  try {
    const db = new DatabaseSync(archive, { readOnly: true });
    const integrity = db.prepare('PRAGMA quick_check').get().quick_check;
    const count = Number(db.prepare('SELECT COUNT(*) AS count FROM archive_item').get().count);
    db.close();
    if (integrity !== 'ok') throw new Error(`무결성 검사 결과 ${integrity}`);
    if (count < 100_000) throw new Error(`자료가 모자랍니다: ${count}건`);
    results.push({ target: '공공 아카이브', ok: true, detail: `${count.toLocaleString('ko-KR')}건 · 무결성 정상 · 읽기 전용이라 백업 대상 아님` });
  } catch (error) {
    results.push({ target: '공공 아카이브', ok: false, detail: `${error.message} — 설치 스크립트로 다시 복사해야 합니다.` });
  }
}

/** 오래된 백업을 지운다. 지운 것을 기록으로 남겨 「어느 날부터 없다」를 알 수 있게 한다. */
function rotate() {
  if (!existsSync(backupDir)) return;
  const cutoff = Date.now() - keepDays * 86_400_000;
  const removed = [];
  for (const name of readdirSync(backupDir)) {
    if (!name.startsWith('work-') || !name.endsWith('.dump')) continue;
    const file = path.join(backupDir, name);
    if (statSync(file).mtimeMs >= cutoff) continue;
    rmSync(file, { force: true });
    removed.push(name);
  }
  const kept = readdirSync(backupDir).filter((name) => name.startsWith('work-')).length;
  results.push({ target: '오래된 백업 정리', ok: true, detail: `${keepDays}일 보관 · 지움 ${removed.length}개 · 남음 ${kept}개` });
}

if (!existsSync(backupDir)) mkdirSync(backupDir, { recursive: true });
log('백업시작', { dataRoot, keepDays });
await backupWorkData();
checkArchive();
rotate();

const failed = results.filter((row) => !row.ok);
for (const row of results) log(row.ok ? '확인' : '실패', { 대상: row.target, 내용: row.detail });
log('백업종료', { 통과: results.length - failed.length, 실패: failed.length });

// 실패를 0으로 끝내면 작업 스케줄러 기록에 성공으로 남아 아무도 모른다.
if (failed.length) process.exitCode = 1;
