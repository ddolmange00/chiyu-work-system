import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { _electron as electron, expect } from '@playwright/test';

const runFile = promisify(execFile);
const productRoot = path.resolve('.');
const productVersion = JSON.parse(await readFile(path.join(productRoot, 'package.json'), 'utf8')).version;
const desktopRoot = path.join(productRoot, 'apps', 'desktop');
const packagedExecutable = process.env.CHIIYU_TEST_EXECUTABLE?.trim();
const executablePath = packagedExecutable || path.join(desktopRoot, 'node_modules', 'electron', 'dist', 'electron.exe');
const publicArchive = path.join(productRoot, '.runtime', 'local', 'public-archive.sqlite3');
const root = await mkdtemp(path.join(tmpdir(), 'chiyu-local-ui-'));
const artifacts = path.join(productRoot, 'artifacts', 'ui');
await mkdir(artifacts, { recursive: true });

const application = await electron.launch({
  executablePath,
  args: packagedExecutable ? [] : [desktopRoot],
  env: {
    ...process.env,
    APP_ENV: 'production',
    CHIIYU_TEST_MODE: '1',
    CHIIYU_TEST_USER_DATA_DIR: path.join(root, 'user-data'),
    CHIIYU_TEST_DOCUMENTS_DIR: path.join(root, 'documents'),
    ...(packagedExecutable ? {} : { CHIIYU_PUBLIC_ARCHIVE_PATH: publicArchive }),
    ELECTRON_DISABLE_SECURITY_WARNINGS: '1'
  }
});

try {
  const page = await application.firstWindow();
  await expect(page.getByRole('heading', { name: '오늘 업무', exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(`치유 ${productVersion}`)).toBeVisible();
  for (const name of ['오늘 업무', '문의·상담', '사건 운영', '기한·일정', '판례·판정 아카이브', '데이터 관리·백업']) {
    await expect(page.getByRole('navigation').getByRole('button', { name, exact: true })).toBeVisible();
  }
  for (const removed of ['마케팅 작업실', '매출·수납', '계정·기기 관리', '서버·Vault 연결']) {
    await expect(page.getByRole('navigation').getByRole('button', { name: removed, exact: true })).toHaveCount(0);
  }
  await expect(page.getByText('이 컴퓨터에 저장')).toBeVisible();

  await page.getByRole('button', { name: '새 문의 받기', exact: true }).click();
  await page.getByLabel('문의자 이름 *').fill('화면검증고객');
  await page.getByLabel('연락처 *').fill('01013572468');
  await page.getByLabel('직종 힌트').fill('용접공');
  await page.getByLabel('문의 유형').selectOption('msk');
  await page.getByLabel('상담 개요').fill('12년 용접 작업 후 양측 어깨 통증');
  await page.getByRole('button', { name: '문의·상담함에 저장', exact: true }).click();
  await expect(page.getByRole('heading', { name: '문의·상담', exact: true })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: '화면검증고객' })).toBeVisible();
  await page.getByRole('row').filter({ hasText: '화면검증고객' }).getByRole('button', { name: /상담 열기/ }).click();
  await page.getByRole('button', { name: '상담 완료로 표시', exact: true }).click();
  await page.getByRole('button', { name: '착수하고 고객·사건 만들기', exact: true }).click();
  await expect(page.getByRole('heading', { name: '착수 고객·사건 입력', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '접수 완료·고객 사건 생성', exact: true }).click();
  await expect(page.getByRole('heading', { name: '착수 사건·진행 현황', exact: true })).toBeVisible({ timeout: 20_000 });

  const seeded = await page.evaluate(async () => {
    const result = await window.chiyu.request('cases');
    const caseId = result.items[0].case_id;
    const dueAt = new Date(Date.now() + 30 * 3_600_000).toISOString();
    await window.chiyu.request('updateCase', { id: caseId, body: { legalName: '화면검증고객', phone: '010-1357-2468', ageBand: '미확인', occupation: '용접공', title: '양측 어깨 업무부담 검토', diseaseId: 'msk', stage: '접수 준비', nextAction: '작업내용 확인', dueAt, caseFacts: { bodyPart: '양측 어깨', workPeriod: '12년', incidentOutline: '반복 용접 작업' } } });
    await window.chiyu.request('createCalendarEvent', { idempotencyKey: crypto.randomUUID(), body: { title: '의무기록 확인', memo: '원본 대조', startsAt: dueAt, priority: 'high', caseId } });
    await window.chiyu.request('saveFormSubmission', { id: caseId, idempotencyKey: crypto.randomUUID(), body: { schemaId: 'local.case.progress', schemaVersion: 1, values: { 'archive.outcome': '인정', 'archive.summary': '12년 용접 작업의 양측 어깨 부담 사건', 'archive.whyWin': '충분한 직력과 반복 작업', 'archive.watch': '반복 횟수 확인', 'archive.reasonCodes': 'WORK_LOAD,CAUSATION' } } });
    return { caseId };
  });
  if (!seeded.caseId) throw new Error('UI_CASE_SEED_FAILED');
  await page.screenshot({ path: path.join(artifacts, '31-local-cases.png'), fullPage: true });

  await page.getByRole('navigation').getByRole('button', { name: '기한·일정', exact: true }).click();
  await expect(page.getByRole('heading', { name: '기한·일정', exact: true })).toBeVisible();
  await expect(page.getByText('의무기록 확인').first()).toBeVisible();
  await page.screenshot({ path: path.join(artifacts, '32-local-calendar.png'), fullPage: true });

  await page.getByRole('navigation').getByRole('button', { name: '판례·판정 아카이브', exact: true }).click();
  await expect(page.getByRole('heading', { name: '산재 판단자료 아카이브', exact: true })).toBeVisible();
  await page.locator('.archive-results-v2[aria-busy="false"]').waitFor({ timeout: 30_000 });
  await expect(page.getByRole('group', { name: '근속기간' }).getByText('20년 이상', { exact: true })).toBeVisible();
  await page.getByLabel('판단자료 통합검색').fill('35년');
  await page.getByRole('search').getByRole('button', { name: '검색', exact: true }).click();
  await page.locator('.archive-results-v2[aria-busy="false"]').waitFor({ timeout: 30_000 });
  await expect(page.getByRole('status').getByText('근속기간 35년대', { exact: true })).toBeVisible();
  await expect(page.getByText('2011재결 제124호 요양불승인처분취소').first()).toBeVisible();
  await page.getByLabel('판단자료 통합검색').fill('서울남부-2021 판정 제 1371호');
  await page.getByRole('search').getByRole('button', { name: '검색', exact: true }).click();
  await page.locator('.archive-results-v2[aria-busy="false"]').waitFor({ timeout: 30_000 });
  await expect(page.getByText('(우) 견관절 회전근개 파열 외 16개 상병').first()).toBeVisible();
  await expect(page.getByText('18년 10개월', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('보항후산원, 굴진후산원', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('질병·상병', { exact: true })).toBeVisible();
  await expect(page.getByText('승인·유리 사유', { exact: true })).toBeVisible();
  await expect(page.getByText('거절·불리 사유', { exact: true })).toBeVisible();
  await page.screenshot({ path: path.join(artifacts, '33-public-disease-tenure.png'), fullPage: true });
  await page.getByRole('button', { name: /자체 데이터 아카이브/ }).click();
  await page.getByLabel('판단자료 통합검색').fill('12년');
  await page.getByRole('search').getByRole('button', { name: '검색', exact: true }).click();
  await page.locator('.archive-results-v2[aria-busy="false"]').waitFor({ timeout: 30_000 });
  await expect(page.getByRole('status').getByText('근속기간 12년대', { exact: true })).toBeVisible();
  await expect(page.getByText('12년 용접 작업의 양측 어깨 부담 사건')).toBeVisible();
  await page.screenshot({ path: path.join(artifacts, '33-local-archive.png'), fullPage: true });

  await page.getByRole('navigation').getByRole('button', { name: '데이터 관리·백업', exact: true }).click();
  await expect(page.getByRole('heading', { name: '데이터 관리·백업', exact: true })).toBeVisible();
  await expect(page.getByText('149,008건')).toBeVisible();
  await page.getByRole('button', { name: '지금 백업', exact: true }).click();
  await expect(page.getByText(/백업을 저장했습니다/)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('서버·포트 없음')).toBeVisible();
  await page.screenshot({ path: path.join(artifacts, '34-local-data-management.png'), fullPage: true });

  const pid = application.process().pid;
  const probe = await runFile('powershell.exe', ['-NoProfile', '-Command', `$items=Get-NetTCPConnection -OwningProcess ${pid} -State Listen -ErrorAction SilentlyContinue; @($items | Select-Object -ExpandProperty LocalPort) -join ','`]);
  const listeningPorts = probe.stdout.trim();
  if (listeningPorts.split(',').includes('43100') || listeningPorts.split(',').includes('55439')) throw new Error(`LOCAL_APP_OPENED_SERVER_PORT:${listeningPorts}`);
  process.stdout.write(`${JSON.stringify({ runtime: packagedExecutable ? 'installer-extracted' : 'development', coreNavigation: 'ok', inquiryToCase: 'ok', calendar: 'ok', publicArchive: 149008, publicTenureSearch: '35년:ok', diseaseTenureRegression: '서울남부-2021 판정 제 1371호:18년 10개월:ok', officeArchive: 1, officeTenureSearch: '12년:ok', backup: 'ok', listeningPorts: listeningPorts || 'none', screenshots: ['31-local-cases.png', '32-local-calendar.png', '33-public-disease-tenure.png', '33-local-archive.png', '34-local-data-management.png'] })}\n`);
} finally {
  await application.close();
  const resolved = path.resolve(root); const prefix = path.resolve(tmpdir()) + path.sep;
  if (!resolved.startsWith(prefix) || !path.basename(resolved).startsWith('chiyu-local-ui-')) throw new Error(`UNSAFE_TEMP_PATH:${resolved}`);
  await rm(resolved, { recursive: true, force: true });
}
