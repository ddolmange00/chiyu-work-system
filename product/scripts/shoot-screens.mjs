// 9개 화면을 한 번에 찍는다. 화면을 고칠 때마다 눈으로 확인하려면 매번 같은 조건이어야 한다.
//
// 촬영본은 임시 금고를 새로 만들어 같은 시연 자료를 태운다. 열어 둔 앱(pnpm app:demo)의
// 금고를 건드리지 않으므로 보고 계신 창이 그대로 남는다.
//
//   pnpm shoot                 전체 9화면
//   pnpm shoot today cases     지정한 화면만
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { _electron as electron } from '@playwright/test';

const productRoot = path.resolve('.');
const desktopRoot = path.join(productRoot, 'apps', 'desktop');

// 화면 이름 → [사이드바 메뉴, 기다릴 제목]
const SCREENS = {
  today: ['오늘 할 일', '오늘 할 일', { full: true }],
  consultations: ['문의·상담', '문의·상담'],
  cases: ['사건 운영', '착수 사건·진행 현황'],
  deadlines: ['기한·일정', '기한·일정'],
  archive: ['아카이브', '산재 판단자료 아카이브'],
  ai: ['AI 질문', null],
  marketing: ['마케팅', null, { settle: 40_000, until: '마케팅 엔진을 준비하고 있습니다', frame: 'http://127.0.0.1:' }],
  analytics: ['경영 분석', null],
  settings: ['설정', '설정'],
  // 사건 상세는 메뉴가 없다. 원장에서 한 건을 열어야 진행 띠·약정·서식 패널이 보인다.
  // 화면이 한 창보다 길다. 한 창씩 내리며 case.png·case-2.png… 로 나눠 찍는다(아래 full 처리).
  case: ['사건 운영', '착수 사건·진행 현황', {
    full: true,
    open: async (page) => {
      await page.getByRole('button', { name: /상세 열기/ }).first().click();
      await page.getByRole('button', { name: '수정', exact: true }).waitFor({ timeout: 20_000 });
      await page.waitForTimeout(1200);
    }
  }],
  'today-folded': ['오늘 할 일', '오늘 할 일', { fold: true }]
};

const wanted = process.argv.slice(2).filter((name) => name in SCREENS);
const targets = wanted.length ? wanted : Object.keys(SCREENS);

// 금고를 복사할 수는 없다 — 열쇠가 Windows 보안 저장소로 봉인돼 있어 다른 폴더에서 풀리지 않는다.
// 그래서 촬영본은 자기 금고를 새로 만들고 같은 시연 자료를 태운다(open-demo-app 과 같은 절차).
const scratch = await mkdtemp(path.join(tmpdir(), 'chiyu-shoot-'));
await mkdir(path.join(scratch, 'user-data'), { recursive: true });
await mkdir(path.join(scratch, 'documents'), { recursive: true });
const outDir = path.join(productRoot, 'artifacts', 'screens');
await mkdir(outDir, { recursive: true });

const application = await electron.launch({
  executablePath: path.join(desktopRoot, 'node_modules', 'electron', 'dist', 'electron.exe'),
  args: [desktopRoot],
  env: {
    ...process.env, APP_ENV: 'production', CHIIYU_TEST_MODE: '1',
    CHIIYU_TEST_USER_DATA_DIR: path.join(scratch, 'user-data'),
    CHIIYU_TEST_DOCUMENTS_DIR: path.join(scratch, 'documents'),
    CHIIYU_PUBLIC_ARCHIVE_PATH: path.join(productRoot, '.runtime', 'local', 'public-archive.sqlite3'),
    ELECTRON_DISABLE_SECURITY_WARNINGS: '1'
  }
});

const first = await application.firstWindow();
const page = first.url().startsWith('data:')
  ? await application.waitForEvent('window', { predicate: (w) => w !== first, timeout: 30_000 })
  : first;

const problems = [];
// 실제로 찍은 장수를 센다. 긴 화면은 한 화면이 여러 장이 된다.
let shotCount = 0;
page.on('pageerror', (error) => problems.push(`화면 오류: ${String(error?.message ?? error)}`));
page.on('console', (message) => { if (message.type() === 'error') problems.push(`콘솔: ${message.text()}`); });

// 노무사님 책상의 실제 화면 크기에 맞춘다. 좁은 창에서만 보이는 문제는 따로 확인한다.
await page.setViewportSize({ width: 1600, height: 950 });

const { seedDemoVault } = await import(pathToFileURL(path.join(productRoot, 'scripts', 'lib', 'seed-demo-vault.mjs')).href);
console.log('시연 자료를 만드는 중입니다…');
await seedDemoVault(page);
await page.waitForSelector('.app, .connection-gate, .boot', { timeout: 60_000 }).catch(() => {});
if (!(await page.locator('.app').count())) {
  const shown = (await page.textContent('body').catch(() => '')) ?? '';
  console.error('앱 화면이 뜨지 않았습니다. 지금 보이는 것:');
  console.error('  ' + shown.replace(/s+/g, ' ').trim().slice(0, 400));
  await application.close();
  process.exit(1);
}
await page.waitForTimeout(800);

for (const name of targets) {
  const [menu, heading, options] = SCREENS[name];
  const button = page.getByRole('navigation').getByRole('button', { name: menu, exact: true });
  if (!(await button.count())) { problems.push(`${name}: 메뉴 「${menu}」 없음`); continue; }
  await button.click();
  if (heading) {
    await page.getByRole('heading', { name: heading, exact: true }).waitFor({ timeout: 20_000 }).catch(() => problems.push(`${name}: 제목 「${heading}」 안 나타남`));
  }
  // 「준비 중」 문구가 사라질 때까지 기다린다. 그 화면을 찍으면 아무것도 판단할 수 없다.
  if (options?.until) {
    const deadline = Date.now() + (options.settle ?? 20_000);
    while (Date.now() < deadline && (await page.getByText(options.until, { exact: false }).count())) {
      await page.waitForTimeout(1000);
    }
    if (await page.getByText(options.until, { exact: false }).count()) {
      problems.push(`${name}: 「${options.until}」에서 더 진행되지 않았습니다`);
    }
  }
  // 마케팅 화면은 내용이 iframe 안에 있다. 「준비 완료」가 떠도 그 안이 아직 비어 있을 수 있어,
  // 그때 찍으면 흰 화면만 남는다. 프레임에 글자가 들어올 때까지 기다린다.
  if (options?.frame) {
    const deadline = Date.now() + (options.settle ?? 20_000);
    let filled = false;
    while (Date.now() < deadline && !filled) {
      const inner = page.frames().find((candidate) => candidate.url().startsWith(options.frame));
      const text = inner ? ((await inner.textContent('body').catch(() => '')) ?? '').trim() : '';
      filled = text.length > 40;
      if (!filled) await page.waitForTimeout(1000);
    }
    if (!filled) problems.push(`${name}: 화면 속 프레임이 채워지지 않았습니다`);
  }
  if (options?.open) {
    try { await options.open(page); }
    catch (error) { problems.push(`${name}: 화면을 여는 중 멈춤 — ${String(error?.message ?? error).split('\n')[0]}`); continue; }
  }
  if (options?.fold) { await page.keyboard.press('Control+b'); await page.waitForTimeout(500); }
  await page.waitForTimeout(700);
  // 돌아가는 표시(스피너)가 있으면 촬영이 안정될 때까지 기다리다 멈춘다. 애니메이션을 세우고 찍는다.
  // 한 장이 실패해도 나머지는 찍어야 한다 — 전부 다시 돌리는 비용이 크다.
  try {
    // 스크롤은 창이 아니라 안쪽 통(.content)에서 일어난다. 그래서 page 의 fullPage 도,
    // 그 통의 요소 촬영도 한 창까지만 나온다(2026-09-08 실측: 5,164px 중 874px).
    // 통 안에는 감쌀 요소 하나가 없으므로(header·본문·대화상자 3형제) 한 창씩 내리며 나눠 찍는다.
    if (options?.full) {
      const box = page.locator('.content').first();
      const total = await box.evaluate((el) => el.scrollHeight);
      const step = await box.evaluate((el) => el.clientHeight);
      let part = 0;
      for (let top = 0; top < total; top += step) {
        await box.evaluate((el, y) => { el.scrollTop = y; }, top);
        await page.waitForTimeout(300);
        await page.screenshot({ path: path.join(outDir, part ? `${name}-${part + 1}.png` : `${name}.png`), animations: 'disabled', timeout: 20_000 });
        part += 1; shotCount += 1;
      }
      await box.evaluate((el) => { el.scrollTop = 0; });
      console.log(`  ${name}.png 외 ${part - 1}장 (전체 ${total}px)`);
    } else {
      await page.screenshot({ path: path.join(outDir, `${name}.png`), animations: 'disabled', timeout: 15_000 });
      console.log(`  ${name}.png`);
      shotCount += 1;
    }
  } catch (error) {
    problems.push(`${name}: 촬영 실패 — ${String(error?.message ?? error).split('\n')[0]}`);
  }
  // 접은 채로 두면 다음 화면에서 메뉴를 이름으로 찾지 못한다(아이콘만 남는다). 원래대로 편다.
  if (options?.fold) { await page.keyboard.press('Control+b'); await page.waitForTimeout(400); }
}

await application.close();
await rm(scratch, { recursive: true, force: true }).catch(() => {});

console.log(`\n${shotCount}장을 ${outDir} 에 저장했습니다.`);
if (problems.length) {
  console.log(`\n확인할 것 ${problems.length}건:`);
  for (const line of [...new Set(problems)].slice(0, 8)) console.log(`  ${line}`);
}
