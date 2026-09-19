// 시연 자료가 든 앱을 열어 둔다.
//
// 설치본을 굽는 데 30분이 걸리고, 실제 금고는 거의 비어 있어 화면을 볼 자료가 없다.
// 그래서 시연용 금고를 따로 두고(.runtime/demo-vault) 한 번만 업무 흐름을 태워 자료를
// 만든 뒤, 그 금고로 앱을 띄운다. 금고는 남으므로 다음부터는 바로 열린다.
//
//   pnpm app:demo           자료가 없으면 만들고 앱을 연다
//   pnpm app:demo --reset   시연 금고를 지우고 다시 만든다
import { spawn } from 'node:child_process';
import { existsSync, rmSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const productRoot = path.resolve('.');
const desktopRoot = path.join(productRoot, 'apps', 'desktop');
const electronBin = path.join(desktopRoot, 'node_modules', 'electron', 'dist', 'electron.exe');
const demoRoot = path.join(productRoot, '.runtime', 'demo-vault');
const userData = path.join(demoRoot, 'user-data');
const documents = path.join(demoRoot, 'documents');
const vaultFile = path.join(userData, '개인금고', 'chiyu-local.sqlite3');

// 방금 닫은 앱이 파일을 놓을 때까지 잠깐 걸린다. 한 번에 실패하면 잠시 뒤 다시 시도한다.
const reset = process.argv.includes('--reset');
if (reset && existsSync(demoRoot)) {
  rmSync(demoRoot, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  console.log('시연 금고를 비웠습니다.');
}
mkdirSync(userData, { recursive: true });
mkdirSync(documents, { recursive: true });

const env = {
  ...process.env,
  APP_ENV: 'production',
  CHIIYU_TEST_MODE: '1',
  CHIIYU_TEST_USER_DATA_DIR: userData,
  CHIIYU_TEST_DOCUMENTS_DIR: documents,
  CHIIYU_PUBLIC_ARCHIVE_PATH: path.join(productRoot, '.runtime', 'local', 'public-archive.sqlite3'),
  ELECTRON_DISABLE_SECURITY_WARNINGS: '1'
};

// 금고가 비어 있으면 업무 흐름을 한 번 태워 볼 자료를 만든다. 빈 화면은 화면 확인에 쓸모가 없다.
if (!existsSync(vaultFile)) {
  console.log('시연 자료를 만드는 중입니다. 처음 한 번만 걸립니다…');
  const { _electron: electron, expect } = await import('@playwright/test');
  const seeding = await electron.launch({ executablePath: electronBin, args: [desktopRoot], env });
  const first = await seeding.firstWindow();
  const page = first.url().startsWith('data:')
    ? await seeding.waitForEvent('window', { predicate: (w) => w !== first, timeout: 30_000 })
    : first;
  await expect(page.getByRole('heading', { name: '오늘 할 일', exact: true })).toBeVisible({ timeout: 60_000 });

  // 질병 코드는 App.tsx 의 diseaseLabels 와 같아야 한다(msk·hl·cva·pneu·copd·ca·acc·mh).
  const { seedDemoVault } = await import(`file://${path.join(productRoot, 'scripts', 'lib', 'seed-demo-vault.mjs')}`);
  const result = await seedDemoVault(page);

  await seeding.close();
  console.log(`시연 자료를 만들었습니다 — 문의 ${result.inquiries}건, 착수 ${result.engagementStarted}.`);
}

// 앱은 한 번에 하나만 뜬다(requestSingleInstanceLock). 시드에 쓴 인스턴스의 잠금이
// 풀리기 전에 새로 띄우면 뜨자마자 스스로 닫힌다(2026-09-03 실제 발생).
// 그래서 잠금 파일이 사라질 때까지 기다린 뒤 연다.
const lockFile = path.join(userData, 'SingletonLock');
for (let waited = 0; waited < 8000 && existsSync(lockFile); waited += 250) {
  await new Promise((resolve) => setTimeout(resolve, 250));
}

// 기본은 분리 실행이다. 이 스크립트에 매달아 두면 스크립트를 멈추는 순간 앱도 같이 죽어,
// 화면을 보고 계신 도중에 창이 사라진다(2026-09-03 실제 발생).
// --attach 를 주면 예전처럼 붙잡아 두고 앱 로그를 그대로 보여 준다.
const attach = process.argv.includes('--attach');
console.log(attach ? '앱을 엽니다. 창을 닫으면 끝납니다.' : '앱을 따로 띄웁니다. 이 명령은 바로 끝나고 창은 남습니다.');
console.log(`  시연 금고: ${demoRoot}`);

if (attach) {
  const openedAt = Date.now();
  const child = spawn(electronBin, [desktopRoot], { env, stdio: 'inherit' });
  child.on('exit', (code) => {
    if (code === 0 && Date.now() - openedAt < 5000) {
      console.error('앱이 뜨자마자 닫혔습니다. 다른 치유 창이 이미 열려 있지 않은지 확인하십시오.');
      process.exit(1);
    }
    process.exit(code ?? 0);
  });
} else {
  const child = spawn(electronBin, [desktopRoot], { env, stdio: 'ignore', detached: true, windowsHide: false });
  child.unref();
}
