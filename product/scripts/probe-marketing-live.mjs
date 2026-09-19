// 엔진이 실제 아카이브 자료로 뜬 뒤의 마케팅 화면을 headless 로 찍는 탐침.
// verify-marketing-ui.mjs 는 「제목이 보이나」까지만 보므로, 여기서는 자료가 다 실린 상태
// (키워드 표 행·상세 팝업·지식iN 기회·등록 원장)를 기다려 찍는다. 창은 띄우지 않는다.
// 사용: node scripts/probe-marketing-live.mjs <문서폴더(치유/아카이브 를 담은 상위)> <스크린샷 폴더>
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron, expect } from '@playwright/test';

const productRoot = path.resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const desktopRoot = path.join(productRoot, 'apps', 'desktop');
const [documentsDir, shotsDir] = process.argv.slice(2);
if (!documentsDir || !shotsDir) throw new Error('USAGE: probe-marketing-live.mjs <documentsDir> <shotsDir>');
await mkdir(shotsDir, { recursive: true });
const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'chiyu-marketing-probe-'));
const env = {
  ...process.env, APP_ENV: 'production', CHIIYU_TEST_MODE: '1', CHIIYU_TEST_BACKGROUND: '1',
  CHIIYU_TEST_USER_DATA_DIR: path.join(temporaryRoot, 'user-data'),
  CHIIYU_TEST_DOCUMENTS_DIR: path.resolve(documentsDir),
  CHIIYU_PUBLIC_ARCHIVE_PATH: path.join(productRoot, '.runtime', 'local', 'public-archive.sqlite3'),
  ELECTRON_DISABLE_SECURITY_WARNINGS: '1'
};
const application = await electron.launch({ executablePath: path.join(desktopRoot, 'node_modules', 'electron', 'dist', 'electron.exe'), args: [desktopRoot], env });
const wait = 150_000;
const report = { console: [], steps: [] };
try {
  const first = await application.firstWindow();
  const page = first.url().startsWith('data:') ? await application.waitForEvent('window', { predicate: w => w !== first, timeout: 30_000 }) : first;
  page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') report.console.push(`${m.type()}: ${m.text()}`.slice(0, 600)); });
  page.on('pageerror', e => { report.console.push(`pageerror: ${e.message}
${(e.stack ?? '').slice(0, 800)}`); });
  const shot = async name => {
    await page.waitForTimeout(700);
    const encoded = await application.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(c => !c.isDestroyed());
      await window.webContents.capturePage();
      await new Promise(r => setTimeout(r, 400));
      return (await window.webContents.capturePage()).toPNG().toString('base64');
    });
    await writeFile(path.join(shotsDir, name), Buffer.from(encoded, 'base64'));
  };
  const tab = async label => page.locator('.marketing-primary-nav').getByRole('button', { name: label, exact: true }).click({ noWaitAfter: true, timeout: wait });
  await expect(page.getByRole('heading', { name: '오늘 할 일', exact: true })).toBeVisible({ timeout: 30_000 });
  // 첫 진입은 엔진 기동을 물어 20초 넘게 걸린다(숨긴 창에서는 더). 클릭 뒤 항해를 기다리지 않는다.
  await page.getByRole('navigation').getByRole('button', { name: '마케팅', exact: true }).click({ noWaitAfter: true, timeout: wait });

  // 요약: 오늘 볼 키워드가 의도별로 채워질 때까지
  await page.waitForTimeout(8000);
  report.steps.push(`body:${(await page.evaluate(() => document.body.innerText.slice(0, 300).replace(/\s+/g, ' ')))}`);
  await expect(page.locator('.marketing-view-summary')).toBeVisible({ timeout: wait });
  await expect(page.locator('.marketing-view-summary .mk-dash .mk-w').first()).toBeVisible({ timeout: wait }).catch(() => report.steps.push('summary:widget-grid-not-found-selector'));
  await expect(page.locator('.marketing-view-summary .mk-reco-col').first()).toBeVisible({ timeout: wait }).catch(() => report.steps.push('summary:recommendations-not-filled'));
  report.steps.push(`summary:widgets=${JSON.stringify(await page.locator('.marketing-view-summary .mk-dash > .mk-w').evaluateAll((nodes) => nodes.map((node) => `${[...node.classList].find((name) => name.startsWith('span-'))}:${(node.querySelector('h3') ?? node.querySelector('span'))?.textContent?.trim()}`)))}`);
  // 홀로 떠 있는 박스 0 · 우측 빈 공간 0 — 위젯이 격자 오른쪽 끝까지 닿는지 실제 폭으로 잰다(계약 §14.3).
  report.steps.push(`summary:stray-boxes=${await page.locator('.marketing-view-summary .surface, .marketing-view-summary .analysis-grid').count()}`);
  report.steps.push(`summary:grid-fill=${JSON.stringify(await page.locator('.marketing-view-summary .mk-dash').evaluate((dash) => {
    const box = dash.getBoundingClientRect();
    const rows = new Map();
    for (const node of dash.children) {
      const child = node.getBoundingClientRect();
      const key = Math.round(child.top);
      rows.set(key, Math.max(rows.get(key) ?? 0, child.right));
    }
    return [...rows.entries()].map(([top, right]) => ({ top, gap: Math.round(box.right - right) }));
  }))}`);
  // KPI 띠 여섯 칸(계약 §14.3-2)
  report.steps.push(`summary:kpi=${JSON.stringify(await page.locator('.marketing-view-summary .mk-kpi').evaluateAll((nodes) => nodes.map((node) => node.innerText.replace(/\s+/g, ' ').slice(0, 80))))}`);
  // 매체별 성과와 다음 달 배분(계약 §14.3-4) — 금고 조회가 아직이면 사유 두 줄이 선다.
  const planWidget = page.locator('.marketing-view-summary .mk-w').filter({ has: page.getByRole('heading', { name: '매체별 성과와 다음 달 배분', exact: true }) });
  report.steps.push(`plan:rows=${await planWidget.locator('.mk-plan-table tbody tr').count()}`);
  report.steps.push(`plan:text=${(await planWidget.innerText().catch(() => '')).slice(0, 400).replace(/\s+/g, ' ')}`);
  report.steps.push(`engine:${JSON.stringify(await page.evaluate(() => window.chiyu.marketingStatus()))}`);
  // 실행 제안(계약 §13.5) — 성과가 미리보기 값이면 사유 두 줄, 실측이면 제안 항목이 선다.
  const actionsWidget = page.locator('.marketing-view-summary .mk-w').filter({ has: page.getByRole('heading', { name: '실행 제안', exact: true }) });
  await expect(actionsWidget).toHaveCount(1, { timeout: wait }).catch(() => report.steps.push('actions:widget-missing'));
  report.steps.push(`actions:items=${await actionsWidget.locator('.mk-actions > li').count()}`);
  report.steps.push(`actions:text=${(await actionsWidget.innerText().catch(() => '')).slice(0, 500).replace(/\s+/g, ' ')}`);
  await shot('50-summary-live.png');
  await page.locator('.marketing-view-summary').evaluate(el => { el.closest('.content')?.scrollTo(0, 1400); });
  await shot('51-summary-live-scrolled.png');

  // 분석: 실험 위젯 셋 + 요약에서 옮겨 온 추이·퍼널·리드 속도
  // 요약이 아직 엔진을 두드리는 동안 탭을 누르면 클릭 자체가 오래 걸린다 — 위젯이 앉은 뒤 옮긴다.
  await expect(page.locator('.marketing-view-summary .mkc-busy')).toHaveCount(0, { timeout: wait }).catch(() => report.steps.push('summary:still-loading-before-tab'));
  await tab('분석');
  await expect(page.locator('.marketing-view-analysis .mk-dash > .mk-w').first()).toBeVisible({ timeout: wait });
  await expect(page.locator('.marketing-view-analysis .mk-w .mkc-busy')).toHaveCount(0, { timeout: wait }).catch(() => report.steps.push('analysis:experiments-still-loading'));
  report.steps.push(`analysis:text=${(await page.locator('.marketing-view-analysis .mk-dash').innerText()).slice(0, 700).replace(/\s+/g, ' ')}`);
  // 어디에 돈을 넣어야 하나(계약 §14.3-1) — 반응 곡선과 배분 손잡이.
  const planner = page.locator('.marketing-view-analysis .mk-w').filter({ has: page.getByRole('heading', { name: '어디에 돈을 넣어야 하나', exact: true }) });
  report.steps.push(`planner:curves=${await planner.locator('svg.chart-svg').count()}`);
  report.steps.push(`planner:text=${(await planner.innerText().catch(() => '')).slice(0, 400).replace(/\s+/g, ' ')}`);
  const dials = page.locator('.marketing-view-analysis .mk-w').filter({ has: page.getByRole('heading', { name: '이 예산이면 얼마가 오나', exact: true }) });
  report.steps.push(`planner:sliders=${await dials.locator('input[type="range"]').count()}`);
  report.steps.push(`planner:dials=${(await dials.innerText().catch(() => '')).slice(0, 400).replace(/\s+/g, ' ')}`);
  report.steps.push(`analysis:stray-boxes=${await page.locator('.marketing-view-analysis .surface, .marketing-view-analysis .analysis-grid').count()}`);
  // 입찰 시뮬레이터(계약 §14.3-3) — 인증값이 없으면 사유가, 있으면 곡선 둘이 선다.
  const simulator = page.locator('.marketing-view-analysis .mk-w').filter({ has: page.getByRole('heading', { name: '입찰 시뮬레이터', exact: true }) });
  report.steps.push(`simulator:curves=${await simulator.locator('svg.chart-svg').count()}`);
  report.steps.push(`simulator:text=${(await simulator.innerText().catch(() => '')).slice(0, 500).replace(/\s+/g, ' ')}`);
  // 「오늘 할 일(사건 기한)」은 분석에서 걷어냈다 — 남아 있으면 여기서 드러난다.
  report.steps.push(`analysis:today-task-headings=${await page.locator('.marketing-view-analysis .mk-tasks').count()}`);
  // 검색어를 직접 넣어 추정 경로까지 밟는다 — 인증값이 없으면 그 사유가 그대로 서야 한다.
  const typedBox = simulator.locator('#mk-sim-typed');
  if (await typedBox.count()) {
    await typedBox.fill('산재');
    await typedBox.press('Enter');
    // 추정은 네이버를 한 번 다녀온다 — 「받는 중」이 서기 전에 읽으면 빈 글이 찍힌다.
    await expect(simulator.locator('.mkc-busy')).toHaveCount(1, { timeout: 20_000 }).catch(() => report.steps.push('simulator:estimate-no-busy'));
    await expect(simulator.locator('.mkc-busy')).toHaveCount(0, { timeout: wait }).catch(() => report.steps.push('simulator:estimate-still-loading'));
    report.steps.push(`simulator:estimate=${(await simulator.locator('.mk-w-body').innerText()).slice(-400).replace(/\s+/g, ' ')}`);
    await shot('60-bid-simulator.png');
  }
  await shot('58-analysis.png');
  await page.locator('.marketing-view-analysis').evaluate(el => { el.closest('.content')?.scrollTo(0, 1200); });
  await shot('59-analysis-scrolled.png');

  // 키워드: 표 행이 실리고, 첫 행 클릭 → 상세 팝업
  await tab('키워드');
  const rows = page.locator('.keyword-catalog-table tbody tr');
  await expect(rows.first()).toBeVisible({ timeout: wait });
  await expect(page.locator('.keyword-catalog-table tbody td.keyword-catalog-empty')).toHaveCount(0, { timeout: 90_000 }).catch(async () => { report.steps.push(`keywords:empty=${await page.locator('.keyword-catalog-table tbody td.keyword-catalog-empty').innerText()}`); report.steps.push(`engine2:${JSON.stringify(await page.evaluate(() => window.chiyu.marketingStatus()))}`); report.steps.push(`kw-api:${JSON.stringify(await page.evaluate(() => window.chiyu.marketingConsole('keywords',{limit:3}))).slice(0,800)}`); });
  report.steps.push(`keywords:rows=${await rows.count()}`);
  await shot('52-keywords-live.png');
  await rows.first().click();
  await expect(page.locator('.mkc-dialog')).toBeVisible({ timeout: wait });
  await expect(page.locator('.mkc-dialog').getByText('읽는 중')).toHaveCount(0, { timeout: wait }).catch(() => report.steps.push('dialog:still-loading'));
  report.steps.push(`dialog:text=${(await page.locator('.mkc-dialog').innerText()).slice(0, 600).replace(/\s+/g, ' ')}`);
  await shot('53-keyword-detail-dialog.png');
  await page.keyboard.press('Escape');
  await expect(page.locator('.mkc-dialog')).toHaveCount(0);
  // 표에 없는 말 — 엔진이 준 사유를 그대로 보이고 「지금 조회」가 선다(계약 §13.4).
  await page.locator('#keyword-one-search').fill('없는검색어탐침');
  await page.getByRole('button', { name: '근거 열기', exact: true }).click({ noWaitAfter: true, timeout: wait });
  await expect(page.locator('.mkc-dialog')).toBeVisible({ timeout: wait });
  await expect(page.locator('.mkc-dialog .mkc-busy')).toHaveCount(0, { timeout: wait }).catch(() => report.steps.push('notfound:still-loading'));
  report.steps.push(`notfound:text=${(await page.locator('.mkc-dialog').innerText()).slice(0, 500).replace(/\s+/g, ' ')}`);
  await shot('61-keyword-not-found.png');
  await page.keyboard.press('Escape');

  // 검색광고 원장
  await tab('검색광고');
  await expect(page.getByText('등록 원장을 읽는 중')).toHaveCount(0, { timeout: wait });
  await shot('54-ads-live.png');
  report.steps.push(`ads:text=${(await page.locator('.marketing-view-ads').innerText()).slice(0, 500).replace(/\s+/g, ' ')}`);

  // 지식iN 기회
  await tab('지식iN');
  await expect(page.getByText('지식iN 기회를 세는 중')).toHaveCount(0, { timeout: wait });
  await shot('55-knowledge-live.png');
  report.steps.push(`kin:text=${(await page.locator('.marketing-view-knowledge').innerText()).slice(0, 500).replace(/\s+/g, ' ')}`);

  // 플레이스·당근밴드
  await tab('플레이스'); await shot('56-place.png');
  await tab('당근·밴드'); await shot('57-local.png');

  // API 설정 — 랜딩 URL 과 UTM(계약 §14.2)
  await page.locator('.marketing-utility-nav').getByRole('button', { name: 'API 설정', exact: true }).click({ noWaitAfter: true, timeout: wait });
  await expect(page.locator('.marketing-tracking')).toBeVisible({ timeout: wait }).catch(() => report.steps.push('utm:section-missing'));
  await page.getByLabel('랜딩 URL').fill('https://example.co.kr/sanjae').catch(() => report.steps.push('utm:input-missing'));
  report.steps.push(`utm:preview=${(await page.locator('.marketing-tracking-preview').innerText().catch(() => '')).slice(0, 300)}`);
  await shot('62-settings-utm.png');
} finally {
  process.stdout.write(`${JSON.stringify(report, null, 1)}\n`);
  await application.close();
}
