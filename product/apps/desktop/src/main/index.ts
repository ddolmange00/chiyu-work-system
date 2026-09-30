import { app, BrowserWindow, dialog, ipcMain, safeStorage, screen, shell } from 'electron';
import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createRecoveryPackage, importRecoveryPackage, openSensitiveData, operatorKeyStatus, sealSensitiveData } from './operatorVault.js';
import { folderFor, prepareDataFolders, type DataFolderKind } from './dataFolders.js';
import { LocalVaultError, openLocalVault, type LocalVault } from './localVault.js';
import { createMarketingCredentialStore, marketingCredentialStatus, mergeMarketingCredentialPatch, MarketingCredentialValidationError } from './marketingCredentials.js';
import { clearArchivePathSetting, MarketingRuntime, pythonExecutable, readArchivePathSetting, runtimeRoot, writeArchivePathSetting, type ArchivePathSetting, type MarketingLimitEnv } from './marketingRuntime.js';
import { createGa4Store } from './ga4.js';
import { ask as askClaude, clearBusy as clearClaudeCliBusy, ensureWorkspace as ensureClaudeWorkspace, KIT_DIR_NAME, openWorkspaceTerminal as openClaudeTerminal, readStatus as readClaudeCliStatus, resolveDraftModel as resolveClaudeDraftModel, startInstall as startClaudeCliInstall, startLogin as startClaudeCliLogin, startLogout as startClaudeCliLogout } from './claudeCliRuntime.js';
import { MARKETING_PLAYBOOK } from './marketingPlaybook.js';
import { createNightlyDrafts, draftPrompt, type NightlyDrafts } from './nightlyDrafts.js';
import { cloudDraftRow, cloudSetup, draftWithCloud } from './kinCloudDraft.js';

app.setName('치유 업무 시스템');
app.setAppUserModelId('kr.chiyu.worksystem');
const testUserData = process.env.CHIIYU_TEST_MODE === '1' ? process.env.CHIIYU_TEST_USER_DATA_DIR : undefined;
const userDataOverride = process.env.CHIIYU_USER_DATA_ROOT?.trim() || testUserData;
app.setPath('userData', userDataOverride ? path.resolve(userDataOverride) : path.join(app.getPath('appData'), '치유 업무 시스템'));

let localVault: LocalVault | null = null;
let localVaultError: Error | null = null;
let marketingRuntime: MarketingRuntime | null = null;
/**
 * 엔진에 넘길 기준값 사본. 엔진을 띄우는 자리(`spawn`)는 동기라 그때 금고를 읽을 수 없다.
 * 금고가 열린 직후와 기준값을 저장한 직후에 갱신한다. 못 읽으면 null 로 두고 넘기지 않는다.
 */
let marketingLimitCache: MarketingLimitEnv | null = null;

async function refreshMarketingLimits(): Promise<void> {
  if (!localVault) { marketingLimitCache = null; return; }
  try {
    const limits = await localVault.request('marketingLimits') as MarketingLimitEnv;
    marketingLimitCache = limits;
  } catch { marketingLimitCache = null; }
}
let marketingCredentials: ReturnType<typeof createMarketingCredentialStore> | null = null;
/** 새벽 초안(계약 §15.4). 엔진이 준비된 뒤에 돌기 시작하고, 앱을 닫을 때 타이머를 접는다. */
let nightlyDrafts: NightlyDrafts | null = null;

let splashWindow: BrowserWindow | null = null;

function splashMarkup(): string {
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>치유 업무 시스템</title>
<style>
  :root{color-scheme:light}
  body{margin:0;height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;
    background:#edf3f1;color:#12332c;font-family:'Malgun Gothic','맑은 고딕',system-ui,sans-serif;-webkit-user-select:none}
  h1{margin:0;font-size:17px;font-weight:700;letter-spacing:-0.2px}
  p{margin:0;font-size:13px;color:#4a6b62;min-height:19px}
  .bar{width:280px;height:6px;border-radius:99px;background:#d3e2dd;overflow:hidden}
  .bar span{display:block;width:40%;height:100%;border-radius:99px;background:#1f7a63;
    animation:slide 1.25s ease-in-out infinite}
  @keyframes slide{0%{transform:translateX(-100%)}100%{transform:translateX(250%)}}
  small{font-size:11px;color:#6f8b83}
</style></head><body>
  <h1>치유 업무 시스템을 준비하고 있습니다</h1>
  <div class="bar"><span></span></div>
  <p id="step">시작하는 중…</p>
  <small>판례 아카이브는 이 컴퓨터 안에 설치되어 있어 인터넷 연결이 없어도 열립니다.</small>
</body></html>`;
}

async function openSplash(): Promise<void> {
  if (process.env.CHIIYU_TEST_BACKGROUND === '1') return;
  // 준비 화면이 실패해도 본 화면 기동을 막아서는 안 된다.
  try {
  splashWindow = new BrowserWindow({
    width: 460, height: 240, center: true, frame: false, resizable: false, movable: true,
    backgroundColor: '#edf3f1', show: false, skipTaskbar: false,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, devTools: false }
  });
  await splashWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(splashMarkup())}`);
  splashWindow.show();
  } catch { splashWindow = null; }
}

function splashStep(message: string): void {
  if (!splashWindow || splashWindow.isDestroyed()) return;
  const safe = JSON.stringify(message);
  void splashWindow.webContents.executeJavaScript(`document.getElementById('step').textContent=${safe}`).catch(() => undefined);
}

function closeSplash(): void {
  if (splashWindow && !splashWindow.isDestroyed()) splashWindow.destroy();
  splashWindow = null;
}

function publicArchivePath(): string {
  const override = process.env.CHIIYU_PUBLIC_ARCHIVE_PATH?.trim();
  if (override) return path.resolve(override);
  if (app.isPackaged) return path.join(process.resourcesPath, 'archive', 'public-archive.sqlite3');
  return path.resolve(app.getAppPath(), '..', '..', '.runtime', 'local', 'public-archive.sqlite3');
}

function localKeyPath(): string {
  return path.join(app.getPath('userData'), '개인금고', 'local-key.vault');
}

// 국토교통부 브이월드 공개키. 지도 타일이 이미 쓰는 키라 따로 발급받을 것이 없다.
function placeSearchKey(): string {
  return process.env.CHIIYU_VWORLD_KEY?.trim() || 'A51F11C2-8E6B-322E-8B0B-703C5A465808';
}

async function loadOrCreateLocalKey(): Promise<Buffer> {
  if (!safeStorage.isEncryptionAvailable()) throw new LocalVaultError('OS_SECURE_STORAGE_UNAVAILABLE', 'Windows 보안 저장소를 사용할 수 없습니다. Windows 로그인을 확인한 뒤 다시 실행해 주세요.');
  try {
    const decoded = safeStorage.decryptString(await readFile(localKeyPath()));
    const key = Buffer.from(decoded, 'base64');
    if (key.length !== 32) throw new Error('INVALID_LOCAL_KEY');
    return key;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    const key = randomBytes(32);
    await writeFile(localKeyPath(), safeStorage.encryptString(key.toString('base64')), { mode: 0o600 });
    return key;
  }
}

function documentsPath(): string {
  return process.env.CHIIYU_TEST_DOCUMENTS_DIR?.trim() ? path.resolve(process.env.CHIIYU_TEST_DOCUMENTS_DIR) : app.getPath('documents');
}

/** 아카이브 폴더의 기본 위치. 사무소가 공유 폴더를 고르지 않았으면 여기를 쓴다. */
function defaultArchivePath(): string {
  return path.join(documentsPath(), '치유', '아카이브');
}

async function ensureDataFolders() {
  return prepareDataFolders(documentsPath(), process.resourcesPath, process.env.CHIIYU_DATA_ROOT);
}

function parseDataFolderKind(value: unknown): DataFolderKind {
  if (value !== 'import' && value !== 'export' && value !== 'backup') throw new Error('INVALID_DATA_FOLDER_KIND');
  return value;
}

function safeExportFilename(value: string): string {
  const filename = path.basename(String(value)).replace(/[<>:"/\\|?*]/g, '_').trim();
  return filename || '치유-추출자료.csv';
}

async function prepareLocalVault(): Promise<void> {
  try {
    splashStep('자료 폴더를 확인하는 중…');
    await ensureDataFolders();
    splashStep('개인금고를 여는 중…');
    localVault = await openLocalVault({
      userData: app.getPath('userData'), documents: documentsPath(), publicArchive: publicArchivePath(),
      keyProvider: { loadOrCreateKey: loadOrCreateLocalKey },
      // GA4 서비스 계정도 검색광고 키와 같은 방식으로 둔다 — 다만 파일은 따로다.
      ga4Store: createGa4Store(safeStorage, path.join(app.getPath('userData'), '마케팅', 'ga4.json.enc'))
    });
    await refreshMarketingLimits();
    localVaultError = null;
    const count = localVault.status().publicArchiveCount ?? 0;
    splashStep(`판례 아카이브 ${count.toLocaleString('ko-KR')}건을 확인했습니다.`);
  } catch (error) {
    localVaultError = error instanceof Error ? error : new Error(String(error));
  }
}

function errorPayload(error: unknown) {
  const known = error instanceof LocalVaultError ? error : null;
  return { __chiyuError: { code: known?.code ?? 'LOCAL_VAULT_ERROR', message: error instanceof Error ? error.message : String(error), requestId: 'local-ipc' } };
}

const bootStartedAt = Date.now();
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) app.quit();
app.enableSandbox();

let marketingShutdownStarted = false;
app.on('before-quit', event => {
  nightlyDrafts?.stop();
  localVault?.close();
  localVault = null;
  if (marketingRuntime && !marketingShutdownStarted) {
    event.preventDefault();
    marketingShutdownStarted = true;
    void marketingRuntime.stop().finally(() => app.quit());
  }
});

app.whenReady().then(async () => {
  if (!hasSingleInstanceLock) return;
  await openSplash();
  await prepareLocalVault();
  marketingCredentials = createMarketingCredentialStore(safeStorage, path.join(app.getPath('userData'), '마케팅', 'credentials.v1.enc'));
  // 아카이브 폴더는 사무소가 고른 공유 폴더일 수 있다(계약 §10.2). 저장된 값이 없으면 기본 위치다.
  let archiveSetting: ArchivePathSetting = await readArchivePathSetting(app.getPath('userData'), defaultArchivePath());
  const buildMarketingRuntime = (archivePath: string) => new MarketingRuntime(archivePath, marketingCredentials!,
    // 화면에서 고친 기준값이 엔진까지 간다. 엔진을 띄우는 자리는 동기라 미리 읽어 둔 값을 넘긴다.
    () => marketingLimitCache);
  marketingRuntime = buildMarketingRuntime(archiveSetting.path);
  await marketingRuntime.prepareArchive();
  /**
   * 아카이브 폴더를 옮긴다. `archivePath` 는 런타임의 생성자 인자(readonly)라 값을 바꿀 수 없다 —
   * 옛 엔진을 세우고 새 폴더로 다시 세운다. AI 작업 폴더(`claudeWorkspace`)도 이 폴더를 보므로 같이 따라간다.
   */
  const applyArchivePath = async (next: ArchivePathSetting) => {
    const previous = marketingRuntime;
    archiveSetting = next;
    marketingRuntime = buildMarketingRuntime(next.path);
    if (previous) await previous.stop().catch(() => undefined);
    await marketingRuntime.prepareArchive();
    const runtime = await marketingRuntime.ensureStarted();
    return { ok: true, ...next, runtime };
  };

  ipcMain.handle('app:info', async () => ({
    version: app.getVersion(),
    environment: app.isPackaged ? 'local' : process.env.APP_ENV ?? 'development',
    storageMode: 'local-only',
    operatorKey: await operatorKeyStatus(),
    ...(localVault ? { vault: localVault.status() } : { vaultError: localVaultError?.message ?? '개인금고를 열지 못했습니다.' })
  }));
  ipcMain.handle('local-vault:status', () => {
    const readyVault = localVault as LocalVault | null;
    if (!readyVault) throw localVaultError ?? new Error('LOCAL_VAULT_NOT_READY');
    return readyVault.status();
  });
  ipcMain.handle('local-vault:backup', async () => {
    const readyVault = localVault as LocalVault | null;
    if (!readyVault) throw localVaultError ?? new Error('LOCAL_VAULT_NOT_READY');
    return readyVault.backup();
  });
  ipcMain.handle('local-vault:retry', async () => {
    localVault?.close(); localVault = null;
    await prepareLocalVault();
    const readyVault = localVault as LocalVault | null;
    if (!readyVault) throw localVaultError ?? new Error('LOCAL_VAULT_NOT_READY');
    return readyVault.status();
  });
  ipcMain.handle('data:folders', async () => ensureDataFolders());
  // 서식을 종이로 뽑는다. 사무소는 복합기로 뽑아 팩스로 보내므로 PDF 와 인쇄 둘 다 있어야 한다.
  // 화면(렌더러)은 CSP 로 막혀 있어 스스로 창을 못 여니 여기서 숨은 창에 그려 뽑는다.
  const renderDocumentWindow = async (html: unknown): Promise<BrowserWindow> => {
    const source = String(html ?? '');
    if (!source.trim()) throw new Error('DOCUMENT_HTML_EMPTY');
    const sheet = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false } });
    await sheet.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(source)}`);
    return sheet;
  };

  ipcMain.handle('document:pdf', async (_event, html: unknown, fileName: unknown) => {
    const sheet = await renderDocumentWindow(html);
    try {
      const pdf = await sheet.webContents.printToPDF({ printBackground: true, pageSize: 'A4' });
      const folders = await ensureDataFolders();
      const safeName = String(fileName ?? '서식').replace(/[\/:*?"<>|]/g, '_').slice(0, 120);
      const target = path.join(folders.exportDir, `${safeName}.pdf`);
      await writeFile(target, pdf);
      return { saved: true, path: target };
    } finally { sheet.destroy(); }
  });

  ipcMain.handle('document:print', async (_event, html: unknown) => {
    const sheet = await renderDocumentWindow(html);
    return await new Promise((resolve) => {
      sheet.webContents.print({ silent: false, printBackground: true }, (success, reason) => {
        sheet.destroy();
        resolve({ printed: success, reason: success ? undefined : reason });
      });
    });
  });

  ipcMain.handle('data:open-folder', async (_event, kind: unknown) => {
    const folders = await ensureDataFolders();
    const target = folderFor(folders, parseDataFolderKind(kind));
    const error = await shell.openPath(target);
    return { opened: !error, path: target, error: error || undefined };
  });
  ipcMain.handle('dialog:select-file', async () => {
    const folders = await ensureDataFolders();
    const chosen = await dialog.showOpenDialog({ defaultPath: folders.importDir, properties: ['openFile'], filters: [{ name: '가져오기 자료', extensions: ['xlsx', 'csv'] }] });
    if (chosen.canceled || !chosen.filePaths[0]) return { selected: false };
    const filePath = chosen.filePaths[0]; const bytes = await readFile(filePath);
    return { selected: true, filename: path.basename(filePath), base64: bytes.toString('base64'), size: bytes.length, path: filePath };
  });
  ipcMain.handle('dialog:save-base64', async (_event, input: { filename: string; base64: string }) => {
    const folders = await ensureDataFolders();
    const chosen = await dialog.showSaveDialog({ defaultPath: path.join(folders.exportDir, safeExportFilename(input.filename)), title: '치유 추출 자료 저장' });
    if (chosen.canceled || !chosen.filePath) return { saved: false, folder: folders.exportDir };
    await writeFile(chosen.filePath, Buffer.from(input.base64, 'base64'));
    return { saved: true, path: chosen.filePath, folder: folders.exportDir };
  });
  ipcMain.handle('vault:seal', async (_event, value: unknown) => sealSensitiveData(value));
  ipcMain.handle('vault:open', async (_event, envelope: unknown) => openSensitiveData(envelope as never));
  ipcMain.handle('vault:export-key', async (_event, passphrase: string) => {
    const chosen = await dialog.showSaveDialog({ defaultPath: '치유-B1-복구키.chiyukey', filters: [{ name: '치유 복구키', extensions: ['chiyukey'] }] });
    if (chosen.canceled || !chosen.filePath) return { saved: false };
    await writeFile(chosen.filePath, await createRecoveryPackage(passphrase)); return { saved: true, path: chosen.filePath };
  });
  ipcMain.handle('vault:import-key', async (_event, passphrase: string) => {
    const chosen = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: '치유 복구키', extensions: ['chiyukey'] }] });
    if (chosen.canceled || !chosen.filePaths[0]) return { imported: false };
    return { imported: true, ...await importRecoveryPackage(await readFile(chosen.filePaths[0]), passphrase) };
  });
  ipcMain.handle('shell:open-https', async (_event, url: string) => {
    const parsed = new URL(url); if (parsed.protocol !== 'https:') throw new Error('HTTPS_ONLY'); return shell.openExternal(parsed.toString());
  });
  // 주소·장소 찾기. 화면은 CSP 로 바깥을 부르지 못하므로(connect-src 'self') 여기서만 나간다.
  // 나가는 것은 사용자가 친 검색어뿐이고, 사건·고객 자료는 보내지 않는다.
  ipcMain.handle('place:search', async (_event, input: unknown) => {
    const { query, kind } = (input ?? {}) as { query?: unknown; kind?: unknown };
    const text = String(query ?? '').trim();
    if (text.length < 2) return { items: [] };
    const type = kind === 'place' ? 'place' : 'address';
    const url = new URL('https://api.vworld.kr/req/search');
    for (const [key, value] of Object.entries({
      service: 'search', request: 'search', version: '2.0', crs: 'EPSG:4326', format: 'json', errorformat: 'json',
      size: '10', page: '1', query: text, type, ...(type === 'address' ? { category: 'road' } : {}), key: placeSearchKey()
    })) url.searchParams.set(key, value);
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(8_000) });
      if (!response.ok) return { items: [], error: `주소 검색 서버가 ${response.status} 를 돌려주었습니다.` };
      const body = await response.json() as { response?: { status?: string; result?: { items?: unknown[] } } };
      if (body.response?.status !== 'OK') return { items: [] };
      const items = (body.response.result?.items ?? []).map((raw) => {
        const item = raw as { title?: string; address?: { road?: string; parcel?: string; zipcode?: string; bldnm?: string } };
        const road = item.address?.road ?? ''; const parcel = item.address?.parcel ?? '';
        return { title: item.title ?? item.address?.bldnm ?? road, road, parcel, zipcode: item.address?.zipcode ?? '' };
      }).filter((item) => item.road || item.parcel);
      return { items };
    } catch {
      return { items: [], error: '주소 검색 서버에 닿지 못했습니다. 인터넷 연결을 확인해 주세요.' };
    }
  });
  ipcMain.handle('marketing:status', async () => {
    if (!marketingRuntime) throw new Error('MARKETING_RUNTIME_NOT_READY');
    return marketingRuntime.ensureStarted();
  });
  ipcMain.handle('marketing:archive-open', async () => {
    if (!marketingRuntime) throw new Error('MARKETING_RUNTIME_NOT_READY');
    await marketingRuntime.prepareArchive();
    const error = await shell.openPath(marketingRuntime.archivePath);
    return { opened: !error, path: marketingRuntime.archivePath, ...(error ? { error } : {}) };
  });
  // 아카이브 폴더 위치. 공유 폴더를 고르면 그 폴더가 사무소의 단일 저장소가 된다(계약 §10.2).
  ipcMain.handle('marketing:archive-path', async () => ({ ...archiveSetting, defaultPath: defaultArchivePath() }));
  ipcMain.handle('marketing:archive-path-set', async () => {
    const chosen = await dialog.showOpenDialog({
      title: '마케팅 아카이브 폴더 고르기', defaultPath: archiveSetting.path,
      properties: ['openDirectory', 'createDirectory']
    });
    if (chosen.canceled || !chosen.filePaths[0]) return { ok: true, changed: false, ...archiveSetting, defaultPath: defaultArchivePath() };
    const saved = await writeArchivePathSetting(app.getPath('userData'), chosen.filePaths[0], defaultArchivePath());
    return { ...await applyArchivePath(saved), changed: true, defaultPath: defaultArchivePath() };
  });
  ipcMain.handle('marketing:archive-path-reset', async () => {
    const saved = await clearArchivePathSetting(app.getPath('userData'), defaultArchivePath());
    return { ...await applyArchivePath(saved), changed: true, defaultPath: defaultArchivePath() };
  });
  // 마케팅 엔진의 읽기 전용 조회를 화면까지 중계한다. 렌더러 CSP 가 connect-src 'self' 라
  // 화면이 http://127.0.0.1:PORT 를 직접 부를 수 없다 — 그건 우회할 제약이 아니라 지킬 제약이다.
  // 이름은 화이트리스트에서만 고른다. 임의 경로를 받으면 이 통로가 로컬 SSRF 가 된다.
  // 「키워드 한 장 보고서」도 읽기다 — 광고를 켜거나 돈을 쓰지 않는다.
  const CONSOLE_READS = new Set(['today', 'summary', 'keywords', 'knowledge', 'knowledge-search', 'knowledge-bookmarklet', 'keyword-search', 'performance', 'operations', 'archive', 'algorithms', 'stats', 'keyword-report',
    // 2026-09-13 계약 §2.6 — 키워드 상세·지식iN 기회·경로·콘텐츠·광고 원장. 전부 읽기다.
    'keyword-detail', 'kin-opportunities', 'channel', 'content', 'ad-registry', 'ad-groups',
    // 2026-09-13 계약 §10.2 — 자료가 언제 것인지·지금 누가 수집 중인지. 읽기다.
    'freshness',
    // 2026-09-13 계약 §12.1 — 목적별 추천·알림·입찰 상한 실험. 계산만 하고 광고를 켜지 않는다.
    'recommendations', 'alerts', 'what-if', 'actions', 'estimate',
    // 2026-09-20 — 「하루 X 원이면 어느 검색어를 켜나」. 계산만 하고 등록하지 않는다.
    'budget-plan',
    // 2026-09-21 — 키워드 필터 A~H 와 점수. 창고·워크북만 읽는다(네이버를 부르지 않는다).
    'keyword-filters',
    // 2026-09-13 계약 §15.3·§15.5 — 오늘 답할 지식iN 질문과 새벽 자동수집 설정. 둘 다 읽기다.
    'kin-queue', 'schedule',
    // 2026-09-28 — 「검색광고」 탭: 계정 확인·그룹별 하루 예산(네이버 읽기)과 등록 후보(워크북만 읽음).
    'ad-account', 'ad-picks', 'ad-group-keywords', 'ad-group-ads', 'ad-dashboard']);
  const consoleRead = async (name: unknown, query: unknown) => {
    const key = String(name ?? '');
    if (!CONSOLE_READS.has(key)) return { ok: false, error: `허용하지 않는 조회입니다: ${key}` };
    if (!marketingRuntime) return { ok: false, error: '마케팅 엔진이 아직 준비되지 않았습니다.' };
    // 엔진이 아직 안 떴거나 뜨는 중이면 기동이 끝날 때까지 기다린다(오류 상태는 되풀이 기동하지 않는다). 첫 화면은 엔진보다 먼저 열리는데,
    // 여기서 바로 「준비 안 됨」을 돌려주면 화면은 다시 묻지 않아 빈 표로 굳는다(2026-09-13 실측).
    const status = ['starting', 'stopped'].includes(marketingRuntime.status().state) ? await marketingRuntime.ensureStarted() : marketingRuntime.status();
    // 엔진이 안 떴으면 화면이 통째로 비지 않도록 «왜» 를 그대로 넘긴다.
    if (status.state !== 'ready' || !status.url) {
      return { ok: false, state: status.state, error: status.error ?? '마케팅 엔진이 아직 준비되지 않았습니다.' };
    }
    const base = new URL(status.url);
    const target = new URL(`/api/console/${key}`, base.origin);
    for (const [field, value] of Object.entries((query ?? {}) as Record<string, unknown>)) {
      if (value !== undefined && value !== null) target.searchParams.set(field, String(value));
    }
    try {
      // 광고 계정 한눈에 보기는 그룹마다 키워드·문구를 읽고, 후보는 계정 구조를 처음 한 번 읽는다 — 20초로는 모자랄 수 있다.
      const response = await fetch(target, { signal: AbortSignal.timeout(key === 'ad-dashboard' ? 180_000 : key === 'ad-account' || key === 'ad-picks' || key === 'ad-group-keywords' ? 60_000 : 20_000) });
      const body = await response.json().catch(() => null) as { error?: string } | null;
      if (!response.ok) return { ok: false, error: body?.error ?? `엔진이 ${response.status} 를 돌려주었습니다.` };
      return { ok: true, data: body };
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
  };
  ipcMain.handle('marketing:console', async (_event, name: unknown, query: unknown) => consoleRead(name, query));
  // 엔진 CSRF 토큰. 엔진은 쓰기 요청에 토큰과 Origin 을 요구한다(로컬이어도 브라우저가 낚이면 같다).
  const engineCsrfToken = async (origin: string): Promise<string> => {
    const response = await fetch(new URL('/csrf.js', origin), { signal: AbortSignal.timeout(10_000) });
    const script = await response.text();
    const encoded = script.match(/window\.CSRF_TOKEN\s*=\s*("(?:[^"\\]|\\.)*")/)?.[1];
    if (!encoded) throw new Error('마케팅 엔진의 등록 보안 토큰을 읽지 못했습니다.');
    return JSON.parse(encoded) as string;
  };
  /**
   * 엔진에 무언가를 시키는 통로. 읽기(`marketing:console`)와 나란히 두되 이름 목록을 따로 둔다.
   *
   * 🔴 광고를 켜고 끄는 두 이름(`ads/push`·`ads/pause`)은 `confirm:true` 없이는 중계하지 않는다.
   *    사람이 확인창을 누른 사실이 본문에 담겨야 한다(계약 §8 — 자동 집행 없음).
   * 🔴 이름은 화이트리스트에서만 고른다. 경로를 받으면 이 통로가 로컬 SSRF 가 된다.
   */
  const CONSOLE_WRITES: Record<string, { path: string; method: 'GET' | 'POST'; confirm?: boolean }> = {
    'ads/groups': { path: '/api/ads/groups', method: 'GET' },
    'ads/plan': { path: '/api/ads/plan', method: 'POST' },
    'ads/push': { path: '/api/ads/push', method: 'POST', confirm: true },
    'ads/pause/plan': { path: '/api/ads/pause/plan', method: 'POST' },
    'ads/pause': { path: '/api/ads/pause', method: 'POST', confirm: true },
    // 입찰가 조정 — 돈이 걸린 쓰기라 확인창 뒤에만(계약 §13.2). 엔진이 상한·미등록을 한 번 더 거른다.
    'ads/bid': { path: '/api/ads/bid', method: 'POST', confirm: true },
    // 2026-09-28 — 일괄 등록·광고그룹 만들기·하루 예산 켜기. 전부 돈이 걸린 쓰기라 확인창 뒤에만.
    // 미리보기(bulk/plan)는 아무것도 바꾸지 않는다. 금액 상한은 엔진이 설정값으로 다시 검사한다.
    'ads/bulk/plan': { path: '/api/ads/bulk/plan', method: 'POST' },
    'ads/bulk/push': { path: '/api/ads/bulk/push', method: 'POST', confirm: true },
    'ads/group/create': { path: '/api/ads/group/create', method: 'POST', confirm: true },
    'ads/group/budget': { path: '/api/ads/group/budget', method: 'POST', confirm: true },
    // 지우기 — 되돌릴 수 없다. 확인창 뒤에만(그룹은 이름을 다시 적어야 한다). 미리보기(remove/plan)는 아무것도 지우지 않는다.
    'ads/remove/plan': { path: '/api/ads/remove/plan', method: 'POST' },
    'ads/remove': { path: '/api/ads/remove', method: 'POST', confirm: true },
    'ads/group/delete': { path: '/api/ads/group/delete', method: 'POST', confirm: true },
    // 그룹 안 검색어 끄기·켜기·입찰가·지우기 — ID 로, 그 그룹 안에서만. 확인창 뒤에만.
    'ads/group/keywords': { path: '/api/ads/group/keywords', method: 'POST', confirm: true },
    // 우리 캠페인 만들기·하루 예산·지우기, 광고 문구 쓰기·켜기·끄기·지우기(2026-09-28). 전부 확인창 뒤에만.
    'ads/campaign/create': { path: '/api/ads/campaign/create', method: 'POST', confirm: true },
    'ads/campaign/budget': { path: '/api/ads/campaign/budget', method: 'POST', confirm: true },
    'ads/campaign/delete': { path: '/api/ads/campaign/delete', method: 'POST', confirm: true },
    // 사무소가 만든 캠페인·그룹도 켜기·끄기(2026-09-28 «대표가 해둔 거도 앱에서 관리»).
    'ads/campaign/toggle': { path: '/api/ads/campaign/toggle', method: 'POST', confirm: true },
    'ads/group/toggle': { path: '/api/ads/group/toggle', method: 'POST', confirm: true },
    // 홈페이지(웹사이트) 비즈채널 등록 — 블로그가 아니라 GA4 가 있는 홈페이지로 보내려고(2026-09-28).
    'ads/channel/create': { path: '/api/ads/channel/create', method: 'POST', confirm: true },
    'ads/group/ads': { path: '/api/ads/group/ads', method: 'POST', confirm: true },
    refresh: { path: '/api/refresh', method: 'POST' },
    // 자동 최신화. 돈이 나가지 않으므로 확인창을 요구하지 않는다(계약 §10.2).
    'auto-refresh': { path: '/api/console/auto-refresh', method: 'POST' },
    // 새벽 자동수집 설정과 지식iN 답변 대기열 표시(계약 §15.2·§15.3). 광고가 아니라 설정·기록이라
    // 돈이 나가지 않는다 — 확인창을 요구하지 않는다.
    schedule: { path: '/api/schedule', method: 'POST' },
    // 키워드 선별 기준(한도·기간·검색어당 최소 클릭·목표 손님 수·전환율). 아카이브의
    // 기준 파일 한 장을 고치는 쓰기라 돈이 나가지 않는다 — 확인창을 요구하지 않는다.
    criteria: { path: '/api/console/criteria', method: 'POST' },
    'kin-queue/done': { path: '/api/console/kin-queue/done', method: 'POST' },
    'kin-queue/draft': { path: '/api/console/kin-queue/draft', method: 'POST' }
  };
  // 같은 쓰기가 겹쳐 두 번 나가지 않게 한다 — 등록·일시중지는 돈이 걸린 요청이다.
  const writesInFlight = new Set<string>();
  const consoleWrite = async (name: unknown, body: unknown) => {
    const key = String(name ?? '');
    const route = CONSOLE_WRITES[key];
    if (writesInFlight.has(key)) return { ok: false, error: '같은 요청이 아직 진행 중입니다. 끝난 뒤 다시 눌러 주세요.' };
    if (!route) return { ok: false, error: `허용하지 않는 작업입니다: ${key}` };
    const payload = (body ?? {}) as Record<string, unknown>;
    if (route.confirm && payload.confirm !== true) {
      return { ok: false, error: '확인을 누른 뒤에만 실행합니다. 비용과 상한을 확인해 주세요.' };
    }
    if (!marketingRuntime) return { ok: false, error: '마케팅 엔진이 아직 준비되지 않았습니다.' };
    const status = ['starting', 'stopped'].includes(marketingRuntime.status().state) ? await marketingRuntime.ensureStarted() : marketingRuntime.status();
    if (status.state !== 'ready' || !status.url) {
      return { ok: false, state: status.state, error: status.error ?? '마케팅 엔진이 아직 준비되지 않았습니다.' };
    }
    const origin = new URL(status.url).origin;
    // 진행 표시를 실제로 세운다. 세우지 않으면 위의 겹침 검사가 늘 통과해 같은 쓰기가 두 번 나간다.
    writesInFlight.add(key);
    try {
      const target = new URL(route.path, origin);
      if (route.method === 'GET') {
        for (const [field, value] of Object.entries(payload)) {
          if (value !== undefined && value !== null) target.searchParams.set(field, String(value));
        }
      }
      const response = await fetch(target, {
        method: route.method,
        // 광고 집행은 오래 걸린다(키워드 여러 개를 한 번에 올린다). 읽기보다 넉넉히 준다.
        // 일괄 등록은 100개씩 나눠 보내고 다시 읽어 확인한다 — 수백 개면 1분을 넘는다.
        signal: AbortSignal.timeout(key.startsWith('ads/bulk') || key.startsWith('ads/group') || key.startsWith('ads/remove') || key.startsWith('ads/campaign') || key.startsWith('ads/channel') ? 300_000 : 60_000),
        ...(route.method === 'POST' ? {
          headers: { 'Content-Type': 'application/json', Origin: origin, 'X-CSRF-Token': await engineCsrfToken(origin) },
          body: JSON.stringify(payload)
        } : {})
      });
      const data = await response.json().catch(() => null) as { error?: string } | null;
      if (!response.ok) return { ok: false, error: data?.error ?? `엔진이 ${response.status} 를 돌려주었습니다.` };
      // 엔진은 실패도 200 으로 돌려주며 본문 error 에 사유를 적는다. 그것을 성공으로 넘기면
      // 화면이 「등록했습니다」라고 말하게 된다(교차 검수 2026-09-13).
      if (data && typeof data.error === 'string' && data.error) return { ok: false, error: data.error, data };
      return { ok: true, data };
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    } finally {
      writesInFlight.delete(key);
    }
  };
  ipcMain.handle('marketing:console-write', async (_event, name: unknown, body: unknown) => consoleWrite(name, body));
  ipcMain.handle('marketing:knowledge-merge', async (_event, lines: unknown) => {
    if (!marketingRuntime) throw new Error('MARKETING_RUNTIME_NOT_READY');
    const text = String(lines ?? '').trim();
    if (!text) throw new Error('등록할 수집 결과를 입력해 주세요.');
    const status = marketingRuntime.status();
    if (status.state !== 'ready' || !status.url) throw new Error(status.error ?? '마케팅 엔진이 아직 준비되지 않았습니다.');
    const base = new URL(status.url);
    const csrf = await engineCsrfToken(base.origin);
    const response = await fetch(new URL('/api/console/knowledge/merge', base.origin), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base.origin, 'X-CSRF-Token': csrf },
      body: JSON.stringify({ lines: text }),
      signal: AbortSignal.timeout(20_000)
    });
    const body = await response.json().catch(() => null) as { error?: string; added?: number; skipped?: number } | null;
    if (!response.ok) throw new Error(body?.error ?? `엔진이 ${response.status} 를 돌려주었습니다.`);
    return { ok: true, ...(body ?? {}) };
  });
  ipcMain.handle('marketing:settings-status', async () => {
    if (!marketingCredentials) throw new Error('MARKETING_CREDENTIAL_STORE_NOT_READY');
    return marketingCredentialStatus(await marketingCredentials.load(), await marketingCredentials.encryptionAvailable());
  });
  ipcMain.handle('marketing:settings-save', async (_event, patch: unknown) => {
    if (!marketingCredentials || !marketingRuntime) throw new Error('MARKETING_RUNTIME_NOT_READY');
    try {
      const values = mergeMarketingCredentialPatch(await marketingCredentials.load(), patch);
      await marketingCredentials.save(values);
      const runtime = await marketingRuntime.restart();
      const connections = await marketingRuntime.checkConnections(values);
      return { ok: true, status: marketingCredentialStatus(values, await marketingCredentials.encryptionAvailable()), runtime, connections };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error), field: error instanceof MarketingCredentialValidationError ? error.field : '' };
    }
  });
  ipcMain.handle('marketing:settings-test', async () => {
    if (!marketingCredentials || !marketingRuntime) throw new Error('MARKETING_RUNTIME_NOT_READY');
    const values = await marketingCredentials.load();
    return { ok: true, status: marketingCredentialStatus(values, await marketingCredentials.encryptionAvailable()), connections: await marketingRuntime.checkConnections(values) };
  });
  ipcMain.handle('marketing:settings-clear', async () => {
    if (!marketingCredentials || !marketingRuntime) throw new Error('MARKETING_RUNTIME_NOT_READY');
    await marketingCredentials.clear();
    const runtime = await marketingRuntime.restart();
    return { ok: true, status: marketingCredentialStatus({}, await marketingCredentials.encryptionAvailable()), runtime };
  });
  // Claude Code 연결. 로그인은 Claude Code 가 자기 플로우로 수행하고 우리는 상태만 읽는다.
  ipcMain.handle('claude:auth-status', async (_event, settle: unknown) => {
    if (settle === true) clearClaudeCliBusy();
    return readClaudeCliStatus();
  });
  ipcMain.handle('claude:auth-login', async () => startClaudeCliLogin());
  ipcMain.handle('claude:auth-logout', async () => startClaudeCliLogout());
  ipcMain.handle('claude:install', async () => startClaudeCliInstall());
  // 작업 폴더는 사건 금고가 아니라 마케팅 산출물 폴더다. AI 는 여기 자료만 본다.
  const claudeWorkspace = () => marketingRuntime ? marketingRuntime.archivePath : path.join(app.getPath('documents'), '치유 업무자료', '마케팅');
  // 마케팅 MCP 는 콘솔과 같은 파이썬·같은 산출물 폴더를 쓴다. 계산이 갈라지지 않게 한다.
  const marketingMcpSpec = (cwd: string) => {
    try {
      const root = runtimeRoot();
      const python = pythonExecutable(root);
      return { command: python.command, args: [...python.args, path.join(root, 'engine', 'mcp_server.py')], env: { OUTPUT_DIR: cwd } };
    } catch { return undefined; }
  };
  // 에이전트가 읽는 두 파일. 플레이북은 앱이 소유하므로 매번 새로 쓴다.
  // 지표는 그때그때의 비식별 집계다(이름·연락처·사건명·메모 없음 — localVault.analysisSnapshot).
  const writeAnalysisFiles = async (cwd: string) => {
    await writeFile(path.join(cwd, '마케팅_플레이북.md'), MARKETING_PLAYBOOK, 'utf8');
    if (!localVault) return;
    try {
      await writeFile(path.join(cwd, '사무소_지표.json'), `${JSON.stringify(await localVault.request('analysisSnapshot', {}), null, 2)}\n`, 'utf8');
    } catch (error) {
      console.warn('[chiyu] 사무소 지표를 쓰지 못했습니다:', (error as Error).message);
    }
  };
  // 작업실 꾸러미(계약 §16.1) — 엔진과 같은 marketing 루트 아래 `agent-kit`.
  // 루트 탐색은 marketingRuntime 것을 그대로 쓴다(설치본은 resources, 개발은 앱 폴더).
  const marketingKitDir = () => {
    try { return path.join(runtimeRoot(), KIT_DIR_NAME); }
    catch (error) {
      console.warn('[chiyu] 작업실 꾸러미 위치를 찾지 못했습니다:', (error as Error).message);
      return undefined;
    }
  };
  const prepareClaudeWorkspace = async () => {
    const cwd = claudeWorkspace();
    const workspace = await ensureClaudeWorkspace(cwd, marketingMcpSpec(cwd), marketingKitDir());
    await writeAnalysisFiles(cwd);
    return workspace;
  };
  ipcMain.handle('claude:ask', async (_event, prompt: unknown, sessionId: unknown) => {
    if (typeof prompt !== 'string') return { ok: false, error: '물어볼 내용을 문자열로 보내 주세요.' };
    const { path: cwd } = await prepareClaudeWorkspace();
    return askClaude(prompt, { cwd, ...(typeof sessionId === 'string' && sessionId ? { sessionId } : {}) });
  });
  ipcMain.handle('claude:workspace', async () => prepareClaudeWorkspace());
  ipcMain.handle('claude:terminal', async () => {
    const workspace = await prepareClaudeWorkspace();
    return openClaudeTerminal(workspace.path, marketingKitDir());
  });
  ipcMain.handle('claude:workspace-open', async () => {
    const workspace = await prepareClaudeWorkspace();
    const error = await shell.openPath(workspace.path);
    return { opened: !error, path: workspace.path, ...(error ? { error } : {}) };
  });
  /**
   * 새벽 초안(계약 §15.4). 엔진 조회·Claude 호출·작업 폴더는 이미 있는 통로를 그대로 쓴다 —
   * 같은 일을 두 벌 만들지 않는다.
   *
   * 🔴 검증(`CHIIYU_TEST_MODE=1`)에서는 Claude 를 부르지 않는다. 화면 스모크가 대표님 구독으로
   *    실제 초안을 만들어 버리면 검증이 돈을 쓴다(계약 §15.6 경계).
   */
  const testRun = process.env.CHIIYU_TEST_MODE === '1';
  nightlyDrafts = createNightlyDrafts({
    archivePath: () => marketingRuntime?.archivePath ?? claudeWorkspace(),
    read: async (name, query) => await consoleRead(name, query) as { ok: boolean; data?: never; error?: string },
    write: async (name, body) => await consoleWrite(name, body) as { ok: boolean; data?: unknown; error?: string },
    ask: async (prompt, options) => testRun
      ? { ok: false, error: '검증 모드에서는 Claude 를 부르지 않습니다.' }
      : askClaude(prompt, options),
    claudeStatus: async () => {
      if (testRun) return { installed: false, loggedIn: false };
      const status = await readClaudeCliStatus();
      return { installed: status.installed, loggedIn: status.loggedIn };
    },
    prepareWorkspace: prepareClaudeWorkspace
  });
  ipcMain.handle('marketing:drafts-status', async () => nightlyDrafts!.status());
  ipcMain.handle('marketing:drafts-run', async () => nightlyDrafts!.run());
  ipcMain.handle('marketing:draft-read', async (_event, docId: unknown) => nightlyDrafts!.readDraft(docId));
  ipcMain.handle('marketing:draft-open', async (_event, docId: unknown) => {
    const target = await nightlyDrafts!.findDraft(docId);
    if (!target) return { opened: false, error: '이 질문의 초안 파일을 찾지 못했습니다.' };
    const error = await shell.openPath(target);
    return { opened: !error, path: target, ...(error ? { error } : {}) };
  });
  ipcMain.handle('marketing:briefing-read', async () => nightlyDrafts!.readBriefing());
  /**
   * 목록에서 누른 한 건의 답변 초안을 팝업 자리에서 바로 만든다(kinCloudDraft).
   * 검증 모드로 막지 않는다 — 대표님이 쓰는 시연 앱(`open-demo-app.mjs`)이 늘 검증 모드로 뜨기 때문이다.
   * 새벽 초안과 달리 사람이 눌러야만 불리고, 키가 저장된 사용자 폴더에서만 나간다(스모크 폴더에는 키가 없다).
   */
  const openRouterKey = async () => (await marketingCredentials!.load()).OPENROUTER_API_KEY;
  ipcMain.handle('marketing:kin-cloud-draft', async (_event, row: unknown, model: unknown) => draftWithCloud(row, {
    apiKey: openRouterKey,
    workspace: async () => (await prepareClaudeWorkspace()).path
  }, model));
  /** 팝업 「모델」 패널이 열릴 때 묻는 것 — 키가 있나, 맞는 키인가, 고를 수 있는 무료 모델은 무엇인가. */
  ipcMain.handle('marketing:openrouter-setup', async () => {
    if (!marketingCredentials) throw new Error('MARKETING_CREDENTIAL_STORE_NOT_READY');
    return cloudSetup({ apiKey: openRouterKey });
  });
  /**
   * 팝업 자리에서 OpenRouter 키를 받아 넣는다.
   *
   * 🔴 「API 설정」의 저장(`marketing:settings-save`)과 달리 **엔진을 다시 세우지 않는다.**
   *    이 키는 엔진에 넘기지 않고 메인 프로세스만 쓰는데, 그 저장 통로는 키를 넣은 뒤 엔진 재시작이
   *    실패하면 같은 catch 로 떨어져 「저장 실패」를 돌려준다 — 키는 들어갔는데 화면은 안 됐다고 말한다.
   *    초안 팝업에서는 저장과 연결 확인만 하고, 그 결과를 있는 그대로 낸다.
   */
  ipcMain.handle('marketing:openrouter-key-save', async (_event, key: unknown) => {
    if (!marketingCredentials) throw new Error('MARKETING_CREDENTIAL_STORE_NOT_READY');
    try {
      const values = mergeMarketingCredentialPatch(await marketingCredentials.load(), { OPENROUTER_API_KEY: key });
      if (!values.OPENROUTER_API_KEY) return { ok: false, error: 'OpenRouter API 키를 입력해 주십시오.' };
      await marketingCredentials.save(values);
      return { ok: true, setup: await cloudSetup({ apiKey: openRouterKey }) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
  /**
   * 같은 질문을 **로그인한 Claude** 로 쓴다(대표님 2026-09-18 지시). 프롬프트는 새벽 초안과 같은 것을 쓴다 —
   * 규칙을 두 벌로 두지 않는다. 구독 사용량을 쓰므로 사람이 그 모델을 고르고 누를 때만 불린다.
   */
  ipcMain.handle('marketing:kin-claude-draft', async (_event, row: unknown, model: unknown) => {
    const parsed = cloudDraftRow(row);
    if (!parsed) return { ok: false, error: '질문 제목이 없어 초안을 만들 수 없습니다.' };
    const status = await readClaudeCliStatus();
    if (!status.installed) return { ok: false, error: 'Claude Code 가 설치되지 않았습니다. 모델 고르는 자리에서 「설치」를 눌러 주십시오.' };
    if (!status.loggedIn) return { ok: false, error: 'Claude Code 에 로그인돼 있지 않습니다. 모델 고르는 자리에서 「로그인」을 눌러 주십시오.' };
    const chosen = resolveClaudeDraftModel(model);
    const started = Date.now();
    const { path: cwd } = await prepareClaudeWorkspace();
    const answer = await askClaude(draftPrompt(parsed), { cwd, model: chosen });
    if (!answer.ok || !answer.text) {
      return { ok: false, error: answer.error ?? '초안을 받지 못했습니다.', ...(answer.blocked ? { blocked: answer.blocked } : {}) };
    }
    return { ok: true, text: answer.text, model: `Claude ${chosen}${status.account ? ` · ${status.account}` : ''}`, seconds: Math.round((Date.now() - started) / 100) / 10 };
  });
  ipcMain.handle('chiyu:request', async (_event, operation: string, payload: Record<string, unknown> = {}) => {
    // 기준값이 바뀌면 엔진에 넘길 사본을 다시 읽는다. 화면과 엔진이 다른 값을 보지 않게 한다.
    if (operation === 'saveMarketingLimits') {
      try {
        const before = marketingLimitCache;
        const saved = await localVault?.request(operation as never, payload as never);
        await refreshMarketingLimits();
        // 엔진은 기동할 때 환경변수로 상한을 받는다. 광고 상한이 바뀌었는데 엔진을 그대로 두면
        // 화면은 새 값, 등록 관문은 옛 값을 보는 「한 화면 두 숫자」가 된다 — 다시 띄운다.
        const engineFields = ['maxBid', 'maxMonthCost', 'maxDailyBudget', 'adLimitsConfirmedAt', 'adPeriodDays', 'adPeriodStart', 'adPeriodBudget', 'bidBasis', 'monthlyBudget'] as const;
        const after = marketingLimitCache;
        if (marketingRuntime && before && after && engineFields.some(field => before[field] !== after[field])
            && marketingRuntime.status().state === 'ready') {
          await marketingRuntime.restart();
        }
        return saved;
      } catch (error) { return errorPayload(error); }
    }
    try {
      if (!localVault) throw localVaultError ?? new LocalVaultError('LOCAL_VAULT_NOT_READY', '개인금고를 열지 못했습니다.');
      return await localVault.request(operation, payload);
    } catch (error) { return errorPayload(error); }
  });

  const { width: workWidth, height: workHeight } = screen.getPrimaryDisplay().workAreaSize;
  const window = new BrowserWindow({
    width: Math.min(1760, workWidth), height: Math.min(1080, workHeight), minWidth: Math.min(1180, workWidth), minHeight: Math.min(760, workHeight),
    center: true, backgroundColor: '#edf3f1', show: false,
    webPreferences: { preload: path.join(__dirname, '../preload/index.js'), nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, devTools: process.env.APP_ENV !== 'production' }
  });
  window.webContents.session.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  window.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'https:' && ['searchad.naver.com','console.ncloud.com','guide.ncloud-docs.com','kin.naver.com','search.naver.com'].includes(parsed.hostname)) void shell.openExternal(parsed.toString());
    } catch { /* malformed links are denied */ }
    return { action: 'deny' };
  });
  splashStep('화면을 여는 중…');
  await window.loadFile(path.join(__dirname, '../../dist-renderer/index.html'));
  window.once('ready-to-show', () => {
    closeSplash();
    if (process.env.CHIIYU_TEST_BACKGROUND !== '1') window.show();
    // 기동 점검이 창이 실제로 열린 시점을 잡을 수 있도록 남긴다.
    process.stdout.write(`CHIYU_APP_READY ${JSON.stringify({ ms: Date.now() - bootStartedAt, archive: localVault?.status().publicArchiveCount ?? 0, vaultError: localVaultError?.message ?? null })}
`);
    // 마케팅 엔진은 파이썬 기동에 수십 초가 걸린다. 마케팅 화면에 들어간 뒤에야 띄우면 그 시간을
    // 사용자가 그대로 기다린다(2026-09-13 실측 약 60초). 창이 열리면 뒤에서 미리 띄워 둔다.
    // 실패해도 화면은 나중에 다시 띄우므로 여기서는 결과를 기다리지 않는다.
    // 엔진이 준비되면 새벽 초안 확인을 건다(계약 §15.4 — 준비 뒤 1회 + 10분마다).
    // 검증 실행에서는 걸지 않는다 — 스모크가 대표님 Claude 구독을 쓰게 두지 않는다.
    setTimeout(() => {
      void marketingRuntime?.ensureStarted()
        .then(status => { if (status.state === 'ready' && process.env.CHIIYU_TEST_MODE !== '1') nightlyDrafts?.start(); })
        .catch(() => undefined);
    }, 1_500);
    // 공개 판례 집계는 4.4GB 를 한 번 훑는다 — 워커에서 미리 해 두면 분석 화면이 처음 열릴 때 기다리지 않는다.
    setTimeout(() => { try { localVault?.warmArchiveStats(); } catch { /* 보관이 없을 때만 도는 예열이라 실패해도 화면이 다시 묻는다 */ } }, 4_000);
  });
});
