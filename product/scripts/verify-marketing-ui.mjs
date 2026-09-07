import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron, expect } from '@playwright/test';

const productRoot = path.resolve('.');
const desktopRoot = path.join(productRoot, 'apps', 'desktop');
const packagedExecutable = process.env.CHIIYU_TEST_EXECUTABLE?.trim();
const executablePath = packagedExecutable || path.join(desktopRoot, 'node_modules', 'electron', 'dist', 'electron.exe');
const publicArchive = path.join(productRoot, '.runtime', 'local', 'public-archive.sqlite3');
const marketingReadyTimeout = 120_000;
const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'chiyu-marketing-ui-'));
const artifacts = path.join(productRoot, 'artifacts', 'ui');
await mkdir(artifacts, { recursive: true });

const application = await electron.launch({
  executablePath,
  args: packagedExecutable ? [] : [desktopRoot],
  env: {
    ...process.env,
    APP_ENV: 'production',
    CHIIYU_TEST_MODE: '1',
    CHIIYU_TEST_USER_DATA_DIR: path.join(temporaryRoot, 'user-data'),
    CHIIYU_PUBLIC_ARCHIVE_PATH: publicArchive,
    ELECTRON_DISABLE_SECURITY_WARNINGS: '1'
  }
});

try {
  const firstWindow = await application.firstWindow();
  const page = firstWindow.url().startsWith('data:')
    ? await application.waitForEvent('window', { predicate: candidate => candidate !== firstWindow, timeout: 30_000 })
    : firstWindow;
  const consoleErrors = [];
  page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()); });
  await expect(page.getByRole('heading', { name: '오늘 할 일', exact: true })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('navigation').getByRole('button', { name: '마케팅', exact: true }).click();
  await expect(page.getByRole('heading', { name: '마케팅', exact: true })).toBeVisible();
  await expect(page.getByText('암호화 정상', { exact: true })).toHaveCount(0);
  await expect(page.locator('.marketing-hostbar')).toHaveCount(0);

  const frame = page.frameLocator('.marketing-console-frame');
  await expect(frame.getByRole('tab', { name: '키워드 분석', exact: true })).toBeVisible({ timeout: marketingReadyTimeout });
  await expect(frame.locator('#source-notice')).toContainText(/실측|실시간/, { timeout: marketingReadyTimeout });
  const [contentBox, frameBox, tabBox, searchBox] = await Promise.all([
    page.locator('.marketing-content').boundingBox(),
    page.locator('.marketing-console-frame').boundingBox(),
    frame.locator('.subtabs').boundingBox(),
    frame.locator('.command-bar').boundingBox()
  ]);
  if (!contentBox || !frameBox || Math.abs(contentBox.x - frameBox.x) > 1 || Math.abs(contentBox.y - frameBox.y) > 1 || Math.abs(contentBox.width - frameBox.width) > 1) {
    throw new Error(`MARKETING_WORKSPACE_NOT_SEAMLESS:${JSON.stringify({ contentBox, frameBox })}`);
  }
  if (!tabBox || !searchBox || tabBox.y >= searchBox.y) throw new Error(`MARKETING_NAV_ORDER_INVALID:${JSON.stringify({ tabBox, searchBox })}`);
  await expect(frame.locator('#summary-total')).toHaveText('21,953', { timeout: marketingReadyTimeout });
  await expect(frame.locator('#keyword-rows .keyword-row')).toHaveCount(50);
  const tableGeometry = await frame.locator('.data-panel > .table-scroll').evaluate(element => {
    const row = element.querySelector('.keyword-row');
    return { rowCount: element.querySelectorAll('.keyword-row').length, visibleRows: row ? element.clientHeight / row.getBoundingClientRect().height : 0 };
  });
  if (tableGeometry.rowCount !== 50 || tableGeometry.visibleRows < 10) throw new Error(`MARKETING_TABLE_NOT_DENSE:${JSON.stringify(tableGeometry)}`);
  await frame.locator('#keyword-rows input[type="checkbox"]').first().click();
  await expect(frame.locator('#selection-dock')).toBeVisible();
  await expect(frame.locator('#selected-count')).toHaveText('1');
  await frame.locator('.data-panel > .table-scroll').evaluate(element => { element.scrollTop = element.scrollHeight; });
  await expect(frame.locator('#selection-dock')).toBeVisible();
  await page.screenshot({ path: path.join(artifacts, '40-integrated-marketing-analysis.png'), fullPage: true });

  await frame.locator('.subtab[data-tab="knowledge"]').click();
  await expect(frame.getByRole('heading', { name: '지식iN 작업 큐', exact: true })).toBeVisible();
  await expect(frame.getByRole('button', { name: /통합검색 수동 등록/ })).toBeVisible();
  await expect(frame.getByRole('button', { name: /교차 노출/ })).toBeVisible();
  const queueBoard = await frame.locator('.knowledge-queue-grid').evaluate(element => ({
    cards: element.querySelectorAll('.knowledge-queue-card').length,
    width: element.getBoundingClientRect().width,
    height: element.getBoundingClientRect().height,
    cardWidths: [...element.querySelectorAll('.knowledge-queue-card')].map(card => card.getBoundingClientRect().width),
    cardHeights: [...element.querySelectorAll('.knowledge-queue-card')].map(card => card.getBoundingClientRect().height),
  }));
  if (queueBoard.cards !== 4 || queueBoard.width < 900 || queueBoard.height < 350 || Math.min(...queueBoard.cardWidths) < 400 || Math.min(...queueBoard.cardHeights) < 150) {
    throw new Error(`KNOWLEDGE_QUEUE_BOARD_NOT_DENSE:${JSON.stringify(queueBoard)}`);
  }
  await page.screenshot({ path: path.join(artifacts, '41-integrated-marketing-knowledge.png'), fullPage: true });
  await frame.locator('.subtab[data-tab="ads"]').click();
  await expect(frame.getByRole('heading', { name: '광고 등록', exact: true })).toBeVisible();
  await expect(frame.getByRole('button', { name: '등록 전 계산', exact: true })).toBeVisible();
  await frame.locator('.subtab[data-tab="algorithms"]').click();
  await expect(frame.locator('#algorithm-count')).toHaveText('48');

  await page.getByRole('button', { name: 'API 설정', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'API 연동 설정', exact: true })).toBeVisible();
  await expect(page.getByLabel('검색광고 액세스 라이선스')).toHaveAttribute('type', 'password');
  await expect(page.getByLabel('검색광고 비밀키')).toHaveAttribute('type', 'password');
  await expect(page.getByText('Windows 암호화', { exact: true })).toBeVisible();
  await page.screenshot({ path: path.join(artifacts, '42-integrated-marketing-settings.png'), fullPage: true });
  if (consoleErrors.length) throw new Error(`MARKETING_CONSOLE_ERRORS:${JSON.stringify(consoleErrors)}`);

  // 1페이지 요금표·지식iN·기기별 보기·성과 추세는 콘솔이 아니라 분석 리포트가 그린다.
  // 리포트에서 그 모듈이 빠지면 기능이 조용히 화면에서 사라지므로 계속 쓰이는지 확인한다.
  const reportSource = await readFile(path.join(desktopRoot, 'marketing', 'engine', 'build_html.py'), 'utf8');
  const requiredModules = ['pagebid', 'kin3', 'devview', 'perfchart', 'perfview', 'season', 'content', 'drafts', 'axes', 'vocabmine', 'adops', 'actions'];
  const droppedModules = requiredModules.filter((name) => !reportSource.includes(`${name}.`) && !reportSource.includes(`${name},`) && !reportSource.includes(`${name})`));
  if (droppedModules.length) throw new Error(`MARKETING_REPORT_MODULES_DROPPED:${droppedModules.join(',')}`);
  // 리포트를 데스크톱에서 열 수 있어야 한다. 서버 경로와 화면 버튼이 둘 다 있어야 닿는다.
  const serverSource = await readFile(path.join(desktopRoot, 'marketing', 'engine', 'console_server.py'), 'utf8');
  const appSource = await readFile(path.join(desktopRoot, 'src', 'renderer', 'App.tsx'), 'utf8');
  const reportWiring = [
    serverSource.includes('"/report"') ? '' : '서버에 /report 경로 없음',
    /rebuild=True/.test(serverSource) ? '' : '분석 뒤 리포트를 다시 그리지 않음',
    appSource.includes('분석 리포트') ? '' : '화면에 분석 리포트 버튼 없음'
  ].filter(Boolean);
  if (reportWiring.length) throw new Error(`MARKETING_REPORT_UNWIRED:${reportWiring.join(' / ')}`);
  process.stdout.write(`${JSON.stringify({ runtime: packagedExecutable ? 'installed' : 'development', title: '마케팅:topbar', navigation: 'tabs-before-search:ok', workspace: 'full-bleed:ok', source: 'live-only:21953', keywordPage: tableGeometry, selectionDock: 'pinned:ok', knowledge: 'four-explicit-queues:ok', adRegistration: 'plan-before-push:ok', algorithms: 48, secureSettings: 'password-fields:ok', report: `모듈 ${requiredModules.length}종 유지·경로 배선:ok`, screenshots: ['40-integrated-marketing-analysis.png', '41-integrated-marketing-knowledge.png', '42-integrated-marketing-settings.png'] })}\n`);
} finally {
  await application.close();
  const resolved = path.resolve(temporaryRoot); const prefix = path.resolve(tmpdir()) + path.sep;
  if (!resolved.startsWith(prefix) || !path.basename(resolved).startsWith('chiyu-marketing-ui-')) throw new Error(`UNSAFE_TEMP_PATH:${resolved}`);
  await rm(resolved, { recursive: true, force: true });
}
