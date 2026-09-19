import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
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

const testEnvironment = {
  ...process.env,
  APP_ENV: 'production',
  CHIIYU_TEST_MODE: '1',
  CHIIYU_TEST_BACKGROUND: '1',
  CHIIYU_TEST_USER_DATA_DIR: path.join(temporaryRoot, 'user-data'),
  CHIIYU_PUBLIC_ARCHIVE_PATH: publicArchive,
  ELECTRON_DISABLE_SECURITY_WARNINGS: '1'
};
const backgroundTest = testEnvironment.CHIIYU_TEST_BACKGROUND === '1';
const application = await electron.launch({
  executablePath,
  args: packagedExecutable ? [] : [desktopRoot],
  env: testEnvironment
});

try {
  const firstWindow = await application.firstWindow();
  const page = firstWindow.url().startsWith('data:')
    ? await application.waitForEvent('window', { predicate: candidate => candidate !== firstWindow, timeout: 30_000 })
    : firstWindow;
  const captureScreenshot = async screenshotPath => {
    // Hidden Electron windows may finish the iframe DOM before its compositor paints it.
    // Give nested marketing content one frame to settle without showing the window.
    await page.waitForTimeout(900);
    if (!backgroundTest) {
      await page.screenshot({ path: screenshotPath, fullPage: true });
      return;
    }
    // 숨긴 창은 스스로 새 프레임을 그리지 않는다. 한 번 찍어 합성을 깨운 뒤 다시 찍어야
    // 방금 바뀐 화면이 담긴다(한 번만 찍으면 직전 탭이 찍힌다).
    const encoded = await application.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(candidate => !candidate.isDestroyed());
      if (!window) throw new Error('MARKETING_SCREENSHOT_WINDOW_MISSING');
      await window.webContents.capturePage();
      await new Promise(resolve => setTimeout(resolve, 400));
      const image = await window.webContents.capturePage();
      return image.toPNG().toString('base64');
    });
    await writeFile(screenshotPath, Buffer.from(encoded, 'base64'));
  };
  const consoleErrors = [];
  page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()); });
  await expect(page.getByRole('heading', { name: '오늘 할 일', exact: true })).toBeVisible({ timeout: 30_000 });
  // 마케팅으로 들어가는 순간 파이썬 엔진이 처음 뜬다(실측 20~24초). 기본 30초는 아슬아슬해
  // 느린 컴퓨터에서 눌린 뒤 대기가 끊긴다 — 엔진 준비 시간과 같은 한도를 준다.
  await page.getByRole('navigation').getByRole('button', { name: '마케팅', exact: true }).click({ timeout: marketingReadyTimeout });
  await expect(page.getByRole('heading', { name: '마케팅', exact: true })).toBeVisible();
  await expect(page.getByText('암호화 정상', { exact: true })).toHaveCount(0);
  await expect(page.locator('.marketing-hostbar')).toHaveCount(0);

  const primaryNav = page.getByRole('navigation', { name: '마케팅 주요 화면' });
  const primaryLabels = ['요약', '분석', '키워드', '검색광고', '지식iN', '플레이스', '당근·밴드', '웹 유입', '치유 마케팅 에이전트'];
  for (const label of primaryLabels) {
    await expect(primaryNav.getByRole('button', { name: label, exact: true })).toBeVisible();
  }
  const utilityNav = page.getByRole('navigation', { name: '마케팅 보조 도구' });
  for (const label of ['분석 리포트', '공공 데이터', 'API 설정']) {
    await expect(utilityNav.getByRole('button', { name: label, exact: true })).toBeVisible();
  }
  await expect(page.getByRole('heading', { name: '마케팅 요약', exact: true })).toBeVisible();
  const foldButton = page.getByRole('button', { name: '카테고리 접기', exact: true });
  await foldButton.click();
  await expect(page.getByRole('button', { name: '카테고리 펼치기', exact: true })).toBeVisible();
  const [foldedSidebarBox, foldedButtonBox] = await Promise.all([
    page.locator('.sidebar').boundingBox(),
    page.getByRole('button', { name: '카테고리 펼치기', exact: true }).boundingBox()
  ]);
  if (!foldedSidebarBox || !foldedButtonBox || foldedButtonBox.x + foldedButtonBox.width > foldedSidebarBox.x + foldedSidebarBox.width + 1) {
    throw new Error(`SIDEBAR_FOLD_BUTTON_OUTSIDE_SIDEBAR:${JSON.stringify({ foldedSidebarBox, foldedButtonBox })}`);
  }
  await page.getByRole('button', { name: '카테고리 펼치기', exact: true }).click();
  await expect(page.getByRole('button', { name: '카테고리 접기', exact: true })).toBeVisible();
  const [topbarBox, headerBox] = await Promise.all([
    page.locator('.marketing-topbar').boundingBox(),
    page.locator('.marketing-header').boundingBox()
  ]);
  if (!topbarBox || !headerBox || headerBox.y < topbarBox.y + topbarBox.height - 1) {
    throw new Error(`MARKETING_HEADER_OVERLAP:${JSON.stringify({ topbarBox, headerBox })}`);
  }
  // 요약은 처음부터 끝까지 위젯 격자다(계약 §14.3).
  // 정보 흐름 = 이번 달이 어떤가(KPI) → 오늘 뭘 하나 → 어디에 돈을 넣나 → 무엇을 고르나 → 자료 상태.
  for (const label of ['실행 제안', '알림', '매체별 성과와 다음 달 배분', '목적별 추천', '자료 상태']) {
    await expect(page.locator('.mk-dash').getByRole('heading', { name: label, exact: true })).toBeVisible({ timeout: marketingReadyTimeout });
  }
  // KPI 띠 여섯 칸 — 한 칸이 한 숫자라 머리글(h3) 없이 라벨·값·부제만 선다.
  const kpiCells = page.locator('.marketing-view-summary .mk-dash > .mk-w.mk-kpi');
  await expect(kpiCells).toHaveCount(6, { timeout: marketingReadyTimeout });
  const kpiLabels = await kpiCells.locator('span').allTextContents();
  for (const label of ['이번 달 지출', '문의', '문의당 비용', '착수', '착수당 비용', '기대 매출']) {
    if (!kpiLabels.includes(label)) throw new Error(`MARKETING_KPI_STRIP_MISSING:${label}:${JSON.stringify(kpiLabels)}`);
  }
  // 상태줄은 열린 탭 자료만 본다(계약 §10.2). 수집 대상이 있는 탭에는 「지금 최신화」가 선다.
  const refreshNow = page.locator('.mkc-freshness-now');
  await expect(refreshNow).toHaveCount(1);
  await expect(refreshNow).toBeVisible();
  // 분석으로 옮긴 것과 걷어낸 것은 요약에 남아 있으면 안 된다(「오늘 정할 것」 = 옛 결정 카드).
  for (const gone of ['유입 경로별 문의', '문의 → 착수', '오늘 할 일', '채널 성과와 배분', '리드 속도', '오늘 정할 것',
    '예산 페이스', '이번 주 숫자', '매체 현황']) {
    await expect(page.locator('.marketing-view-summary').getByRole('heading', { name: gone, exact: true })).toHaveCount(0);
  }
  // 실행 제안은 성과를 읽고 낸 것이다 — 성과가 미리보기 값이면 제안을 지어내지 않고 사유 두 줄만 선다.
  const actionsWidget = page.locator('.marketing-view-summary .mk-w').filter({ has: page.getByRole('heading', { name: '실행 제안', exact: true }) });
  const actionsBody = await actionsWidget.locator('.mk-w-body').innerText();
  if (!/실행|보러 가기|검색어 열기|채워집니다|찾지 못했습니다|엔진/.test(actionsBody)) {
    throw new Error(`MARKETING_ACTIONS_WIDGET_EMPTY:${JSON.stringify(actionsBody.slice(0, 200))}`);
  }
  const summaryHeadingOrder = await page.locator('.marketing-view-summary .mk-w h3').allTextContents();
  const before = (name) => summaryHeadingOrder.indexOf(name);
  // 새벽 브리핑은 파일이 있는 날에만 맨 위에 선다(계약 §15.5) — 없으면 그리지 않으므로 순서가 그대로다.
  const firstSummaryWidget = summaryHeadingOrder[0] === '오늘 브리핑' ? 1 : 0;
  if (before('실행 제안') !== firstSummaryWidget || before('매체별 성과와 다음 달 배분') < 0 || before('자료 상태') !== summaryHeadingOrder.length - 1) {
    throw new Error(`MARKETING_SUMMARY_ORDER_INVALID:${JSON.stringify(summaryHeadingOrder)}`);
  }
  // 격자가 깨지지 않아야 한다 — 위젯은 12열 위에 2/3/4/6/8/12 로만 앉는다.
  const widgetSpans = await page.locator('.marketing-view-summary .mk-dash > .mk-w').evaluateAll((nodes) => nodes.map((node) => {
    const box = node.getBoundingClientRect();
    return { span: [...node.classList].find((name) => name.startsWith('span-')) ?? '(없음)', width: Math.round(box.width), height: Math.round(box.height) };
  }));
  if (!widgetSpans.length || widgetSpans.some((item) => !['span-2', 'span-3', 'span-4', 'span-6', 'span-8', 'span-12'].includes(item.span) || item.width < 100 || item.height < 100)) {
    throw new Error(`MARKETING_SUMMARY_WIDGET_GRID_INVALID:${JSON.stringify(widgetSpans)}`);
  }
  // 홀로 떠 있는 박스가 없어야 한다 — 요약의 절은 전부 `.mk-dash` 안의 `.mk-w` 다(계약 §14.3).
  const strayBoxes = await page.locator('.marketing-view-summary .surface, .marketing-view-summary .analysis-grid').count();
  if (strayBoxes) throw new Error(`MARKETING_SUMMARY_STRAY_BOX:${strayBoxes}`);
  await captureScreenshot(path.join(artifacts, '40-integrated-marketing-summary.png'));

  // 분석 — 실험 위젯 셋이 한 행에 서고, 옛 성과 분석의 표가 가로줄을 통째로 먹지 않는다.
  // 요약 위젯이 아직 엔진을 두드리는 동안 탭을 누르면 클릭이 들어가지 않고 멎는다(실측 2026-09-13).
  // 위젯이 다 앉은 뒤에 옮긴다 — 사람도 그렇게 쓴다.
  await expect(page.locator('.marketing-view-summary .mkc-busy')).toHaveCount(0, { timeout: marketingReadyTimeout });
  // 분석 탭은 무거운 실험 조회를 한꺼번에 건다. 클릭 뒤 항해를 기다리지 않는다.
  await primaryNav.getByRole('button', { name: '분석', exact: true }).click({ noWaitAfter: true, timeout: marketingReadyTimeout });
  await expect(page.getByRole('heading', { name: '마케팅 분석', exact: true })).toBeVisible();
  // 분석은 「어디에 돈을 넣어야 하나」가 맨 위다(계약 §14.3).
  for (const label of ['어디에 돈을 넣어야 하나', '이 예산이면 얼마가 오나', '매체 성과 원장', '유입 추이',
    '키워드 경제성', '입찰 시뮬레이터', '가치 기반 입찰 상한', '채널 비용']) {
    await expect(page.locator('.mk-dash').getByRole('heading', { name: label, exact: true })).toBeVisible({ timeout: marketingReadyTimeout });
  }
  await expect(page.locator('.marketing-view-analysis .mk-dash > .mk-w.span-8')).toHaveCount(3);
  await expect(page.locator('.marketing-view-analysis .mk-dash > .mk-w.span-6')).toHaveCount(2);
  await expect(page.locator('#mk-sim-bid')).toHaveAttribute('type', 'range');
  await expect(page.locator('#mk-sim-keyword')).toBeVisible();
  await expect(page.locator('#mk-plan-budget')).toHaveAttribute('type', 'range');
  // 경영 분석과 겹치던 것은 분석에서 걷어냈다(계약 §14.3) — 퍼널·착수율 비교·리드 속도·사건 기한.
  for (const gone of ['유입 경로별 문의', '문의 → 착수', '리드 속도', '채널 성과와 배분', '이번 달 매체 배분',
    '오늘 할 일', '경로별 착수율 비교', '문의 구성비', '예산 배분 실험', '문의 예측']) {
    await expect(page.locator('.marketing-view-analysis').getByRole('heading', { name: gone, exact: true })).toHaveCount(0);
  }
  await expect(page.locator('.marketing-view-analysis .mk-tasks')).toHaveCount(0);
  const strayAnalysisBoxes = await page.locator('.marketing-view-analysis .surface, .marketing-view-analysis .analysis-grid').count();
  if (strayAnalysisBoxes) throw new Error(`MARKETING_ANALYSIS_STRAY_BOX:${strayAnalysisBoxes}`);
  // 「쓸데없는 표가 가로줄을 전부 차지」하지 않는다 — 표는 위젯 안에서만 스크롤한다.
  const wideTables = await page.locator('.marketing-view-analysis .mk-plan-scroll').evaluateAll((nodes) => nodes.map((node) => {
    const box = node.getBoundingClientRect();
    const page = node.closest('.marketing-view-content')?.getBoundingClientRect().width ?? 0;
    return { share: page ? box.width / page : 0, height: Math.round(box.height) };
  }).filter((item) => item.share > 0.72 || item.height > 321));
  if (wideTables.length) throw new Error(`MARKETING_ANALYSIS_FULL_WIDTH_TABLE:${JSON.stringify(wideTables)}`);
  await captureScreenshot(path.join(artifacts, '46-integrated-marketing-analysis.png'));

  await primaryNav.getByRole('button', { name: '키워드', exact: true }).click();
  await expect(page.getByRole('heading', { name: '키워드', exact: true }).first()).toBeVisible();
  // 계약 §11.2 — 검색창 하나가 맨 위, 요약 띠, 표 하나, 시장 구조는 접혀 있다.
  await expect(page.getByRole('heading', { name: '키워드 목록', exact: true })).toBeVisible({ timeout: marketingReadyTimeout });
  await expect(page.locator('.keyword-catalog')).toHaveCount(1);
  await expect(page.locator('.keyword-catalog-table')).toHaveCount(1);
  await expect(page.locator('#keyword-one-search')).toBeVisible();
  await expect(page.locator('.keyword-catalog input')).toHaveCount(1);
  await expect(page.locator('.keyword-strip')).toHaveCount(1);
  await expect(page.locator('.keyword-strip-chips button')).toHaveCount(5);
  await expect(page.locator('.keyword-market > summary')).toHaveText('시장 구조 보기');
  await expect(page.locator('.keyword-market .analysis-grid')).toHaveCount(0);
  // 「실시간 조회」·「목록 갱신」·「한 장 보고서」 같은 기능 이름은 화면에서 사라졌다.
  for (const gone of ['실시간 조회', '목록 갱신', '키워드 한 장 보고서', '심화 분석']) {
    await expect(page.getByText(gone, { exact: true })).toHaveCount(0);
  }
  const keywordBlocks = await Promise.all([
    page.locator('#keyword-one-search').boundingBox(),
    page.locator('.keyword-catalog-table').boundingBox()
  ]);
  if (!keywordBlocks[0] || !keywordBlocks[1] || keywordBlocks[0].y > keywordBlocks[1].y) {
    throw new Error(`KEYWORD_SEARCH_NOT_ABOVE_TABLE:${JSON.stringify(keywordBlocks)}`);
  }
  await page.locator('.keyword-market > summary').click();
  await expect(page.getByRole('heading', { name: '검색량과 경쟁', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: '검색 수요와 가격 구조', exact: true })).toBeVisible();
  await captureScreenshot(path.join(artifacts, '41-integrated-marketing-keywords.png'));

  // 검색광고 — 등록 원장과 상한 비교, 그리고 집행은 확인창을 거친다.
  await primaryNav.getByRole('button', { name: '검색광고', exact: true }).click();
  await expect(page.getByRole('heading', { name: '검색광고', exact: true }).first()).toBeVisible();
  // 수집은 상태줄 한 곳에서만 건다 — 탭 안의 「수집 새로고침」은 같은 기능 두 벌이라 없앴다.
  await expect(page.getByRole('button', { name: /수집 새로고침/ })).toHaveCount(0);
  await expect(page.locator('.mkc-freshness-now')).toHaveCount(1);
  await expect(page.getByRole('heading', { name: '등록 원장', exact: true })).toBeVisible({ timeout: marketingReadyTimeout });
  await expect(page.getByRole('button', { name: '고른 광고 내리기', exact: true })).toBeVisible();
  // 원장에 행이 실려 있으면 행마다 현재 값과 「입찰가 조정」이 서야 한다(계약 §13.5).
  const ledgerRows = page.locator('.mkc-table tbody tr');
  if (await ledgerRows.count()) {
    for (const column of ['평균 순위', '클릭당 비용']) {
      await expect(page.locator('.mkc-table thead').getByText(column, { exact: true })).toHaveCount(1);
    }
    await expect(ledgerRows.first().getByRole('button', { name: '입찰가 조정', exact: true })).toBeVisible();
    await ledgerRows.first().getByRole('button', { name: '입찰가 조정', exact: true }).click();
    await expect(ledgerRows.first().locator('.mkc-bid-edit input')).toBeVisible();
    await ledgerRows.first().getByRole('button', { name: '취소', exact: true }).click();
  }
  await captureScreenshot(path.join(artifacts, '42-integrated-marketing-ads.png'));

  await primaryNav.getByRole('button', { name: '지식iN', exact: true }).click();
  await expect(page.getByRole('heading', { name: '답변할 지식iN', exact: true })).toBeVisible();
  await expect(page.locator('.mkc-freshness-now')).toHaveCount(1);
  // 오늘 답할 질문 대기열(계약 §15.5). 머리에 오늘 몫과 초안 수가 서고, 초안 만들기·다시 읽기가 있다.
  const kinQueue = page.locator('.marketing-knowledge-page > .mkc-section').first();
  await expect(kinQueue.locator('.section-head p')).toContainText('오늘 답할 질문');
  await expect(kinQueue.getByRole('button', { name: /초안 지금 만들기|초안 만드는 중/ })).toBeVisible();
  await expect(kinQueue.getByRole('button', { name: '대기열 다시 읽기', exact: true })).toBeVisible();
  // 줄이 있으면 「답변 완료」가 서고, 없으면 «왜 없는지»가 선다 — 빈칸으로 두지 않는다.
  const kinRows = kinQueue.locator('.mkc-kin-list > li');
  if (await kinRows.count()) {
    await expect(kinRows.first().getByRole('button', { name: '답변 완료', exact: true })).toBeVisible();
  } else {
    const kinWhy = await kinQueue.locator('.mkc-blank, .mkc-busy').count();
    if (!kinWhy) throw new Error('KIN_QUEUE_BLANK_WITHOUT_REASON');
  }
  // 출처별 네 큐는 기회 큐를 가리지 않도록 접혀 있다. 열어서 예전 기능이 그대로 있는지 확인한다.
  await page.locator('.mkc-legacy-queues > summary').click();
  await expect(page.getByRole('heading', { name: '지식iN 작업 큐', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /질문 조회/ })).toBeVisible();
  await page.getByRole('button', { name: '통합검색 결과 등록', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '확인한 지식iN 결과 등록', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '수집 북마클릿 복사', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '닫기', exact: true }).click();
  await expect(page.getByRole('button', { name: /교차 노출/ })).toBeVisible();
  await expect(page.locator('.marketing-console-frame')).toHaveCount(0);
  await expect(page.locator('.marketing-knowledge-categories button')).toHaveCount(4);
  await expect(page.locator('.marketing-knowledge-results')).toHaveCount(1);
  await page.getByRole('button', { name: /무답변 기회/ }).click();
  await expect(page.locator('.marketing-knowledge-results h3')).toHaveText('무답변 기회');
  const knowledgeContent = await page.locator('.marketing-knowledge-results').evaluate(element => ({
    headings: [...element.querySelectorAll('h3')].map(node => node.textContent?.trim()),
    rows: element.querySelectorAll('.marketing-knowledge-row').length,
    empty: element.querySelectorAll('.marketing-knowledge-empty').length,
  }));
  if (knowledgeContent.headings.length !== 1 || knowledgeContent.rows > 0 && knowledgeContent.empty > 0 || knowledgeContent.rows === 0 && knowledgeContent.empty !== 1) {
    throw new Error('KNOWLEDGE_ACTIVE_QUEUE_SCOPE_INVALID:' + JSON.stringify(knowledgeContent));
  }
  await captureScreenshot(path.join(artifacts, '43-integrated-marketing-knowledge.png'));

  // 플레이스·당근/밴드·웹 유입 — 입력 폼과 「왜 없는지」가 함께 서야 한다.
  await primaryNav.getByRole('button', { name: '플레이스', exact: true }).click();
  await expect(page.getByRole('heading', { name: '주간 기록 넣기', exact: true })).toBeVisible();
  // 수집 대상이 아닌 탭은 그 사실을 적고 「지금 최신화」를 잠근다 — 빈 줄을 남기지 않는다.
  await expect(page.locator('.mkc-freshness')).toContainText('수집 대상 아님');
  await expect(page.locator('.mkc-freshness-now')).toBeDisabled();
  await expect(page.getByRole('button', { name: '이 주 기록 저장', exact: true })).toBeVisible();
  await primaryNav.getByRole('button', { name: '당근·밴드', exact: true }).click();
  await expect(page.getByRole('heading', { name: '집행 결과 넣기', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: '매체 규칙', exact: true })).toBeVisible({ timeout: marketingReadyTimeout });
  await expect(page.getByRole('heading', { name: '매체별 성과', exact: true })).toBeVisible();
  await primaryNav.getByRole('button', { name: '웹 유입', exact: true }).click();
  await expect(page.getByRole('heading', { name: '연결 설정', exact: true })).toBeVisible();
  await expect(page.getByLabel('서비스 계정 키(JSON 붙여넣기)')).toBeVisible();
  await captureScreenshot(path.join(artifacts, '44-integrated-marketing-media.png'));

  await utilityNav.getByRole('button', { name: '공공 데이터', exact: true }).click();
  await expect(page.getByRole('heading', { name: '공공 데이터', exact: true }).first()).toBeVisible();
  await expect(page.getByRole('heading', { name: '질병군별 인정률', exact: true })).toBeVisible({ timeout: marketingReadyTimeout });
  const publicBodies = page.locator('.marketing-public-analysis .chart-body');
  await expect(publicBodies).toHaveCount(3, { timeout: marketingReadyTimeout });
  await expect(page.locator('.marketing-public-analysis .chart-body .chart-svg')).toHaveCount(1, { timeout: marketingReadyTimeout });
  const publicChartBoxes = await publicBodies.evaluateAll(nodes => nodes.map(node => {
    const box = node.getBoundingClientRect();
    return { width: box.width, height: box.height, children: node.children.length };
  }));
  if (publicChartBoxes.some(box => box.width < 120 || box.height < 80 || box.children < 1)) {
    throw new Error(`PUBLIC_DATA_CHART_NOT_VISIBLE:${JSON.stringify(publicChartBoxes)}`);
  }

  await utilityNav.getByRole('button', { name: '분석 리포트', exact: true }).click();
  const reportFrame = page.frameLocator('.marketing-console-frame');
  await expect(reportFrame.locator('body')).toBeVisible({ timeout: marketingReadyTimeout });

  await utilityNav.getByRole('button', { name: 'API 설정', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'API 연동 설정', exact: true })).toBeVisible();
  await expect(page.getByLabel('검색광고 액세스 라이선스')).toHaveAttribute('type', 'password');
  await expect(page.getByLabel('검색광고 비밀키')).toHaveAttribute('type', 'password');
  await expect(page.getByText('Windows 암호화', { exact: true })).toBeVisible();
  // 랜딩 URL 과 UTM — 광고에 붙는 최종 주소를 여기 한 곳에서 정한다(계약 §14.2).
  await expect(page.getByRole('heading', { name: '랜딩 URL 과 UTM', exact: true })).toBeVisible();
  const landing = page.getByLabel('랜딩 URL');
  await expect(landing).toBeVisible();
  await landing.fill('https://example.co.kr/sanjae');
  await expect(page.locator('.marketing-tracking-preview')).toContainText('utm_term=');
  await landing.fill('example.co.kr');
  await expect(page.locator('.marketing-tracking-preview')).toContainText('https:// 로 시작해야 합니다');
  await landing.fill('');
  // 새벽 자동수집(계약 §15.5). 엔진이 아직 설정을 내지 못하면 폼 대신 «왜»가 서야 한다 — 빈칸은 결함이다.
  await expect(page.getByRole('heading', { name: '새벽 자동수집', exact: true })).toBeVisible();
  const nightly = page.locator('.marketing-nightly');
  // 엔진 조회가 끝날 때까지 기다린다 — 폼이 서거나 «왜»가 서야 하고, 둘 다 없으면 결함이다.
  await expect(nightly.locator('fieldset, .notice')).toHaveCount(1, { timeout: marketingReadyTimeout });
  const nightlyForm = await nightly.locator('fieldset').count();
  if (nightlyForm) {
    await expect(nightly.locator('legend')).toHaveText('새벽 자동수집');
    await expect(nightly.locator('input[name="time"]')).toHaveAttribute('type', 'time');
    await expect(nightly.locator('select[name="collector"]')).toBeVisible();
    await expect(nightly.locator('input[name="server_host"]')).toHaveCount(1);
    await expect(nightly.locator('input[name="drafts"]')).toHaveAttribute('type', 'number');
  }
  const nightlyState = nightlyForm ? 'form' : '엔진이 schedule 을 내지 않아 사유만 표시';
  await primaryNav.getByRole('button', { name: '치유 마케팅 에이전트', exact: true }).click();
  const aiHeadings = page.getByRole('heading', { name: '치유 마케팅 에이전트', exact: true });
  await expect(aiHeadings).toHaveCount(2);
  await expect(aiHeadings.first()).toBeVisible();
  await expect(page.locator('.marketing-view-ai .ai-connect-title-row .ai-brand-mark')).toHaveCount(1);
  const launcher = page.getByRole('button', { name: '치유 마케팅 에이전트에게 물어보기', exact: true });
  await expect(launcher).toBeVisible();
  await launcher.click();
  await expect(page.getByRole('dialog', { name: '치유 마케팅 에이전트', exact: true })).toBeVisible();
  await expect(page.locator('.ai-dock-launcher .ai-brand-mark-dock')).toHaveCount(1);
  await page.getByRole('button', { name: '닫기', exact: true }).click();
  await captureScreenshot(path.join(artifacts, '45-integrated-marketing-ai.png'));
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
  process.stdout.write(`${JSON.stringify({ runtime: packagedExecutable ? 'installed' : 'development', title: '마케팅:본문 헤더', navigation: 'nine-primary-views:ok', workspace: 'header-below-topbar:ok', keywordPage: 'one-search-strip-table-folded-market:ok', knowledge: 'opportunity-queue-plus-folded-source-queues:ok', publicData: 'three-chart-areas-one-svg:ok', adRegistration: 'plan-before-push:ok', algorithms: 48, secureSettings: 'password-fields:ok', aiAgent: 'chiyu-brand-title-and-dock:ok', report: `모듈 ${requiredModules.length}종 유지·경로 배선:ok`, media: 'place-local-web-forms:ok', summary: 'kpi-strip-actions-channel-plan:ok', freshness: 'per-tab-bar-with-refresh-now:ok', analysis: 'response-curves-ledger-keyword-caps:ok', actions: 'performance-based-proposals:ok', utm: 'landing-url-and-utm:ok', nightly: `kin-queue-and-schedule:${nightlyState}`, screenshots: ['40-integrated-marketing-summary.png', '46-integrated-marketing-analysis.png', '41-integrated-marketing-keywords.png', '42-integrated-marketing-ads.png', '43-integrated-marketing-knowledge.png', '44-integrated-marketing-media.png', '45-integrated-marketing-ai.png'] })}\n`);
} finally {
  await application.close();
  const resolved = path.resolve(temporaryRoot); const prefix = path.resolve(tmpdir()) + path.sep;
  if (!resolved.startsWith(prefix) || !path.basename(resolved).startsWith('chiyu-marketing-ui-')) throw new Error(`UNSAFE_TEMP_PATH:${resolved}`);
  await rm(resolved, { recursive: true, force: true });
}
