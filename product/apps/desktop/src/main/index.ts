import { app, BrowserWindow, dialog, ipcMain, safeStorage, screen, shell } from 'electron';
import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createRecoveryPackage, importRecoveryPackage, openSensitiveData, operatorKeyStatus, sealSensitiveData } from './operatorVault.js';
import { folderFor, prepareDataFolders, type DataFolderKind } from './dataFolders.js';
import { LocalVaultError, openLocalVault, type LocalVault } from './localVault.js';
import { createMarketingCredentialStore, marketingCredentialStatus, mergeMarketingCredentialPatch, MarketingCredentialValidationError } from './marketingCredentials.js';
import { MarketingRuntime, pythonExecutable, runtimeRoot } from './marketingRuntime.js';
import { ask as askClaude, clearBusy as clearClaudeCliBusy, ensureWorkspace as ensureClaudeWorkspace, openWorkspaceTerminal as openClaudeTerminal, readStatus as readClaudeCliStatus, startInstall as startClaudeCliInstall, startLogin as startClaudeCliLogin, startLogout as startClaudeCliLogout } from './claudeCliRuntime.js';
import { MARKETING_PLAYBOOK } from './marketingPlaybook.js';

app.setName('치유 업무 시스템');
app.setAppUserModelId('kr.chiyu.worksystem');
const testUserData = process.env.CHIIYU_TEST_MODE === '1' ? process.env.CHIIYU_TEST_USER_DATA_DIR : undefined;
const userDataOverride = process.env.CHIIYU_USER_DATA_ROOT?.trim() || testUserData;
app.setPath('userData', userDataOverride ? path.resolve(userDataOverride) : path.join(app.getPath('appData'), '치유 업무 시스템'));

let localVault: LocalVault | null = null;
let localVaultError: Error | null = null;
let marketingRuntime: MarketingRuntime | null = null;
let marketingCredentials: ReturnType<typeof createMarketingCredentialStore> | null = null;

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
    localVault = await openLocalVault({ userData: app.getPath('userData'), documents: documentsPath(), publicArchive: publicArchivePath(), keyProvider: { loadOrCreateKey: loadOrCreateLocalKey } });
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
  marketingRuntime = new MarketingRuntime(path.join(documentsPath(), '치유', '아카이브'), marketingCredentials);
  await marketingRuntime.prepareArchive();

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
  // 마케팅 엔진의 읽기 전용 조회를 화면까지 중계한다. 렌더러 CSP 가 connect-src 'self' 라
  // 화면이 http://127.0.0.1:PORT 를 직접 부를 수 없다 — 그건 우회할 제약이 아니라 지킬 제약이다.
  // 이름은 화이트리스트에서만 고른다. 임의 경로를 받으면 이 통로가 로컬 SSRF 가 된다.
  const CONSOLE_READS = new Set(['today', 'summary', 'keywords', 'knowledge', 'performance', 'operations', 'archive', 'algorithms', 'stats']);
  ipcMain.handle('marketing:console', async (_event, name: unknown, query: unknown) => {
    const key = String(name ?? '');
    if (!CONSOLE_READS.has(key)) return { ok: false, error: `허용하지 않는 조회입니다: ${key}` };
    if (!marketingRuntime) return { ok: false, error: '마케팅 엔진이 아직 준비되지 않았습니다.' };
    const status = marketingRuntime.status();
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
      const response = await fetch(target, { signal: AbortSignal.timeout(20_000) });
      if (!response.ok) return { ok: false, error: `엔진이 ${response.status} 를 돌려주었습니다.` };
      return { ok: true, data: await response.json() };
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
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
  const prepareClaudeWorkspace = async () => {
    const cwd = claudeWorkspace();
    const workspace = await ensureClaudeWorkspace(cwd, marketingMcpSpec(cwd));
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
    return openClaudeTerminal(workspace.path);
  });
  ipcMain.handle('claude:workspace-open', async () => {
    const workspace = await prepareClaudeWorkspace();
    const error = await shell.openPath(workspace.path);
    return { opened: !error, path: workspace.path, ...(error ? { error } : {}) };
  });
  ipcMain.handle('chiyu:request', async (_event, operation: string, payload: Record<string, unknown> = {}) => {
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
    window.show();
    // 기동 점검이 창이 실제로 열린 시점을 잡을 수 있도록 남긴다.
    process.stdout.write(`CHIYU_APP_READY ${JSON.stringify({ ms: Date.now() - bootStartedAt, archive: localVault?.status().publicArchiveCount ?? 0, vaultError: localVaultError?.message ?? null })}
`);
  });
});
