import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';

const output = resolve('artifacts/ui');
await mkdir(output, { recursive: true });
const browser = await chromium.launch();

async function desktop(role, name, action, fullPage = true) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await page.addInitScript((value) => localStorage.setItem('chiyu.demo.role', value), role);
  await page.goto('http://127.0.0.1:43110');
  await page.waitForLoadState('networkidle');
  if (action) await action(page);
  await page.screenshot({ path: resolve(output, name), fullPage });
  await context.close();
}

await desktop('owner', '01-owner-today.png');
await desktop('owner', '02-owner-marketing.png', async (page) => {
  await page.getByRole('navigation').getByRole('button', { name: '마케팅 작업실' }).click();
  await page.getByRole('heading', { name: '마케팅 작업실', exact: true }).waitFor();
});
await desktop('owner', '03-owner-security.png', async (page) => {
  await page.getByRole('button', { name: '계정·기기 관리' }).click();
  await page.getByRole('heading', { name: '계정·기기 안전센터' }).waitFor();
});
await desktop('owner', '07-owner-banners.png', async (page) => {
  await page.getByRole('navigation').getByRole('button', { name: '마케팅 작업실' }).click();
  await page.getByRole('button', { name: '현수막 지도' }).click();
  await page.getByRole('heading', { name: '현수막 위치 찾기' }).waitFor();
  await page.locator('.vworld-map').waitFor();
  await page.waitForTimeout(2500);
});
await desktop('owner', '08-owner-news.png', async (page) => {
  await page.getByRole('navigation').getByRole('button', { name: '마케팅 작업실' }).click();
  await page.getByRole('button', { name: '뉴스·오늘 글감' }).click();
  await page.getByRole('heading', { name: '뉴스사·기관과 키워드 검색' }).waitFor();
});
await desktop('owner', '11-owner-archive-search.png', async (page) => {
  await page.getByRole('button', { name: '판례·판정 아카이브' }).click();
  await page.getByRole('heading', { name: '산재 판단자료 아카이브', exact: true }).waitFor({timeout:30_000});
  await page.locator('.archive-research-shell').waitFor({timeout:30_000});
  await page.locator('.archive-results-v2[aria-busy="false"]').waitFor({timeout:60_000});
});
await desktop('owner', '13-owner-public-case.png', async (page) => {
  await page.getByRole('button', { name: '판례·판정 아카이브' }).click();
  await page.getByRole('button', { name: /공공데이터/ }).click();
  await page.getByRole('heading', { name: '산재 판단자료 아카이브', exact: true }).waitFor({timeout:30_000});
  await page.getByLabel('판단자료 통합검색').fill('2024두53307');
  await page.getByRole('search').getByRole('button', { name: '검색', exact: true }).click();
  await page.locator('.archive-results-v2[aria-busy="false"]').waitFor({timeout:60_000});
  await page.locator('.archive-result-list-v2 > button').first().click();
});
await desktop('owner', '09-owner-archive-analysis.png', async (page) => {
  await page.getByRole('button', { name: '판례·판정 아카이브' }).click();
  await page.getByRole('heading', { name: '산재 판단자료 아카이브' }).waitFor({timeout:30_000});
});
await desktop('owner', '10-owner-revenue.png', async (page) => {
  await page.getByRole('button', { name: '매출·수납' }).click();
  await page.getByRole('heading', { name: '매출·수납' }).waitFor();
});
await desktop('owner', '14-owner-case-progress.png', async (page) => {
  await page.getByRole('button', { name: '사건 운영' }).click();
  await page.getByRole('heading', { name: '착수 사건·진행 현황' }).waitFor();
  await page.locator('.case-flow-overview').waitFor();
});
await desktop('owner', '16-owner-case-outcome-summary.png', async (page) => {
  await page.getByRole('button', { name: '사건 운영' }).click();
  const row = page.getByRole('row').filter({ hasText: '회전근개 파열 업무상 질병' });
  await row.getByRole('cell').first().click();
  await page.getByRole('heading', { name: '결과 가능성 검토' }).waitFor();
  await page.locator('.outcome-assessment').scrollIntoViewIfNeeded();
  await page.waitForTimeout(150);
}, false);
await desktop('owner', '17-owner-case-outcome-drawer.png', async (page) => {
  await page.getByRole('button', { name: '사건 운영' }).click();
  const row = page.getByRole('row').filter({ hasText: '회전근개 파열 업무상 질병' });
  await row.getByRole('cell').first().click();
  await page.getByRole('heading', { name: '결과 가능성 검토' }).waitFor();
  await page.getByRole('button', { name: /개 판단 근거 보기/ }).click();
  await page.getByRole('dialog', { name: '결과 가능성 상세 검토' }).waitFor();
  await page.waitForTimeout(220);
}, false);
await desktop('staff', '04-staff-cases.png', async (page) => {
  await page.getByRole('button', { name: '사건 운영' }).click();
  await page.getByRole('heading', { name: '착수 사건·진행 현황' }).waitFor();
});
await desktop('pending', '05-pending-device.png');

const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
const mobilePage = await mobile.newPage();
await mobilePage.addInitScript(() => localStorage.setItem('chiyu.demo.role', 'owner'));
await mobilePage.goto('http://127.0.0.1:43110');
await mobilePage.getByRole('button', { name: '메뉴 열기' }).click();
await mobilePage.getByRole('button', { name: '판례·판정 아카이브' }).click();
await mobilePage.getByRole('heading', { name: '산재 판단자료 아카이브' }).waitFor();
await mobilePage.locator('.archive-results-v2[aria-busy="false"]').waitFor({timeout:60_000});
await mobilePage.screenshot({ path: resolve(output, '06-mobile-archive.png'), fullPage: true });
await mobile.close();

const mobileCases = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
const mobileCasesPage = await mobileCases.newPage();
await mobileCasesPage.addInitScript(() => localStorage.setItem('chiyu.demo.role', 'owner'));
await mobileCasesPage.goto('http://127.0.0.1:43110');
await mobileCasesPage.getByRole('button', { name: '메뉴 열기' }).click();
await mobileCasesPage.getByRole('button', { name: '사건 운영' }).click();
await mobileCasesPage.getByRole('heading', { name: '착수 사건·진행 현황' }).waitFor();
await mobileCasesPage.locator('.case-flow-overview').waitFor();
await mobileCasesPage.locator('.sidebar:not(.open)').waitFor();
await mobileCasesPage.waitForTimeout(250);
await mobileCasesPage.screenshot({ path: resolve(output, '15-mobile-case-progress.png'), fullPage: true });
await mobileCases.close();

const mobileOutcome = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
const mobileOutcomePage = await mobileOutcome.newPage();
await mobileOutcomePage.addInitScript(() => localStorage.setItem('chiyu.demo.role', 'owner'));
await mobileOutcomePage.goto('http://127.0.0.1:43110');
await mobileOutcomePage.getByRole('button', { name: '메뉴 열기' }).click();
await mobileOutcomePage.getByRole('button', { name: '사건 운영' }).click();
const mobileOutcomeRow = mobileOutcomePage.getByRole('row').filter({ hasText: '회전근개 파열 업무상 질병' });
await mobileOutcomeRow.getByRole('cell').first().click();
await mobileOutcomePage.getByRole('heading', { name: '결과 가능성 검토' }).waitFor();
await mobileOutcomePage.getByRole('button', { name: /개 판단 근거 보기/ }).click();
await mobileOutcomePage.getByRole('dialog', { name: '결과 가능성 상세 검토' }).waitFor();
await mobileOutcomePage.waitForTimeout(220);
await mobileOutcomePage.screenshot({ path: resolve(output, '18-mobile-case-outcome-drawer.png'), fullPage: false });
await mobileOutcome.close();
await browser.close();

console.log(`UI captures written to ${output}`);
