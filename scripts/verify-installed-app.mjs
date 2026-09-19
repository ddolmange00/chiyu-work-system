import { readFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { _electron as electron, expect } from '@playwright/test';

const executablePath = join(process.env.LOCALAPPDATA, 'Programs', '@chiyudesktop', '치유 업무 시스템.exe');
const productVersion = JSON.parse(await readFile(resolve('package.json'), 'utf8')).version;
const vaultPath = join(process.env.APPDATA, '치유 업무 시스템', 'device.vault');
const screenshotPath = resolve('artifacts/ui/09-installed-owner.png');
const marketingReadyTimeout = 120_000;
await mkdir(resolve('artifacts/ui'), { recursive: true });

const application = await electron.launch({ executablePath });
try {
  const firstWindow = await application.firstWindow();
  const page = firstWindow.url().startsWith('data:')
    ? await application.waitForEvent('window', { predicate: candidate => candidate !== firstWindow, timeout: 30_000 })
    : firstWindow;
  await page.locator('h1').first().waitFor();
  await expect(page.getByRole('heading', { name: '오늘 할 일' })).toBeVisible();
  await expect(page.getByText(`치유 ${productVersion}`)).toBeVisible();
  for (const name of ['기한·일정','아카이브','마케팅']) {
    await expect(page.getByRole('navigation').getByRole('button', { name, exact: true })).toBeVisible();
  }
  for (const removedName of ['통합 판례 검색','공공 판례·판정례','자체 판단 아카이브','아카이브 통계']) {
    await expect(page.getByRole('navigation').getByRole('button', { name: removedName, exact: true })).toHaveCount(0);
  }
  await page.getByRole('navigation').getByRole('button', { name: '마케팅', exact: true }).click();
  await expect(page.getByRole('heading', { name: '마케팅', exact: true })).toBeVisible();
  await expect(page.getByText('암호화 정상', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '마케팅 요약', exact: true })).toBeVisible();
  await page.getByRole('navigation', { name: '마케팅 주요 화면' }).getByRole('button', { name: '지식iN·콘텐츠', exact: true }).click();
  const marketingFrame = page.frameLocator('.marketing-console-frame');
  await expect(marketingFrame.getByRole('tab', { name: '키워드 분석', exact: true })).toBeVisible({ timeout: marketingReadyTimeout });
  await expect(marketingFrame.locator('.subtab[data-tab="knowledge"]')).toBeVisible();
  await expect(marketingFrame.locator('.subtab[data-tab="ads"]')).toBeVisible();
  await page.getByRole('button', { name: 'API 설정', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'API 연동 설정', exact: true })).toBeVisible();
  await page.getByRole('navigation').getByRole('button', { name: '아카이브', exact: true }).click();
  await expect(page.getByRole('heading', { name: '산재 판단자료 아카이브', exact: true })).toBeVisible();
  await expect(page.getByRole('search').getByLabel('판단자료 통합검색')).toBeVisible();
  await expect(page.locator('.archive-research-shell')).toBeVisible();
  await expect(page.locator('.archive-results-v2')).toHaveAttribute('aria-busy', 'false', { timeout: 30_000 });
  await expect(page.locator('.archive-result-list-v2 > button').first()).toBeVisible();
  await expect(page.getByRole('button', { name: /전체 데이터/ })).toHaveAttribute('aria-current', 'page');
  await page.getByRole('button', { name: /공공데이터/ }).click();
  await expect(page.getByRole('button', { name: /공공데이터/ })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { name: '자료 출처' })).toBeVisible();
  await expect(page.locator('.archive-results-v2')).toHaveAttribute('aria-busy', 'false', { timeout: 30_000 });
  await page.screenshot({ path: resolve('artifacts/ui/12-installed-archive.png'), fullPage: true });
  await page.screenshot({ path: screenshotPath, fullPage: true });
} finally {
  await application.close();
}

const encryptedCredential = await readFile(vaultPath);
for (const token of ['chiyu-demo-owner-device-2026','chiyu-demo-staff-device-2026','chiyu-demo-pending-device-2026']) {
  if (encryptedCredential.includes(Buffer.from(token,'utf8'))) throw new Error('DEVICE_TOKEN_STORED_AS_PLAINTEXT');
}
console.log(`installed archive UI and encrypted device vault verified: ${vaultPath}`);
