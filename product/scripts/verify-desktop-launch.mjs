import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 데스크톱 앱을 실제로 켜서 화면이 열리는지 확인한다.
 * 테스트와 품질 게이트는 앱을 기동하지 않으므로, 시작 경로에서만 드러나는 결함
 * (예: 아카이브 전체를 훑는 검사로 메인 스레드가 멈추는 것)을 잡지 못한다.
 * 설치본을 만들지 않고 빌드 결과만으로 확인하므로 수십 초면 끝난다.
 */

const productRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const desktopRoot = path.join(productRoot, 'apps', 'desktop');

function argValue(name) {
  const exact = `--${name}`;
  const inline = process.argv.find((value) => value.startsWith(`${exact}=`));
  if (inline) return inline.slice(exact.length + 1);
  const index = process.argv.indexOf(exact);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const timeoutMs = Math.max(5_000, Number(argValue('timeout') || 90_000));
// 창이 열리기까지 걸려도 되는 시간. 넘으면 사용자는 "응답 없음"을 본다.
const budgetMs = Math.max(1_000, Number(argValue('budget') || 60_000));

const mainBundle = path.join(desktopRoot, 'dist-main', 'main', 'index.js');
const renderer = path.join(desktopRoot, 'dist-renderer', 'index.html');
for (const required of [mainBundle, renderer]) {
  if (!existsSync(required)) throw new Error(`DESKTOP_LAUNCH_BUILD_MISSING:${required}`);
}

const electronBinary = path.join(desktopRoot, 'node_modules', 'electron', 'dist', 'electron.exe');
const electronCli = path.join(desktopRoot, 'node_modules', 'electron', 'cli.js');
const useDirectBinary = existsSync(electronBinary);
const command = useDirectBinary ? electronBinary : process.execPath;
const commandArgs = useDirectBinary ? ['.'] : [electronCli, '.'];

const screenBudgetMs = Math.max(500, Number(argValue('screen-budget') || 3_000));
const archiveProbes = [
  ['첫 진입 목록', { mode: 'results', limit: 40 }],
  ['첫 진입 분류', { mode: 'compact', limit: 1 }],
  ['검색 목록', { mode: 'results', q: '어깨 5년', limit: 40 }],
  ['검색 분류', { mode: 'compact', q: '어깨 5년', limit: 1 }],
  ['부위 필터 목록', { mode: 'results', bodyPart: '어깨', limit: 40 }],
  ['부위 필터 분류', { mode: 'compact', bodyPart: '어깨', limit: 1 }]
];

/**
 * 아카이브 화면이 실제로 여는 질의를 앱과 같은 코드로 실행해 응답 시간을 잰다.
 * 창이 떠도 이 질의가 느리면 사용자에게는 응답 없음으로 보인다.
 */
async function verifyArchiveScreen(payload) {
  const os = await import('node:os');
  const { mkdtemp } = await import('node:fs/promises');
  const vaultModule = path.join(desktopRoot, 'dist-main', 'main', 'localVault.js');
  if (!existsSync(vaultModule)) return { error: 'DESKTOP_LAUNCH_VAULT_BUNDLE_MISSING' };
  const archivePath = process.env.CHIIYU_PUBLIC_ARCHIVE_PATH?.trim()
    || path.join(productRoot, '.runtime', 'local', 'public-archive.sqlite3');
  if (!existsSync(archivePath)) return { error: 'DESKTOP_LAUNCH_ARCHIVE_FILE_MISSING', detail: { archivePath } };
  const { createRequire } = await import('node:module');
  const requireFromHere = createRequire(import.meta.url);
  const { openLocalVault } = requireFromHere(vaultModule);
  const work = await mkdtemp(path.join(os.tmpdir(), 'chiyu-launch-'));
  const vault = await openLocalVault({
    userData: path.join(work, 'userData'), documents: path.join(work, 'documents'),
    publicArchive: archivePath, keyProvider: { loadOrCreateKey: async () => Buffer.alloc(32, 7) }
  });
  const measured = {};
  try {
    for (const [label, request] of archiveProbes) {
      const startedProbe = Date.now();
      const response = await vault.request('archive', request);
      const elapsed = Date.now() - startedProbe;
      measured[label] = elapsed;
      if (!Number.isInteger(response.total)) return { error: 'DESKTOP_LAUNCH_ARCHIVE_QUERY_FAILED', detail: { label, ...measured } };
      if (elapsed > screenBudgetMs) return { error: 'DESKTOP_LAUNCH_ARCHIVE_TOO_SLOW', detail: { label, budget_ms: screenBudgetMs, ...measured } };
    }
  } finally { vault.close(); }
  return { detail: measured };
}

const child = spawn(command, commandArgs, {
  cwd: desktopRoot,
  windowsHide: true,
  stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ELECTRON_ENABLE_LOGGING: '0' }
});

let stdout = '';
let stderr = '';
let settled = false;
const startedAt = Date.now();

const finish = (code, detail) => {
  if (settled) return;
  settled = true;
  clearTimeout(timer);
  try { child.kill('SIGKILL'); } catch { /* 이미 종료된 경우 */ }
  const elapsed = Date.now() - startedAt;
  process.stdout.write(`${JSON.stringify({ ok: code === 0, elapsed_ms: elapsed, budget_ms: budgetMs, ...detail })}\n`);
  process.exitCode = code;
};

const timer = setTimeout(() => {
  finish(1, { error: 'DESKTOP_LAUNCH_TIMEOUT', hint: '제한 시간 안에 화면이 열리지 않았습니다.', stderr: stderr.slice(-400) });
}, timeoutMs);

child.stdout.setEncoding('utf8');
child.stderr.setEncoding('utf8');
child.stderr.on('data', (chunk) => { stderr += chunk; });
child.stdout.on('data', (chunk) => {
  stdout += chunk;
  const marker = /CHIYU_APP_READY (\{.*\})/.exec(stdout);
  if (!marker) return;
  let payload = {};
  try { payload = JSON.parse(marker[1]); } catch { /* 표식만으로도 기동은 확인된다 */ }
  const elapsed = Date.now() - startedAt;
  if (payload.vaultError) {
    finish(1, { error: 'DESKTOP_LAUNCH_VAULT_ERROR', vault_error: payload.vaultError });
    return;
  }
  if (!Number.isInteger(payload.archive) || payload.archive < 1) {
    finish(1, { error: 'DESKTOP_LAUNCH_ARCHIVE_EMPTY', archive: payload.archive ?? null });
    return;
  }
  if (elapsed > budgetMs) {
    finish(1, { error: 'DESKTOP_LAUNCH_TOO_SLOW', archive: payload.archive, boot_ms: payload.ms ?? null });
    return;
  }
  void verifyArchiveScreen(payload).then((archiveCheck) => {
    if (archiveCheck.error) finish(1, { error: archiveCheck.error, ...archiveCheck.detail });
    else finish(0, { archive: payload.archive, boot_ms: payload.ms ?? null, screen_ms: archiveCheck.detail });
  });
});

child.once('error', (error) => finish(1, { error: 'DESKTOP_LAUNCH_SPAWN_FAILED', message: error.message }));
child.once('exit', (code) => {
  if (settled) return;
  finish(1, { error: 'DESKTOP_LAUNCH_EXITED', exit_code: code, stderr: stderr.slice(-400) });
});
