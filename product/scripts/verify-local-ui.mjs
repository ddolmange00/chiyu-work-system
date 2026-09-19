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

// 화면이 렌더 도중 터지면 지금까지는 「무언가를 기다리다 시간 초과」로만 보였다.
// 진짜 이유를 남겨 두지 않으면 매번 원인을 처음부터 다시 찾게 된다.
const pageErrors = [];
const withPageErrors = (error) => {
  if (!pageErrors.length) throw error;
  throw new Error(`${error.message}\n화면 오류 ${pageErrors.length}건:\n  ${[...new Set(pageErrors)].slice(0, 5).join('\n  ')}`);
};

try {
  const firstWindow = await application.firstWindow();
  const page = firstWindow.url().startsWith('data:')
    ? await application.waitForEvent('window', { predicate: candidate => candidate !== firstWindow, timeout: 30_000 })
    : firstWindow;
  page.on('pageerror', (error) => pageErrors.push(String(error?.message ?? error)));
  page.on('console', (message) => { if (message.type() === 'error') pageErrors.push(`console: ${message.text()}`); });
  await expect(page.getByRole('heading', { name: '오늘 할 일', exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(`치유 ${productVersion}`)).toBeVisible();
  for (const name of ['오늘 할 일', '문의·상담', '사건 운영', '기한·일정', '아카이브', '마케팅', '설정']) {
    await expect(page.getByRole('navigation').getByRole('button', { name, exact: true })).toBeVisible();
  }
  for (const removed of ['마케팅 작업실', '매출·수납', '계정·기기 관리', '서버·Vault 연결', 'AI 질문']) {
    await expect(page.getByRole('navigation').getByRole('button', { name: removed, exact: true })).toHaveCount(0);
  }
  await expect(page.getByText('이 컴퓨터에 저장')).toBeVisible();

  // Windows 단축키. 대표님 지시로 맥 커맨드키가 아니라 Ctrl 기준으로 배선했다.
  // 아무도 모르는 단축키는 없는 것과 같으므로 메뉴 툴팁 표기까지 함께 확인한다.
  await expect(page.getByRole('navigation').getByRole('button', { name: '아카이브', exact: true })).toHaveAttribute('title', '아카이브 (Ctrl+5)');
  await page.keyboard.press('Control+5');
  await expect(page.getByRole('heading', { name: '산재 판단자료 아카이브', exact: true })).toBeVisible();
  await page.keyboard.press('Control+1');
  await expect(page.getByRole('heading', { name: '오늘 할 일', exact: true })).toBeVisible();
  // 달력 위젯 — 예전에는 달을 바꿀 수 없었고 어느 날을 눌러도 전체 달력으로 나갔다.
  // 위젯 안에서 날짜를 고르면 그 날 일정이 아래에 뜨고, 화살표로 날짜를 옮긴다.
  const monthLabel = page.locator('.mini-cal-month > b');
  const monthBefore = await monthLabel.innerText();
  await page.locator('.mini-cal-step').first().click();
  if ((await monthLabel.innerText()) === monthBefore) throw new Error('MINI_CALENDAR_MONTH_STUCK');
  await page.locator('.mini-cal-step').last().click();
  if ((await monthLabel.innerText()) !== monthBefore) throw new Error('MINI_CALENDAR_MONTH_RETURN_FAILED');
  const agendaLabel = page.locator('.agenda-label').first();
  const agendaBefore = await agendaLabel.innerText();
  const otherDay = page.locator('.mini-cal-grid .cell:not(.dim):not(.selected)').first();
  await otherDay.click();
  if ((await agendaLabel.innerText()) === agendaBefore) throw new Error('MINI_CALENDAR_DAY_NOT_SELECTED');
  const pickedDay = await page.locator('.mini-cal-grid .cell.selected').innerText();
  await page.keyboard.press('ArrowRight');
  const movedDay = await page.locator('.mini-cal-grid .cell.selected').innerText();
  if (movedDay === pickedDay) throw new Error('MINI_CALENDAR_KEYBOARD_STUCK');

  await page.keyboard.press('Control+k');
  await expect(page.locator('#archive-query-input')).toBeFocused();
  await page.keyboard.press('F1');
  await expect(page.getByRole('dialog', { name: '단축키' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: '단축키' })).toHaveCount(0);
  // 접었을 때: 아이콘이 사이드바 폭 안에 들어오고, 마우스를 올리면 이름이 뜬다.
  // 예전에는 인장이 왼쪽으로 잘리고 접기 버튼이 본문을 덮었다(2026-09-03 대표님 지적).
  await page.keyboard.press('Control+b');
  await page.waitForTimeout(400);
  const folded = await page.evaluate(() => {
    const side = document.querySelector('.sidebar').getBoundingClientRect();
    // 마우스를 올렸을 때 뜨는 이름표는 일부러 사이드바 밖에 놓는다. 그것만 빼고 센다.
    const isHoverLabel = (el) => el.tagName === 'B' && el.closest('.sidebar nav button');
    const spill = [...document.querySelectorAll('.sidebar *')].filter((el) => {
      if (isHoverLabel(el)) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && (r.right > side.right + 1 || r.left < side.left - 1);
    }).map((el) => el.tagName.toLowerCase() + '.' + String(el.className).split(' ')[0]);
    return { spill, width: Math.round(side.width) };
  });
  if (folded.spill.length) throw new Error(`UI_FOLDED_SIDEBAR_SPILL:${folded.spill.slice(0, 4).join(' / ')}`);
  await page.locator('.sidebar nav button').nth(4).hover();
  await page.waitForTimeout(300);
  const tip = await page.evaluate(() => {
    const label = document.querySelectorAll('.sidebar nav button')[4]?.querySelector('b');
    if (!label) return null;
    const r = label.getBoundingClientRect();
    return { text: label.textContent, opacity: getComputedStyle(label).opacity, width: Math.round(r.width) };
  });
  if (!tip || tip.opacity !== '1' || tip.width < 20) throw new Error(`UI_FOLDED_TOOLTIP_MISSING:${JSON.stringify(tip)}`);
  await page.keyboard.press('Control+b');
  await page.waitForTimeout(300);

  const foldedBefore = await page.locator('.app').getAttribute('class');
  await page.keyboard.press('Control+b');
  await expect(page.locator('.app')).not.toHaveClass(String(foldedBefore));
  await page.keyboard.press('Control+b');
  await page.keyboard.press('Control+1');
  await expect(page.getByRole('heading', { name: '오늘 할 일', exact: true })).toBeVisible();


  await page.getByRole('button', { name: '새 문의 받기', exact: true }).click();
  await page.getByLabel('문의자 이름 *').fill('화면검증고객');
  await page.getByLabel('연락처 *').fill('01013572468');
  await page.getByLabel('직종 힌트').fill('용접공');
  // 유입 경로를 고르면 그 경로에 맞는 세부 칸이 열린다. 「홍보」로만 적어 두면
  // 무슨 홍보였는지 나중에 알 수 없어서 만든 칸이다(2026-09-08).
  await page.getByLabel('유입 경로 *').selectOption('홍보');
  const sourceDetail = page.getByLabel('어떤 홍보였는지');
  await expect(sourceDetail).toBeVisible();
  await sourceDetail.fill('구로역 현수막');
  // 접수 날짜는 오늘로 채워져 있고 손으로 고칠 수 있다.
  const receivedAt = page.getByLabel('접수 날짜 *');
  const today = new Date();
  const todayValue = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  if ((await receivedAt.inputValue()) !== todayValue) throw new Error(`INTAKE_DATE_DEFAULT_WRONG:${await receivedAt.inputValue()}`);
  // 목록에 없는 재해는 「기타」로 고르고 이름을 적는다.
  await page.getByLabel('문의 유형').selectOption('etc');
  await expect(page.getByLabel('어떤 재해인지')).toBeVisible();
  await page.getByLabel('문의 유형').selectOption('msk');
  await expect(page.getByLabel('어떤 재해인지')).toHaveCount(0);
  await page.getByLabel('상담 개요').fill('12년 용접 작업 후 양측 어깨 통증');
  await page.getByRole('button', { name: '문의·상담함에 저장', exact: true }).click();
  await expect(page.getByRole('heading', { name: '문의·상담', exact: true })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: '화면검증고객' })).toBeVisible();
  await page.getByRole('row').filter({ hasText: '화면검증고객' }).getByRole('button', { name: /상담 열기/ }).click();
  // 상담 상태는 앞뒤 순서 없이 바뀌어야 한다. 완료로 갔다가 되돌아오는 것까지 화면에서 확인한다.
  const consultationStatus = page.getByLabel('상담 상태');
  await consultationStatus.selectOption('consulted');
  await expect(consultationStatus).toHaveValue('consulted');
  await consultationStatus.selectOption('new');
  await expect(consultationStatus).toHaveValue('new');
  await consultationStatus.selectOption('consulted');
  await expect(consultationStatus).toHaveValue('consulted');
  await page.getByRole('button', { name: '착수하고 고객·사건 만들기', exact: true }).click();
  await expect(page.getByRole('heading', { name: '착수 고객·사건 입력', exact: true })).toBeVisible();

  // 상담 옆 판은 「비슷한 사례가 있다」가 아니라 「이 조건에서 무엇이 자주 문제되고 지금 무엇을 물어야 하는가」를 내야 한다.
  await expect(page.getByRole('heading', { name: '비슷한 조건의 과거 판단', exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('heading', { name: '이 조건에서 자주 지는 칸', exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('물어볼 것 ·').first()).toBeVisible();
  const insight = await page.evaluate(async () => {
    const wide = await window.chiyu.request('consultationInsight', { diseaseId: 'msk', bodyPart: '', tenureText: '' });
    const narrow = await window.chiyu.request('consultationInsight', { diseaseId: 'msk', bodyPart: '양측 어깨', tenureText: '' });
    const none = await window.chiyu.request('consultationInsight', { diseaseId: '' });
    const started = Date.now();
    const timed = await window.chiyu.request('consultationInsight', { diseaseId: 'msk', bodyPart: '양측 어깨', tenureText: '12년' });
    return {
      wide: wide.total, narrow: narrow.total, narrowPart: narrow.matched?.bodyPart,
      needDisease: none.state, ms: Date.now() - started,
      losing: (narrow.losing ?? []).map((row) => row.code),
      cases: (narrow.cases ?? []).length,
      caseUrls: (narrow.cases ?? []).every((row) => Boolean(row.source_url)),
      timedTotal: timed.total, relaxed: timed.matched?.relaxed ?? []
    };
  });
  const insightProblems = [
    insight.needDisease !== 'need_disease' ? '재해 유형 없이도 답을 냄' : '',
    insight.narrowPart !== '어깨' ? `부위 표기를 못 맞춤(${insight.narrowPart})` : '',
    !(insight.narrow > 0 && insight.narrow < insight.wide) ? `부위로 좁혀지지 않음 ${insight.narrow}/${insight.wide}` : '',
    insight.losing.length < 1 ? '자주 지는 칸이 비어 있음' : '',
    !insight.losing.every((code) => code.endsWith('_NO')) ? `불리 쟁점이 아닌 코드가 섞임 ${insight.losing.join(',')}` : '',
    insight.cases < 1 ? '참고 사례가 없음' : '',
    !insight.caseUrls ? '원문 링크 없는 사례가 섞임' : '',
    insight.ms > 6000 ? `옆 판이 느림 ${insight.ms}ms` : ''
  ].filter(Boolean);
  if (insightProblems.length) throw new Error(`UI_CONSULT_PANEL_FAILED:${JSON.stringify({ ...insight, insightProblems })}`);
  await page.locator('.consult-side').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(artifacts, '30-consult-panel.png') });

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
  // 신규 업무 컴포넌트가 CSS 없이 기본 HTML로 떨어지면 기능 검사는 통과해도 화면은
  // 네모 상자와 겹친 글자로 보인다. 핵심 배치 계약을 런타임 computed style로 잠근다.
  const casePresentation = await page.evaluate(() => {
    const logo = document.querySelector('.brand-logo');
    const head = document.querySelector('.case-workbook-head');
    const logoStyle = logo ? getComputedStyle(logo) : null;
    const headStyle = head ? getComputedStyle(head) : null;
    return {
      logoWidth: logo?.getBoundingClientRect().width ?? 0,
      logoImage: logoStyle?.backgroundImage ?? 'none',
      workbookHeadDisplay: headStyle?.display ?? 'missing',
      workbookHeadHeight: head?.getBoundingClientRect().height ?? 0
    };
  });
  if (casePresentation.logoWidth < 120 || casePresentation.logoImage === 'none' || casePresentation.workbookHeadDisplay !== 'flex' || casePresentation.workbookHeadHeight < 56) {
    throw new Error(`UI_CORE_PRESENTATION_BROKEN:${JSON.stringify(casePresentation)}`);
  }
  await page.screenshot({ path: path.join(artifacts, '31-local-cases.png'), fullPage: true });

  // 재해마다 채우는 칸이 다르다. 이 사건은 근골격계이므로 질병판정위원회·요양급여 청구 칸이 있어야 하고,
  // 난청 전용인 청력검사 칸은 없어야 한다. 두 방향을 함께 봐야 「양식이 갈린다」가 증명된다.
  const caseForm = await page.evaluate(async (caseId) => {
    const detail = await window.chiyu.request('caseDetail', { id: caseId });
    return { schemaId: detail.form?.schema_id, sheet: detail.form?.definition?.sourceSheet, labels: (detail.form?.definition?.fields ?? []).map((field) => field.label) };
  }, seeded.caseId);
  const mustHave = ['부위', '상병명', '직력', '질판위 심의', '1차 신청'];
  const mustNotHave = ['기도 수치', '골도 수치', 'ABR', '임피던스'];
  const missing = mustHave.filter((label) => !caseForm.labels.includes(label));
  const leaked = mustNotHave.filter((label) => caseForm.labels.includes(label));
  if (caseForm.schemaId !== 'case.musculoskeletal' || caseForm.sheet !== '근골격계' || missing.length || leaked.length) {
    throw new Error(`UI_DISEASE_FORM_INVALID:${JSON.stringify({ schemaId: caseForm.schemaId, sheet: caseForm.sheet, missing, leaked, fieldCount: caseForm.labels.length })}`);
  }

  // 엑셀은 「빼진다」가 아니라 「빼서 다시 넣어도 값이 그대로다」여야 쓸 수 있다.
  // 그래서 추출 → 삽입 왕복을 앱 안에서 돌리고, 값·중복·개인정보 세 가지를 함께 본다.
  const workbook = await page.evaluate(async (caseId) => {
    const detail = await window.chiyu.request('caseDetail', { id: caseId });
    const fields = detail.form?.definition?.fields ?? [];
    const keyOf = (label) => fields.find((field) => field.label === label)?.fieldKey;
    const referenceKey = keyOf('기존 사건 연번') ?? 'case.reference';
    const sample = { [referenceKey]: 'RT-001' };
    for (const label of ['부위', '상병명', '직력']) {
      const key = keyOf(label);
      if (key) sample[key] = `왕복시험 ${label}`;
    }
    await window.chiyu.request('saveFormSubmission', { id: caseId, idempotencyKey: crypto.randomUUID(), body: { schemaId: detail.form.schema_id, schemaVersion: detail.form.version ?? 1, values: sample } });

    const exported = await window.chiyu.request('exportCaseWorkbook', { mode: 'disease', diseaseId: 'msk' });
    const preview = await window.chiyu.request('previewCaseWorkbook', { base64: exported.base64 });

    // 연번을 바꿔 두면 방금 뽑은 파일의 RT-001 은 아직 없는 사건이 된다.
    await window.chiyu.request('saveFormSubmission', { id: caseId, idempotencyKey: crypto.randomUUID(), body: { schemaId: detail.form.schema_id, schemaVersion: detail.form.version ?? 1, values: { ...sample, [referenceKey]: 'RT-002' } } });
    const first = await window.chiyu.request('importCaseWorkbook', { base64: exported.base64, selected: preview.rows.map((row) => `${row.sheet}|${row.rowNumber}`), idempotencyKey: crypto.randomUUID() });
    // 같은 파일을 두 번 넣어도 사건이 겹치면 안 된다.
    const second = await window.chiyu.request('importCaseWorkbook', { base64: exported.base64, selected: preview.rows.map((row) => `${row.sheet}|${row.rowNumber}`), idempotencyKey: crypto.randomUUID() });

    const madeId = first.created[0]?.caseId;
    const made = madeId ? await window.chiyu.request('caseDetail', { id: madeId }) : null;
    const madeValues = made?.formSubmission?.values ?? {};

    const analysis = await window.chiyu.request('exportCaseWorkbook', { mode: 'analysis' });
    const analysisPreview = await window.chiyu.request('previewCaseWorkbook', { base64: analysis.base64 }).catch(() => null);

    return {
      unmatched: preview.columns.flatMap((entry) => entry.unmatchedFileColumns),
      previewRows: preview.totalRows,
      createdCount: first.createdCount,
      duplicateSkipped: second.skipped.length,
      duplicateCreated: second.createdCount,
      madeSheet: made?.form?.definition?.sourceSheet ?? null,
      roundTripped: ['부위', '상병명', '직력'].map((label) => { const key = keyOf(label); return key ? madeValues[key] : null; }),
      analysisIdentity: (analysisPreview?.columns ?? []).flatMap((entry) => entry.identityColumns)
    };
  }, seeded.caseId);

  const workbookProblems = [
    workbook.unmatched.length ? `못 맞춘 열 ${workbook.unmatched.join(',')}` : '',
    workbook.previewRows !== 1 ? `미리보기 줄 ${workbook.previewRows}` : '',
    workbook.createdCount !== 1 ? `삽입 ${workbook.createdCount}건` : '',
    workbook.duplicateCreated !== 0 || workbook.duplicateSkipped !== 1 ? `중복 재삽입 ${workbook.duplicateCreated}건 생성·${workbook.duplicateSkipped}건 건너뜀` : '',
    workbook.madeSheet !== '근골격계' ? `넣은 사건 시트 ${workbook.madeSheet}` : '',
    workbook.roundTripped.some((value) => !String(value ?? '').startsWith('왕복시험')) ? `값 유실 ${JSON.stringify(workbook.roundTripped)}` : '',
    workbook.analysisIdentity.length ? `분석용에 사람 특정 열 ${workbook.analysisIdentity.join(',')}` : ''
  ].filter(Boolean);
  if (workbookProblems.length) throw new Error(`UI_WORKBOOK_ROUNDTRIP_FAILED:${JSON.stringify(workbookProblems)}`);

  await page.getByRole('navigation').getByRole('button', { name: '기한·일정', exact: true }).click();
  await expect(page.getByRole('heading', { name: '기한·일정', exact: true })).toBeVisible();
  await expect(page.getByText('의무기록 확인').first()).toBeVisible();
  await page.screenshot({ path: path.join(artifacts, '32-local-calendar.png'), fullPage: true });

  // 화면이 「불러오는 중」에서 멈추면 원인이 느린 것인지 실패한 것인지 구분되지 않는다.
  // 화면에 들어가기 전에 같은 요청을 직접 걸어 실패면 그 사유를 그대로 드러낸다.
  const archiveProbe = await page.evaluate(async () => {
    const started = Date.now();
    const result = await window.chiyu.request('archive', { dataset: 'all', mode: 'compact', limit: 1 });
    return { ms: Date.now() - started, error: result?.__chiyuError?.message ?? null, total: result?.total ?? null };
  });
  if (archiveProbe.error) throw new Error(`UI_ARCHIVE_REQUEST_FAILED:${archiveProbe.error}`);
  if (archiveProbe.ms > 8000) throw new Error(`UI_ARCHIVE_REQUEST_SLOW:${archiveProbe.ms}ms`);

  await page.getByRole('navigation').getByRole('button', { name: '아카이브', exact: true }).click();
  await expect(page.getByRole('heading', { name: '산재 판단자료 아카이브', exact: true })).toBeVisible();
  await page.locator('.archive-results-v2[aria-busy="false"]').waitFor({ timeout: 30_000 });
  // 저장된 값은 영문 코드다. 화면에 그대로 새면 노무사님이 무슨 단계·쟁점인지 알 수 없다.
  await expect(page.getByRole('group', { name: '절차' }).getByText('질병판정위원회', { exact: true })).toBeVisible();
  const leakedCodes = await page.evaluate(() => {
    // 검색 조건과 결과 목록 — 노무사님이 실제로 훑는 곳만 본다.
    // 상세의 「법률·판단 코드」는 근거 추적용으로 원본 코드를 일부러 병기하고,
    // 출처 목록의 jilbyungcase.comwel.or.kr 는 공식 사이트 주소라 그대로 보여야 한다.
    const text = ['.archive-filter-bar', '.archive-result-list-v2']
      .map((selector) => document.querySelector(selector)?.textContent ?? '').join(' ');
    return ['jilbyung', 'jaesim', 'CAUSATION_NO', 'WORK_LOAD_NO'].filter((code) => text.includes(code));
  });
  if (leakedCodes.length) throw new Error(`UI_ARCHIVE_RAW_CODE_LEAKED:${leakedCodes.join(',')}`);
  // 결과 카드 머리글의 표(절차·출처)가 서로 겹쳐 글자를 가리는 일이 있었다.
  // 「보기에 괜찮다」가 아니라 실제 좌표로 확인한다.
  const overlaps = await page.evaluate(() => {
    const found = [];
    for (const header of document.querySelectorAll('.archive-result-list-v2 header, .archive-document-head > div')) {
      const boxes = [...header.children].map((node) => ({ text: (node.textContent ?? '').trim().slice(0, 18), box: node.getBoundingClientRect() }))
        .filter((entry) => entry.box.width > 0);
      for (let index = 1; index < boxes.length; index += 1) {
        const previous = boxes[index - 1]; const current = boxes[index];
        if (current.box.left < previous.box.right - 1 && current.box.top < previous.box.bottom - 1) {
          found.push(`${previous.text} ↔ ${current.text}`);
        }
      }
    }
    return [...new Set(found)];
  });
  if (overlaps.length) throw new Error(`UI_ARCHIVE_HEADER_OVERLAP:${overlaps.slice(0, 4).join(' / ')}`);
  // 절차·출처 배지가 아이콘 타일 규칙(38px 고정)에 잘못 묶여 글자가 상자 밖으로 흘러
  // 옆 글자를 덮은 적이 있다. 상자 폭과 글자 폭을 매번 대조한다.
  const clipped = await page.evaluate(async () => {
    await document.fonts.ready;
    return [...document.querySelectorAll('.archive-result-list-v2 .source-mark, .archive-document-head .source-mark, .archive-document-head .content-mark')]
      .filter((node) => node.scrollWidth > Math.ceil(node.clientWidth) + 1)
      .map((node) => `${(node.textContent ?? '').trim()}(${node.scrollWidth}>${node.clientWidth})`);
  });
  if (clipped.length) throw new Error(`UI_ARCHIVE_MARK_OVERFLOW:${[...new Set(clipped)].slice(0, 4).join(' / ')}`);
  await expect(page.getByRole('group', { name: '근속기간' }).getByText('20년 이상', { exact: true })).toBeVisible();
  await page.getByLabel('판단자료 통합검색').fill('35년');
  await page.getByRole('search').getByRole('button', { name: '검색', exact: true }).click();
  await page.locator('.archive-results-v2[aria-busy="false"]').waitFor({ timeout: 30_000 });
  await expect(page.getByRole('status').getByText('근속기간 35년대', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: '요양 불승인 처분 취소', exact: true }).first()).toBeVisible();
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
  await page.locator('.archive-result-list-v2').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(artifacts, '33-archive-viewport.png') });
  await page.getByRole('button', { name: /자체 데이터 아카이브/ }).click();
  await page.getByLabel('판단자료 통합검색').fill('12년');
  await page.getByRole('search').getByRole('button', { name: '검색', exact: true }).click();
  await page.locator('.archive-results-v2[aria-busy="false"]').waitFor({ timeout: 30_000 });
  await expect(page.getByRole('status').getByText('근속기간 12년대', { exact: true })).toBeVisible();
  await expect(page.getByText('12년 용접 작업의 양측 어깨 부담 사건')).toBeVisible();
  // 필터는 「있다」가 아니라 「실제로 좁힌다」여야 한다.
  // 사업주 사건이 근로자 검색에 섞이면 비슷한 처지의 사례를 찾는 일이 오염된다.
  const archiveFilters = await page.evaluate(async () => {
    const base = await window.chiyu.request('archive', { dataset: 'public', mode: 'compact', limit: 1 });
    const worker = await window.chiyu.request('archive', { dataset: 'public', mode: 'compact', limit: 1, claimantType: 'worker' });
    const employer = await window.chiyu.request('archive', { dataset: 'public', mode: 'compact', limit: 1, claimantType: 'employer' });

    const started = Date.now();
    const oneIssue = await window.chiyu.request('archive', { dataset: 'public', mode: 'results', limit: 5, reasonCode: 'CAUSATION_NO' });
    const issueMs = Date.now() - started;
    // 쟁점을 둘 고르면 둘 다 가진 자료만 남아야 한다. 조건을 더했는데 넓어지면 필터가 아니다.
    const twoIssues = await window.chiyu.request('archive', { dataset: 'public', mode: 'compact', limit: 1, reasonCode: 'CAUSATION_NO,WORK_LOAD_NO' });

    return {
      total: base.total, worker: worker.total, employer: employer.total,
      claimantFacets: (base.facets.claimantTypes ?? []).map((row) => row.claimant_type),
      reasonIndexReady: base.facets.reasonIndexReady === true,
      reasonFacetCount: (base.facets.reasonCodes ?? []).length,
      oneIssueTotal: oneIssue.total, twoIssueTotal: twoIssues.total, issueMs,
      // 좁힌 결과가 정말 그 쟁점을 가졌는지 표본으로 확인한다.
      sampleHasCode: oneIssue.items.every((item) => (item.reason_codes ?? []).includes('CAUSATION_NO')),
      sampleHasSourceUrl: oneIssue.items.every((item) => Boolean(item.source_url)),
      sampleHasClaimant: oneIssue.items.every((item) => Boolean(item.claimant_type))
    };
  });

  const archiveProblems = [
    archiveFilters.worker >= archiveFilters.total ? `근로자 필터가 좁히지 못함 ${archiveFilters.worker}/${archiveFilters.total}` : '',
    archiveFilters.employer < 1 ? '사업주 사건을 구분하지 못함' : '',
    archiveFilters.worker + archiveFilters.employer > archiveFilters.total ? '청구인 구분 합이 전체를 넘음' : '',
    !archiveFilters.reasonIndexReady ? '판단 쟁점 색인이 없음' : '',
    archiveFilters.reasonFacetCount < 10 ? `쟁점 분류 ${archiveFilters.reasonFacetCount}종` : '',
    archiveFilters.oneIssueTotal < 1 ? '쟁점으로 좁힌 결과가 없음' : '',
    archiveFilters.twoIssueTotal >= archiveFilters.oneIssueTotal ? `쟁점을 더했는데 좁혀지지 않음 ${archiveFilters.twoIssueTotal} ≥ ${archiveFilters.oneIssueTotal}` : '',
    !archiveFilters.sampleHasCode ? '좁힌 결과에 그 쟁점이 없는 자료가 섞임' : '',
    !archiveFilters.sampleHasSourceUrl ? '원문 링크가 없는 자료가 섞임' : '',
    !archiveFilters.sampleHasClaimant ? '청구인 구분이 실려 오지 않음' : '',
    archiveFilters.issueMs > 3000 ? `쟁점 검색이 느림 ${archiveFilters.issueMs}ms` : ''
  ].filter(Boolean);
  if (archiveProblems.length) throw new Error(`UI_ARCHIVE_FILTER_FAILED:${JSON.stringify({ ...archiveFilters, archiveProblems })}`);

  await page.screenshot({ path: path.join(artifacts, '33-local-archive.png'), fullPage: true });

  await page.getByRole('navigation').getByRole('button', { name: '마케팅', exact: true }).click();
  await expect(page.getByRole('heading', { name: '마케팅', exact: true })).toBeVisible();
  await expect(page.getByText('암호화 정상', { exact: true })).toHaveCount(0);
  // 마케팅의 첫 화면은 「마케팅 요약」이다. 원장(문의·사건)에서 계산하므로 엔진이
  // 준비되기 전에도 떠야 한다 — 여기서 비면 사무소는 매일 아침 빈 화면을 본다.
  await expect(page.getByRole('heading', { name: '마케팅 요약', exact: true })).toBeVisible({ timeout: 60_000 });
  for (const label of ['새 문의', '착수', '유입 경로별 문의', '문의 → 착수', '경로별 성과']) {
    await expect(page.getByText(label, { exact: true }).first()).toBeVisible({ timeout: 30_000 });
  }
  // 퍼널은 단계가 포함 관계여야 한다. 뒤 단계가 앞보다 크면 전환율이 100%를 넘고
  // 그건 화면이 고장난 것으로 읽힌다.
  const funnelSteps = await page.locator('.mk-funnel-rows > div > b').allTextContents();
  const funnelValues = funnelSteps.map((text) => Number(text.replace(/[^\d]/g, '')));
  if (funnelValues.length !== 3) throw new Error(`UI_FUNNEL_STEPS:${funnelValues.length}`);
  for (let i = 1; i < funnelValues.length; i += 1) {
    if (funnelValues[i] > funnelValues[i - 1]) throw new Error(`UI_FUNNEL_NOT_MONOTONIC:${funnelValues.join('>')}`);
  }
  // 홈에서 가로 스크롤이 생기면 오른쪽 「오늘 정할 것」 칸이 잘린다.
  const homeOverflow = await page.locator('.mk-grid').evaluate((grid) => {
    const host = grid.closest('.content');
    return host ? Math.round(host.scrollWidth - host.clientWidth) : 0;
  });
  if (homeOverflow > 0) throw new Error(`UI_MARKETING_HOME_OVERFLOW:${homeOverflow}px`);

  const marketingPrimaryNav = page.getByRole('navigation', { name: '마케팅 주요 화면' });
  await marketingPrimaryNav.getByRole('button', { name: '지식iN·콘텐츠', exact: true }).click();
  const marketingFrame = page.frameLocator('.marketing-console-frame');
  await expect(marketingFrame.getByRole('tab', { name: '키워드 분석', exact: true })).toBeVisible({ timeout: 120_000 });
  await expect(marketingFrame.locator('.subtab[data-tab="knowledge"]')).toBeVisible();
  await expect(marketingFrame.locator('.subtab[data-tab="ads"]')).toBeVisible();
  await marketingFrame.locator('.subtab[data-tab="today"]').click();
  // 첫 화면은 「오늘」이다 — 결정 카드가 뜨는지, 그리고 자료 기준 시각이 박히는지 본다.
  await expect(marketingFrame.locator('.subtab[data-tab="today"]')).toBeVisible();
  await expect(marketingFrame.locator('#today-line')).not.toBeEmpty();
  // 자료 상태 띠. loading 에서 벗어나야 «자료가 언제 것인지» 를 말한 것이다.
  const band = marketingFrame.locator('#today-band');
  await expect(band).not.toHaveAttribute('data-mode', 'loading', { timeout: 30_000 });
  await expect(marketingFrame.locator('#today-stamp')).not.toBeEmpty();
  // 카드가 있으면 카드를, 없으면 «왜 없는지» 를 반드시 그린다. 빈 화면은 실패다.
  const deck = marketingFrame.locator('#today-cards .dcard, #today-cards .dcard-folded, #today-cards .today-empty');
  await expect(deck.first()).toBeVisible({ timeout: 30_000 });
  // 근거 칸도 마찬가지 — 값이 없으면 없다고 적혀 있어야 한다.
  await expect(marketingFrame.locator('#today-evidence')).not.toBeEmpty();
  // 「오늘」은 세로로만 스크롤한다. 가로로 밀리면 오른쪽 근거 칸이 잘린다.
  const todayOverflow = await marketingFrame.locator('#today-view').evaluate(
    (view) => Math.round(view.scrollWidth - view.clientWidth));
  if (todayOverflow > 0) throw new Error(`UI_TODAY_OVERFLOW:${todayOverflow}px`);
  // 카드 옵션은 엔진이 추천으로 표시한 칸만 채운다. 돈이 나가는 쪽을 앱이 권하는
  // 것처럼 보이지 않게 하려는 규칙이라, 한 카드 안에 채워진 칸이 둘이면 규칙이 깨진 것이다.
  const worstLead = await marketingFrame.locator('#today-cards').evaluate((host) => Math.max(0,
    ...[...host.querySelectorAll('.dcard')].map(
      (card) => card.querySelectorAll('.dcard-opt[data-lead="1"]').length)));
  if (worstLead > 1) throw new Error(`UI_TODAY_MULTIPLE_LEAD_OPTIONS:${worstLead}`);
  // 출처 배너는 분석·지식iN·성과 탭에서 뜬다(SOURCE_NOTICE_TABS). 첫 탭이 「오늘」로 바뀌었으므로
  // 그 배너를 확인하려면 분석 탭으로 옮겨야 한다. 「오늘」은 자체 데모 경고와 생성 시각을 갖는다.
  await marketingFrame.locator('.subtab[data-tab="analysis"]').click();
  await expect(marketingFrame.getByText('예시 데이터는 표시하지 않습니다.', { exact: false })).toBeVisible();
  // 표가 넘쳐 열이 밖으로 밀려나면 채널·괴리를 볼 수 없다. 열 폭 합과 min-width 가 어긋나면 여기서 걸린다.
  const keywordTable = marketingFrame.locator('.keyword-table');
  await expect(keywordTable).toBeVisible({ timeout: 30_000 });
  const tableOverflow = await keywordTable.evaluate((table) => {
    const wrap = table.closest('.table-scroll');
    return wrap ? Math.round(table.scrollWidth - wrap.clientWidth) : 0;
  });
  if (tableOverflow > 0) throw new Error(`UI_KEYWORD_TABLE_OVERFLOW:${tableOverflow}px`);
  // 팀이 만든 1페이지 요금표·지식iN·기기별 보기·성과 추세는 콘솔이 아니라 분석 리포트에 있다.
  // 리포트를 화면에 걸어 두지 않으면 그 기능들이 만들어져 있어도 대표님에게 닿지 않는다.
  await page.getByRole('button', { name: '분석 리포트', exact: true }).click();
  const reportFrame = page.frameLocator('.marketing-console-frame');
  await expect(reportFrame.locator('body')).toBeVisible({ timeout: 120_000 });
  const frameInfo = await page.evaluate(() => [...document.querySelectorAll('.marketing-console-frame')].map((node) => node.getAttribute('src')));
  const reportText = await reportFrame.locator('body').textContent({ timeout: 120_000 }).catch((error) => `읽지 못함:${error.message.slice(0, 60)}`);
  const reportSections = ['1페이지 요금표', '지식iN', '기기별', '진입갭', '광고 관리'];
  const missingSections = reportText.startsWith('읽지 못함')
    ? [reportText]
    : reportSections.filter((section) => !reportText.includes(section));
  // 아직 한 번도 돌리지 않은 상태라면 「무엇을 해야 생기는지」가 대신 떠야 한다. 빈 화면은 안 된다.
  const reportReady = !reportText.startsWith('읽지 못함') && (missingSections.length === 0 || reportText.includes('아직 만들지 않았습니다'));
  if (!reportReady) throw new Error(`UI_MARKETING_REPORT_MISSING:${missingSections.join(',')} :: 틀 ${JSON.stringify(frameInfo)} :: 길이 ${reportText.length} :: ${reportText.replace(/s+/g,' ').slice(0,220)}`);
  await page.screenshot({ path: path.join(artifacts, '34-marketing-report.png') });

  await page.getByRole('button', { name: 'API 설정', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'API 연동 설정', exact: true })).toBeVisible();
  await expect(page.getByText('미설정', { exact: true }).first()).toBeVisible();
  const marketingPresentation = await page.evaluate(() => {
    const fieldset = document.querySelector('.marketing-settings-form fieldset');
    const fields = document.querySelector('.marketing-settings-form fieldset > div');
    const actions = document.querySelector('.marketing-topbar-actions');
    const utilities = document.querySelector('.marketing-utility-nav');
    return {
      fieldsetTop: fieldset ? getComputedStyle(fieldset).borderTopWidth : 'missing',
      fieldLayout: fields ? getComputedStyle(fields).display : 'missing',
      actionLayout: actions ? getComputedStyle(actions).display : 'missing',
      utilityLayout: utilities ? getComputedStyle(utilities).display : 'missing'
    };
  });
  if (marketingPresentation.fieldsetTop !== '0px' || marketingPresentation.fieldLayout !== 'grid' || marketingPresentation.actionLayout !== 'missing' || marketingPresentation.utilityLayout !== 'flex') {
    throw new Error(`UI_MARKETING_PRESENTATION_BROKEN:${JSON.stringify(marketingPresentation)}`);
  }
  await page.screenshot({ path: path.join(artifacts, '34-marketing-settings.png'), fullPage: true });

  await page.getByRole('navigation').getByRole('button', { name: '설정', exact: true }).click();
  await expect(page.getByRole('heading', { name: '설정', exact: true })).toBeVisible();
  await expect(page.getByText('149,008건')).toBeVisible();
  // 양식을 고쳤으면 사건 화면이 그 양식으로 열려야 한다. 저장만 되고 화면이 그대로면 고친 의미가 없다.
  await expect(page.getByRole('heading', { name: '사건 양식', exact: true })).toBeVisible({ timeout: 20_000 });
  const template = await page.evaluate(async (caseId) => {
    const before = await window.chiyu.request('formTemplates', { diseaseId: 'msk' });
    const target = before.selected.fields.find((row) => row.label === '부위');
    const hideTarget = before.selected.fields.find((row) => row.label === '관할 지사');
    const rrn = before.selected.fields.find((row) => row.protectedField);
    // 이름 바꾸기 · 폭 넓히기 · 숨기기 · 새 칸 만들기를 한 번에 저장한다.
    const edited = before.selected.fields.map((row) => ({
      fieldKey: row.fieldKey, label: row.fieldKey === target.fieldKey ? '재해 부위(수정본)' : row.label,
      width: row.fieldKey === target.fieldKey ? 4 : row.width,
      hidden: row.fieldKey === hideTarget.fieldKey, type: row.type, group: row.group
    }));
    edited.push({ fieldKey: 'office.probe', label: '현장 방문일', width: 2, hidden: false, type: 'date', group: '사무소 추가' });
    await window.chiyu.request('saveFormTemplate', { diseaseId: 'msk', fields: edited });

    const detail = await window.chiyu.request('caseDetail', { id: caseId });
    const formFields = detail.form?.definition?.fields ?? [];
    const renamed = formFields.find((row) => row.label === '재해 부위(수정본)');
    // 보호 등급 칸의 이름 변경은 거부되어야 한다.
    const protectedAttempt = await window.chiyu.request('saveFormTemplate', {
      diseaseId: 'msk',
      fields: [{ fieldKey: rrn.fieldKey, label: '바꾼주민번호', width: 1, hidden: false }]
    });
    const after = await window.chiyu.request('formTemplates', {});
    await window.chiyu.request('resetFormTemplate', { diseaseId: 'msk' });
    const restored = await window.chiyu.request('caseDetail', { id: caseId });

    return {
      renamedWidth: renamed?.width ?? null,
      hiddenGone: !formFields.some((row) => row.fieldKey === hideTarget.fieldKey),
      addedPresent: formFields.some((row) => row.fieldKey === 'office.probe'),
      protectedCode: protectedAttempt?.__chiyuError?.code ?? 'ALLOWED',
      customizedListed: (after.templates ?? []).some((row) => row.diseaseId === 'msk' && row.customized),
      restoredLabel: (restored.form?.definition?.fields ?? []).some((row) => row.label === '부위'),
      restoredNoExtra: !(restored.form?.definition?.fields ?? []).some((row) => row.fieldKey === 'office.probe')
    };
  }, seeded.caseId);
  const templateProblems = [
    template.renamedWidth !== 4 ? `칸 이름·폭 수정이 사건 화면에 오지 않음(${template.renamedWidth})` : '',
    !template.hiddenGone ? '숨긴 칸이 사건 화면에 그대로 있음' : '',
    !template.addedPresent ? '새로 만든 칸이 사건 화면에 오지 않음' : '',
    template.protectedCode !== 'PROTECTED_FIELD' ? `보호 등급 칸 이름 변경이 막히지 않음(${template.protectedCode})` : '',
    !template.customizedListed ? '수정 사실이 목록에 표시되지 않음' : '',
    !template.restoredLabel || !template.restoredNoExtra ? '기본값으로 되돌리기가 원상복구하지 못함' : ''
  ].filter(Boolean);
  if (templateProblems.length) throw new Error(`UI_FORM_TEMPLATE_FAILED:${JSON.stringify({ ...template, templateProblems })}`);

  // 저장된 값이 4 인 것과 화면에서 실제로 넓어진 것은 다르다. field-w1~4 클래스를 받는
  // CSS 가 아예 없어, 값은 저장되는데 칸 크기는 그대로였던 적이 있다(2026-09-04 독립 검수).
  // 그래서 사건 화면을 실제로 열고 두 칸의 픽셀 폭을 재서 대조한다.
  await page.evaluate(async () => {
    const list = await window.chiyu.request('formTemplates', { diseaseId: 'msk' });
    // 보호 등급 칸은 사건 화면에 그려지지 않는다. 그것을 고르면 잴 대상이 없다.
    const wideKey = list.selected.fields.find((row) => !row.protectedField)?.fieldKey;
    const fields = list.selected.fields.map((row) => ({
      fieldKey: row.fieldKey, label: row.label, type: row.type, group: row.group,
      hidden: false, width: row.fieldKey === wideKey ? 4 : 1
    }));
    await window.chiyu.request('saveFormTemplate', { diseaseId: 'msk', fields });
  });
  await page.getByRole('navigation').getByRole('button', { name: '사건 운영', exact: true }).click();
  await page.getByRole('heading', { name: '착수 사건·진행 현황', exact: true }).waitFor({ timeout: 20_000 });
  await page.locator('.case-data-row').first().click();
  await page.locator('.field-grid').first().waitFor({ timeout: 20_000 });
  const widthCheck = await page.evaluate(() => {
    const wide = document.querySelector('.field-grid > .field-w4');
    const narrow = document.querySelector('.field-grid > .field-w1');
    if (!wide || !narrow) return { measured: false, wide: Boolean(wide), narrow: Boolean(narrow) };
    const w = wide.getBoundingClientRect().width, n = narrow.getBoundingClientRect().width;
    return { measured: true, ratio: Math.round((w / Math.max(1, n)) * 10) / 10 };
  });
  await page.evaluate(() => window.chiyu.request('resetFormTemplate', { diseaseId: 'msk' }));
  // 뒤 단계가 다른 화면을 기대하므로 원래 자리로 돌려놓는다.
  await page.getByRole('navigation').getByRole('button', { name: '설정', exact: true }).click();
  await page.getByRole('heading', { name: '설정', exact: true }).waitFor({ timeout: 20_000 });

  if (!widthCheck.measured) throw new Error(`UI_FORM_WIDTH_UNMEASURED:${JSON.stringify(widthCheck)} — 넓은 칸/좁은 칸을 화면에서 찾지 못해 확인할 수 없었습니다`);
  if (widthCheck.ratio < 1.5) throw new Error(`UI_FORM_WIDTH_NOT_APPLIED:4칸으로 지정했는데 1칸의 ${widthCheck.ratio}배에 그칩니다 — field-w 규칙을 확인하십시오`);
  console.log(`  양식 칸 너비: 4칸이 1칸의 ${widthCheck.ratio}배`);

  // 권한 화면은 「되는 것」보다 「막히는 것」이 중요하다.
  // 운영자를 지울 수 있거나 지금 쓰는 컴퓨터를 차단할 수 있으면 사무소가 자기 문을 잠근다.
  await expect(page.getByRole('heading', { name: '사용자·프로그램', exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('heading', { name: '연결된 프로그램', exact: true })).toBeVisible();
  const settingsPresentation = await page.evaluate(() => {
    const panelHead = document.querySelector('.access-panel > header');
    const picker = document.querySelector('.template-picker');
    const table = document.querySelector('.access-table');
    return {
      panelHead: panelHead ? getComputedStyle(panelHead).display : 'missing',
      picker: picker ? getComputedStyle(picker).display : 'missing',
      table: table ? getComputedStyle(table).display : 'missing'
    };
  });
  if (settingsPresentation.panelHead !== 'flex' || settingsPresentation.picker !== 'grid' || settingsPresentation.table !== 'table') {
    throw new Error(`UI_SETTINGS_PRESENTATION_BROKEN:${JSON.stringify(settingsPresentation)}`);
  }
  const access = await page.evaluate(async () => {
    const before = await window.chiyu.request('accessOverview');
    const added = await window.chiyu.request('saveUser', { displayName: '검증직원', role: 'staff', memo: '화면 검증용' });
    const afterAdd = await window.chiyu.request('accessOverview');
    const ownerId = before.users.find((row) => row.role === 'owner')?.userId;
    const attempt = async (operation, payload) => {
      const result = await window.chiyu.request(operation, payload);
      return result?.__chiyuError?.code ?? 'ALLOWED';
    };
    const ownerDelete = await attempt('removeUser', { userId: ownerId });
    const ownerEdit = await attempt('saveUser', { userId: ownerId, displayName: '바꾼이름', role: 'staff' });
    const selfBlock = await attempt('setDeviceStatus', { deviceId: 'local-computer', status: 'blocked' });
    const selfRemove = await attempt('removeDevice', { deviceId: 'local-computer' });
    await window.chiyu.request('removeUser', { userId: added.userId });
    const afterRemove = await window.chiyu.request('accessOverview');
    return {
      userCountBefore: before.users.length, userCountAfterAdd: afterAdd.users.length, userCountAfterRemove: afterRemove.users.length,
      ownerDelete, ownerEdit, selfBlock, selfRemove,
      deviceCount: before.devices.length,
      thisComputerAllowed: before.devices.some((row) => row.isThisComputer && row.status === 'allowed'),
      remoteDisclosed: before.remoteAccess?.enabled === false && Boolean(before.remoteAccess?.reason)
    };
  });
  const accessProblems = [
    access.userCountAfterAdd !== access.userCountBefore + 1 ? '사용자 추가가 반영되지 않음' : '',
    access.userCountAfterRemove !== access.userCountBefore ? '사용자 삭제가 반영되지 않음' : '',
    access.ownerDelete !== 'OWNER_PROTECTED' ? `운영자 삭제가 막히지 않음(${access.ownerDelete})` : '',
    access.ownerEdit !== 'OWNER_PROTECTED' ? `운영자 역할 변경이 막히지 않음(${access.ownerEdit})` : '',
    access.selfBlock !== 'SELF_BLOCK_REFUSED' ? `사용 중인 컴퓨터 차단이 막히지 않음(${access.selfBlock})` : '',
    access.selfRemove !== 'SELF_REMOVE_REFUSED' ? `사용 중인 컴퓨터 삭제가 막히지 않음(${access.selfRemove})` : '',
    !access.thisComputerAllowed ? '이 컴퓨터가 허용 상태로 등록되지 않음' : '',
    !access.remoteDisclosed ? '다른 컴퓨터가 아직 붙을 수 없다는 사실을 알리지 않음' : ''
  ].filter(Boolean);
  if (accessProblems.length) throw new Error(`UI_ACCESS_CONTROL_FAILED:${JSON.stringify({ ...access, accessProblems })}`);

  await page.getByRole('button', { name: '지금 백업', exact: true }).click();
  await expect(page.getByText(/백업을 저장했습니다/)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('외부 업무 서버 없음')).toBeVisible();
  await page.screenshot({ path: path.join(artifacts, '35-local-data-management.png'), fullPage: true });

  const pid = application.process().pid;
  const probe = await runFile('powershell.exe', ['-NoProfile', '-Command', `$items=Get-NetTCPConnection -OwningProcess ${pid} -State Listen -ErrorAction SilentlyContinue; @($items | Select-Object -ExpandProperty LocalPort) -join ','`]);
  const listeningPorts = probe.stdout.trim();
  if (listeningPorts.split(',').includes('43100') || listeningPorts.split(',').includes('55439')) throw new Error(`LOCAL_APP_OPENED_SERVER_PORT:${listeningPorts}`);
  process.stdout.write(`${JSON.stringify({ runtime: packagedExecutable ? 'installer-extracted' : 'development', coreNavigation: 'ok', inquiryToCase: 'ok', calendar: 'ok', calendarWidget: '달이동·날짜선택·화살표:ok', inquiryIntake: '경로세부·접수날짜·기타유형:ok', publicArchive: 149008, publicTenureSearch: '35년:ok', diseaseTenureRegression: '서울남부-2021 판정 제 1371호:18년 10개월:ok', officeArchive: 1, officeTenureSearch: '12년:ok', caseWorkbook: `추출→삽입 ${workbook.createdCount}건·중복차단 ${workbook.duplicateSkipped}건·값유실 0·분석용 개인정보열 ${workbook.analysisIdentity.length}`, archiveFilters: `근로자 ${archiveFilters.worker.toLocaleString('ko-KR')}·사업주 ${archiveFilters.employer.toLocaleString('ko-KR')}/전체 ${archiveFilters.total.toLocaleString('ko-KR')} · 쟁점 ${archiveFilters.reasonFacetCount}종 ${archiveFilters.issueMs}ms · 쟁점2개 ${archiveFilters.twoIssueTotal.toLocaleString('ko-KR')}<${archiveFilters.oneIssueTotal.toLocaleString('ko-KR')}`, marketingConsole: 'embedded-live-only:ok', marketingReport: reportText.startsWith('읽지 못함') ? reportText : (reportText.includes('아직 만들지 않았습니다') ? '미생성 안내:ok' : `${reportSections.length}개 절:ok`), marketingSettings: 'windows-secure-storage:ok', backup: 'ok', formTemplate: '이름·폭·숨김·추가 반영·보호칸 거부·되돌리기:ok', accessControl: `사용자 ${access.userCountBefore}·프로그램 ${access.deviceCount}·운영자보호·자기차단거부:ok`, listeningPorts: listeningPorts || 'none', screenshots: ['31-local-cases.png', '32-local-calendar.png', '33-public-disease-tenure.png', '33-local-archive.png', '34-marketing-settings.png', '35-local-data-management.png'] })}\n`);
} catch (error) {
  withPageErrors(error);
} finally {
  await application.close();
  const resolved = path.resolve(root); const prefix = path.resolve(tmpdir()) + path.sep;
  if (!resolved.startsWith(prefix) || !path.basename(resolved).startsWith('chiyu-local-ui-')) throw new Error(`UNSAFE_TEMP_PATH:${resolved}`);
  await rm(resolved, { recursive: true, force: true });
}
