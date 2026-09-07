// 브라우저 미리보기용 데이터를 실제 앱에서 뜬다.
//
// 화면은 window.chiyu(Electron 통로)로만 데이터를 받는다. 그래서 브라우저에서 그냥 열면
// 안내문만 나온다. 여기서 실제 앱을 한 번 띄워 읽기 통로들의 응답을 그대로 받아 두면,
// 그 응답으로 브라우저에서도 같은 화면을 볼 수 있다. 포장(30분)을 기다리지 않아도 된다.
//
// 손으로 만든 가짜 데이터가 아니라 실제 금고가 낸 응답이므로, 화면이 실제로 받는 모양과 같다.
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron, expect } from '@playwright/test';

const productRoot = path.resolve('.');
const desktopRoot = path.join(productRoot, 'apps', 'desktop');
const outDir = path.join(desktopRoot, 'preview');
const root = await mkdtemp(path.join(tmpdir(), 'chiyu-preview-'));

const application = await electron.launch({
  executablePath: path.join(desktopRoot, 'node_modules', 'electron', 'dist', 'electron.exe'),
  args: [desktopRoot],
  env: {
    ...process.env, APP_ENV: 'production', CHIIYU_TEST_MODE: '1',
    CHIIYU_TEST_USER_DATA_DIR: path.join(root, 'user-data'),
    CHIIYU_TEST_DOCUMENTS_DIR: path.join(root, 'documents'),
    CHIIYU_PUBLIC_ARCHIVE_PATH: path.join(productRoot, '.runtime', 'local', 'public-archive.sqlite3'),
    ELECTRON_DISABLE_SECURITY_WARNINGS: '1'
  }
});

const first = await application.firstWindow();
const page = first.url().startsWith('data:')
  ? await application.waitForEvent('window', { predicate: (w) => w !== first, timeout: 30_000 })
  : first;
await expect(page.getByRole('heading', { name: '오늘 할 일', exact: true })).toBeVisible({ timeout: 60_000 });

// 빈 금고를 그대로 뜨면 빈 화면만 보인다. 실제 업무 흐름을 한 번 태워 자료를 만든다.
await page.getByRole('button', { name: '새 문의 받기', exact: true }).click();
await page.getByLabel('문의자 이름 *').fill('미리보기고객');
await page.getByLabel('연락처 *').fill('01098765432');
await page.getByLabel('직종 힌트').fill('용접공');
await page.getByLabel('문의 유형').selectOption('msk');
await page.getByLabel('상담 개요').fill('12년 용접 작업 후 양측 어깨 통증. 반복 작업과 중량물 취급.');
await page.getByRole('button', { name: '문의·상담함에 저장', exact: true }).click();
await expect(page.getByRole('row').filter({ hasText: '미리보기고객' })).toBeVisible();
await page.getByRole('row').filter({ hasText: '미리보기고객' }).getByRole('button', { name: /상담 열기/ }).click();
await page.getByRole('combobox', { name: '상담 상태' }).selectOption('consulted');
await page.getByRole('button', { name: '착수하고 고객·사건 만들기', exact: true }).click();
await expect(page.getByRole('heading', { name: '착수 고객·사건 입력', exact: true })).toBeVisible();

// 읽기 통로만 뜬다. 쓰기 통로는 미리보기에서 부르지 않는다.
const operations = [
  ['session', {}], ['dashboard', {}], ['inquiries', {}], ['cases', {}], ['deadlines', {}],
  ['calendar', {}], ['analytics', {}], ['revenueAnalytics', {}], ['marketing', {}],
  ['archiveAnalytics', {}], ['securityCenter', {}], ['accessOverview', {}],
  ['forms', {}], ['formTemplates', {}], ['imports', {}], ['aiStatus', {}], ['aiBriefing', {}],
  ['caseWorkbookOptions', {}],
  ['archive', { dataset: 'all', limit: 40, offset: 0 }],
  ['archive', { dataset: 'public', limit: 40, offset: 0 }],
  ['archive', { dataset: 'office', limit: 40, offset: 0 }]
];

const captured = await page.evaluate(async (list) => {
  const out = {};
  const failures = [];
  for (const [operation, payload] of list) {
    const key = JSON.stringify([operation, payload]);
    try { out[key] = await window.chiyu.request(operation, payload); }
    catch (error) { failures.push(`${operation}: ${String(error?.message ?? error)}`); }
  }
  return { out, failures };
}, operations);

// request 말고도 화면이 부르는 통로가 있다. 하나라도 빠지면 그 화면이 터진다.
const direct = await page.evaluate(async () => {
  const names = ['appInfo', 'localVaultStatus', 'dataFolders', 'marketingStatus', 'marketingSettingsStatus'];
  const out = {}; const failures = [];
  for (const name of names) {
    try { out[name] = await window.chiyu[name](); }
    catch (error) { failures.push(); }
  }
  return { out, failures };
});
captured.out.__direct = direct.out;
captured.failures.push(...direct.failures);

// 사건 상세는 목록에서 id 를 받아 다시 뜬다.
const caseList = captured.out[JSON.stringify(['cases', {}])];
const caseId = caseList?.items?.[0]?.case_id;
if (caseId) {
  const detail = await page.evaluate((id) => window.chiyu.request('caseDetail', { id }), caseId);
  captured.out[JSON.stringify(['caseDetail', { id: caseId }])] = detail;
}

// 미리보기는 링크로 돌 수 있다. 이 컴퓨터의 경로와 사람 이름을 자료에서 지운다.
// 화면 확인에 필요 없는 값이고, 남겨 두면 링크를 받는 사람이 다 보게 된다.
function scrub(value) {
  // JSON 안에서 역슬래시는 두 번 겹쳐 들어간다. 문자 코드로 다뤄 편집 중에 깨지지 않게 한다.
  const BS = String.fromCharCode(92);
  const doubled = (text) => text.split(BS).join(BS + BS);
  let text = JSON.stringify(value);
  const home = process.env.USERPROFILE ?? '';
  if (home) text = text.split(doubled(home)).join(`C:${BS}${BS}Users${BS}${BS}사용자`);
  if (process.env.USERNAME) text = text.split(process.env.USERNAME).join('사용자');
  if (process.env.COMPUTERNAME) text = text.split(process.env.COMPUTERNAME).join('사무실 컴퓨터');
  return JSON.parse(text);
}

await mkdir(outDir, { recursive: true });
await writeFile(path.join(outDir, 'preview-data.json'), JSON.stringify(scrub(captured.out)), 'utf8');
await application.close();
await rm(root, { recursive: true, force: true }).catch(() => {});

const size = JSON.stringify(captured.out).length;
console.log(`통로 ${Object.keys(captured.out).length}개 응답 저장 · ${(size / 1024).toFixed(0)}KB`);
if (captured.failures.length) {
  console.log(`받지 못한 통로 ${captured.failures.length}개:`);
  for (const line of captured.failures) console.log(`  ${line}`);
}
