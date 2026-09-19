// 미리보기 한 장이 진짜 브라우저에서 뜨는지 확인한다. 파일이 생긴 것과 열리는 것은 다르다.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, expect } from '@playwright/test';

const file = path.join(path.resolve('.'), 'artifacts', 'chiyu-screen-preview.html');
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errors = [];
page.on('pageerror', (error) => errors.push(String(error?.message ?? error)));
page.on('console', (message) => { if (message.type() === 'error') errors.push(`console: ${message.text()}`); });

await page.goto(pathToFileURL(file).href);
await expect(page.getByRole('heading', { name: '오늘 할 일', exact: true })).toBeVisible({ timeout: 30_000 });

const screens = [
  ['문의·상담', '문의·상담'], ['사건 운영', '착수 사건·진행 현황'], ['기한·일정', '기한·일정'],
  ['아카이브', '산재 판단자료 아카이브'], ['마케팅', '마케팅'], ['경영 분석', null], ['설정', '설정']
];
const shown = [];
for (const [menu, heading] of screens) {
  const button = page.getByRole('navigation').getByRole('button', { name: menu, exact: true });
  if (!(await button.count())) { shown.push(`${menu}: 메뉴 없음`); continue; }
  await button.click();
  await page.waitForTimeout(500);
  if (heading) {
    const ok = await page.getByRole('heading', { name: heading, exact: true }).count();
    shown.push(`${menu}: ${ok ? '열림' : '★ 제목 못 찾음'}`);
  } else shown.push(`${menu}: 열림`);
}

// 글꼴이 실제로 실렸는지. 맑은 고딕으로 떨어지면 미리보기의 뜻이 없다.
const font = await page.evaluate(async () => { await document.fonts.ready;
  return [...document.fonts].map((f) => `${f.family}:${f.status}`).join(', '); });

await page.keyboard.press('Control+5');
const archiveAfterKey = await page.getByRole('heading', { name: '산재 판단자료 아카이브', exact: true }).count();

await browser.close();
console.log(shown.map((line) => `  ${line}`).join('\n'));
console.log(`  글꼴: ${font || '(없음)'}`);
console.log(`  Ctrl+5 단축키: ${archiveAfterKey ? '동작' : '★ 안 됨'}`);
if (errors.length) { console.log(`\n화면 오류 ${errors.length}건:`); for (const e of [...new Set(errors)].slice(0, 6)) console.log(`  ${e}`); }
const failed = shown.some((l) => l.includes('★')) || !archiveAfterKey || !/Pretendard[^,]*loaded/.test(font);
if (failed) { console.error('\n미리보기가 온전히 뜨지 않습니다.'); process.exit(1); }
console.log('\n미리보기가 브라우저에서 정상입니다.');
